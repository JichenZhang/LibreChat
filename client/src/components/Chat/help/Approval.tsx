import { useMemo } from 'react';
import type { Agents, HelpPackage, HelpSeal } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import Once from '../approval/Once';

export default function HelpApproval({
  pending,
}: {
  pending: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
}) {
  const localize = useLocalize();
  const request = pending.payload.action_requests[0];
  const parsed = useMemo(() => {
    try {
      return JSON.parse((request.arguments as unknown as HelpSeal).package_json) as HelpPackage;
    } catch {
      return null;
    }
  }, [request]);
  if (!parsed) return <p role="alert">{localize('com_ui_help_unavailable')}</p>;
  return (
    <Once
      pending={pending}
      title={localize('com_ui_help_submit')}
      label={localize('com_ui_help_material')}
      error={localize('com_ui_help_unavailable')}
    >
      <p>{localize('com_ui_help_shared')}</p>
      <h3 className="font-semibold">{parsed.shared.title}</h3>
      <p className="whitespace-pre-wrap">{parsed.shared.description}</p>
      <p>{parsed.shared.module}</p>
      <p className="whitespace-pre-wrap">{parsed.shared.expected_change}</p>
      <p>{localize('com_ui_help_private')}</p>
      <p>
        {localize('com_ui_help_urgency')}:{' '}
        {parsed.user_urgency ?? localize('com_ui_help_unspecified')}
      </p>
      <p>
        {localize('com_ui_help_ai')}:{' '}
        {parsed.ai_priority_suggestion?.level ?? localize('com_ui_help_unspecified')}{' '}
        {parsed.ai_priority_suggestion?.reason}
      </p>
      <details>
        <summary className="min-h-11 cursor-pointer">
          {localize('com_ui_help_material')} ({parsed.evidence.length})
        </summary>
        <p>{localize('com_ui_help_summary')}</p>
        <p className="whitespace-pre-wrap">
          {[parsed.summary.goal, parsed.summary.impact, parsed.summary.attempts].join('\n')}
        </p>
        {parsed.evidence.map((item, i) => (
          <div key={i} className="border-border-light my-3 border-t py-2">
            <p>
              {localize('com_ui_help_original')} · {item.source.id} · {item.source.range}
            </p>
            <pre className="font-sans break-words whitespace-pre-wrap">
              {item.text ?? item.name}
            </pre>
            {item.content_base64 && (
              <a
                className="underline"
                href={`data:application/octet-stream;base64,${item.content_base64}`}
                download={item.name}
              >
                {localize('com_ui_help_download')} · {item.media_type}
              </a>
            )}
          </div>
        ))}
      </details>
      <p>{localize('com_ui_help_independent')}</p>
    </Once>
  );
}
