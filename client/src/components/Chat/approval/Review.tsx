import { memo, useCallback } from 'react';
import { useAtomValue } from 'jotai';
import { HELP_SUBMIT_TOOL, WEBSITE_PUBLISH, WEBSITE_SHARE } from 'librechat-data-provider';
import {
  ApprovalResumeHostProvider,
  pendingApprovalActionFamily,
  useComposerOverlay,
} from '@librechat/chat/react';
import {
  ToolApproval,
  PendingToolApprovalButton as PackageButton,
  PendingToolApprovalPanel as PackagePanel,
} from '@librechat/chat/components';
import type { ApprovalRequestRenderProps } from '@librechat/chat/components';
import type { Agents } from 'librechat-data-provider';
import type { RefObject } from 'react';
import { useChatApprovalHost } from '~/components/Chat/Messages/Content/ApprovalContext';
import HelpApproval from '../help/Approval';
import { useLocalize } from '~/hooks';
import Once from './Once';

/**
 * The app's review panel: package chrome, with this app's decision controls in each card. The
 * panel's Continue button resumes through the host, which only this app can build from
 * the active conversation.
 */
export const PendingToolApprovalPanel = memo(function PendingToolApprovalPanel({
  conversationId,
  triggerRef,
}: {
  conversationId: string;
  /** The composer toggle that reopens the panel; collapsing returns focus to it. */
  triggerRef?: RefObject<HTMLButtonElement>;
}) {
  const localize = useLocalize();
  const host = useChatApprovalHost();
  const pending = useAtomValue(pendingApprovalActionFamily(conversationId));
  const fixedApproval =
    pending?.payload.type === 'tool_approval' &&
    pending.payload.action_requests.length === 1 &&
    [HELP_SUBMIT_TOOL, WEBSITE_PUBLISH, WEBSITE_SHARE].includes(
      pending.payload.action_requests[0].name,
    );
  const renderRequest = useCallback(
    (props: ApprovalRequestRenderProps) => <ToolApproval {...props} surface="composer" />,
    [],
  );
  if (fixedApproval) {
    return (
      <FixedReview
        conversationId={conversationId}
        pending={pending as Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload }}
      />
    );
  }

  return (
    <ApprovalResumeHostProvider host={host}>
      <PackagePanel
        conversationId={conversationId}
        triggerRef={triggerRef}
        localize={localize}
        renderRequest={renderRequest}
      />
    </ApprovalResumeHostProvider>
  );
});

function FixedReview({
  conversationId,
  pending,
}: {
  conversationId: string;
  pending: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
}) {
  useComposerOverlay(conversationId, true);
  const localize = useLocalize();
  const request = pending.payload.action_requests[0];
  if (request.name === HELP_SUBMIT_TOOL) return <HelpApproval pending={pending} />;
  const share = request.name === WEBSITE_SHARE;
  const args = request.arguments;
  const error = localize('com_ui_website_unavailable');
  if (
    pending.conversationId !== conversationId ||
    typeof args !== 'object' ||
    typeof args?.version !== 'string' ||
    !args.version ||
    typeof args.summary !== 'string' ||
    !args.summary.trim()
  ) {
    return <p role="alert">{error}</p>;
  }
  return (
    <Once
      pending={pending}
      title={localize(share ? 'com_ui_website_share' : 'com_ui_website_publish')}
      label={localize('com_ui_website_changes')}
      error={error}
    >
      {share && <p>{localize('com_ui_website_public_notice')}</p>}
      <p className="break-words whitespace-pre-wrap">{args.summary}</p>
      <p className="text-text-secondary break-all">
        {localize('com_ui_website_version', { 0: args.version })}
      </p>
      <p className="text-text-secondary">{localize('com_ui_website_expiry')}</p>
    </Once>
  );
}

/** The composer toggle that opens the review panel. */
export const PendingToolApprovalButton = memo(function PendingToolApprovalButton({
  conversationId,
  triggerRef,
}: {
  conversationId: string;
  triggerRef?: RefObject<HTMLButtonElement>;
}) {
  const localize = useLocalize();
  return (
    <PackageButton conversationId={conversationId} triggerRef={triggerRef} localize={localize} />
  );
});
