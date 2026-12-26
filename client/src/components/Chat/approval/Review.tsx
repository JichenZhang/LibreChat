import { memo, useCallback } from 'react';
import { useAtomValue } from 'jotai';
import { HELP_SUBMIT_TOOL, WEBSITE_PUBLISH, WEBSITE_SHARE } from 'librechat-data-provider';
import { ApprovalResumeHostProvider, pendingApprovalActionFamily } from '@librechat/chat/react';
import {
  ToolApproval,
  PendingToolApprovalButton as PackageButton,
  PendingToolApprovalPanel as PackagePanel,
} from '@librechat/chat/components';
import type { ApprovalRequestRenderProps } from '@librechat/chat/components';
import type { RefObject } from 'react';
import { useChatApprovalHost } from '~/components/Chat/Messages/Content/ApprovalContext';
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
  const requests = pending?.payload.type === 'tool_approval' ? pending.payload.action_requests : [];
  const renderRequest = useCallback(
    (props: ApprovalRequestRenderProps) => <ToolApproval {...props} surface="composer" />,
    [],
  );
  if (pending && requests.length === 1) {
    const [request] = requests;
    if ([HELP_SUBMIT_TOOL, WEBSITE_PUBLISH, WEBSITE_SHARE].includes(request.name)) {
      return <Once conversationId={conversationId} pending={pending} request={request} />;
    }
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
