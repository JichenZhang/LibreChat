import { useTurns } from '@librechat/chat/react';
import type { ChatTurnsParams } from '@librechat/chat/react';
import {
  pendingHelpEntry,
  consumeHelpEntry,
  helpContextMessageId,
} from '~/components/Chat/help/entry';
import useTurnServices from './services';

export {
  getRegenerateTargetResponseMessage,
  getRegenerateSubmissionMessages,
  getPreliminaryRegenerateResponseMessageId,
} from '@librechat/chat';

/** The package's `useTurns` over the app's services: what `useChatHelpers` runs for a pane. */
export default function useChatFunctions({
  index = 0,
  ...params
}: Omit<ChatTurnsParams, 'index'> & { index?: number }) {
  const turnsParams = { index, ...params };
  const services = useTurnServices(turnsParams);
  return useTurns(
    {
      ...turnsParams,
      setSubmission: (next) => {
        const userId = services.user?.id;
        if (
          next == null ||
          typeof next === 'function' ||
          !userId ||
          (params.conversation?.gardenHelp !== true &&
            !new URLSearchParams(location.search).has('gardenHelp'))
        ) {
          params.setSubmission(next);
          return;
        }
        const submission =
          next.isRegenerate || next.isContinued
            ? next
            : {
                ...next,
                gardenHelpSource: pendingHelpEntry(userId),
                gardenHelpContextMessageId: helpContextMessageId(userId),
              };
        params.setSubmission(submission);
        if (!submission.isRegenerate && !submission.isContinued) {
          consumeHelpEntry(userId, submission.userMessage.messageId);
        }
      },
    },
    services,
  );
}
