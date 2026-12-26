import React from 'react';
import { RecoilRoot } from 'recoil';
import { ContentTypes } from 'librechat-data-provider';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  activeGenerationCreatedAtByConvoId,
  pendingApprovalActionFamily,
} from '@librechat/chat/react';
import type { Agents, StoredContentPart } from 'librechat-data-provider';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import ApprovalProvider from '~/components/Chat/Messages/Content/ApprovalContext';
import { ChatContext } from '~/Providers/ChatContext';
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
  Button: jest
    .requireActual('react')
    .forwardRef(
      (
        { children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>,
        ref: React.Ref<HTMLButtonElement>,
      ) => (
        <button ref={ref} {...props}>
          {children}
        </button>
      ),
    ),
  TextareaAutosize: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
    <textarea {...props} />
  ),
  TooltipAnchor: ({ render }: { render: React.ReactNode }) => render,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string | number, string | number>) => {
    const labels: Record<string, string> = {
      com_ui_review_action: 'Review 1 action',
      com_ui_review_actions: `Review ${values?.[0]} actions`,
      com_ui_review_create_file: `Create ${values?.[0]}`,
      com_ui_review_run_command: 'Run command',
      com_ui_proposed_contents: 'Proposed contents',
      com_ui_proposed_command: 'Proposed command',
      com_ui_decisions_selected: `${values?.[0]} of ${values?.[1]} decisions selected`,
      com_ui_approve: 'Approve',
      com_ui_website_version: `Version ${values?.[0]}`,
      com_ui_reject: 'Reject',
      com_ui_continue: 'Continue',
      com_ui_collapse: 'Collapse',
    };
    return labels[key] ?? key;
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

describe('app composer review panel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('a single decision inside a Help pane resumes only its own action', async () => {
    const store = createStore();
    const id = 'help-A';
    const side = {
      ...chatContextValue!,
      index: 3,
      conversation: { ...chatContextValue!.conversation!, conversationId: id, gardenHelp: true },
    };
    const pending: Agents.PendingAction = {
      ...pendingAction,
      conversationId: id,
      actionId: 'help-action',
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name: 'help_submit_feedback',
            tool_call_id: 'help-call',
            arguments: {
              package_json: JSON.stringify({
                shared: { title: 'Synthetic only' },
                summary: {},
                evidence: [],
              }),
            },
          },
        ],
        review_configs: [
          {
            action_name: 'help_submit_feedback',
            tool_call_id: 'help-call',
            allowed_decisions: ['approve', 'reject'],
          },
        ],
      },
    };
    store.set(pendingApprovalActionFamily('conversation-1'), pendingAction);
    store.set(pendingApprovalActionFamily(id), pending);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecoilRoot>
          <JotaiProvider store={store}>
            <ChatSettingsContext.Provider value={{ ...defaultChatSettings, getEphemeralAgent }}>
              <ChatContext.Provider value={chatContextValue}>
                <ApprovalProvider pendingAction={pendingAction}>
                  <ChatContext.Provider value={side}>
                    <ApprovalProvider pendingAction={pending}>
                      <PendingToolApprovalPanel conversationId={id} />
                    </ApprovalProvider>
                  </ChatContext.Provider>
                </ApprovalProvider>
              </ChatContext.Provider>
            </ChatSettingsContext.Provider>
          </JotaiProvider>
        </RecoilRoot>
      </QueryClientProvider>,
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
            tool_call_id: 'help-call',
            decision: 'approve',
            scope: 'once',
          }),
        ],
      }),
      expect.any(Object),
    );
    expect(store.get(pendingApprovalActionFamily('conversation-1'))).toBe(pendingAction);
  });
  test.each([
    ['garden_website_publish', 'com_ui_website_publish', 'approve'],
    ['garden_website_publish', 'com_ui_cancel', 'reject'],
    ['garden_website_share', 'com_ui_website_share', 'approve'],
    ['garden_website_share', 'com_ui_cancel', 'reject'],
  ])('the %s card sends only one %s for the displayed revision', async (name, button, decision) => {
    const store = createStore();
    const pending: Agents.PendingAction = {
      ...pendingAction,
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name,
            tool_call_id: 'call',
            arguments: { version: 'v4', summary: 'Replace logo' },
          },
        ],
        review_configs: [
          { action_name: name, tool_call_id: 'call', allowed_decisions: ['approve', 'reject'] },
        ],
      },
    };
    store.set(pendingApprovalActionFamily('conversation-1'), pending);
    const part: StoredContentPart = {
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        id: 'call',
        name: name === 'garden_website_share' ? 'garden_website_preview' : 'garden_website_prepare',
        args: { version: 'v4', summary: 'Replace logo' },
        approval: { actionId: pending.actionId, allowed_decisions: ['approve', 'reject'] },
      },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecoilRoot>
          <JotaiProvider store={store}>
            <ChatSettingsContext.Provider value={{ ...defaultChatSettings, getEphemeralAgent }}>
              <ChatContext.Provider value={chatContextValue}>
                <ApprovalProvider pendingAction={pending}>
                  <Part
                    part={part}
                    isSubmitting={false}
                    showCursor={false}
                    isCreatedByUser={false}
                  />
                  <PendingToolApprovalPanel conversationId="conversation-1" />
                </ApprovalProvider>
              </ChatContext.Provider>
            </ChatSettingsContext.Provider>
          </JotaiProvider>
        </RecoilRoot>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Replace logo')).toBeVisible();
    expect(screen.getByText('Version v4')).toBeVisible();
    if (name === 'garden_website_share') {
      expect(screen.getByText('com_ui_website_public_notice')).toBeVisible();
      expect(screen.queryByText('com_ui_website_publish')).toBeNull();
    }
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
  test('Continue sends the whole batch with the conversation fields through the app host', async () => {
    const jotaiStore = createStore();
    jotaiStore.set(pendingApprovalActionFamily('conversation-1'), pendingAction);
    jotaiStore.set(activeGenerationCreatedAtByConvoId('conversation-1'), 1000);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RecoilRoot>
          <JotaiProvider store={jotaiStore}>
            <ChatSettingsContext.Provider value={{ ...defaultChatSettings, getEphemeralAgent }}>
              <ChatContext.Provider value={chatContextValue}>
                <ApprovalProvider pendingAction={pendingAction}>
                  <PendingToolApprovalPanel conversationId="conversation-1" />
                </ApprovalProvider>
              </ChatContext.Provider>
            </ChatSettingsContext.Provider>
          </JotaiProvider>
        </RecoilRoot>
      </QueryClientProvider>,
    );

    await screen.findByRole('region', { name: 'Review 2 actions' });
    const approvals = screen.getAllByRole('button', { name: 'Approve' });
    fireEvent.click(approvals[0]);
    fireEvent.click(approvals[1]);
    const submit = screen.getByRole('button', { name: 'Continue' });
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
