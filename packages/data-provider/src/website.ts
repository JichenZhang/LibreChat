/** The model requests a preview or a publication card. The host owns both decisions. */
export const WEBSITE_PREVIEW = 'garden_website_preview';
export const WEBSITE_PREPARE = 'garden_website_prepare';
export const WEBSITE_SHARE = 'garden_website_share';
export const WEBSITE_PUBLISH = 'garden_website_publish';
export const WEBSITE_ATTEMPT = /^[a-f0-9]{32}$/i;

/** Match the Garden proof service's single-version host and homepage anchors. */
export function websitePreview(value: unknown, domain?: string): URL | undefined {
  const link = websiteLink(value);
  if (!link) return;
  const url = new URL(link);
  const match = /^[a-f0-9]{32}\.preview\.(.+)$/.exec(url.hostname);
  if (!match || url.port || url.search || url.pathname !== '/') return;
  if (domain && match[1] !== domain.trim().toLowerCase()) return;
  return url;
}

export function websiteLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}
