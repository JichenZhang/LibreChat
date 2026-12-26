import express from 'express';
import request from 'supertest';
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
import type { Agents } from 'librechat-data-provider';
import { buildPendingAction, toClientPendingAction } from './agents/hitl/policy';
import { createGardenWebsite, gardenWebsiteView } from './website';
import { resolveToolApprovalResume } from './agents/hitl/resume';

const env = {
  GARDEN_WEBSITE_URL: 'https://internal.example.org/',
  GARDEN_WEBSITE_TOKEN: 'service-test',
  WEBSITE_SITE_DOMAIN: 'example.org',
};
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

async function pause(share = false, mixed = false) {
  const expiresAt = Date.now() + 600_000;
  const fetch = jest
    .spyOn(global, 'fetch')
    .mockRejectedValue(new Error('unexpected request'))
    .mockResolvedValueOnce(
      response({
        ...ready,
        status: 'pending',
        ticket,
        draft: version,
        expiresAt: share ? String(expiresAt) : expiresAt,
      }),
    );
  const saver = new MemorySaver();
  const runtime = createGardenWebsite(env, subject, conversationId)!;
  const run = graph(saver, runtime);
  await run.invoke(
    {
      messages: [
        new AIMessage({
          content: '',
          tool_calls: [
            ...(mixed ? [{ id: 'sibling', name: 'garden_website_checkout', args: {} }] : []),
            {
              id: callId,
              name: share ? WEBSITE_PREVIEW : WEBSITE_PREPARE,
              args: share ? { draft: version } : { version },
            },
          ],
        }),
      ],
    },
    config,
  );
  const state = await run.getState(config);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    'https://internal.example.org/v1/' + (share ? 'preview' : 'prepare'),
    expect.objectContaining({ body: JSON.stringify(share ? { draft: version } : { version }) }),
  );
  const raw = state.tasks[0]?.interrupts[0]?.value as Parameters<typeof buildPendingAction>[0];
  expect(raw).toMatchObject({ type: 'garden_website', version, summary, callId });
  expect(JSON.stringify(raw)).not.toContain(ticket);
  const ctx = { streamId: conversationId, conversationId, websiteReview: runtime.pending };
  const pending = buildPendingAction(raw, ctx);
  const payload = pending.payload as Agents.ToolApprovalInterruptPayload;
  return { saver, fetch, pending, payload, raw, ctx, expiresAt };
}

describe('ordinary chat website tools', () => {
  it('requires both settings, stable identity and a real conversation', () => {
    for (const settings of [
      {},
      { ...env, GARDEN_WEBSITE_TOKEN: '' },
      { ...env, GARDEN_WEBSITE_URL: 'file:///tmp' },
    ]) {
      expect(createGardenWebsite(settings, subject, conversationId)).toBeUndefined();
    }
    expect(createGardenWebsite(env, undefined, conversationId)).toBeUndefined();
    expect(createGardenWebsite(env, subject, 'new')).toBeUndefined();
  });

  it('offers only five tools, binds headers to the session and strips private fields', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => response({ ...ready, ticket, attempt, secret: 'private' }));
    const { tools } = createGardenWebsite(env, subject, conversationId)!;
    expect(tools.map((item) => item.name)).toEqual([
      'garden_website_checkout',
      'garden_website_begin',
      'garden_website_preview',
      'garden_website_status',
      WEBSITE_PREPARE,
    ]);
    const intent = [{ group: 'brands', service: 3, id: 'logo', position: 4 }];
    for (const [index, input] of [{}, { intent, public: true }, null, {}].entries()) {
      if (!input) continue;
      const result = await tools[index].invoke(input);
      expect(JSON.parse(result)).toEqual({
        status: 'ready',
        message: 'check',
        version,
        summary,
        productionUrl,
      });
      expect(fetch).toHaveBeenLastCalledWith(
        'https://internal.example.org/v1/' + tools[index].name.split('_').pop(),
        expect.objectContaining({
          method: 'POST',
          redirect: 'error',
          headers: expect.objectContaining({
            Authorization: 'Bearer service-test',
            'X-Garden-Website-Subject': subject,
            'X-Garden-Conversation': conversationId,
          }),
        }),
      );
      expect(JSON.parse(String(fetch.mock.calls[fetch.mock.calls.length - 1][1]?.body))).toEqual(
        input,
      );
    }
    await expect(tools[4].invoke({ version, ticket, confirm: true })).rejects.toThrow();
    await expect(tools[1].invoke({ intent, public: true, subject: 'adam' })).rejects.toThrow();
    await expect(tools[2].invoke({ draft: version, public: true, ticket })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(3);
    fetch.mockResolvedValueOnce(new Response('private failure', { status: 409 }));
    expect(JSON.parse(await tools[3].invoke({}))).toEqual({
      status: 'blocked',
      message: '当前版本或确认卡已失效。请查询官网状态，必要时重新生成确认卡。',
    });
    fetch.mockRejectedValueOnce(new Error('secret upstream message'));
    expect(JSON.parse(await tools[3].invoke({}))).toMatchObject({ status: 'unavailable' });
  });

  it.each([
    [false, 'approve', 'confirm'],
    [false, 'reject', 'cancel'],
    [true, 'approve', 'share'],
    [true, 'reject', 'cancel'],
  ] as const)(
    'preview=%s resumes %s as %s and executes a checkout sibling exactly once',
    async (share, decision, action) => {
      const { saver, fetch, pending, payload } = await pause(share, true);
      const visible = toClientPendingAction(pending);
      expect(JSON.stringify(visible)).not.toContain(ticket);
      expect(JSON.stringify(visible)).not.toContain(subject);
      expect(payload.action_requests).toEqual([
        {
          name: share ? WEBSITE_SHARE : WEBSITE_PUBLISH,
          tool_call_id: callId,
          arguments: { version, summary },
        },
      ]);
      const mapped = resolveToolApprovalResume(
        payload,
        [{ tool_call_id: callId, decision, scope: 'once' }],
        pending,
      );
      if (!('resumeValue' in mapped)) throw new Error('Rejected valid approval');
      expect(JSON.stringify(mapped)).not.toContain(ticket);
      fetch
        .mockResolvedValueOnce(response({ status: action, message: 'ok', ticket }))
        .mockResolvedValueOnce(response({ status: 'checkout', message: 'ok' }));
      const rebuilt = graph(
        saver,
        createGardenWebsite(env, subject, conversationId, pending.gardenWebsite)!,
      );
      const result = await rebuilt.invoke(new Command({ resume: mapped.resumeValue }), config);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fetch).toHaveBeenNthCalledWith(
        2,
        'https://internal.example.org/v1/' + action,
        expect.objectContaining({ body: JSON.stringify({ ticket }) }),
      );
      expect(fetch).toHaveBeenLastCalledWith(
        'https://internal.example.org/v1/checkout',
        expect.anything(),
      );
      expect(JSON.parse(String(result.messages[result.messages.length - 1]?.content))).toEqual({
        status: action,
        message: 'ok',
      });
    },
  );

  it.each([true, false])(
    'uses the earliest deadline for this website card only (preview=%s)',
    async (share) => {
      const { pending, raw, ctx, expiresAt } = await pause(share);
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

  it.each([undefined, 1])(
    'does not pause for a missing or expired deadline %s',
    async (expiresAt) => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        response({
          ...ready,
          status: 'pending',
          ticket,
          expiresAt,
        }),
      );
      const runtime = createGardenWebsite(env, subject, conversationId)!;
      const run = graph(new MemorySaver(), runtime);
      const message = new AIMessage({
        content: '',
        tool_calls: [{ id: callId, name: WEBSITE_PREPARE, args: { version } }],
      });
      const result = await run.invoke({ messages: [message] }, config);
      expect(JSON.parse(String(result.messages[1].content)).status).toBe('blocked');
      expect(runtime.pending).toBeUndefined();
    },
  );

  it('cannot share and publish with the same decision when both tools run together', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected request'));
    fetch.mockResolvedValueOnce(
      response({
        ...ready,
        draft: version,
        status: 'pending',
        ticket,
        expiresAt: Date.now() + 60000,
      }),
    );
    const saver = new MemorySaver();
    const runtime = createGardenWebsite(env, subject, conversationId)!;
    const run = graph(saver, runtime);
    const message = new AIMessage({
      content: '',
      tool_calls: [
        { id: callId, name: WEBSITE_PREVIEW, args: { draft: version } },
        { id: 'sibling', name: WEBSITE_PREPARE, args: { version } },
      ],
    });
    await run.invoke({ messages: [message] }, config);
    const state = await run.getState(config);
    expect(state.tasks[0].interrupts).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const raw = state.tasks[0].interrupts[0].value as Parameters<typeof buildPendingAction>[0];
    const pending = buildPendingAction(raw, {
      conversationId,
      streamId: conversationId,
      websiteReview: runtime.pending,
    });
    expect(pending.gardenWebsite).toMatchObject({ callId, action: 'share' });
    fetch.mockResolvedValueOnce(response({ status: 'checking', message: 'ok' }));
    const resumed = graph(
      saver,
      createGardenWebsite(env, subject, conversationId, pending.gardenWebsite)!,
    );
    await resumed.invoke(new Command({ resume: { [callId]: { type: 'approve' } } }), config);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://internal.example.org/v1/preview',
      'https://internal.example.org/v1/share',
    ]);
  });

  it('rejects forged, edited, remembered, cross-call and client-only approvals', async () => {
    const { payload, pending, fetch } = await pause();
    const approve = { tool_call_id: callId, decision: 'approve' } as const;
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
    for (const bad of [toClientPendingAction(pending), { ...pending, conversationId: 'another' }]) {
      expect(resolveToolApprovalResume(payload, [approve], bad)).toHaveProperty('status', 403);
    }
    expect(() => buildPendingAction(payload, { streamId: conversationId })).toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('binds the interrupted summary and version to the private card before displaying it', async () => {
    const { raw, ctx } = await pause();
    if (raw.type !== 'garden_website') throw new Error('Expected website interrupt');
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
    const approve = { tool_call_id: callId, decision: 'approve' } as const;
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
    { version: 'v1' },
    { conversationId: 'foreign' },
    { action: 'share' as const },
  ])('refuses resume after binding changed %j', async (change) => {
    const { saver, pending, fetch } = await pause();
    const rebuilt = graph(
      saver,
      createGardenWebsite(env, subject, conversationId, { ...pending.gardenWebsite!, ...change })!,
    );
    await rebuilt.invoke(new Command({ resume: { [callId]: { type: 'approve' } } }), config);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('view a verified preview from its original conversation', () => {
  const url = '/api/garden/website/view';
  function fixture() {
    const app = express();
    const ownsHelpWork = jest.fn(async () => true);
    app.use(express.json(), (req, _res, next) => {
      Object.assign(req, { user: { id: 'user-id', openidId: subject } });
      next();
    });
    app.post(url, gardenWebsiteView({ ownsHelpWork }, env));
    const post = () => request(app).post(url).set('Sec-Fetch-Site', 'same-origin');
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('unexpected request'));
    return { app, fetch, post, ownsHelpWork };
  }
  it('rejects GET, foreign origin, injected destination and wrong owner on both steps', async () => {
    const { app, post, fetch, ownsHelpWork } = fixture();
    await request(app).get(url).expect(404);
    await request(app).post(url).send({ conversationId, version }).expect(403);
    await post().send({ conversationId, version, previewUrl }).expect(400);
    await post().send({ conversationId, version, opened: 'true' }).expect(400);
    await post().send({ conversationId, version, opened: true }).expect(400);
    await post()
      .send({ conversationId, version, opened: 'g'.repeat(32) })
      .expect(400);
    await request(app).post(url).send({ conversationId, version, opened: attempt }).expect(403);
    ownsHelpWork.mockResolvedValueOnce(false);
    await post().send({ conversationId, version, opened: attempt }).expect(404);
    ownsHelpWork.mockResolvedValueOnce(false);
    await post().send({ conversationId, version }).expect(404);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('opens only the exact current version and destination, never the ticket', async () => {
    const { fetch, post, ownsHelpWork } = fixture();
    for (const change of [
      { attempt: undefined },
      { attempt: attempt.slice(1) },
      { version: 'v1' },
      { status: 'pending' },
      { previewUrl: productionUrl },
      { previewUrl: 'javascript:alert(1)' },
      { previewUrl: previewUrl.replace('example.org', 'other.example.org') },
    ]) {
      fetch.mockResolvedValueOnce(response({ ...ready, status: 'opening', attempt, ...change }));
      await post().send({ conversationId, version }).expect(409);
    }
    fetch.mockResolvedValueOnce(response({ ...ready, status: 'opening', ticket, attempt }));
    await post()
      .send({ conversationId, version })
      .expect(200, { status: 'opening', previewUrl, attempt });
    expect(ownsHelpWork).toHaveBeenCalledWith('user-id', conversationId);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://internal.example.org/v1/view',
      expect.objectContaining({ body: JSON.stringify({ version }) }),
    );
    expect(fetch.mock.calls.every(([url]) => url === 'https://internal.example.org/v1/view')).toBe(
      true,
    );
    const receipt = { conversationId, version, opened: attempt };
    fetch.mockResolvedValueOnce(response({ ...ready, status: 'opening' }));
    await post().send(receipt).expect(409);
    fetch.mockResolvedValueOnce(response({ ...ready, status: 'viewed', version: 'v1' }));
    await post().send(receipt).expect(409);
    fetch.mockResolvedValueOnce(response({ ...ready, status: 'viewed', ticket, attempt }));
    await post().send(receipt).expect(200, { status: 'viewed' });
    expect(fetch).toHaveBeenLastCalledWith(
      'https://internal.example.org/v1/opened',
      expect.objectContaining({ body: JSON.stringify({ version, attempt }) }),
    );
  });
  it('forwards each receipt unchanged so a stale click cannot acknowledge a newer one on the same version', async () => {
    const { fetch, post } = fixture();
    const latest = 'b'.repeat(32);
    const input = { conversationId, version };
    for (const id of [attempt, latest]) {
      fetch.mockResolvedValueOnce(response({ ...ready, status: 'opening', attempt: id }));
      await post().send(input).expect(200, { status: 'opening', previewUrl, attempt: id });
    }
    fetch.mockResolvedValueOnce(new Response('stale', { status: 409 }));
    await post()
      .send({ ...input, opened: attempt })
      .expect(409);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://internal.example.org/v1/opened',
      expect.objectContaining({ body: JSON.stringify({ version, attempt }) }),
    );
    fetch.mockResolvedValueOnce(response({ status: 'viewed', message: 'ok' }));
    await post()
      .send({ ...input, opened: latest })
      .expect(200, { status: 'viewed' });
    expect(fetch).toHaveBeenLastCalledWith(
      'https://internal.example.org/v1/opened',
      expect.objectContaining({ body: JSON.stringify({ version, attempt: latest }) }),
    );
  });
});
