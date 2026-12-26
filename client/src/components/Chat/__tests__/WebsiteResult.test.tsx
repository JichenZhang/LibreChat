import React from 'react';
import axios from 'axios';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WebsiteResult from '../WebsiteResult';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/chat/react', () => ({
  useMessageContext: () => ({ conversationId: 'work' }),
}));

const previewUrl = 'https://0123456789abcdef0123456789abcdef.preview.example.org/#item-1';
const attempt = 'a'.repeat(32);
const opening = { data: { status: 'opening', previewUrl, attempt } };
const receipt = { data: { status: 'viewed' } };
const fetchPage = jest.fn();
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function show(status = 'ready') {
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
    status,
    version: 'v2',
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
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.org/#item-1');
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
  const input = { conversationId: 'work', version: 'v2' };
  expect(view.mock.calls.map(([url, data]) => [url, JSON.parse(String(data))])).toEqual([
    ['/api/garden/website/view', input],
    ['/api/garden/website/view', { ...input, opened: attempt }],
  ]);
  expect(tab.opener).toBeNull();
});

test('blocked popups do not record a view', async () => {
  const { open, view } = show();
  open.mockReturnValue(null);
  clickPreview();
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).not.toHaveBeenCalled();
});

test.each([
  ['invalid URL', { ...opening.data, previewUrl: 'javascript:alert(1)' }],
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
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).toHaveBeenCalledTimes(1);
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
  await waitFor(() => expect(view).toHaveBeenCalledTimes(4));
  expect(JSON.parse(String(view.mock.calls[3][1])).opened).toBe(next);
});

test('an unfinished build never offers a preview button', () => {
  show('checking');
  expect(screen.queryByRole('button')).toBeNull();
});
