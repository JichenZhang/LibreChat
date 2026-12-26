import type { HelpSourceSelection, HelpTurnContext, TMessage } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export type WorkSource = {
  conversationId?: string | null;
  leafId?: string;
  messages: TMessage[] | null;
};
export function currentWorkSource(
  work: WorkSource,
  choices: Record<string, 'metadata' | 'content'> = {},
): HelpSourceSelection | undefined {
  const byId = new Map((work.messages ?? []).map((item) => [item.messageId, item]));
  const ids: string[] = [];
  let current = work.leafId;
  while (current && byId.has(current) && ids.length < 16 && !ids.includes(current)) {
    ids.unshift(current);
    current = byId.get(current)?.parentMessageId ?? undefined;
  }
  if (!ids.length || !work.conversationId) return;
  return {
    kind: 'chat',
    conversationId: work.conversationId,
    messageIds: ids,
    attachments: ids.flatMap((id) =>
      (byId.get(id)?.files ?? []).flatMap((file) => {
        if (!file.file_id) return [];
        const choice = choices[`${id}/${file.file_id}`];
        return choice
          ? [{ messageId: id, fileId: file.file_id, content: choice === 'content' }]
          : [];
      }),
    ),
  };
}

export default function HelpSource({ messages }: { messages: TMessage[] | null }) {
  const localize = useLocalize();
  const message = messages?.findLast((item) => item.isCreatedByUser);
  const binding = message?.metadata?.gardenHelpContext as HelpTurnContext | undefined;
  if (!message || !binding || binding.status === 'none') return null;
  const { context } = binding;
  if (context?.selection?.kind === 'chat') return null;
  return (
    <details key={message.messageId} className="text-text-secondary my-2 px-3 text-sm">
      <summary className="min-h-11 cursor-pointer break-words">
        {localize(
          binding.status === 'unavailable'
            ? 'com_ui_help_source_error'
            : 'com_ui_help_message_context',
        )}{' '}
        · {message.text.slice(0, 48)}
      </summary>
      {context && (
        <>
          <p>{context.label}</p>
          <p>{context.captured_at}</p>
          {context.evidence.map((item) => (
            <pre key={item.source.id} className="font-sans break-words whitespace-pre-wrap">
              {item.text ?? item.name}
            </pre>
          ))}
        </>
      )}
    </details>
  );
}
