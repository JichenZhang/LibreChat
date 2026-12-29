import { useMutation } from '@tanstack/react-query';
import { useMessageContext } from '@librechat/chat/react';
import { MutationKeys, dataService, website } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export default function WebsiteResult({ output }: { output?: string | null }) {
  const localize = useLocalize();
  const { conversationId } = useMessageContext();
  const view = useMutation({
    mutationKey: [MutationKeys.gardenWebsiteView],
    retry: false,
    networkMode: 'always',
    mutationFn: async ({ version, tab }: { version: string; tab: Window | null }) => {
      if (!conversationId || !tab || tab.closed) return false;
      tab.opener = null;
      const input = { conversationId, version };
      let navigated = false;
      try {
        const opening = await dataService.viewGardenWebsite(input);
        if (opening.status !== 'opening' || !website.attempt.test(opening.attempt)) return false;
        const url = website.preview(opening.previewUrl);
        if (!url || tab.closed) return false;
        const page = await fetch(url.origin + '/', {
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(30000),
        });
        if (page.status !== 200 || page.headers.get('X-Garden-Version') !== version) return false;
        if (!(await page.text()) || tab.closed || tab.location.href !== 'about:blank') return false;
        tab.location.replace(url.href);
        navigated = true;
        if (tab.closed) return false;
        const receipt = await dataService.viewGardenWebsite({ ...input, opened: opening.attempt });
        return receipt.status === 'viewed';
      } catch {
        return false;
      } finally {
        if (!navigated && !tab.closed) tab.close();
      }
    },
  });
  if (!output) return null;
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(output);
  } catch {
    return <p role="alert">{localize('com_ui_website_unavailable')}</p>;
  }
  if (typeof result?.message !== 'string') return null;
  const { status, version, summary, draft } = result;
  const sample = status === 'sample';
  const link = sample
    ? typeof draft === 'string' && draft && website.sample(result.sampleUrl, undefined, draft)
    : website.link(result.productionUrl);
  if (sample && !link) {
    return <p role="alert">{localize('com_ui_website_unavailable')}</p>;
  }
  return (
    <div className="border-border-light space-y-2 border-y py-3 text-base">
      <div className="flex flex-wrap items-center gap-x-4">
        {conversationId && status === 'ready' && typeof version === 'string' && version && (
          <button
            type="button"
            className="min-h-11 text-left break-all underline"
            disabled={view.isLoading}
            onClick={() => view.mutate({ version, tab: window.open('about:blank', '_blank') })}
          >
            {localize(view.isLoading ? 'com_ui_loading' : 'com_ui_website_view')}
          </button>
        )}
        {link && (
          <a className="underline" href={link.href} target="_blank" rel="noopener noreferrer">
            {localize(sample ? 'com_ui_website_sample' : 'com_ui_website_compare')}
          </a>
        )}
      </div>
      {typeof summary === 'string' && <p className="break-words whitespace-pre-wrap">{summary}</p>}
      <p role="status">
        {status === 'unavailable' ? localize('com_ui_website_unavailable') : result.message}
      </p>
      {(view.isError || view.data === false) && (
        <p role="alert">{localize('com_ui_website_view_failed')}</p>
      )}
    </div>
  );
}
