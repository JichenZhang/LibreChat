import type { TModelSpec } from 'librechat-data-provider';
import type { Endpoint } from '~/common';
import { rankModels, searchModels } from '../ranking';

const mirror = 'Codex Mirror';
const sol = 'gpt-6.2-sol';
const astra = 'gpt-6.3-astra';
const terra = 'gpt-6.4-terra';
const earlier = 'gpt-6.2-astra';
function endpoint(value: string, ...ids: string[]): Endpoint {
  return {
    value,
    label: value,
    hasModels: true,
    icon: null,
    models: ids.map((name) => ({ name })),
  };
}
const spec = (name: string, model: string, source = mirror) =>
  ({ name, label: name, preset: { endpoint: source, model } }) as TModelSpec;
const specs = [spec('Sol', sol), spec('Astra', earlier)];
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

it('picks the newest per product line, keeps quotas in order and never sorts the source', () => {
  const models = [
    endpoint('Grok Mirror', 'grok-4.7'),
    endpoint('Claude Mirror', 'claude-opus-5-5', 'claude-sonnet-5-5'),
    endpoint(mirror, sol, earlier, astra, terra),
    endpoint('google', 'gemini-4-neon'),
    endpoint('DeepSeek Official', 'deepseek-v4-pro', 'deepseek-v4-flash'),
  ];
  const dates = Object.fromEntries(
    models.map((ep) => [ep.value, Object.fromEntries(ep.models!.map(({ name }) => [name, 1]))]),
  );
  Object.assign(dates[mirror], { [astra]: 2, [terra]: 3 });
  const allSpecs = [
    ...specs,
    spec('Sonnet', 'claude-sonnet-5-5', 'Claude Mirror'),
    spec('Pro', 'deepseek-v4-pro', 'DeepSeek Official'),
  ];
  const before = JSON.stringify(models);
  const a = rankModels(models, allSpecs, dates, [{ model: sol, endpoint: mirror }]);
  const b = rankModels(models.slice().reverse(), allSpecs, dates, [{ spec: 'Astra' }]);
  expect(ids(a.front)).toEqual([
    terra,
    astra,
    'gemini-4-neon',
    'deepseek-v4-pro',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
  ]);
  expect(ids(b.front)).toEqual(ids(a.front));
  expect(ids(a.other)).toEqual([sol, earlier, 'deepseek-v4-flash', 'grok-4.7']);
  expect(b.other[0].id).toBe(earlier);
  expect(JSON.stringify(models)).toBe(before);
});

it('breaks first-batch ties by preset order and then exact ID, including before and after verification', () => {
  const dates = { [mirror]: { [astra]: 1, [sol]: 1, [earlier]: 1, [terra]: 1 } };
  for (const order of [
    [astra, sol, earlier, terra],
    [terra, earlier, sol, astra],
  ]) {
    const models = [endpoint(mirror, ...order)];
    const original = rankModels(models, specs, dates, []);
    expect(ids(original.front)).toEqual([sol, earlier]);
    expect(ids(searchModels(original.other, 'GPT 6.3 Astra'))).toEqual([astra]);
    const verified = rankModels(models, [spec('New', astra), ...specs], dates, [
      { model: astra, endpoint: mirror },
    ]);
    expect(ids(verified.front)).toEqual([astra, sol]);
    expect(verified.front[0]).toMatchObject({
      favorite: true,
      firstSeen: 1,
      spec: { name: 'New' },
    });
    expect(ids(rankModels(models, [], dates, []).front)).toEqual([earlier, sol]);
  }
});

it('retains the chat list without dates and excludes tools, hidden presets, unknown IDs and revoked sources', () => {
  const models = [
    endpoint(
      mirror,
      astra,
      sol,
      'gpt-7',
      'codex-auto-review',
      'gpt-7-image',
      'gpt-7-tool',
      'unknown',
    ),
  ];
  const visible = [
    ...specs,
    spec('garden-help', sol),
    { ...spec('Internal', 'special'), showInMenu: false },
    spec('Known', 'custom-chat'),
  ];
  const { front, other } = rankModels(
    models,
    visible,
    { [mirror]: { 'gpt-7': 25, 'custom-chat': 30 } },
    [],
  );
  expect(front).toHaveLength(0);
  expect(ids(other).sort()).toEqual([sol, earlier, astra, 'gpt-7', 'custom-chat'].sort());
  expect(searchModels(other, 'help')).toHaveLength(0);
  expect(searchModels(other, 'Sol')).toHaveLength(1);
  expect(rankModels([], visible, { [mirror]: { [sol]: 1 } }, [])).toEqual({ front: [], other: [] });
});

it('disambiguates identical IDs on different endpoints and searches all labels', () => {
  const models = [endpoint(mirror, astra), endpoint('Alternate', astra)];
  models[0].modelLabels = { [astra]: 'Alias' };
  const { other } = rankModels(models, [spec('Astra', astra, 'Alternate')], {}, []);
  expect(other.map((row) => row.label)).toEqual(['Alias · Codex Mirror', 'Astra · Alternate']);
  expect(searchModels(other, astra)).toHaveLength(2);
  expect(searchModels(other, 'alias')).toHaveLength(1);
});
