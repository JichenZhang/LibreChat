import { resolveLocalizedString, isAgentsEndpoint } from 'librechat-data-provider';
import type { LocalizedLocaleInput, TModelSpec, TUserFavorite } from 'librechat-data-provider';
import type { Endpoint } from '~/common';

const brands = [
  { endpoint: 'Codex Mirror', limit: 2, chat: /^gpt-\d+(?:\.\d+)?(?:-([a-z][a-z0-9]*))?$/i },
  { endpoint: 'google', limit: 2, chat: /^gemini-\d+(?:\.\d+)?-([a-z]+)(?:-lite)?(?:-preview)?$/i },
  { endpoint: 'Grok Mirror', limit: 1, chat: /^(grok)-\d+(?:\.\d+)?(?:-[a-z]+)?$/i },
  {
    endpoint: 'DeepSeek Official',
    limit: 1,
    chat: /^deepseek-(?:v\d+(?:\.\d+)?-)?(pro|flash|chat|reasoner)$/i,
  },
  { endpoint: 'Claude Mirror', limit: 2, chat: /^claude-([a-z]+)-\d+(?:-\d+)*$/i },
];
const excluded =
  /(?:^|[-_/.])(review|image|audio|embedding|embeddings|moderation|realtime|tts|transcribe|vision|video|tools?|search|live|computer|rerank|safety|internal)(?:$|[-_/.])/i;

export type PickerRow = {
  key: string;
  endpoint: Endpoint;
  id: string;
  label: string;
  spec?: TModelSpec;
  specIndex: number;
  favorite: boolean;
  brand: number;
  line?: string;
  version: string;
  firstSeen?: number;
};

function compare(a: string, b: string) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const byId = (a: PickerRow, b: PickerRow) =>
  compare(a.endpoint.value, b.endpoint.value) || compare(a.id, b.id);
const versions = new Intl.Collator('en', { numeric: true });
const byNewest = (a: PickerRow, b: PickerRow) =>
  (b.firstSeen ?? 0) - (a.firstSeen ?? 0) ||
  versions.compare(b.version, a.version) ||
  a.specIndex - b.specIndex ||
  byId(a, b);

export function matchesFavorite(row: PickerRow, favorite: TUserFavorite) {
  return (
    (row.spec != null && favorite.spec === row.spec.name) ||
    (favorite.endpoint === row.endpoint.value && favorite.model === row.id)
  );
}

/** Only menu rows are ranked. The original arrays also drive saved and default selections. */
export function rankModels(
  endpoints: Endpoint[],
  specs: TModelSpec[],
  dates: Record<string, Record<string, number>>,
  favorites: TUserFavorite[],
  lang?: LocalizedLocaleInput,
) {
  const rows = new Map<string, PickerRow>();
  const sources = new Map(endpoints.map((endpoint) => [endpoint.value, endpoint]));
  const counts = new Map<string, number>();
  function add(
    endpoint: Endpoint,
    id: string,
    spec?: TModelSpec,
    specIndex = Number.MAX_SAFE_INTEGER,
  ) {
    const key = JSON.stringify([endpoint.value, id]);
    if (rows.has(key) || !id || isAgentsEndpoint(endpoint.value) || excluded.test(id)) return;
    const index = brands.findIndex((entry) => entry.endpoint === endpoint.value);
    const match = brands[index]?.chat.exec(id);
    if (!match && !spec) return;
    const label = spec && resolveLocalizedString(spec.label, lang, spec.name);
    const firstSeen = dates[endpoint.value]?.[id];
    const row: PickerRow = {
      key,
      endpoint,
      id,
      spec,
      specIndex,
      label: label || endpoint.modelLabels?.[id] || id,
      brand: index < 0 ? brands.length : index,
      line: match?.[1]?.toLowerCase(),
      // Compare only the version (GPT 6.10, Claude 5-5), never the product name.
      version: id.match(/\d+(?:[.-]\d+)*/)?.[0] ?? '',
      firstSeen: Number.isFinite(firstSeen) ? firstSeen : undefined,
      favorite: false,
    };
    row.favorite = favorites.some((favorite) => matchesFavorite(row, favorite));
    counts.set(id, (counts.get(id) ?? 0) + 1);
    rows.set(key, row);
  }
  specs.forEach((spec, index) => {
    if (spec.showInMenu === false || spec.name === 'garden-help') return;
    const endpoint = sources.get(spec.preset.endpoint ?? '');
    if (endpoint && spec.preset.model) add(endpoint, spec.preset.model, spec, index);
  });
  for (const endpoint of endpoints) {
    if (isAgentsEndpoint(endpoint.value)) continue;
    for (const model of endpoint.models ?? []) add(endpoint, model.name);
  }

  const representatives = brands.map(() => new Map<string, PickerRow>());
  for (const row of rows.values()) {
    if ((counts.get(row.id) ?? 0) > 1 && !row.label.includes(row.endpoint.value)) {
      row.label += ' · ' + row.endpoint.value;
    }
    if (!row.line || row.firstSeen == null) continue;
    const lines = representatives[row.brand];
    const current = lines.get(row.line);
    if (!current || byNewest(row, current) < 0) lines.set(row.line, row);
  }
  const front = brands.flatMap(({ limit }, i) =>
    Array.from(representatives[i].values()).sort(byNewest).slice(0, limit),
  );
  for (const row of front) rows.delete(row.key);
  const other = Array.from(rows.values()).sort(
    (a, b) =>
      Number(b.favorite) - Number(a.favorite) ||
      a.brand - b.brand ||
      compare(a.label, b.label) ||
      byId(a, b),
  );
  return { front, other };
}

export function searchModels(rows: PickerRow[], search: string) {
  const query = search
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
  if (!query) return rows;
  return rows.filter(({ id, label, spec, endpoint }) =>
    [id, label, endpoint.label, endpoint.value, endpoint.modelLabels?.[id], spec?.name].some(
      (value) =>
        value
          ?.toLowerCase()
          .replace(/[\s_-]+/g, '')
          .includes(query),
    ),
  );
}
