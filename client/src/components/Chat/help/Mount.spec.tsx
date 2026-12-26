import React from 'react';
import { Provider, createStore } from 'jotai';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, fireEvent, screen, waitFor } from '@testing-library/react';
import { sideChatAtom, sideChatBesideAtom, sideChatRequestAtom } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import { fetchConversationRecord } from '~/utils/draftApproval';
import { getHelpSession } from './useHelpSession';
import { readHelpSource } from './entry';
import HelpMount from './Mount';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'alice' } }),
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { gardenHelp: true } }),
}));
jest.mock('./useHelpSession', () => ({ getHelpSession: jest.fn() }));
jest.mock('~/utils/draftApproval', () => ({
  fetchConversationRecord: jest.fn(),
  applyDraftApproval: (_client: unknown, record: unknown) => record,
}));

function setup() {
  const store = createStore();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, cacheTime: 0 } } });
  store.set(sideChatBesideAtom, { conversationId: 'A' });
  (getHelpSession as jest.Mock).mockImplementation(async (_user, query) => ({
    conversationId: 'help-' + query.slice(5),
  }));
  (fetchConversationRecord as jest.Mock).mockImplementation(async (_client, id) => ({
    conversationId: id,
    gardenHelp: true,
  }));
  const renderPage = (conversationId: string, leafId: string) => (
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <HelpMount
          conversationId={conversationId}
          leafId={leafId}
          messages={[{ messageId: leafId }] as TMessage[]}
        />
      </QueryClientProvider>
    </Provider>
  );
  const view = render(renderPage('A', 'morning'));
  const entry = () => screen.getByRole('button', { name: 'com_ui_help_name' });
  return {
    store,
    entry,
    update: (id: string, leaf: string) => view.rerender(renderPage(id, leaf)),
  };
}
afterEach(() => jest.resetAllMocks());
test('click opens a native panel without a send, the latest branch follows A, then B, then A', async () => {
  const { store, entry, update } = setup();
  const open = async (id: string) => {
    fireEvent.click(entry());
    await waitFor(() =>
      expect(store.get(sideChatAtom)).toEqual({
        conversation: { conversationId: 'help-' + id, gardenHelp: true },
      }),
    );
    expect(screen.queryByRole('button')).toBeNull();
  };
  await open('A');
  expect(getHelpSession).toHaveBeenCalledWith('alice', 'work=A');
  update('A', 'afternoon');
  expect(readHelpSource('alice', 'help-A', false)).toMatchObject({ messageIds: ['afternoon'] });
  act(() => {
    store.set(sideChatAtom, null);
    store.set(sideChatBesideAtom, { conversationId: 'B' });
  });
  update('B', 'other');
  expect(readHelpSource('alice', 'help-A', false)).toBeUndefined();
  await open('B');
  expect(readHelpSource('alice', 'help-B', false)).toMatchObject({ messageIds: ['other'] });
  act(() => {
    store.set(sideChatAtom, null);
    store.set(sideChatBesideAtom, { conversationId: 'A' });
  });
  update('A', 'evening');
  await open('A');
  expect(readHelpSource('alice', 'help-A', false)).toMatchObject({ messageIds: ['evening'] });
});
test('failed open can retry and a late response cannot take a slot given to a different pane', async () => {
  const { store, entry } = setup();
  (getHelpSession as jest.Mock).mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(entry());
  await screen.findByRole('alert');
  let done!: (value: unknown) => void;
  (getHelpSession as jest.Mock).mockReturnValueOnce(
    new Promise((resolve) => {
      done = resolve;
    }),
  );
  fireEvent.click(entry());
  await act(async () => {
    store.set(sideChatRequestAtom, null);
    done({ conversationId: 'help-A' });
  });
  expect(fetchConversationRecord).not.toHaveBeenCalled();
  expect(store.get(sideChatAtom)).toBeNull();
  expect(entry()).toBeEnabled();
});
