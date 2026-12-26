import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { HelpTurnContext } from 'librechat-data-provider';
import { createHelpChatMethods } from './help';
import { createModels } from '../models';

let server: MongoMemoryServer;
const help = createHelpChatMethods(mongoose);
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  Object.assign(mongoose.models, createModels(mongoose));
  await mongoose.connect(server.getUri());
  await mongoose.models.Message.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
test('message-bound context survives native metadata-only re-save, cannot be replaced, and is owner scoped', async () => {
  const user = new mongoose.Types.ObjectId().toHexString();
  const conversationId = randomUUID();
  await help.ensureHelpChat(user, conversationId, { endpoint: 'custom' });
  const messageId = randomUUID();
  const context: HelpTurnContext = {
    context: {
      captured_at: new Date().toISOString(),
      label: 'Settings · account',
      evidence: [],
      selection: { kind: 'settings', tab: 'account' },
    },
    status: 'captured',
  };
  await mongoose.models.Message.create({
    user,
    conversationId,
    messageId,
    text: 'Synthetic question',
    isCreatedByUser: true,
  });
  await help.bindHelpTurnContext(user, conversationId, messageId, context);
  const previous = await mongoose.models.Message.findOne({ user, messageId }).lean<{
    updatedAt: Date;
  }>();
  await mongoose.models.Message.updateOne(
    { user, messageId },
    { $set: { text: 'Synthetic question' } },
  );
  const updated = await mongoose.models.Message.findOne({ user, messageId }).lean<{
    updatedAt: Date;
  }>();
  expect(updated!.updatedAt.getTime()).toBeGreaterThanOrEqual(previous!.updatedAt.getTime());
  expect(await help.readHelpTurnContext(user, conversationId, messageId)).toEqual(context);
  expect(
    await help.bindHelpTurnContext(user, conversationId, messageId, {
      context: null,
      status: 'none',
    }),
  ).toEqual(context);
  expect(await help.readHelpTurnContext('other-user', conversationId, messageId)).toBeNull();
  await expect(
    help.bindHelpTurnContext('other-user', conversationId, messageId, context),
  ).rejects.toThrow('UNAUTHENTICATED');
});

test('work references keep only the position, never text or attachment bytes', async () => {
  const user = new mongoose.Types.ObjectId().toHexString();
  const conversationId = randomUUID(),
    messageId = randomUUID(),
    work = randomUUID();
  await help.ensureHelpChat(user, conversationId, { endpoint: 'custom' });
  const selection = { kind: 'chat' as const, conversationId: work, messageIds: [randomUUID()] };
  const source = {
    kind: 'librechat_message' as const,
    id: work + '/' + selection.messageIds[0],
    revision: 'v1',
    retrieved_at: 'now',
    range: 'all',
  };
  const context = {
    selection,
    captured_at: 'now',
    label: 'work',
    evidence: [
      { kind: 'original_text' as const, text: 'private work', source },
      { kind: 'attachment_content' as const, content_base64: 'YWJj', source },
    ],
  };
  await help.bindHelpTurnContext(user, conversationId, messageId, { context, status: 'captured' });
  const row = await mongoose.connection.collection('messages').findOne({ user, messageId });
  expect(row?.metadata.gardenHelpContext.context.selection).toEqual(selection);
  expect(row?.metadata.gardenHelpContext.context.evidence).toEqual([]);
  expect(context.evidence).toHaveLength(2);
  await help.replaceHelpContext(user, conversationId, context);
  expect((await help.readHelpChat(user, conversationId))?.gardenHelpContext?.evidence).toEqual([]);
});

test('a legacy client ID cannot supply context for a different native turn', async () => {
  const user = new mongoose.Types.ObjectId().toHexString();
  const conversationId = randomUUID();
  await help.ensureHelpChat(user, conversationId, { endpoint: 'custom' });
  const nativeId = randomUUID();
  const old = { origin_message_id: nativeId, status: 'none' as const, context: null };
  await help.bindHelpTurnContext(user, conversationId, randomUUID(), old);
  expect(await help.readHelpTurnContext(user, conversationId, nativeId)).toBeNull();
  expect(await help.readHelpTurnContext(user, conversationId, nativeId, 'legacy-anchor')).toEqual(
    old,
  );
  const current = { status: 'unavailable' as const, context: null };
  expect(await help.bindHelpTurnContext(user, conversationId, nativeId, current)).toEqual(current);
  expect(await help.readHelpTurnContext(user, conversationId, nativeId)).toEqual(current);
  expect(await help.readHelpTurnContext(user, conversationId, nativeId, 'legacy-anchor')).toEqual(
    current,
  );
});

test('concurrent opens preserve one private conversation per work chat, without reading its contents', async () => {
  const user = new mongoose.Types.ObjectId().toHexString();
  const other = new mongoose.Types.ObjectId().toHexString();
  const work = randomUUID(),
    first = randomUUID(),
    second = randomUUID();
  await mongoose.models.Conversation.init();
  await mongoose.models.Conversation.create({
    user,
    conversationId: work,
    endpoint: 'custom',
    title: 'Synthetic',
  });
  expect(await help.ownsHelpWork(user, work)).toBe(true);
  expect(await help.ownsHelpWork(other, work)).toBe(false);
  const opened = await Promise.all(
    Array.from({ length: 5 }, () =>
      help.ensureHelpChat(user, first, { endpoint: 'custom', gardenHelpWorkId: work }),
    ),
  );
  expect(opened.filter(Boolean)).toHaveLength(1);
  expect(
    await help.ensureHelpChat(user, second, { endpoint: 'custom', gardenHelpWorkId: randomUUID() }),
  ).toBe(true);
  expect(await help.readHelpChat(user, first)).toMatchObject({ gardenHelpWorkId: work });
  expect(await help.readHelpChat(other, first)).toBeNull();
  expect(await help.ownsHelpWork(user, first)).toBe(false);
  expect(
    await mongoose.models.Conversation.findOne({ user, conversationId: first }).lean(),
  ).not.toHaveProperty('gardenHelpWorkId');
});
test('a later branch follows links beyond 1000 siblings even if the parent write arrived late', async () => {
  const user = new mongoose.Types.ObjectId().toHexString(),
    conversationId = randomUUID();
  const root = randomUUID(),
    parent = randomUUID(),
    leaf = randomUUID();
  const row = (messageId: string, parentMessageId?: string) => ({
    user,
    conversationId,
    messageId,
    parentMessageId,
    text: 'Synthetic',
  });
  await mongoose.models.Message.insertMany([
    row(root),
    ...Array.from({ length: 1001 }, () => row(randomUUID(), root)),
    row(leaf, parent),
    row(parent, root),
  ]);
  expect(await help.readHelpBranchIds(user, conversationId, leaf, 2)).toEqual([leaf, parent]);
  expect(await help.readHelpBranchIds(user, conversationId, leaf)).toEqual([leaf, parent, root]);
  expect(
    await help.readHelpBranchIds(new mongoose.Types.ObjectId().toHexString(), conversationId, leaf),
  ).toEqual([]);
});
