import express from 'express';
import request from 'supertest';
import { setTimeout as delay } from 'node:timers/promises';
import { ToolNode } from '@librechat/agents';
import { AIMessage } from '@langchain/core/messages';
import {
  Command,
  END,
  START,
  MemorySaver,
  StateGraph,
  MessagesAnnotation,
} from '@langchain/langgraph';
import {
  WEBSITE_PREPARE,
  WEBSITE_PUBLISH,
  WEBSITE_PREVIEW,
  WEBSITE_SHARE,
} from 'librechat-data-provider';
import type { ToolApprovalDecisionMap } from '@librechat/agents';
import type { Agents } from 'librechat-data-provider';
import type { WebsiteInterrupt } from './website';
import { buildPendingAction, toClientPendingAction } from './agents/hitl/policy';
import { createGardenWebsite, gardenWebsiteView } from './website';
import { resolveToolApprovalResume } from './agents/hitl/resume';

const env = {
  DOMAIN_CLIENT: 'https://garden.example.org',
  GARDEN_WEBSITE_URL: 'https://internal.example.org/',
  GARDEN_WEBSITE_TOKEN: 'service-test',
  WEBSITE_SITE_DOMAIN: 'example.org',
};
const staging = { ...env, DOMAIN_CLIENT: 'https://staging.garden.example.org' };
const conversationId = 'c0fa0f25-b179-47d6-8ca1-031cb5da8ab1';
const subject = 'casdoor-lily';
const version = 'v2';
const callId = 'website-call';
const ticket = 'server-only-ticket';
const attempt = 'a'.repeat(32);
const summary = 'Replace the selected logo';
const previewUrl = 'https://0123456789abcdef0123456789abcdef.preview.example.org/#item-123';
const productionUrl = 'https://example.org/#item-123';
const ready = { status: 'ready', message: 'check', version, summary, previewUrl, productionUrl };
const response = (result: object) => Response.json(result);
const config = { configurable: { thread_id: 'website-thread', run_id: 'website-run' } };

function graph(saver: MemorySaver, runtime: NonNullable<ReturnType<typeof createGardenWebsite>>) {
  return new StateGraph(MessagesAnnotation)
    .addNode(
      'tools',
      new ToolNode<typeof MessagesAnnotation.State>({
        tools: runtime.tools,
        executingAgentId: 'native',
        toolCallStepIds: new Map([
          [callId, 'step'],
          ['sibling', 'step-2'],
        ]),
        interruptingToolNames: new Set([WEBSITE_PREPARE, WEBSITE_PREVIEW]),
      }),
    )
    .addEdge(START, 'tools')
    .addEdge('tools', END)
    .compile({ checkpointer: saver });
}

const prepare = { id: callId, name: WEBSITE_PREPARE, args: { version } };
const preview = { id: callId, name: WEBSITE_PREVIEW, args: { draft: version } };
const checkout = { id: 'sibling', name: 'garden_website_checkout', args: {} };
const approve = { tool_call_id: callId, decision: 'approve', scope: 'once' } as const;
const upstream = jest.fn();
jest.mock('node:timers/promises', () => ({
  ...jest.requireActual('node:timers/promises'),
  setTimeout: jest.fn(async () => undefined),
}));

beforeEach(() => {
  upstream.mockReset().mockRejectedValue(new Error('unexpected request'));
  jest.spyOn(global, 'fetch').mockImplementation(upstream);
});

function requests() {
  return upstream.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]);
}

const api = 'https://internal.example.org/v1/';
function toolOutput(messages: typeof MessagesAnnotation.State.messages, id = callId) {
  const reply = messages.find((m) => 'tool_call_id' in m && m.tool_call_id === id);
  return JSON.parse(String(reply?.content));
}

async function start(calls: AIMessage['tool_calls'], card: object) {
  upstream.mockResolvedValueOnce(response({ ...ready, status: 'pending', ticket, ...card }));
  const saver = new MemorySaver();
  const runtime = createGardenWebsite(env, subject, conversationId)!;
  const run = graph(saver, runtime);
  const message = new AIMessage({ content: '', tool_calls: calls });
  const result = await run.invoke({ messages: [message] }, config);
  return { saver, runtime, run, result };
}

async function pause(
  tool: typeof prepare | typeof preview = prepare,
  calls: AIMessage['tool_calls'] = [tool],
) {
  const expiresAt = Date.now() + 600_000;
  const share = tool.name === WEBSITE_PREVIEW;
  const { saver, runtime, run } = await start(calls, {
    draft: version,
    expiresAt: share ? String(expiresAt) : expiresAt,
  });
  const { tasks } = await run.getState(config);
  expect(requests()).toEqual([[api + (share ? 'preview' : 'prepare'), tool.args]]);
  expect(tasks[0].interrupts).toHaveLength(1);
  const raw = tasks[0].interrupts[0].value as WebsiteInterrupt;
  expect(raw).toMatchObject({ type: 'garden_website', version, summary, callId });
  expect(JSON.stringify(raw)).not.toContain(ticket);
  const ctx = { streamId: conversationId, conversationId, websiteReview: runtime.pending };
  const pending = buildPendingAction(raw, ctx);
  const payload = pending.payload as Agents.ToolApprovalInterruptPayload;
  function resume(decisions: ToolApprovalDecisionMap, saved = pending.gardenWebsite) {
    const rebuilt = graph(saver, createGardenWebsite(env, subject, conversationId, saved)!);
    return rebuilt.invoke(new Command({ resume: decisions }), config);
  }
  return { resume, pending, payload, raw, ctx, expiresAt, saver };
}

describe('ordinary chat website tools', () => {
  it('requires both settings, stable identity and a real conversation', () => {
    for (const settings of [
      {},
      { ...env, GARDEN_WEBSITE_TOKEN: '' },
      { ...env, GARDEN_WEBSITE_URL: 'file:///tmp' },
      { ...env, DOMAIN_CLIENT: undefined },
      { ...env, DOMAIN_CLIENT: 'http://staging.garden.example.org' },
    ]) {
      expect(createGardenWebsite(settings, subject, conversationId)).toBeUndefined();
    }
    expect(createGardenWebsite(env, undefined, conversationId)).toBeUndefined();
    expect(createGardenWebsite(env, subject, 'new')).toBeUndefined();
  });

  it('binds headers to the session and strips private fields', async () => {
    upstream.mockImplementation(async () =>
      response({ ...ready, ticket, attempt, secret: 'private' }),
    );
    const { tools } = createGardenWebsite(env, subject, conversationId)!;
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const begin = byName.get('garden_website_begin')!;
    const status = byName.get('garden_website_status')!;
    const intent = [{ group: 'brands', service: 3, id: 'logo', position: 4 }];
    const input = { intent };
    const visible = { status: 'ready', message: 'check', version, summary, productionUrl };
    for (const result of [
      await byName.get(checkout.name)!.invoke({}),
      await begin.invoke(input),
      await status.invoke({}),
    ]) {
      expect(JSON.parse(result)).toEqual(visible);
    }
    await expect(
      byName.get(WEBSITE_PREPARE)!.invoke({ version, ticket, confirm: true }),
    ).rejects.toThrow();
    await expect(begin.invoke({ ...input, subject: 'adam' })).rejects.toThrow();
    await expect(begin.invoke({ ...input, public: true })).rejects.toThrow();
    await expect(
      byName.get(WEBSITE_PREVIEW)!.invoke({ draft: version, public: true, ticket }),
    ).rejects.toThrow();
    expect(requests()).toEqual([
      [api + 'checkout', {}],
      [api + 'begin', input],
      [api + 'status', {}],
    ]);
    for (const [, init] of upstream.mock.calls) {
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer service-test',
          'X-Garden-Website-Subject': subject,
          'X-Garden-Conversation': conversationId,
        },
      });
    }
    upstream.mockResolvedValueOnce(new Response('private failure', { status: 409 }));
    const blocked = JSON.parse(await status.invoke({}));
    expect(blocked).toEqual({ status: 'blocked', message: expect.stringMatching(/\S/) });
    expect(blocked.message).not.toContain('private failure');
    upstream.mockRejectedValueOnce(new Error('secret upstream message'));
    const unavailable = await status.invoke({});
    expect(JSON.parse(unavailable).status).toBe('unavailable');
    expect(unavailable).not.toContain('secret upstream message');
  });

  it.each([
    [false, 'approve', 'confirm'],
    [false, 'reject', 'cancel'],
    [true, 'approve', 'share'],
    [true, 'reject', 'cancel'],
  ] as const)(
    'preview=%s resumes %s as %s and executes a checkout sibling exactly once',
    async (share, decision, action) => {
      const tool = share ? preview : prepare;
      const { resume, pending, payload } = await pause(tool, [checkout, tool]);
      const visible = toClientPendingAction(pending)!;
      expect(JSON.stringify(visible)).not.toContain(ticket);
      expect(JSON.stringify(visible)).not.toContain(subject);
      expect(visible.payload).toMatchObject({ action_requests: payload.action_requests });
      expect(payload.action_requests).toEqual([
        {
          name: share ? WEBSITE_SHARE : WEBSITE_PUBLISH,
          tool_call_id: callId,
          arguments: { version, summary },
        },
      ]);
      const mapped = resolveToolApprovalResume(payload, [{ ...approve, decision }], pending);
      if (!('resumeValue' in mapped)) throw new Error('Rejected valid approval');
      expect(JSON.stringify(mapped)).not.toContain(ticket);
      upstream.mockImplementation(async (url) =>
        response({
          status: url === api + 'checkout' ? 'checkout' : action,
          message: 'ok',
          ticket,
          ...(url === api + 'share' && { draft: version }),
        }),
      );
      const { messages } = await resume(mapped.resumeValue);
      const calls = requests().slice(1);
      expect(calls).toHaveLength(2);
      expect(calls).toContainEqual([api + action, { ticket }]);
      expect(calls).toContainEqual([api + 'checkout', {}]);
      expect(toolOutput(messages)).toMatchObject({ status: action, message: 'ok' });
      expect(toolOutput(messages, checkout.id)).toEqual({ status: 'checkout', message: 'ok' });
    },
  );

  it.each([true, false])(
    'uses the earliest deadline for this website card only (preview=%s)',
    async (share) => {
      const { pending, raw, ctx, expiresAt } = await pause(share ? preview : prepare);
      expect(raw).not.toHaveProperty('expiresAt');
      expect(pending.gardenWebsite).not.toHaveProperty('expiresAt');
      expect(toClientPendingAction(pending)?.expiresAt).toBe(expiresAt);
      expect(buildPendingAction(raw, { ...ctx, ttlMs: 900_000 }).expiresAt).toBe(expiresAt);
      const shorter = buildPendingAction(raw, { ...ctx, ttlMs: 1000 });
      expect(shorter.expiresAt).toBe(shorter.createdAt + 1000);
      const earlier = new Date(expiresAt - 1000);
      expect(buildPendingAction(raw, { ...ctx, expiresAt: earlier }).expiresAt).toBe(
        earlier.getTime(),
      );
      const other = buildPendingAction(
        { type: 'ask_user_question', question: { question: 'Where?' } },
        ctx,
      );
      expect(other.expiresAt).toBeUndefined();
      expect(other.gardenWebsite).toBeUndefined();
    },
  );

  it.each([
    [prepare, { expiresAt: undefined }],
    [prepare, { expiresAt: 1 }],
    [prepare, { version: 'v1' }],
    [prepare, { ticket: '' }],
    [prepare, { summary: ' ' }],
    [preview, { version: 'v1' }],
    [preview, { draft: 'v1' }],
  ] as const)('rejects invalid %j card %j before asking for approval', async (tool, change) => {
    const { runtime, result } = await start([tool], {
      expiresAt: Date.now() + 600_000,
      draft: version,
      ...change,
    });
    expect(toolOutput(result.messages).status).toBe('blocked');
    expect(runtime.pending).toBeUndefined();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('does not retry a publication when the outcome is unknown', async () => {
    const { resume } = await pause();
    upstream.mockRejectedValueOnce(new Error('private transport failure'));
    const { messages } = await resume({ [callId]: { type: 'approve' } });
    expect(requests()).toEqual([
      [api + 'prepare', prepare.args],
      [api + 'confirm', { ticket }],
    ]);
    expect(toolOutput(messages).status).toBe('unavailable');
    expect(JSON.stringify(messages)).not.toContain('private transport failure');
  });

  it('cannot share and publish with the same decision when both tools run together', async () => {
    const { resume, pending } = await pause(preview, [preview, { ...prepare, id: 'sibling' }]);
    expect(pending.gardenWebsite).toMatchObject({ callId, action: 'share' });
    upstream
      .mockResolvedValueOnce(response({ status: 'checking', draft: version, message: 'ok' }))
      .mockResolvedValueOnce(response({ status: 'building', draft: version, message: 'ok' }))
      .mockResolvedValueOnce(response({ ...ready, draft: version }));
    const { messages } = await resume({ [callId]: { type: 'approve' } });
    expect(toolOutput(messages).status).toBe('ready');
    expect(toolOutput(messages)).not.toHaveProperty('previewUrl');
    expect(toolOutput(messages, 'sibling').status).toBe('blocked');
    expect(requests()).toEqual([
      [api + 'preview', { draft: version }],
      [api + 'share', { ticket }],
      [api + 'status', {}],
      [api + 'status', {}],
    ]);
  });

  it.each([preview, prepare])('staging cannot resume an old $name card', async (card) => {
    const { pending, saver } = await pause(card);
    const runtime = createGardenWebsite(staging, subject, conversationId, pending.gardenWebsite)!;
    expect(runtime.tools.map((tool) => tool.name).sort()).toEqual([
      'garden_website_begin',
      'garden_website_checkout',
      'garden_website_sample',
      'garden_website_status',
    ]);
    await graph(saver, runtime).invoke(
      new Command({ resume: { [callId]: { type: 'approve' } } }),
      config,
    );
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    [staging, 'try-'],
    [env, 'draft-'],
  ] as const)(
    'automatically builds a bound internal sample on $DOMAIN_CLIENT without a card',
    async (settings, prefix) => {
      const draft = 'a'.repeat(32);
      const sampleUrl = 'https://' + prefix + draft + '.garden.example.org/#banner-cover';
      const sample = { status: 'sample', message: 'internal only', draft, sampleUrl };
      upstream
        .mockResolvedValueOnce(response({ status: 'checking', draft, message: 'checking' }))
        .mockResolvedValueOnce(response({ status: 'building', draft, message: 'building' }))
        .mockResolvedValueOnce(response({ ...sample, previewUrl, productionUrl, ticket, attempt }));
      const runtime = createGardenWebsite(settings, subject, conversationId)!;
      const tool = { id: callId, name: 'garden_website_sample', args: { draft } };
      const message = new AIMessage({ content: '', tool_calls: [tool] });
      const { messages } = await graph(new MemorySaver(), runtime).invoke(
        { messages: [message] },
        config,
      );
      expect(toolOutput(messages)).toEqual(sample);
      expect(runtime.pending).toBeUndefined();
      expect(requests()).toEqual([
        [api + 'sample', { draft }],
        [api + 'status', {}],
        [api + 'status', {}],
      ]);
    },
  );

  it('binds the internal build to the requested draft, even before the first status poll', async () => {
    const draft = 'f'.repeat(32);
    const { tools } = createGardenWebsite(staging, subject, conversationId)!;
    const sample = tools.find((tool) => tool.name === 'garden_website_sample')!;
    await expect(sample.invoke({ draft, ticket })).rejects.toThrow();
    upstream.mockResolvedValueOnce(
      response({ status: 'checking', draft: 'e'.repeat(32), message: 'wrong draft' }),
    );
    expect(JSON.parse(await sample.invoke({ draft })).status).toBe('blocked');
    expect(requests()).toEqual([[api + 'sample', { draft }]]);
  });

  it('only returns a verified sample for the same draft and environment', async () => {
    const draft = 'f'.repeat(32);
    const sampleUrl = 'https://try-' + draft + '.garden.example.org/#item-123';
    const sample = { status: 'sample', draft, sampleUrl, message: 'test only' };
    const query = async (domain: string, last: object) => {
      upstream
        .mockResolvedValueOnce(response({ status: 'uploading', draft, message: 'ok' }))
        .mockResolvedValueOnce(response({ ...sample, ticket, previewUrl, ...last }));
      const { tools } = createGardenWebsite(
        { ...env, DOMAIN_CLIENT: domain },
        subject,
        conversationId,
      )!;
      return JSON.parse(
        await tools.find((tool) => tool.name === 'garden_website_status')!.invoke({}),
      );
    };
    expect(await query(staging.DOMAIN_CLIENT, {})).toEqual(sample);
    expect(await query(staging.DOMAIN_CLIENT, { draft: version })).toMatchObject({
      status: 'blocked',
    });
    expect(await query(env.DOMAIN_CLIENT, {})).not.toHaveProperty('sampleUrl');
    for (const url of [
      sampleUrl.replace('try-', 'draft-'),
      sampleUrl.replace('garden.', 'foreign.'),
      sampleUrl.replace(draft, 'a'.repeat(32)),
      previewUrl,
    ]) {
      expect(await query(staging.DOMAIN_CLIENT, { sampleUrl: url })).not.toHaveProperty(
        'sampleUrl',
      );
    }
  });

  it('stops waiting on a failed build without repeating the submission', async () => {
    const { resume } = await pause(preview);
    const failure = { status: 'failed', message: 'missing image', draft: version };
    upstream
      .mockResolvedValueOnce(response({ status: 'checking', draft: version, message: 'ok' }))
      .mockResolvedValueOnce(response(failure));
    const { messages } = await resume({ [callId]: { type: 'approve' } });
    expect(toolOutput(messages)).toEqual(failure);
    expect(requests().map(([url]) => url)).toEqual([
      api + 'preview',
      api + 'share',
      api + 'status',
    ]);
  });

  it('returns a resumable status on timeout without re-submitting the draft', async () => {
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout;
    const mock = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => (ms === 120_000 ? deadline.signal : timeout(ms)));
    try {
      const { resume } = await pause(preview);
      upstream.mockResolvedValueOnce(
        response({ status: 'building', draft: version, message: 'ok' }),
      );
      jest.mocked(delay).mockImplementationOnce(async () => {
        deadline.abort();
        throw new Error('timeout');
      });
      const { messages } = await resume({ [callId]: { type: 'approve' } });
      expect(toolOutput(messages)).toMatchObject({ status: 'waiting', draft: version });
      expect(requests()).toEqual([
        [api + 'preview', preview.args],
        [api + 'share', { ticket }],
      ]);
    } finally {
      mock.mockRestore();
    }
  });

  it('stops polling when the caller cancels', async () => {
    const abort = new AbortController();
    jest.mocked(delay).mockImplementationOnce(async () => {
      abort.abort();
      throw new Error('cancelled');
    });
    upstream.mockResolvedValueOnce(response({ status: 'building', draft: version, message: 'ok' }));
    const { tools } = createGardenWebsite(env, subject, conversationId)!;
    await tools
      .find((tool) => tool.name === 'garden_website_status')!
      .invoke({}, { signal: abort.signal })
      .catch(() => undefined);
    expect(abort.signal.aborted).toBe(true);
    expect(requests()).toEqual([[api + 'status', {}]]);
  });

  it('rejects forged, edited, remembered, cross-call and client-only approvals', async () => {
    const { payload, pending } = await pause();
    for (const edits of [
      { scope: 'session' },
      { scope: 'always' },
      { decision: 'edit', editedArguments: { version } },
      { decision: 'respond', responseText: 'yes' },
      { tool_call_id: 'another' },
      { editedArguments: { ticket } },
    ] as const) {
      expect(
        resolveToolApprovalResume(payload, [{ ...approve, ...edits }], pending),
      ).toHaveProperty('error');
    }
    for (const bad of [
      toClientPendingAction(pending),
      { ...pending, actionId: '' },
      { ...pending, conversationId: 'another' },
    ]) {
      expect(resolveToolApprovalResume(payload, [approve], bad)).toHaveProperty('status', 403);
    }
    expect(() => buildPendingAction(payload, { streamId: conversationId })).toThrow();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('binds the interrupted summary and version to the private card before displaying it', async () => {
    const { raw, ctx } = await pause();
    for (const change of [
      { summary: 'A different change' },
      { version: 'v1' },
      { callId: 'other' },
      { action: 'share' as const },
    ]) {
      expect(() => buildPendingAction({ ...raw, ...change }, ctx)).toThrow();
    }
    expect(() => buildPendingAction(raw, { ...ctx, conversationId: 'other' })).toThrow();
  });

  it('rejects altered or mixed review requests even with a valid ticket', async () => {
    const { payload, pending } = await pause();
    const [request] = payload.action_requests;
    for (const change of [
      { arguments: { version: 'v1', summary } },
      { name: WEBSITE_SHARE },
      { name: 'other' },
    ]) {
      const card = { ...payload, action_requests: [{ ...request, ...change }] };
      expect(resolveToolApprovalResume(card, [approve], pending)).toHaveProperty('status', 403);
    }
    const other = { ...request, name: 'other', tool_call_id: 'sibling' };
    const mixed = {
      ...payload,
      action_requests: [other, request],
      review_configs: [
        { ...payload.review_configs[0], action_name: 'other', tool_call_id: 'sibling' },
        ...payload.review_configs,
      ],
    };
    const choices = [{ ...approve, tool_call_id: 'sibling' }, approve];
    expect(resolveToolApprovalResume(mixed, choices, pending)).toHaveProperty('status', 403);
    expect(resolveToolApprovalResume(mixed, choices)).toHaveProperty('status', 403);
  });

  it.each([
    { subject: 'someone-else' },
    { callId: 'sibling' },
    { ticket: '' },
    { version: 'v1' },
    { conversationId: 'foreign' },
    { action: 'share' as const },
  ])('refuses resume after binding changed %j', async (change) => {
    const { resume, pending } = await pause();
    const saved = { ...pending.gardenWebsite!, ...change };
    const { messages } = await resume({ [callId]: { type: 'approve' } }, saved);
    expect(toolOutput(messages).status).toBe('blocked');
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});

describe('view a verified preview from its original conversation', () => {
  const url = '/api/garden/website/view';
  const input = { conversationId, version };
  const receipt = { ...input, opened: attempt };
  const opening = { status: 'opening', previewUrl, attempt };
  const app = express();
  const ownsHelpWork = jest.fn(async () => true);
  beforeEach(() => {
    ownsHelpWork.mockClear();
  });
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { id: 'user-id', openidId: subject } });
    next();
  });
  app.post(url, gardenWebsiteView({ ownsHelpWork }, env));
  function post(body: object) {
    return request(app).post(url).set('Sec-Fetch-Site', 'same-origin').send(body);
  }

  it('does not open public previews or record their receipts from staging', async () => {
    const test = express();
    test.use(express.json(), (req, _res, next) => {
      Object.assign(req, { user: { id: 'user-id', openidId: subject } });
      next();
    });
    test.post(url, gardenWebsiteView({ ownsHelpWork }, staging));
    for (const body of [input, receipt]) {
      await request(test).post(url).set('Sec-Fetch-Site', 'same-origin').send(body).expect(404);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects GET, foreign origin, injected destination and wrong owner on both steps', async () => {
    await request(app).get(url).expect(404);
    for (const body of [input, receipt]) {
      await request(app).post(url).send(body).expect(403);
      await request(app).post(url).set('Sec-Fetch-Site', 'cross-site').send(body).expect(403);
      ownsHelpWork.mockResolvedValueOnce(false);
      await post(body).expect(404);
    }
    await post({ ...input, previewUrl }).expect(400);
    for (const opened of ['true', true, 'g'.repeat(32)]) {
      await post({ ...input, opened }).expect(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('opens only the exact current version and destination, never the ticket', async () => {
    const invalid = [
      { attempt: undefined },
      { attempt: attempt.slice(1) },
      { version: 'v1' },
      { status: 'pending' },
      { previewUrl: productionUrl },
      { previewUrl: previewUrl.replace('https:', 'http:') },
      { previewUrl: previewUrl.replace('/#', '/other#') },
      { previewUrl: previewUrl.replace('/#', '/?attempt=' + attempt + '#') },
      { previewUrl: 'javascript:alert(1)' },
      { previewUrl: previewUrl.replace('example.org', 'other.example.org') },
    ];
    for (const change of invalid) {
      upstream.mockResolvedValueOnce(response({ ...ready, ...opening, ...change }));
      await post(input).expect(409);
    }
    upstream.mockResolvedValueOnce(response({ ...ready, ...opening, ticket }));
    await post(input)
      .expect('Cache-Control', /no-store/)
      .expect(200, opening);
    expect(ownsHelpWork).toHaveBeenCalledWith('user-id', conversationId);
    expect(requests()).toEqual([...invalid, opening].map(() => [api + 'view', { version }]));

    for (const change of [opening, { status: 'viewed', version: 'v1' }]) {
      upstream.mockResolvedValueOnce(response({ ...ready, ...change }));
      await post(receipt).expect(409);
    }
    upstream.mockResolvedValueOnce(response({ ...ready, status: 'viewed', ticket, attempt }));
    await post(receipt).expect(200, { status: 'viewed' });
    expect(requests().pop()).toEqual([api + 'opened', { version, attempt }]);
  });

  it('keeps stale and current clicks distinct even on the same version', async () => {
    const latest = 'b'.repeat(32);
    for (const id of [attempt, latest]) {
      const click = { ...opening, attempt: id };
      upstream.mockResolvedValueOnce(response({ ...ready, ...click }));
      await post(input).expect(200, click);
    }
    upstream.mockResolvedValueOnce(new Response('stale', { status: 409 }));
    await post(receipt).expect(409);
    upstream.mockResolvedValueOnce(response({ status: 'viewed', message: 'ok' }));
    await post({ ...input, opened: latest }).expect(200, { status: 'viewed' });
    expect(requests().slice(2)).toEqual([
      [api + 'opened', { version, attempt }],
      [api + 'opened', { version, attempt: latest }],
    ]);
  });
});
