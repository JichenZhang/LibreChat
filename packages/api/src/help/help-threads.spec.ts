import express from 'express';
import request from 'supertest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { HelpChatMethods } from '@librechat/data-schemas';
import { createGardenHelpRuntime, helpConversationId } from './runtime';
import { createGardenHelpRouter } from './routes';

test('a new Help chat binds its exact Radar edition and never reads another actor or old thread', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'garden-help-threads-'));
  const prior = process.env.GARDEN_RADAR_EDITION_DIR;
  process.env.GARDEN_RADAR_EDITION_DIR = directory;
  const edition = '2026-11-27-abcd1234abcd';
  const text =
    '2026-11-27｜体育商业招标雷达\n\n1、赛事运营\nhttps://example.test/tender\n期号 ' +
    edition +
    '\n';
  const version = createHash('sha256').update(text).digest('hex');
  await writeFile(join(directory, edition + '.txt'), text);
  const owner = { id: 'employee-alice', openidId: 'sso-alice' };
  const config = {
    gardenHelp: {
      preset: 'garden-help',
      serviceURL: 'http://127.0.0.1:1',
      siteURL: 'https://help.example.test',
      workspaceURL: 'http://127.0.0.1:1',
      toolSecretFile: join(directory, 'unused'),
      parentOrigins: ['https://help.example.test'],
    },
    modelSpecs: { list: [{ name: 'garden-help', preset: { endpoint: 'custom', model: 'fake' } }] },
  };
  const chats = new Map<string, { gardenHelpContext?: unknown }>([
    [
      owner.id + '/' + helpConversationId(owner.id),
      { gardenHelpContext: { label: 'Old history' } },
    ],
  ]);
  const db = {
    ensureHelpChat: jest.fn(async (user, id, preset) => {
      chats.set(user + '/' + id, { gardenHelpContext: preset.gardenHelpContext });
      return true;
    }),
    readHelpChat: jest.fn(async (user, id) => chats.get(user + '/' + id) ?? null),
    replaceHelpContext: jest.fn(async (user, id, context) => {
      const chat = chats.get(user + '/' + id);
      if (!chat) return false;
      chat.gardenHelpContext = context;
      return true;
    }),
    readHelpBranchIds: jest.fn(async () => []),
    readHelpTurnContext: jest.fn(async () => null),
    bindHelpTurnContext: jest.fn(async (_user, _id, _message, binding) => binding),
  } as unknown as HelpChatMethods;
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, {
      user:
        req.headers['x-fixture-user'] === 'bob'
          ? { id: 'employee-bob', openidId: 'sso-bob' }
          : owner,
      config,
    });
    next();
  });
  app.use(createGardenHelpRouter(db));
  try {
    const query = { thread: randomUUID(), document: 'tender-radar/' + edition, version };
    const open = () => request(app).get('/session');
    const { body: session } = await open().query(query).expect(200);
    expect(session.conversationId).not.toBe(helpConversationId(owner.id));
    expect(session.context.evidence[0].text).toBe(text);
    const saved = chats.get(owner.id + '/' + session.conversationId);
    // BSON stores explicit undefined fields as null; a frozen edition has no heading.
    expect(saved?.gardenHelpContext).toStrictEqual(session.context);
    await open()
      .query({ conversation: session.conversationId })
      .set('x-fixture-user', 'bob')
      .expect(404);
    const { body: fresh } = await open().query({ thread: randomUUID() }).expect(200);
    expect(fresh.conversationId).not.toBe(session.conversationId);
    expect(fresh.context).toBeNull();
    await rm(join(directory, edition + '.txt'));
    expect((await open().query(query).expect(200)).body).toMatchObject({
      conversationId: session.conversationId,
      context: session.context,
    });
    const runtime = await createGardenHelpRuntime(
      {
        config,
        user: owner,
        body: {
          conversationId: session.conversationId,
          messageId: 'first',
          gardenHelpSource: null,
        },
      } as Parameters<typeof createGardenHelpRuntime>[0],
      db,
    );
    expect(runtime?.instructions).toContain('赛事运营');
    expect(runtime?.instructions).not.toContain('Old history');
    expect(db.bindHelpTurnContext).toHaveBeenCalledWith(
      owner.id,
      session.conversationId,
      'first',
      expect.objectContaining({ status: 'captured', context: session.context }),
    );
  } finally {
    if (prior === undefined) delete process.env.GARDEN_RADAR_EDITION_DIR;
    else process.env.GARDEN_RADAR_EDITION_DIR = prior;
    await rm(directory, { recursive: true, force: true });
  }
});
