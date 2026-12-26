import React from 'react';
import { render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import { registerHelpOrigin, readHelpSource, openHelpTab, takeHelpDraft } from './entry';
import HelpSource, { currentWorkSource } from './Source';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
const selected = { kind: 'chat' as const, conversationId: 'work-A', messageIds: ['one'] };
test('opening reads nothing and each send sees the live branch for that actor and Help only', () => {
  const read = jest.fn(() => selected);
  const close = registerHelpOrigin('alice', 'help-A', read);
  expect(read).not.toHaveBeenCalled();
  expect(readHelpSource('bob', 'help-A', false)).toBeUndefined();
  expect(readHelpSource('alice', 'help-B', false)).toBeUndefined();
  expect(readHelpSource('alice', 'help-A', false)).toEqual(selected);
  read.mockReturnValue({ ...selected, messageIds: ['latest'] });
  expect(readHelpSource('alice', 'help-A', false)).toMatchObject({ messageIds: ['latest'] });
  close();
  expect(readHelpSource('alice', 'help-A', false)).toBeUndefined();
});
test('settings remain separate from work and closing an older reader cannot clear the new one', () => {
  const old = registerHelpOrigin('alice', 'help-A', () => selected);
  const clear = registerHelpOrigin('alice', 'help-B', () => ({ kind: 'settings', tab: 'account' }));
  old();
  expect(readHelpSource('alice', 'help-A', false)).toBeUndefined();
  expect(readHelpSource('alice', 'help-B', false)).toEqual({ kind: 'settings', tab: 'account' });
  clear();
});
test('selection follows the visible bounded branch and excludes attachments unless explicitly selected', () => {
  const messages = [
    { messageId: 'one', parentMessageId: null, files: [{ file_id: 'private' }] },
    { messageId: 'two', parentMessageId: 'one' },
    { messageId: 'sibling', parentMessageId: 'one' },
  ] as TMessage[];
  expect(currentWorkSource({ conversationId: 'work', leafId: 'two', messages })).toEqual({
    kind: 'chat',
    conversationId: 'work',
    messageIds: ['one', 'two'],
    attachments: [],
  });
});
test('no old conversation-wide source wall; hints are historical messages with optional details', () => {
  const context = { label: 'Settings · account', evidence: [], captured_at: 'now' };
  const messages = [
    {
      conversationId: 'help',
      parentMessageId: null,
      sender: 'User',
      messageId: 'a',
      isCreatedByUser: true,
      text: 'Synthetic question',
      metadata: { gardenHelpContext: { context, status: 'captured' } },
    },
  ] as TMessage[];
  const { rerender } = render(<HelpSource messages={messages} />);
  expect(screen.getByText('Settings · account')).not.toBeVisible();
  expect(screen.getByText(/Synthetic question/)).toBeVisible();
  const previous = {
    ...context,
    selection: selected,
    evidence: [{ text: 'deleted work', source: { id: 'one' } }],
  };
  const latest = {
    ...messages[0],
    messageId: 'b',
    metadata: { gardenHelpContext: { context: previous, status: 'captured' } },
  };
  rerender(<HelpSource messages={[...messages, latest]} />);
  expect(screen.queryByText('deleted work')).toBeNull();
  expect(screen.queryByText(/Synthetic question/)).toBeNull();
  rerender(<HelpSource messages={[]} />);
  expect(screen.queryByText('Settings · account')).toBeNull();
});
test('capture failure is truthful and never displays a previous source', () => {
  render(
    <HelpSource
      messages={
        [
          {
            conversationId: 'help',
            parentMessageId: null,
            sender: 'User',
            messageId: 'b',
            isCreatedByUser: true,
            text: 'Question',
            metadata: { gardenHelpContext: { context: null, status: 'unavailable' } },
          },
        ] as TMessage[]
      }
    />,
  );
  expect(screen.getByText(/com_ui_help_source_error/)).toBeVisible();
});

test('expansion uses only the live opener and hands the draft to its destination once', () => {
  const original = window.opener;
  const open = jest.spyOn(window, 'open').mockReturnValueOnce(null).mockReturnValueOnce(window);
  const focus = jest.spyOn(window, 'focus').mockImplementation(() => {});
  const clear = registerHelpOrigin('alice', 'help-A', () => selected);
  try {
    window.opener = window;
    const chat = { conversationId: 'help-A', gardenHelp: true };
    expect(openHelpTab({ ...chat, gardenHelp: false }, '')).toBeUndefined();
    expect(openHelpTab(chat, 'keep')).toBe(false);
    expect(openHelpTab(chat, 'handoff')).toBe(true);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(takeHelpDraft('other')).toBeUndefined();
    expect(takeHelpDraft('help-A')).toBe('handoff');
    expect(takeHelpDraft('help-A')).toBeUndefined();
    expect(readHelpSource('alice', 'help-A', true)).toEqual(selected);
    clear();
    expect(readHelpSource('alice', 'help-A', true)).toBeUndefined();
    window.opener = null;
    expect(readHelpSource('alice', 'help-A', true)).toBeUndefined();
  } finally {
    clear();
    window.opener = original;
    open.mockRestore();
    focus.mockRestore();
  }
});
