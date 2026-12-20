import { memo, useCallback } from 'react';
import { useAtomValue } from 'jotai';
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
  const helpApproval =
    pending?.payload.type === 'tool_approval' &&
    pending.payload.action_requests.length === 1 &&
    pending.payload.action_requests[0].name === 'help_submit_feedback';
  const renderRequest = useCallback(
    (props: ApprovalRequestRenderProps) => <ToolApproval {...props} surface="composer" />,
    [],
  );
  if (helpApproval) {
    return (
      <HelpReview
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

function HelpReview({
  conversationId,
  pending,
}: {
  conversationId: string;
  pending: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
}) {
  useComposerOverlay(conversationId, true);
  return <HelpApproval pending={pending} />;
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
