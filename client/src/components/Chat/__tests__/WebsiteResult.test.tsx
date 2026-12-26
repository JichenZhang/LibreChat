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
beforeEach(() => {
  global.fetch = fetchPage.mockReset().mockResolvedValue({
    status: 200,
    headers: { get: (name: string) => (name === 'X-Garden-Version' ? 'v2' : null) },
    text: async () => '<html>Website</html>',
  });
});
afterEach(() => {
  global.fetch = originalFetch;
});

function show(status = 'ready') {
  const view = jest.spyOn(axios, 'post');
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
  return { view, open, tab };
}

test('a verified homepage loads before navigation and only then sends the receipt', async () => {
  const { tab, view } = show();
  view.mockResolvedValueOnce(opening).mockResolvedValueOnce(receipt);
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.org/#item-1');
  fireEvent.click(screen.getByRole('button'));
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
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).not.toHaveBeenCalled();
});

test.each([
  'closed during opening',
  'closed during fetch',
  'wrong version',
  'failed load',
  'invalid URL',
  'missing attempt',
  'failed navigation',
  'stale',
])('no receipt for %s', async (failure) => {
  const { tab, view } = show();
  view.mockImplementationOnce(async () => {
    if (failure === 'stale') throw new Error('conflict');
    if (failure === 'closed during opening') tab.closed = true;
    if (failure === 'invalid URL')
      return { data: { ...opening.data, previewUrl: 'javascript:alert(1)' } };
    if (failure === 'missing attempt') return { data: { status: 'opening', previewUrl } };
    return opening;
  });
  if (failure === 'failed navigation')
    tab.location.replace.mockImplementation(() => {
      throw new Error('denied');
    });
  if (failure === 'failed load') fetchPage.mockResolvedValueOnce({ status: 404 });
  if (failure === 'wrong version')
    fetchPage.mockResolvedValueOnce({ status: 200, headers: { get: () => 'v1' } });
  if (failure === 'closed during fetch')
    fetchPage.mockResolvedValueOnce({
      status: 200,
      headers: { get: () => 'v2' },
      text: async () => {
        tab.closed = true;
        return 'ok';
      },
    });
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button')).toBeEnabled();
  if (!tab.closed) expect(tab.close).toHaveBeenCalled();
});

test('a lost receipt requires a fresh click and never retries automatically', async () => {
  const { tab, view } = show();
  view.mockResolvedValueOnce(opening).mockRejectedValueOnce(new Error('lost'));
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(view).toHaveBeenCalledTimes(2);
  expect(tab.location.replace).toHaveBeenCalledWith(previewUrl);
  expect(tab.close).not.toHaveBeenCalled();
  expect(screen.getByRole('button')).toBeEnabled();
  const next = 'b'.repeat(32);
  view
    .mockResolvedValueOnce({ data: { ...opening.data, attempt: next } })
    .mockResolvedValueOnce(receipt);
  fireEvent.click(screen.getByRole('button'));
  await waitFor(() => expect(view).toHaveBeenCalledTimes(4));
  expect(JSON.parse(String(view.mock.calls[3][1])).opened).toBe(next);
});

test('an unfinished build never offers a preview button', () => {
  show('checking');
  expect(screen.queryByRole('button')).toBeNull();
});
