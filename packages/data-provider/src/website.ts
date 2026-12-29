/** The model requests a preview or a publication card. The host owns both decisions. */
export const WEBSITE_PREVIEW = 'garden_website_preview';
export const WEBSITE_PREPARE = 'garden_website_prepare';
export const WEBSITE_SHARE = 'garden_website_share';
export const WEBSITE_PUBLISH = 'garden_website_publish';
export const attempt = /^[a-f0-9]{32}$/i;

/** Match the Garden proof service's single-version host and homepage anchors. */
export function preview(value: unknown, domain?: string): URL | undefined {
  const url = link(value);
  if (!url) return;
  const match = /^[a-f0-9]{32}\.preview\.(.+)$/.exec(url.hostname);
  if (!match || url.port || url.search || url.pathname !== '/') return;
  if (domain && match[1] !== domain.trim().toLowerCase()) return;
  return url;
}

/** Internal samples are available in both environments. They never authorize publication. */
export function sample(value: unknown, expectedHost?: string, draft?: string): URL | undefined {
  const url = link(value);
  if (!url || url.port || url.search || url.pathname !== '/') return;
  const match = /^(?:try|draft)-([a-f0-9]{32})\..+$/.exec(url.hostname);
  if (!match || !/^#(?:item|banner)-[a-zA-Z0-9_-]+$/.test(url.hash)) return;
  if (expectedHost !== undefined && url.hostname !== expectedHost) return;
  if (draft !== undefined && match[1] !== draft) return;
  return url;
}

export function link(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    return;
  }
}
