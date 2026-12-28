import { Constants, EModelEndpoint, parseEphemeralAgentId } from 'librechat-data-provider';
import type { LoadAgentDeps } from './load';
import {
  loadAgent,
  loadPrimaryAgent,
  loadEphemeralAgent,
  withoutDisabledCopy,
  createMarketplaceAwareAgentLoader,
} from './load';
import { helpConversationId } from '~/help/runtime';
import { loadAddedAgent } from './added';
import { resolveSender } from './sender';

const deps: LoadAgentDeps = {
  getAgent: async () => null,
  getMCPServerTools: async () => null,
};

test('the native Help conversation ignores a forged work Agent and execution/MCP capabilities', async () => {
  const req = {
    user: { id: 'help-owner' },
    body: {
      conversationId: helpConversationId('help-owner'),
      ephemeralAgent: {
        execute_code: true,
        mcp: ['workspace-mcp'],
        ask_user_question: true,
        web_search: true,
      },
    },
    config: {
      gardenHelp: { preset: 'garden-help' },
      modelSpecs: {
        list: [
          {
            name: 'garden-help',
            label: 'Garden Help',
            skills: false,
            preset: { endpoint: 'my-custom-endpoint', model: 'fixed-help-model' },
          },
        ],
      },
    },
  } as unknown as Parameters<typeof loadAgent>[0]['req'];
  const getAgent = jest.fn();
  const getMCPServerTools = jest.fn();
  const agent = await loadAgent(
    {
      req,
      agent_id: 'forged-work-agent',
      spec: 'work',
      endpoint: 'work',
      model_parameters: { model: 'forged' } as Parameters<typeof loadAgent>[0]['model_parameters'],
    },
    { getAgent, getMCPServerTools },
  );
  expect(agent?.tools).toEqual([]);
  expect(agent?.model).toBe('fixed-help-model');
  expect(agent?.skills_enabled).toBe(false);
  expect(getAgent).not.toHaveBeenCalled();
  expect(getMCPServerTools).not.toHaveBeenCalled();
});

const baseReq = {
  user: { id: 'user-1' },
  config: {
    modelSpecs: { list: [{ name: 'my-opus-spec', label: 'Spec Label' }] },
  },
  body: {},
} as unknown as Parameters<typeof loadEphemeralAgent>[0]['req'];

async function idFor(modelParameters: Record<string, unknown>) {
  const agent = await loadEphemeralAgent(
    {
      req: baseReq,
      spec: 'my-opus-spec',
      endpoint: 'my-custom-endpoint',
      model_parameters: modelParameters as never,
    },
    deps,
  );
  return agent?.id;
}

/**
 * Documents the #14253 Bug 2 mechanism: the ephemeral agent id (LangGraph node /
 * HITL checkpoint namespace) is derived from `sender = modelLabel ?? modelSpec.label`.
 * When the resume drops `modelLabel`, the id drifts and the paused checkpoint can't be
 * re-entered. The fix keeps `modelLabel` across resume (RESUME_CONTEXT_KEYS), so the
 * original and resumed ids stay equal.
 */
describe('loadEphemeralAgent ephemeral id stability (#14253 Bug 2)', () => {
  test('id changes when modelLabel is lost vs preserved', async () => {
    const withLabel = await idFor({ model: 'claude-opus-4', modelLabel: 'My Opus' });
    const withoutLabel = await idFor({ model: 'claude-opus-4' });
    expect(withLabel).toBeTruthy();
    expect(withoutLabel).toBeTruthy();
    // Original turn (has modelLabel) vs a resume that dropped it → different namespace.
    expect(withLabel).not.toEqual(withoutLabel);
  });

  test('id is stable when modelLabel is preserved across turns', async () => {
    const a = await idFor({ model: 'claude-opus-4', modelLabel: 'My Opus' });
    const b = await idFor({ model: 'claude-opus-4', modelLabel: 'My Opus' });
    expect(a).toEqual(b);
  });
});

/** Custom endpoints carry their configured name in `endpoint` at runtime,
 *  which `TEndpointOption` types as `EModelEndpoint`. */
const customEndpointOption = {
  endpoint: 'my-custom-endpoint' as EModelEndpoint,
  model: 'claude-opus-4',
};

describe('loadEphemeralAgent → resolveSender parity', () => {
  test('the persisted sender matches the spec label encoded into the agent id', async () => {
    const agent = await loadEphemeralAgent(
      {
        req: baseReq,
        spec: 'my-opus-spec',
        endpoint: 'my-custom-endpoint',
        model_parameters: { model: 'claude-opus-4' } as never,
      },
      deps,
    );
    expect(agent?.id).toBeTruthy();
    const sender = resolveSender({
      agent: { id: agent?.id },
      specLabel: 'Spec Label',
      endpointOption: customEndpointOption,
    });
    expect(sender).toBe('Spec Label');
    expect(sender).toBe(parseEphemeralAgentId(agent?.id ?? '')?.sender);
  });

  test('a user modelLabel wins over the spec label in the persisted sender', async () => {
    const agent = await loadEphemeralAgent(
      {
        req: baseReq,
        spec: 'my-opus-spec',
        endpoint: 'my-custom-endpoint',
        model_parameters: { model: 'claude-opus-4', modelLabel: 'My Opus' } as never,
      },
      deps,
    );
    const sender = resolveSender({
      agent: { id: agent?.id },
      specLabel: 'Spec Label',
      endpointOption: { ...customEndpointOption, modelLabel: 'My Opus' },
    });
    expect(sender).toBe('My Opus');
    expect(sender).toBe(parseEphemeralAgentId(agent?.id ?? '')?.sender);
  });
});

describe('disabled Marketplace copies', () => {
  const disabled = { id: 'agent_copy', marketplace: { disabled: true } };
  const live = { id: 'agent_live', marketplace: { disabled: false } };

  it('are treated as not found by every agent load path', async () => {
    const req = { user: { id: 'user-1' }, config: {}, body: {} } as never;
    const getAgent = (async ({ id }: { id: string }) =>
      id === disabled.id ? { ...disabled } : { ...live }) as unknown as LoadAgentDeps['getAgent'];
    const loaded = { ...deps, getAgent };
    expect(await loadAgent({ req, agent_id: disabled.id } as never, loaded)).toBeNull();
    expect(
      await loadAddedAgent(
        { req, conversation: { agent_id: disabled.id } } as never,
        loaded as never,
      ),
    ).toBeNull();
    expect(withoutDisabledCopy(disabled)).toBeNull();
    expect(await loadAgent({ req, agent_id: live.id } as never, loaded)).toMatchObject({
      id: live.id,
    });
  });

  it('wraps a getAgent lookup so a disabled copy resolves to null', async () => {
    const getAgent = createMarketplaceAwareAgentLoader(async ({ id }: { id: string }) =>
      id === disabled.id ? disabled : live,
    );
    expect(await getAgent({ id: disabled.id })).toBeNull();
    expect(await getAgent({ id: live.id })).toBe(live);
  });
});

describe('ordinary chat defaults', () => {
  const defaults = { mcp: ['workspace-mcp'], web_search: true, skills: true };
  const off = { mcp: [], web_search: false, skills: false };
  const tool = 'workspace_execute_mcp_workspace-mcp';
  async function chat(
    spec?: string,
    selection?: Partial<typeof defaults>,
    endpoint = 'mirror',
    help = false,
  ) {
    const body = {
      conversationId: help ? helpConversationId('owner') : 'normal',
      ephemeralAgent: selection,
    };
    const config = {
      gardenHelp: { preset: 'help' },
      modelSpecs: {
        chatDefaults: defaults,
        addedEndpoints: ['mirror', 'agents'],
        list: [
          { name: 'work', preset: { endpoint, model: 'known' } },
          { name: 'help', showInMenu: false, skills: false, preset: { endpoint, model: 'known' } },
        ],
      },
    };
    const req = { body, config, user: { id: 'owner' } } as unknown as Parameters<
      typeof loadAgent
    >[0]['req'];
    const agent = await loadPrimaryAgent(
      {
        req,
        spec,
        endpoint,
        agent_id: String(Constants.EPHEMERAL_AGENT_ID),
        model_parameters: { model: spec ? 'known' : 'future' } as Parameters<
          typeof loadAgent
        >[0]['model_parameters'],
      },
      { ...deps, getMCPServerTools: async () => ({ [tool]: {} }) },
    );
    return { tools: agent?.tools, selection: body.ephemeralAgent };
  }
  it.each([undefined, 'work'])(
    'offers the same tools with spec %s and preserves opt-outs',
    async (spec) => {
      expect(await chat(spec)).toEqual({
        tools: expect.arrayContaining([tool, 'web_search']),
        selection: defaults,
      });
      expect(await chat(spec, off)).toEqual({ tools: [], selection: off });
      expect((await chat(spec, { mcp: [] })).tools).toEqual(['web_search']);
    },
  );
  it('keeps Help, hidden specs and other endpoints separate', async () => {
    expect((await chat('work', undefined, 'mirror', true)).tools).toEqual([]);
    expect((await chat('help')).tools).toEqual([]);
    expect((await chat(undefined, undefined, 'other')).tools).toEqual([]);
  });
});
