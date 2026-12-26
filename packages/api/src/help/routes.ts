import { z } from 'zod';
import { Router } from 'express';
import type { Request, Response, RequestHandler } from 'express';
import type { AppConfig, IUser } from '@librechat/data-schemas';
import type { HelpChatMethods } from '@librechat/data-schemas';
import type { HelpDependencies } from './attachments';
import type { ServerRequest } from '~/types/http';
import {
  captureHelpContext,
  createHelpTransport,
  helpConversationId,
  helpThreadConversationId,
  ownHelpConversationId,
  submitApprovedHelpExport,
  resolveGardenHelpConfig,
} from './runtime';
import { helpDocumentSource, readHelpKnowledge } from './workspace';
import { captureHelpSelection } from './context';

type HelpRequest = Request & { user?: IUser; config?: AppConfig };
const wrap =
  (handler: (req: HelpRequest, res: Response) => Promise<Response | undefined>): RequestHandler =>
  (req, res, next) => {
    void handler(req as HelpRequest, res).catch(next);
  };

/** Mounted behind native JWT and resolved app config; no second login/session implementation. */
export function createGardenHelpRouter(db: HelpChatMethods, deps?: HelpDependencies): Router {
  const router = Router();
  router.use((request, res, next) => {
    const req = request as HelpRequest;
    res.set('Cache-Control', 'private, no-store');
    if (!req.user?.id || !req.user?.openidId) {
      res.status(401).json({ error: { code: 'UNAUTHENTICATED' } });
      return;
    }
    if (!req.config?.gardenHelp) {
      res.status(404).json({ error: { code: 'NOT_AVAILABLE' } });
      return;
    }
    const config = resolveGardenHelpConfig(req.config.gardenHelp)!;
    if (
      req.method !== 'GET' &&
      req.get('Origin') !== new URL(config.siteURL).origin &&
      req.get('Sec-Fetch-Site') !== 'same-origin'
    ) {
      res.status(403).json({ error: { code: 'FORBIDDEN' } });
      return;
    }
    next();
  });
  router.get(
    '/session',
    wrap(async (req, res) => {
      try {
        const cfg = resolveGardenHelpConfig(req.config!.gardenHelp)!;
        const spec = req.config!.modelSpecs?.list?.find((item) => item.name === cfg.preset);
        if (!spec) return res.status(503).json({ error: { code: 'PRESET_UNAVAILABLE' } });
        const userId = req.user!.id;
        const selector = z
          .object({
            conversation: z.string().uuid().optional(),
            work: z.string().uuid().optional(),
            thread: z.string().uuid().optional(),
            document: z.string().min(1).max(128).optional(),
            version: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
            section: z
              .string()
              .regex(/^\d{1,4}$/)
              .optional(),
            heading: z.string().max(512).optional(),
          })
          .strict()
          .safeParse(req.query);
        if (!selector.success) return res.status(400).json({ error: { code: 'INVALID_SOURCE' } });
        const input = selector.data;
        const selection = input.document
          ? {
              kind: 'document' as const,
              id: input.document,
              ...(input.version !== undefined && { version: input.version }),
              ...(input.section !== undefined && { section: Number(input.section) }),
              ...(input.heading !== undefined && { heading: input.heading }),
            }
          : null;
        if (
          (selection && !input.thread) ||
          (input.conversation && input.thread) ||
          (input.work && (input.conversation || input.thread)) ||
          (!selection && (input.version != null || input.heading != null || input.section != null))
        )
          return res.status(400).json({ error: { code: 'INVALID_SOURCE' } });
        if (input.work && !(await db.ownsHelpWork(userId, input.work))) return res.sendStatus(404);
        let id = input.conversation ?? helpConversationId(userId);
        if (input.work) id = helpThreadConversationId(userId, 'work:' + input.work);
        if (input.thread)
          id = helpThreadConversationId(userId, JSON.stringify([input.thread, selection]));
        if (!ownHelpConversationId(userId, id)) return res.sendStatus(404);
        const chat = await db.readHelpChat(userId, id);
        if (input.conversation && !chat) return res.sendStatus(404);
        let context = chat?.gardenHelpContext ?? null;
        if (selection && !context) {
          try {
            context = await captureHelpSelection(req as ServerRequest, db, selection, deps);
          } catch {
            return res.status(409).json({ error: { code: 'SOURCE_UNAVAILABLE' } });
          }
        }
        const created =
          !chat &&
          (await db.ensureHelpChat(userId, id, {
            ...spec.preset,
            ...(input.work && { gardenHelpWorkId: input.work }),
            ...(selection && context && { gardenHelpContext: context }),
            spec: cfg.preset,
            endpointType: 'custom',
          }));
        if (selection && context && chat && !chat.gardenHelpContext) {
          if (!(await db.replaceHelpContext(userId, id, context))) return res.sendStatus(404);
        }
        return res.json({
          userId: req.user!.id,
          conversationId: id,
          created,
          subject: req.user!.openidId,
          context,
          siteURL: cfg.siteURL,
          parentOrigins: cfg.parentOrigins,
        });
      } catch {
        return res.status(503).json({ error: { code: 'UNAVAILABLE' } });
      }
    }),
  );
  router.post(
    '/document',
    wrap(async (req, res) => {
      const input = z
        .object({
          id: z.string().max(128),
          version: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          section: z.number().int().min(0).max(1000).optional(),
          heading: z.string().max(512).optional(),
        })
        .strict()
        .safeParse(req.body);
      if (!input.success) return res.status(400).json({ error: { code: 'INVALID_SOURCE' } });
      try {
        const cfg = resolveGardenHelpConfig(req.config!.gardenHelp)!;
        const document = await readHelpKnowledge(
          cfg.workspaceURL,
          req.user!.openidId!,
          deps?.workspaceSecret,
          input.data.id,
        );
        const now = new Date().toISOString();
        if (input.data.version && input.data.version !== document.version)
          throw new Error('SOURCE_STALE');
        const selected = helpDocumentSource(
          input.data.id,
          document,
          input.data.section,
          input.data.heading,
        );
        const context = {
          captured_at: now,
          label: selected.label,
          selection: {
            kind: 'document' as const,
            id: input.data.id,
            section: input.data.section,
            heading: selected.heading,
          },
          evidence: [
            {
              kind: 'original_text' as const,
              text: selected.content,
              source: {
                kind: 'help_document' as const,
                id: selected.id,
                revision: selected.revision,
                retrieved_at: now,
                range: selected.range,
              },
            },
          ],
        };
        if (!(await db.replaceHelpContext(req.user!.id, helpConversationId(req.user!.id), context)))
          return res.sendStatus(404);
        return res.json({ context });
      } catch {
        return res.status(409).json({ error: { code: 'SOURCE_UNAVAILABLE' } });
      }
    }),
  );
  router.post(
    '/context',
    wrap(async (req, res) => {
      const input = z
        .object({
          source: z
            .object({
              conversationId: z.string().uuid(),
              messageIds: z.array(z.string().max(256)).min(1).max(16),
              attachments: z
                .array(
                  z
                    .object({
                      messageId: z.string().max(256),
                      fileId: z.string().max(256),
                      content: z.boolean(),
                    })
                    .strict(),
                )
                .max(16)
                .optional(),
            })
            .strict()
            .nullable(),
        })
        .strict()
        .safeParse(req.body);
      if (!input.success) return res.status(400).json({ error: { code: 'INVALID_SOURCE' } });
      try {
        const context = input.data.source
          ? await captureHelpContext(
              db,
              req.user!.id,
              input.data.source,
              req as ServerRequest,
              deps,
            )
          : null;
        if (!(await db.replaceHelpContext(req.user!.id, helpConversationId(req.user!.id), context)))
          return res.sendStatus(404);
        return res.json({ context });
      } catch {
        return res.status(409).json({ error: { code: 'SOURCE_UNAVAILABLE' } });
      }
    }),
  );
  router.post(
    '/submissions/:id/retry',
    wrap(async (req, res) => {
      try {
        const id = String(req.params.id);
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) return res.sendStatus(400);
        const conversation = req.body?.conversationId ?? helpConversationId(req.user!.id);
        if (!ownHelpConversationId(req.user!.id, conversation)) return res.sendStatus(404);
        const chat = await db.readHelpChat(req.user!.id, conversation);
        if (!chat) return res.sendStatus(404);
        const approved = chat?.gardenHelpExports?.find((item) => item.submission_id === id);
        const result = approved
          ? await submitApprovedHelpExport(req, db, approved, conversation)
          : await (
              await createHelpTransport(
                resolveGardenHelpConfig(req.config!.gardenHelp)!,
                req.user!.openidId!,
              )
            )('help_submission_status', { submission_id: id });
        return res.json(result);
      } catch {
        return res.status(503).json({ error: { code: 'RESULT_UNKNOWN', retryable: true } });
      }
    }),
  );
  return router;
}
