import { memo } from 'react';
import { useMessageContext } from '@librechat/chat/react';
import { clickHouseToolInfo } from '@librechat/chat/clickhouse';
import { WEBSITE_PREPARE, WEBSITE_PREVIEW } from 'librechat-data-provider';
import { Part as ChatPart, extendPartRenderers, partRenderers } from '@librechat/chat/components';
import type { StoredContentPart, TAttachment } from 'librechat-data-provider';
import type { PartRenderers } from '@librechat/chat/components';
/** Registers the key dialog and recovery actions an error part draws through the host. */
import '~/components/Messages/Content/Error/register';
import useAskAnswerMode from '~/hooks/Input/useAskAnswerMode';
import { useChatApprovalHost } from './ApprovalContext';
import { setAppApprovalHooks } from './Parts/slots';
import HelpReceiptView from '../../help/Receipt';
import WebsiteResult from '../../WebsiteResult';
import './toolCallSlots';

/** A paused question or tool call resumes through the chat's approval host, and a question can
 *  move into this app's composer. */
setAppApprovalHooks({
  useApprovalResumeHost: useChatApprovalHost,
  useAskAnswerMode,
});

/** The chat package's renderers: this app draws every part with them, and the tools of a ClickHouse
 *  server with the package's card for them. */
function HelpReceipt({ output }: { output?: string }) {
  const { conversationId } = useMessageContext();
  return <HelpReceiptView conversationId={conversationId} output={output} />;
}

export const renderers: PartRenderers = extendPartRenderers({
  matchToolInfo: clickHouseToolInfo(),
  // The composer owns the website summary and its one-time publish/cancel controls.
  wrapTool(card, props) {
    const { name, approval, output } = props.toolCall;
    if (approval && !output && (name === WEBSITE_PREPARE || name === WEBSITE_PREVIEW)) return card;
    return partRenderers().wrapTool?.(card, props);
  },
  tools: {
    help_submit_feedback: ({ toolCall }) => <HelpReceipt output={toolCall.output ?? undefined} />,
    [WEBSITE_PREVIEW]: ({ toolCall }) => <WebsiteResult output={toolCall.output} />,
    garden_website_sample: ({ toolCall }) => <WebsiteResult output={toolCall.output} />,
    garden_website_status: ({ toolCall }) => <WebsiteResult output={toolCall.output} />,
    [WEBSITE_PREPARE]: ({ toolCall }) => <WebsiteResult output={toolCall.output} />,
  },
});

type PartProps = {
  part?: StoredContentPart;
  isLast?: boolean;
  isSubmitting: boolean;
  showCursor: boolean;
  isCreatedByUser: boolean;
  attachments?: TAttachment[];
  hideAttachments?: boolean;
  onToolExpand?: () => void;
};

/** One content part, drawn with the chat package's renderers. */
const Part = memo(function Part(props: PartProps) {
  return <ChatPart {...props} renderers={renderers} />;
});
Part.displayName = 'Part';

export default Part;
