import React from 'react';
import { RecoilRoot } from 'recoil';
import { ContentTypes } from 'librechat-data-provider';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  activeGenerationCreatedAtByConvoId,
  pendingApprovalActionFamily,
} from '@librechat/chat/react';
import type { Agents, StoredContentPart } from 'librechat-data-provider';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import ApprovalProvider from '~/components/Chat/Messages/Content/ApprovalContext';
import { ChatContext } from '~/Providers/ChatContext';
import messages from '~/locales/en/translation.json';
import { PendingToolApprovalPanel } from '../Review';
import Part from '../../Messages/Content/Part';

const mockApprovalMutate = jest.fn();

jest.mock('~/components/Messages/Content/Error/register', () => ({}));
jest.mock('../../Messages/Content/toolCallSlots', () => ({}));
jest.mock('~/hooks/Input/useAskAnswerMode', () => jest.fn());

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  /** The approval card in each row is the chat package's, which localizes through this module. */
  useLocalize: () => jest.requireMock<{ useLocalize: () => unknown }>('~/hooks').useLocalize(),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string | number, string | number>) => {
    if (key === 'com_ui_review_actions') return `Review ${values?.[0]} actions`;
    if (key.startsWith('com_ui_website_') || key === 'com_ui_details') {
      return jest
        .requireActual<Record<string, string>>('~/locales/en/translation.json')
        [key].replace('{{0}}', String(values?.[0]));
    }
    return key;
  },
}));

jest.mock('~/data-provider', () => ({
  useSubmitToolApprovalMutation: () => ({ mutate: mockApprovalMutate }),
  useSubmitAskAnswerMutation: () => ({ mutate: jest.fn() }),
}));

jest.mock('~/store/agents', () => ({
  useGetEphemeralAgent: () => () => undefined,
}));

const getEphemeralAgent = jest.fn(() => ({ mcp: ['server'] }));

const chatContextValue = {
  conversation: {
    conversationId: 'conversation-1',
    endpoint: 'agents',
    agent_id: 'agent-1',
    model: 'model-1',
  },
  getMessages: () => [],
  setMessages: jest.fn(),
} as unknown as React.ContextType<typeof ChatContext>;

const pendingAction: Agents.PendingAction = {
  actionId: 'action-1',
  streamId: 'stream-1',
  conversationId: 'conversation-1',
  createdAt: 1000,
  payload: {
    type: 'tool_approval',
    action_requests: [
      {
        name: 'create_file',
        source: 'librechat_code',
        tool_call_id: 'call-1',
        arguments: { path: 'src/new.ts', content: 'export const value = 1;' },
      },
      {
        name: 'bash_tool',
        source: 'librechat_code',
        tool_call_id: 'call-2',
        arguments: { command: 'npm test -- new' },
      },
    ],
    review_configs: [
      {
        action_name: 'create_file',
        tool_call_id: 'call-1',
        allowed_decisions: ['approve', 'reject'],
      },
      {
        action_name: 'bash_tool',
        tool_call_id: 'call-2',
        allowed_decisions: ['approve', 'reject'],
      },
    ],
  },
};

function singleAction(name: string, args: Record<string, unknown>): Agents.PendingAction {
  return {
    ...pendingAction,
    payload: {
      type: 'tool_approval',
      action_requests: [{ name, tool_call_id: 'call', arguments: args }],
      review_configs: [
        { action_name: name, tool_call_id: 'call', allowed_decisions: ['approve', 'reject'] },
      ],
    },
  };
}

function renderReview(
  store: ReturnType<typeof createStore>,
  pending: Agents.PendingAction,
  children = <PendingToolApprovalPanel conversationId="conversation-1" />,
) {
  store.set(pendingApprovalActionFamily('conversation-1'), pending);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <JotaiProvider store={store}>
          <ChatSettingsContext.Provider value={{ ...defaultChatSettings, getEphemeralAgent }}>
            <ChatContext.Provider value={chatContextValue}>
              <ApprovalProvider pendingAction={pending}>{children}</ApprovalProvider>
            </ChatContext.Provider>
          </ChatSettingsContext.Provider>
        </JotaiProvider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

describe('app composer review panel', () => {
  test('a single decision inside a Help pane resumes only its own action', async () => {
    const store = createStore();
    const id = 'help-A';
    const side = {
      ...chatContextValue!,
      index: 3,
      conversation: { ...chatContextValue!.conversation!, conversationId: id, gardenHelp: true },
    };
    const pending = {
      ...singleAction('help_submit_feedback', {
        package_json: JSON.stringify({
          shared: { title: 'Synthetic only' },
          summary: {},
          evidence: [],
        }),
      }),
      conversationId: id,
      actionId: 'help-action',
    };
    store.set(pendingApprovalActionFamily(id), pending);
    renderReview(
      store,
      pendingAction,
      <ChatContext.Provider value={side}>
        <ApprovalProvider pendingAction={pending}>
          <PendingToolApprovalPanel conversationId={id} />
        </ApprovalProvider>
      </ChatContext.Provider>,
    );
    expect(await screen.findByText('Synthetic only')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_help_submit' }));
    expect(mockApprovalMutate).toHaveBeenCalledTimes(1);
    expect(mockApprovalMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: id,
        actionId: 'help-action',
        decisions: [
          expect.objectContaining({
            tool_call_id: 'call',
            decision: 'approve',
            scope: 'once',
          }),
        ],
      }),
      expect.any(Object),
    );
    expect(store.get(pendingApprovalActionFamily('conversation-1'))).toBe(pendingAction);
  });

  const revision = { version: 'v4', summary: 'Replace logo' };

  test.each([
    ['garden_website_publish', messages.com_ui_website_publish, 'approve'],
    ['garden_website_publish', 'com_ui_cancel', 'reject'],
    ['garden_website_share', messages.com_ui_website_share, 'approve'],
    ['garden_website_share', messages.com_ui_website_skip, 'reject'],
  ])('the %s card sends only one %s for the displayed revision', (name, button, decision) => {
    const store = createStore();
    const share = name === 'garden_website_share';
    const { version } = revision;
    const pending = singleAction(name, revision);
    const part: StoredContentPart = {
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        id: 'call',
        name: share ? 'garden_website_preview' : 'garden_website_prepare',
        args: share ? { draft: version } : { version },
        approval: { actionId: pending.actionId, allowed_decisions: ['approve', 'reject'] },
      },
    };
    renderReview(
      store,
      pending,
      <>
        <Part part={part} isSubmitting={false} showCursor={false} isCreatedByUser={false} />
        <PendingToolApprovalPanel conversationId="conversation-1" />
      </>,
    );
    expect(screen.getByText('Replace logo')).toBeVisible();
    expect(screen.getByText(/v4/)).not.toBeVisible();
    expect(screen.getByRole('heading')).toHaveTextContent(
      share ? messages.com_ui_website_share : messages.com_ui_website_publish,
    );
    if (share) {
      expect(screen.getByText(messages.com_ui_website_public_notice)).toBeVisible();
      expect(screen.queryByText(messages.com_ui_website_publish)).toBeNull();
    } else {
      expect(screen.getByText(messages.com_ui_website_publish_notice)).toBeVisible();
      expect(screen.queryByText(messages.com_ui_website_share)).toBeNull();
    }
    expect(screen.getByText(messages.com_ui_website_expiry)).toBeVisible();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    const submit = screen.getByRole('button', { name: button });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(mockApprovalMutate).toHaveBeenCalledTimes(1);
    expect(mockApprovalMutate.mock.calls[0][0]).toMatchObject({
      conversationId: 'conversation-1',
      actionId: pending.actionId,
      decisions: [{ tool_call_id: 'call', decision, scope: 'once' }],
    });
  });

  test('the preview shows every change and lets the editor inspect the exact selection before deciding', () => {
    const summary =
      '案例 · 5ca2c8956933 标题「新标题」 说明「换图」 第2位；品牌 Logo · 569eaf2df867 换图 SHA-256 ' +
      'f'.repeat(64);
    renderReview(createStore(), singleAction('garden_website_share', { ...revision, summary }));
    expect(screen.getByText('案例 标题「新标题」 说明「换图」 第2位 品牌 Logo 换图')).toBeVisible();
    expect(screen.getByText(summary)).not.toBeVisible();
    fireEvent.click(screen.getByText(messages.com_ui_details));
    expect(screen.getByText(summary)).toBeVisible();
    expect(screen.getByText(/v4/)).toBeVisible();
    expect(mockApprovalMutate).not.toHaveBeenCalled();
  });

  test.each([
    { version: '', summary: 'Replace logo' },
    { version: 'v4', summary: ' ' },
    { version: 'v4', summary: 'Replace logo', conversationId: 'other' },
  ])('cannot confirm an incomplete or foreign card %j', ({ conversationId, ...args }) => {
    const pending = singleAction('garden_website_publish', args);
    renderReview(createStore(), {
      ...pending,
      conversationId: conversationId ?? pending.conversationId,
    });
    expect(screen.getByRole('alert')).toHaveTextContent(messages.com_ui_website_unavailable);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a stale decision cannot be retried or reversed on the old card', () => {
    const pending = singleAction('garden_website_publish', revision);
    renderReview(createStore(), pending);
    fireEvent.click(screen.getByRole('button', { name: messages.com_ui_website_publish }));
    act(() => mockApprovalMutate.mock.calls[0][1].onError({ response: { status: 409 } }));
    expect(screen.getByRole('alert')).toHaveTextContent(messages.com_ui_website_unavailable);
    expect(screen.getByRole('button', { name: messages.com_ui_website_publish })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_cancel' })).toBeDisabled();
    expect(mockApprovalMutate).toHaveBeenCalledTimes(1);
  });

  test('Continue sends the whole batch with the conversation fields through the app host', async () => {
    const jotaiStore = createStore();
    jotaiStore.set(activeGenerationCreatedAtByConvoId('conversation-1'), 1000);
    renderReview(jotaiStore, pendingAction);

    await screen.findByRole('region', { name: 'Review 2 actions' });
    const approvals = screen.getAllByRole('button', { name: 'com_ui_approve' });
    fireEvent.click(approvals[0]);
    fireEvent.click(approvals[1]);
    const submit = screen.getByRole('button', { name: 'com_ui_continue' });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(mockApprovalMutate).toHaveBeenCalledTimes(1);
    expect(mockApprovalMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conversation-1',
        generationCreatedAt: 1000,
        endpoint: 'agents',
        agent_id: 'agent-1',
        model: 'model-1',
        ephemeralAgent: { mcp: ['server'] },
        actionId: 'action-1',
        decisions: [
          expect.objectContaining({ tool_call_id: 'call-1', decision: 'approve' }),
          expect.objectContaining({ tool_call_id: 'call-2', decision: 'approve' }),
        ],
      }),
      expect.any(Object),
    );
  });
});
