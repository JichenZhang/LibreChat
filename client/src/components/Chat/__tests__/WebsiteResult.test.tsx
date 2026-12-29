import React from 'react';
import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import messages from '~/locales/en/translation.json';
import WebsiteResult from '../WebsiteResult';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) =>
    jest.requireActual<Record<string, string>>('~/locales/en/translation.json')[key],
}));
jest.mock('@librechat/chat/react', () => ({
  useMessageContext: () => ({ conversationId: 'work' }),
}));

const previewUrl = 'https://0123456789abcdef0123456789abcdef.preview.example.org/#item-1';
const input = { conversationId: 'work', version: 'v2' };
const endpoint = '/api/garden/website/view';
const attempt = 'a'.repeat(32);
const opening = { data: { status: 'opening', previewUrl, attempt } };
const receipt = { data: { status: 'viewed' } };
const fetchPage = jest.fn();
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function show(status = 'ready', version = 'v2', sample?: { draft?: string; sampleUrl: string }) {
  const page = {
    status: 200,
    headers: new Headers({ 'X-Garden-Version': 'v2' }),
    text: jest.fn(async () => '<html>Website</html>'),
  };
  global.fetch = fetchPage.mockReset().mockResolvedValue(page);
  const view = jest.spyOn(axios, 'post').mockRejectedValue(new Error('unexpected request'));
  const tab = {
    opener: window,
    closed: false,
    close: jest.fn(),
    location: { replace: jest.fn(), href: 'about:blank' },
  };
  const open = jest.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  const output = JSON.stringify({
    ...sample,
    status,
    version,
    summary: 'Replace logo',
    message: 'Look',
    productionUrl: 'https://example.org/#item-1',
    previewUrl: 'https://unverified.example.org',
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WebsiteResult output={output} />
    </QueryClientProvider>,
  );
  expect(view).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(fetchPage).not.toHaveBeenCalled();
  return { view, open, tab, page };
}

function clickPreview() {
  fireEvent.click(screen.getByRole('button'));
}

test('a verified homepage loads before navigation and only then sends the receipt', async () => {
  const { tab, view, page } = show();
  view.mockResolvedValueOnce(opening).mockResolvedValueOnce(receipt);
  expect(screen.getByRole('status')).toHaveTextContent('Look');
  expect(screen.getByText('Replace logo')).toBeVisible();
  expect(screen.getByRole('button', { name: messages.com_ui_website_view })).toBeEnabled();
  const compare = screen.getByRole('link', { name: messages.com_ui_website_compare });
  expect(compare).toHaveAttribute('href', 'https://example.org/#item-1');
  fireEvent.click(compare);
  expect(view).not.toHaveBeenCalled();
  expect(fetchPage).not.toHaveBeenCalled();
  clickPreview();
  await waitFor(() => expect(view).toHaveBeenCalledTimes(2));
  expect(fetchPage).toHaveBeenCalledWith(
    new URL(previewUrl).origin + '/',
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    }),
  );
  expect(tab.location.replace).toHaveBeenCalledWith(previewUrl);
  expect(page.text.mock.invocationCallOrder[0]).toBeLessThan(
    tab.location.replace.mock.invocationCallOrder[0],
  );
  expect(tab.location.replace.mock.invocationCallOrder[0]).toBeLessThan(
    view.mock.invocationCallOrder[1],
  );
  expect(view.mock.calls.map(([url, data]) => [url, JSON.parse(String(data))])).toEqual([
    [endpoint, input],
    [endpoint, { ...input, opened: attempt }],
  ]);
  expect(tab.opener).toBeNull();
});

const draft = 'f'.repeat(32);
const sampleUrl = 'https://try-' + draft + '.example.org/#item-1';

test.each([sampleUrl, sampleUrl.replace('try-', 'draft-')])(
  'opening %s never records a public preview or offers a second link',
  (sampleUrl) => {
    const { view } = show('sample', 'v2', { draft, sampleUrl });
    const link = screen.getByRole('link');
    expect(link).toHaveAccessibleName(messages.com_ui_website_sample);
    expect(link).toHaveAttribute('href', sampleUrl);
    expect(screen.queryByRole('button')).toBeNull();
    fireEvent.click(link);
    expect(view).not.toHaveBeenCalled();
    expect(fetchPage).not.toHaveBeenCalled();
  },
);

test.each([{ sampleUrl }, { sampleUrl, draft: 'a'.repeat(32) }, { sampleUrl: previewUrl, draft }])(
  'an unverified internal draft has no clickable fallback %j',
  (sample) => {
    show('sample', 'v2', sample);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('alert')).toBeVisible();
  },
);

test('blocked popups do not record a view', async () => {
  const { open, view } = show();
  open.mockReturnValue(null);
  clickPreview();
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).not.toHaveBeenCalled();
});

test.each([
  ['invalid URL', { ...opening.data, previewUrl: 'javascript:alert(1)' }],
  ['wrong action', { ...opening.data, status: 'viewed' }],
  ['missing attempt', { status: 'opening', previewUrl }],
  ['stale card', null],
] as const)('no public request or receipt for %s', async (_, data) => {
  const fixture = show();
  if (data) fixture.view.mockResolvedValueOnce({ data });
  else fixture.view.mockRejectedValueOnce(new Error('conflict'));
  await expectNoReceipt(fixture);
  expect(fetchPage).not.toHaveBeenCalled();
});

test.each([
  ['wrong version', { headers: new Headers({ 'X-Garden-Version': 'v1' }) }],
  ['failed load', { status: 404 }],
  ['empty homepage', { text: async () => '' }],
] as const)('no navigation or receipt for %s', async (_, change) => {
  const fixture = show();
  fixture.view.mockResolvedValueOnce(opening);
  fetchPage.mockResolvedValueOnce({ ...fixture.page, ...change });
  await expectNoReceipt(fixture);
  expect(fixture.tab.location.replace).not.toHaveBeenCalled();
});

test.each(['opening', 'fetch', 'navigation'])('tab failure during %s', async (step) => {
  const fixture = show();
  const { tab, view, page } = fixture;
  view.mockImplementationOnce(async () => {
    if (step === 'opening') tab.closed = true;
    return opening;
  });
  page.text.mockImplementationOnce(async () => {
    if (step === 'fetch') tab.closed = true;
    return 'ok';
  });
  tab.location.replace.mockImplementation(() => {
    throw new Error('denied');
  });
  await expectNoReceipt(fixture);
  expect(tab.location.replace).toHaveBeenCalledTimes(step === 'navigation' ? 1 : 0);
});

async function expectNoReceipt({ tab, view }: ReturnType<typeof show>) {
  clickPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent(messages.com_ui_website_view_failed);
  expect(view).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(view.mock.calls[0][1]))).toEqual(input);
  expect(screen.getByRole('button')).toBeEnabled();
  if (!tab.closed) expect(tab.close).toHaveBeenCalled();
}

test('a lost receipt requires a fresh click and never retries automatically', async () => {
  const { tab, view } = show();
  view.mockResolvedValueOnce(opening).mockRejectedValueOnce(new Error('lost'));
  clickPreview();
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).toHaveBeenCalledTimes(2);
  expect(tab.location.replace).toHaveBeenCalledWith(previewUrl);
  expect(tab.close).not.toHaveBeenCalled();
  expect(screen.getByRole('button')).toBeEnabled();
  const next = 'b'.repeat(32);
  view
    .mockResolvedValueOnce({ data: { ...opening.data, attempt: next } })
    .mockResolvedValueOnce(receipt);
  clickPreview();
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(view.mock.calls.slice(2).map(([, data]) => JSON.parse(String(data)))).toEqual([
    input,
    { ...input, opened: next },
  ]);
});

test.each([
  ['checking', 'v2'],
  ['ready', ''],
])('cannot open a %s result with version "%s"', (status, version) => {
  show(status, version);
  expect(screen.queryByRole('button')).toBeNull();
});
