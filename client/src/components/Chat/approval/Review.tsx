import { memo, useCallback } from 'react';
import { ChevronDown } from 'lucide-react';
import { useAtomValue } from 'jotai';
import { Button } from '@librechat/client';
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
import type { Agents } from 'librechat-data-provider';
import type { ApprovalRequestRenderProps } from '@librechat/chat/components';
import type { ReactNode, RefObject } from 'react';
import { useChatApprovalHost } from '~/components/Chat/Messages/Content/ApprovalContext';
import { useLocalize } from '~/hooks';
import HelpApproval from '../help/Approval';

/**
 * The app's review panel: package chrome, with this app's approval card in each row. The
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
  const renderCollapse = useCallback(
    ({ onClick, label }: { onClick: () => void; label: string }) => (
      <Button
        type="button"
        variant="quiet"
        size="icon"
        aria-label={label}
        className="size-auto rounded-md p-1"
        onClick={onClick}
      >
        <ChevronDown className="size-4" aria-hidden="true" />
      </Button>
    ),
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
        renderCollapse={renderCollapse}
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
  const renderToggle = useCallback(
    ({
      ref,
      expanded,
      onClick,
      children,
    }: {
      ref?: RefObject<HTMLButtonElement>;
      expanded: boolean;
      onClick: () => void;
      children: ReactNode;
    }) => (
      <Button
        ref={ref}
        type="button"
        variant="quiet"
        size="sm"
        aria-expanded={expanded}
        aria-controls="pending-tool-approval-panel"
        onClick={onClick}
        className="h-8 gap-1.5 rounded-full px-2"
        data-testid="pending-tool-approval-button"
      >
        {children}
      </Button>
    ),
    [],
  );
  return (
    <PackageButton
      conversationId={conversationId}
      triggerRef={triggerRef}
      localize={localize}
      renderToggle={renderToggle}
    />
  );
});
