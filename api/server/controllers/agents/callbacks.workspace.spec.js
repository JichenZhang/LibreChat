const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { Constants, FileContext, FileSources } = require('librechat-data-provider');
const { createModels, tenantStorage, logger } = require('@librechat/data-schemas');
const {
  MCPManager,
  MCPServersRegistry,
  publishWorkspaceAttachment,
  createOwnedToolEndHandler,
  createToolExecuteHandler,
  enrichWithSkillConfigurable,
  createSafeUser,
  GenerationJobManager,
  createStreamServices,
  enqueueWorkspaceExport,
} = require('@librechat/api');

// Only external services/connection acquisition are replaced. Tool invocation, MCP SDK,
// result formatting, completion, BaseClient persistence and Mongo methods stay real.
jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  isMCPDomainAllowed: jest.fn(async () => true),
}));
jest.mock('~/models', () =>
  jest.requireActual('@librechat/data-schemas').createMethods(require('mongoose')),
);
jest.mock('~/config', () => ({
  getMCPManager: jest.fn(),
  getMCPServersRegistry: jest.fn(() => ({})),
  getFlowStateManager: jest.fn(() => ({})),
}));
jest.mock('~/cache', () => ({ getLogStores: jest.fn(() => ({})) }));
jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn(async () => ({})),
}));
jest.mock('~/server/services/Tools/mcp', () => ({ reinitMCPServer: jest.fn() }));
jest.mock('~/server/services/GraphTokenService', () => ({ getGraphApiToken: jest.fn() }));
jest.mock('~/server/services/OboTokenService', () => ({ exchangeOboToken: jest.fn() }));
jest.mock('~/server/services/OboPolicyService', () => ({ createOboTrustChecker: jest.fn() }));
jest.mock('~/server/services/OpenIDSessionRefresh', () => ({}));
jest.mock('~/server/services/Schedules', () => ({ recordMCPToolAuthFailure: jest.fn() }));
jest.mock('~/server/services/Files/Citations', () => ({ processFileCitations: jest.fn() }));
jest.mock('~/server/services/Files/Code/process', () => ({
  processCodeOutput: jest.fn(),
  runPreviewFinalize: jest.fn(),
}));
jest.mock('~/server/services/Files/Code/preflight', () => ({
  preflightCodeOutputBatch: jest.fn(),
}));
jest.mock('~/server/services/Files/process', () => ({ saveBase64Image: jest.fn() }));
jest.mock('~/server/services/Files/strategies', () => ({ getStrategyFunctions: jest.fn() }));
jest.mock('~/app/clients/tools', () => ({ availableTools: [], manifestToolMap: {} }));
jest.mock('~/app/clients/tools/util/fileSearch', () => ({}));
jest.mock('~/server/services/PluginService', () => ({}));
jest.mock('~/server/services/Tools/credentials', () => ({}));

const db = require('~/models');
const nativeFactory = jest.spyOn(require('~/server/services/MCP'), 'createMCPTool');
const { loadTools } = require('~/app/clients/tools/util/handleTools');
const { createToolEndCallback } = require('./callbacks');
const { initializeFakeClient } = require('~/app/clients/specs/FakeClient');
const BaseClient = require('~/app/clients/BaseClient');

// Deferred active-generation replay reproduction: this file at b75a96f43.
// The user-directed scope is recorded in Garden's 2026-10-24-native-export-display findings.
describe('Workspace export through native MCP and attachment completion', () => {
  let mongo, sdk, server, manager, file, user, context, response, models;
  const name = `workspace_chat_download${Constants.mcp_delimiter}workspace-mcp`;
  const serverConfig = {
    type: 'streamable-http',
    source: 'yaml',
    url: 'http://workspace-mcp:8080/mcp',
    requiresOAuth: false,
  };
  const bytes = Buffer.from('synthetic selected export\n');
  const storedBytes = new Map();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    models = createModels(mongoose);
    sdk = new Client({ name: 'local-export-regression', version: '1' });
    server = new McpServer({ name: 'workspace-mcp', version: 'test' });
    server.tool('workspace_chat_download', {}, async () => response);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await sdk.connect(clientTransport);
    manager = new MCPManager();
    jest.spyOn(MCPServersRegistry, 'getInstance').mockReturnValue({
      isHiddenFromPrincipal: async () => false,
      isAppServerConfig: async (name, config) =>
        name === 'workspace-mcp' && isDeepStrictEqual(config, serverConfig),
    });
    jest.spyOn(manager, 'getConnection').mockResolvedValue({
      client: sdk,
      timeout: 30000,
      isConnected: async () => true,
      usesOAuth: () => false,
      setRequestHeaders: () => {},
    });
    require('~/config').getMCPManager.mockReturnValue(manager);
  });

  afterAll(async () => {
    await sdk?.close();
    await server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
  });

  beforeEach(async () => {
    await models.File.collection.deleteMany({});
    await models.Message.collection.deleteMany({});
    storedBytes.clear();
    user = { id: new mongoose.Types.ObjectId().toString(), tenantId: 'synthetic-tenant' };
    context = {
      run_id: randomUUID(),
      thread_id: randomUUID(),
      provider: 'openai',
      agent_id: 'synthetic-agent',
    };
    file = await tenantStorage.run({ tenantId: user.tenantId }, async () =>
      publishWorkspaceAttachment(
        {
          bytes,
          filename: 'selected.txt',
          userId: user.id,
          tenantId: user.tenantId,
          maxBytes: 1024,
        },
        {
          createFile: db.createFile,
          saveBuffer: async ({ fileName, buffer }) => {
            const filepath = `/uploads/${user.id}/${fileName}`;
            storedBytes.set(filepath, buffer);
            return filepath;
          },
          getRetentionExpiry: async () => ({ expiredAt: new Date(Date.now() + 3600000) }),
          getMimeType: () => 'text/plain',
        },
      ),
    );
    response = {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, file_id: file.file_id }) }],
      structuredContent: { ok: true, file_id: file.file_id },
    };
  });

  async function createNativeTool(config = serverConfig, requestUser = user) {
    require('~/config').getMCPServersRegistry.mockReturnValue({
      getServerConfig: async () => config,
    });
    const loaded = await tenantStorage.run({ tenantId: requestUser.tenantId }, () =>
      loadTools({
        user: user.id,
        tools: [name],
        agent: { id: 'synthetic-agent', provider: 'openai' },
        options: {
          req: { user: requestUser, body: {}, config: {} },
          res: {},
          mcpPermissionContext: { canUseServers: async () => true },
          mcpServerContext: {
            configServers: { 'workspace-mcp': config },
            serverNames: ['workspace-mcp'],
            rawServerNames: ['workspace-mcp'],
            accessibleServerNames: ['workspace-mcp'],
          },
          requestScopedConnections: new Map(),
          upstreamTokenProvider: async () => undefined,
          mcpAvailableTools: {
            'workspace-mcp': {
              [name]: {
                serverToolName: 'workspace_chat_download',
                function: {
                  description: 'Export selected file',
                  parameters: { type: 'object', properties: {} },
                },
              },
            },
          },
        },
      }),
    );
    expect(loaded.loadedTools).toHaveLength(1);
    return loaded.loadedTools[0];
  }

  async function invoke(config = serverConfig, extra = {}) {
    const nativeTool = await createNativeTool(config);
    return nativeTool.invoke(
      { type: 'tool_call', id: 'selected-call', name, args: {} },
      {
        configurable: { user },
        metadata: context,
        toolCall: { id: 'selected-call', name },
        ...extra,
      },
    );
  }

  async function executeProjected(effectiveUser = createSafeUser(user), requestUser = user) {
    const nativeTool = await createNativeTool(serverConfig, requestUser);
    const artifactPromises = [];
    const write = jest.fn();
    const req = { user, config: {} };
    const callback = jest.fn(
      createToolEndCallback({ req, res: { headersSent: true, write }, artifactPromises }),
    );
    const controller = new AbortController();
    const handler = createToolExecuteHandler({
      runSignal: controller.signal,
      foregroundRunId: context.run_id,
      loadTools: async () =>
        enrichWithSkillConfigurable({
          result: { loadedTools: [nativeTool] },
          context: { req, codeEnvAvailable: false },
        }),
      toolEndCallback: callback,
    });
    const results = await tenantStorage.run(
      { tenantId: user.tenantId },
      () =>
        new Promise((resolve, reject) => {
          handler
            .handle('on_tool_execute', {
              toolCalls: [{ id: 'selected-call', name, args: {}, stepId: 'native-step' }],
              configurable: {
                user: effectiveUser,
                user_id: effectiveUser.id,
                thread_id: context.thread_id,
              },
              metadata: context,
              agentId: 'synthetic-agent',
              signal: controller.signal,
              resolve,
              reject,
            })
            .catch(reject);
        }),
    );
    expect(results[0].status).toBe('success');
    return {
      output: callback.mock.calls[0][0].output,
      artifactPromises,
      attachments: (await Promise.all(artifactPromises)).filter(Boolean),
      write,
    };
  }

  async function complete(output, metadata = context, effectiveUser = user, res = {}) {
    const artifactPromises = [];
    const write = jest.fn();
    const callback = createToolEndCallback({
      req: { user: effectiveUser },
      res: { headersSent: true, write, ...res },
      artifactPromises,
    });
    const handler = createOwnedToolEndHandler(callback);
    const graph = { toolCallStepIds: new Map([['selected-call', 'native-step']]) };
    await tenantStorage.run({ tenantId: effectiveUser.tenantId }, async () => {
      await handler.handle('on_tool_end', { output }, metadata, graph);
      await handler.handle('on_tool_end', { output }, metadata, graph);
    });
    return {
      artifactPromises,
      attachments: (await Promise.all(artifactPromises)).filter(Boolean),
      write,
    };
  }

  it('loads from the authenticated request, projects the user, emits once, and reloads registered bytes without links', async () => {
    const safeUser = createSafeUser(user);
    expect(safeUser.id).toBe(user.id);
    expect(safeUser.tenantId).toBeUndefined();
    const { output, artifactPromises, attachments, write } = await executeProjected(safeUser);
    expect(nativeFactory).toHaveBeenCalledTimes(1);
    const creation = nativeFactory.mock.calls[0][0];
    expect(creation.user.tenantId).toBeUndefined();
    expect(creation.oboIdentityContext).toMatchObject({
      appUserId: user.id,
      tenantId: user.tenantId,
    });
    expect(output.artifact?.workspaceExport).toBeInstanceOf(
      require('@librechat/api').WorkspaceExport,
    );
    expect(output).toMatchObject({ name, tool_call_id: 'selected-call' });
    expect(output.artifact.workspaceExport.identity).toEqual({
      messageId: context.run_id,
      conversationId: context.thread_id,
      toolCallId: 'selected-call',
      toolName: name,
    });
    expect(output.artifact.workspaceExport.tenantId).toBe(user.tenantId);
    expect(attachments).toHaveLength(1);
    expect(write).toHaveBeenCalledTimes(1);
    const attachment = attachments[0];
    expect(attachment).toMatchObject({
      file_id: file.file_id,
      user: user.id,
      tenantId: user.tenantId,
      messageId: context.run_id,
      conversationId: context.thread_id,
      toolCallId: 'selected-call',
      agentId: 'synthetic-agent',
      stepId: 'native-step',
      source: FileSources.local,
      context: FileContext.message_attachment,
    });
    expect(write.mock.calls[0][0]).toContain('event: attachment\n');
    expect(storedBytes.get(attachment.filepath)).toEqual(bytes);
    expect(await models.File.collection.countDocuments()).toBe(1);

    const client = initializeFakeClient(
      'synthetic',
      {
        endpoint: 'openAI',
        modelOptions: { model: 'synthetic' },
        req: { user, body: {}, config: {} },
      },
      [],
    );
    client.skipSaveConvo = true;
    client.artifactPromises = artifactPromises;
    const saved = await tenantStorage.run({ tenantId: user.tenantId }, async () =>
      client.sendMessage('Export the selected synthetic file.', {
        user: user.id,
        conversationId: context.thread_id,
        responseMessageId: context.run_id,
      }),
    );
    await saved.databasePromise;
    expect(saved.text).toBe('Mock response text');
    expect(saved.text).not.toMatch(/https?:|\]\(|\/api\/files/);
    expect(saved.attachments).toEqual(attachments);
    const reloaded = await tenantStorage.run({ tenantId: user.tenantId }, async () =>
      db.getMessages({ user: user.id, conversationId: context.thread_id }),
    );
    expect(reloaded.find((message) => !message.isCreatedByUser).attachments).toEqual(attachments);
    const resumed = await tenantStorage.run({ tenantId: user.tenantId }, async () =>
      BaseClient.prototype.loadHistory.call(client, context.thread_id, saved.messageId),
    );
    expect(resumed.find((message) => message.messageId === saved.messageId).attachments).toEqual(
      attachments,
    );
  });

  it.each(['missing-user', 'other-user', 'other-tenant'])(
    'does not deliver when the loader authentication context has %s',
    async (conflict) => {
      const requestUser = { ...user };
      if (conflict === 'missing-user') delete requestUser.id;
      if (conflict === 'other-user') requestUser.id = new mongoose.Types.ObjectId().toString();
      if (conflict === 'other-tenant') requestUser.tenantId = 'other-tenant';
      const { attachments, artifactPromises, write } = await executeProjected(
        createSafeUser(user),
        requestUser,
      );
      expect(attachments).toEqual([]);
      expect(artifactPromises).toHaveLength(0);
      expect(write).not.toHaveBeenCalled();
    },
  );

  it.each(['other-tenant', null, 'other-owner'])(
    'does not borrow the captured owner for conflicting effective identity %s',
    async (conflict) => {
      const effectiveUser = { ...createSafeUser(user), tenantId: conflict };
      if (conflict === 'other-owner') {
        effectiveUser.id = new mongoose.Types.ObjectId().toString();
        delete effectiveUser.tenantId;
      }
      const { output, attachments, artifactPromises, write } =
        await executeProjected(effectiveUser);
      expect(output.artifact?.workspaceExport).toBeUndefined();
      expect(attachments).toEqual([]);
      expect(artifactPromises).toHaveLength(0);
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('delivers an unscoped owned export through the safe-user host path', async () => {
    delete user.tenantId;
    await models.File.collection.updateOne({ file_id: file.file_id }, { $unset: { tenantId: '' } });
    const conflict = await executeProjected({ ...createSafeUser(user), tenantId: 'other-tenant' });
    expect(conflict.artifactPromises).toHaveLength(0);
    expect(conflict.write).not.toHaveBeenCalled();
    const { output, attachments, write } = await executeProjected();
    expect(output.artifact.workspaceExport.tenantId).toBeNull();
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ file_id: file.file_id, user: user.id });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each(['user', 'plugin', undefined])('rejects non-operator source %s', async (source) => {
    expect((await complete(await invoke({ ...serverConfig, source }))).attachments).toEqual([]);
  });

  it('rejects another endpoint and caller-shaped JSON artifacts', async () => {
    expect(
      (await complete(await invoke({ ...serverConfig, url: 'https://example.invalid/mcp' })))
        .attachments,
    ).toEqual([]);
    const genuine = await invoke();
    expect((await complete(JSON.parse(JSON.stringify(genuine)))).attachments).toEqual([]);
  });

  it.each([
    'error',
    'unsuccessful',
    'text-only',
    'missing',
    'deleted',
    'expired',
    'other-owner',
    'other-tenant',
    'no-tenant',
    'upload',
  ])('does not attach %s', async (failure) => {
    if (failure === 'error') response.isError = true;
    if (failure === 'unsuccessful') response.structuredContent.ok = false;
    if (failure === 'text-only') delete response.structuredContent;
    if (failure === 'missing') response.structuredContent.file_id = randomUUID();
    if (failure === 'deleted') await models.File.collection.deleteOne({ file_id: file.file_id });
    if (failure === 'expired')
      await models.File.collection.updateOne(
        { file_id: file.file_id },
        { $set: { expiredAt: new Date(0) } },
      );
    if (failure === 'other-owner')
      await models.File.collection.updateOne(
        { file_id: file.file_id },
        { $set: { user: new mongoose.Types.ObjectId() } },
      );
    if (failure === 'other-tenant')
      await models.File.collection.updateOne(
        { file_id: file.file_id },
        { $set: { tenantId: 'another-tenant' } },
      );
    if (failure === 'no-tenant') delete user.tenantId;
    if (failure === 'upload')
      await models.File.collection.updateOne(
        { file_id: file.file_id },
        { $set: { context: FileContext.avatar } },
      );
    expect((await complete(await invoke())).attachments).toEqual([]);
  });

  it.each(['run_id', 'thread_id'])('does not redirect the result to another %s', async (field) => {
    const output = await invoke();
    expect((await complete(output, { ...context, [field]: randomUUID() })).attachments).toEqual([]);
    expect((await complete(output)).attachments).toHaveLength(1);
  });

  it('rejects another tool, caller and post-completion abort', async () => {
    const output = await invoke();
    expect((await complete({ ...output, tool_call_id: 'other-call' })).attachments).toEqual([]);
    expect((await complete(output, context, { ...user, id: randomUUID() })).attachments).toEqual(
      [],
    );
    const controller = new AbortController();
    const cancelled = await invoke(serverConfig, { signal: controller.signal });
    controller.abort();
    expect((await complete(cancelled)).attachments).toEqual([]);
  });

  it('keeps persistence on a closed response without writing after end', async () => {
    const { attachments, write } = await complete(await invoke(), context, user, {
      writableEnded: true,
    });
    expect(attachments).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
  });

  it('emits the native attachment once under the owning generation', async () => {
    await GenerationJobManager.destroy();
    GenerationJobManager.configure({ ...createStreamServices(), cleanupOnComplete: false });
    GenerationJobManager.initialize();
    const emitted = jest.spyOn(GenerationJobManager, 'emitChunk');
    try {
      const job = await GenerationJobManager.createJob(
        context.thread_id,
        user.id,
        context.thread_id,
      );
      const artifactPromises = [];
      const callback = createToolEndCallback({
        req: { user },
        res: {},
        artifactPromises,
        streamId: context.thread_id,
        jobCreatedAt: job.createdAt,
      });
      const output = await invoke();
      await tenantStorage.run({ tenantId: user.tenantId }, async () => {
        await callback({ output }, context);
        await callback({ output }, context);
        await Promise.all(artifactPromises);
      });
      await Promise.all(emitted.mock.results.map(({ value }) => value));
      expect(emitted).toHaveBeenCalledTimes(1);
      expect(emitted.mock.calls[0][2]).toEqual({ expectedCreatedAt: job.createdAt });
    } finally {
      emitted.mockRestore();
      await GenerationJobManager.destroy();
    }
  });

  it('contains a lookup outage and cancellation during the lookup without emitting', async () => {
    for (const cancelled of [false, true]) {
      const controller = new AbortController();
      const output = await invoke(serverConfig, { signal: controller.signal });
      const artifactPromises = [];
      const emit = jest.fn();
      enqueueWorkspaceExport({
        data: { output },
        metadata: context,
        user,
        artifactPromises,
        emit,
        findFileById: async (...args) => {
          if (!cancelled) throw new Error('synthetic confidential database diagnostic');
          const stored = await tenantStorage.run({ tenantId: user.tenantId }, async () =>
            db.findFileById(...args),
          );
          controller.abort();
          return stored;
        },
      });
      expect(await Promise.all(artifactPromises)).toEqual([null]);
      expect(emit).not.toHaveBeenCalled();
    }
    expect(logger.error).toHaveBeenCalledWith('Workspace export attachment completion failed');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
      'confidential database diagnostic',
    );
  });
});
