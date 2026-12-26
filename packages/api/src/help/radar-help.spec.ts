import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { ToolNode } from '@librechat/agents';
import { createHash, createHmac } from 'node:crypto';
import { AIMessage } from '@langchain/core/messages';
import { createPayload } from 'librechat-data-provider';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import {
  Command,
  END,
  START,
  MemorySaver,
  StateGraph,
  MessagesAnnotation,
} from '@langchain/langgraph';
import type { Agents, HelpApprovedExport, HelpTurnContext } from 'librechat-data-provider';
import type { HelpChatMethods } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types/http';
import { createGardenHelpRuntime, helpConversationId, retainHelpApproval } from './runtime';
import { resolveToolApprovalResume } from '~/agents/hitl/resume';
import { buildPendingAction } from '~/agents/hitl/policy';

test('old Radar edition binds the current actor and goes through real HTTP approval transport', async () => {
  const root = await mkdtemp(join(tmpdir(), 'garden-native-radar-'));
  const previousDirectory = process.env.GARDEN_RADAR_EDITION_DIR;
  process.env.GARDEN_RADAR_EDITION_DIR = root;
  const publication = process.env.RADAR_TEST_PUBLICATION;
  const file =
    publication &&
    (await readdir(publication)).find((name) => /^2026-11-19-[a-f0-9]{12}\.txt$/.test(name));
  if (publication && !file) throw new Error('Expected the frozen edition from Radar');
  if (publication && file) {
    const latest = await readFile(join(publication, 'latest.txt'), 'utf8');
    expect(latest).not.toContain(file.slice(0, -4));
  }
  const edition = file ? file.slice(0, -4) : '2026-11-19-abcdef123456';
  const text =
    file && publication
      ? await readFile(join(publication, file), 'utf8')
      : '2026-11-19｜体育商业招标雷达\n\n1、赛事运营征集\nhttps://example.test/opportunity\n期号 ' +
        edition +
        '\n';
  const version = createHash('sha256').update(text).digest('hex');
  const document = { kind: 'document' as const, id: 'tender-radar/' + edition, version };
  const secret = Buffer.alloc(32, 4).toString('base64url');
  const messageId = 'native-message';
  const actors = {
    Alice: { id: 'employee-alice', openidId: 'sso-alice' },
    Bob: { id: 'employee-bob', openidId: 'sso-bob' },
  } as const;
  const turnBindings = new Map<string, HelpTurnContext>();
  let approved: HelpApprovedExport | undefined;
  const feedback: { subject: string; body: string; approval: string }[] = [];
  const runtimes = new Map<string, Awaited<ReturnType<typeof createGardenHelpRuntime>>>();
  const db: HelpChatMethods = {
    ownsHelpWork: jest.fn(),
    retainHelpPage: jest.fn(),
    ensureHelpChat: jest.fn(),
    readHelpChat: jest.fn(async () => ({ gardenHelpExports: approved ? [approved] : [] })),
    readHelpTurnContext: jest.fn(
      async (user, _chat, message) => turnBindings.get(user + '/' + message) ?? null,
    ),
    bindHelpTurnContext: jest.fn(async (user, _chat, message, binding) => {
      turnBindings.set(user + '/' + message, binding);
      return binding;
    }),
    readHelpSources: jest.fn(async () => [
      {
        messageId,
        text: 'P2，第一条值得跟进。内部备注仅供维护者。',
        truncated: false,
        isCreatedByUser: true,
      },
    ]),
    readHelpBranchIds: jest.fn(async () => [messageId]),
    retainHelpExport: jest.fn(async (_user, _chat, value) => {
      approved = value;
      return true;
    }),
    replaceHelpContext: jest.fn(),
    releaseHelpExport: jest.fn(),
    readHelpAttachment: jest.fn(),
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/mcp') {
        const input = JSON.parse(body);
        if (input.params.name === 'help_submit_feedback') {
          feedback.push({
            body,
            subject: String(req.headers['x-garden-help-subject']),
            approval: String(req.headers['x-garden-help-approval']),
          });
        }
        const result =
          input.params.name === 'help_submission_status'
            ? { error: { code: 'NOT_FOUND' } }
            : { feedback_id: '31', issue_id: '45' };
        res.end(
          JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify(result) }] } }),
        );
        return;
      }
      const user = actors[req.headers.authorization as keyof typeof actors];
      if (!user) {
        res.writeHead(401).end();
        return;
      }
      const {
        gardenHelpSource,
        gardenHelpContextMessageId,
        messageId: turnId = messageId,
      } = JSON.parse(body);
      const actorRequest = actor(user, turnId, gardenHelpSource, gardenHelpContextMessageId);
      const runtime = await createGardenHelpRuntime(actorRequest, db);
      runtimes.set(user.id, runtime);
      res.end(JSON.stringify(turnBindings.get(user.id + '/' + turnId)));
    } catch {
      res.writeHead(500).end();
    }
  });
  let base = '';
  const actor = (
    user: typeof actors.Alice | typeof actors.Bob,
    turnId: string,
    selection: unknown,
    anchor?: string,
  ) =>
    ({
      user,
      body: {
        conversationId: helpConversationId(user.id),
        messageId: turnId,
        ...(selection !== undefined && { gardenHelpSource: selection }),
        ...(anchor && { gardenHelpContextMessageId: anchor }),
      },
      config: {
        gardenHelp: {
          preset: 'garden-help',
          serviceURL: base + '/mcp',
          siteURL: 'https://help.example.test',
          toolSecretFile: join(root, 'secret'),
          workspaceURL: base + '/should-not-use-workspace',
          parentOrigins: ['https://example.test'],
        },
      },
    }) as ServerRequest;
  try {
    await writeFile(join(root, 'secret'), secret);
    await writeFile(join(root, 'latest.txt'), 'Rolled over to an unrelated edition');
    await new Promise<void>((resolve, reject) =>
      server.once('error', reject).listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    base = 'http://127.0.0.1:' + address.port;
    const post = (authorization: string, payload: object) =>
      fetch(base + '/capture', {
        method: 'POST',
        headers: { authorization, 'X-Garden-Help-Subject': 'forged' },
        body: JSON.stringify(payload),
      });
    const capture = (authorization: string, selection: unknown, turnId?: string) =>
      post(authorization, { gardenHelpSource: selection, messageId: turnId });
    const alice = actors.Alice.id;
    const sendFromTab = (turnId: string, anchor?: string) => {
      const { payload } = createPayload({
        conversation: { conversationId: helpConversationId(alice), endpoint: 'agents' },
        endpointOption: { endpoint: 'agents' },
        userMessage: { messageId: turnId },
        gardenHelpSource: anchor ? undefined : document,
        gardenHelpContextMessageId: anchor,
      } as Parameters<typeof createPayload>[0]);
      return post('Alice', payload);
    };
    expect((await capture('unknown', document)).status).toBe(401);
    for (const invalid of [
      { ...document, id: 'tender-radar/../secret' },
      { ...document, id: 'tender-radar/2026-11-19-000000000000' },
      { ...document, version: '0'.repeat(64) },
      { ...document, version: undefined },
    ]) {
      const result = await capture('Alice', invalid, invalid.id + '/' + invalid.version);
      expect(await result.json()).toMatchObject({ status: 'unavailable', context: null });
    }
    async function propose(
      runtime: NonNullable<Awaited<ReturnType<typeof createGardenHelpRuntime>>>,
    ) {
      const graph = new StateGraph(MessagesAnnotation)
        .addNode(
          'tools',
          new ToolNode<typeof MessagesAnnotation.State>({
            tools: runtime.tools,
            executingAgentId: 'help-agent',
            toolCallStepIds: new Map([['radar-call', 'radar-step']]),
          }),
        )
        .addEdge(START, 'tools')
        .addEdge('tools', END)
        .compile({ checkpointer: new MemorySaver() });
      const graphConfig = { configurable: { thread_id: 'radar-feedback', run_id: 'radar-run' } };
      await graph.invoke(
        {
          messages: [
            new AIMessage({
              content: '',
              tool_calls: [
                {
                  id: 'radar-call',
                  name: 'help_submit_feedback',
                  args: {
                    shared: {
                      title: '模型公用标题',
                      description: '内部备注仅供维护者',
                      module: 'tender-radar',
                      expected_change: '内部备注仅供维护者',
                    },
                    summary: {
                      goal: 'Follow up',
                      impact: '内部备注仅供维护者',
                      attempts: '',
                      still_blocked: false,
                    },
                    evidence_ids: [],
                    radar_item: 1,
                    urgency_message_id: null,
                    ai_priority_suggestion: null,
                    association: null,
                  },
                },
              ],
            }),
          ],
        },
        graphConfig,
      );
      return { graph, graphConfig, state: await graph.getState(graphConfig) };
    }

    const missing = await sendFromTab('missing');
    expect(await missing.json()).toMatchObject({
      status: 'unavailable',
      context: null,
      radarUnavailable: true,
    });
    await writeFile(join(root, edition + '.txt'), text);
    const continued = await sendFromTab('continued', 'missing');
    expect(await continued.json()).toMatchObject({
      status: 'unavailable',
      context: null,
      radarUnavailable: true,
    });
    const unavailable = await propose(runtimes.get(alice)!);
    expect(unavailable.state.tasks[0]?.interrupts ?? []).toHaveLength(0);
    expect(JSON.stringify(unavailable.state.values.messages.at(-1)?.content)).toContain(
      'SOURCE_UNAVAILABLE',
    );

    const reopened = await sendFromTab(messageId);
    expect(await reopened.json()).toMatchObject({
      status: 'captured',
      context: { evidence: [{ text, source: { id: document.id, revision: version } }] },
    });

    const ordinary = await capture('Bob', null, 'ordinary');
    expect(await ordinary.json()).toMatchObject({ status: 'none', context: null });
    const unbound = await propose(runtimes.get(actors.Bob.id)!);
    expect(unbound.state.tasks[0]?.interrupts ?? []).toHaveLength(1);

    for (const companyMate of ['Bob']) {
      const result = await capture(companyMate, document);
      expect(await result.json()).toMatchObject({
        status: 'captured',
        context: { evidence: [{ text, source: { id: document.id, revision: version } }] },
      });
    }
    const runtime = runtimes.get(actors.Alice.id)!;
    expect(runtime.instructions).toContain('1、赛事运营征集');
    expect(runtime.instructions).not.toContain('unrelated edition');
    const { graph, graphConfig, state } = await propose(runtime);
    const raw = state.tasks[0]?.interrupts[0]?.value as Parameters<typeof buildPendingAction>[0];
    const action = buildPendingAction(raw, {
      streamId: 'radar-stream',
      responseMessageId: 'radar-response',
    });
    const payload = action.payload as Agents.ToolApprovalInterruptPayload;
    const preview = payload.action_requests[0].arguments as unknown as HelpApprovedExport;
    expect(JSON.parse(preview.package_json)).toMatchObject({
      shared: { title: edition + ' · 第1条 · 赛事运营征集', module: 'tender-radar' },
      evidence: expect.arrayContaining([
        expect.objectContaining({
          text,
          source: expect.objectContaining({ id: document.id, revision: version }),
        }),
      ]),
      user_urgency: 'P2',
      visibility: { private: 'owner_and_help_maintainers', shared: 'garden_authenticated' },
    });
    expect(JSON.parse(preview.package_json).shared.description).not.toContain('内部备注');
    expect(feedback).toHaveLength(0);
    await rm(join(root, edition + '.txt'));
    const accepted = resolveToolApprovalResume(
      payload,
      [{ tool_call_id: 'radar-call', decision: 'approve', scope: 'once' }],
      { actionId: 'radar-action' },
    );
    if (!('resumeValue' in accepted)) throw new Error('Expected approval');
    await retainHelpApproval(
      actor(actors.Alice, messageId, document),
      db,
      accepted.resumeValue,
      messageId,
    );
    await graph.invoke(new Command({ resume: accepted.resumeValue }), graphConfig);
    expect(feedback).toHaveLength(1);
    expect(feedback[0].subject).toBe('sso-alice');
    expect(feedback[0].body).toContain(preview.package_json);
    const [claims, signature] = feedback[0].approval.split('.');
    expect(signature).toBe(
      createHmac('sha256', secret)
        .update('garden-help-export-v1\n' + claims)
        .digest('base64url'),
    );
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      subject: 'sso-alice',
      sha256: preview.sha256,
    });
  } finally {
    if (previousDirectory === undefined) delete process.env.GARDEN_RADAR_EDITION_DIR;
    else process.env.GARDEN_RADAR_EDITION_DIR = previousDirectory;
    if (server.listening)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    await rm(root, { recursive: true, force: true });
  }
});
