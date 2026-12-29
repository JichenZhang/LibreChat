import { Button } from '@librechat/client';
import { useComposerOverlay } from '@librechat/chat/react';
import { HELP_SUBMIT_TOOL, WEBSITE_SHARE } from 'librechat-data-provider';
import type { Agents } from 'librechat-data-provider';
import { useApprovalContext, useResumeSubmit } from '../Messages/Content/ApprovalContext';
import useHelpMaterial from '../help/Approval';
import { useLocalize } from '~/hooks';

// Compact only known Garden selections. Preserve unfamiliar formats and the exact approval text.
function previewChanges(summary: string) {
  const changes: string[] = [];
  for (const line of summary.split('；')) {
    const item = /^(品牌 Logo|案例|首页轮播) · [0-9a-f]{12} ((?:[^「」]|「[^「」]*」)+)$/.exec(
      line,
    );
    if (!item) return summary;
    changes.push(item[1] + ' ' + item[2].replace(/(换图) SHA-256 [0-9a-f]{64}$/, '$1'));
  }
  return changes.join('\n');
}

export default function Once({
  conversationId,
  pending,
  request,
}: {
  conversationId: string;
  pending: Agents.PendingAction;
  request: Agents.ToolApprovalRequest;
}) {
  useComposerOverlay(conversationId, true);
  const localize = useLocalize();
  const { setDecision, getStatus } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const { actionId } = pending;
  const { name, arguments: args, tool_call_id: callId } = request;
  const status = getStatus(actionId);
  const locked = ['submitting', 'submitted', 'expired'].includes(status);
  const decide = (decision: 'approve' | 'reject') => {
    setDecision(actionId, callId, { tool_call_id: callId, decision, scope: 'once' });
    submitToolApproval(actionId);
  };

  const help = name === HELP_SUBMIT_TOOL;
  const share = name === WEBSITE_SHARE;
  const error = localize(help ? 'com_ui_help_unavailable' : 'com_ui_website_unavailable');
  const material = useHelpMaterial(help ? request : undefined);
  const title = help
    ? localize('com_ui_help_submit')
    : localize(share ? 'com_ui_website_share' : 'com_ui_website_publish');
  const { version, summary } = typeof args === 'object' && args ? args : {};
  const website =
    !help &&
    pending.conversationId === conversationId &&
    typeof version === 'string' &&
    !!version &&
    typeof summary === 'string' &&
    !!summary.trim();
  if (!material && !website) return <p role="alert">{error}</p>;
  const changes = website && share ? previewChanges(summary) : undefined;
  return (
    <section
      aria-label={title}
      className="border-border-light bg-surface-primary text-text-primary absolute bottom-24 z-10 flex max-h-[calc(100dvh-7rem)] w-full flex-col overflow-hidden rounded-xl border p-4 text-base"
    >
      <div
        className="min-h-0 flex-1 space-y-3 overflow-y-auto"
        tabIndex={0}
        role="region"
        aria-label={localize(help ? 'com_ui_help_material' : 'com_ui_website_changes')}
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        {material}
        {website && (
          <>
            <p>
              {localize(share ? 'com_ui_website_public_notice' : 'com_ui_website_publish_notice')}
            </p>
            <p className="break-words whitespace-pre-wrap">{changes ?? summary}</p>
            <details className="text-text-secondary text-sm break-all">
              <summary className="cursor-pointer">{localize('com_ui_details')}</summary>
              {changes && changes !== summary && <p className="whitespace-pre-wrap">{summary}</p>}
              <p>{localize('com_ui_website_version', { 0: version })}</p>
            </details>
            <p className="text-text-secondary text-sm">{localize('com_ui_website_expiry')}</p>
          </>
        )}
      </div>
      {(status === 'error' || status === 'expired') && <p role="alert">{error}</p>}
      <div className="mt-3 flex shrink-0 flex-wrap gap-2">
        <Button
          className="min-h-11"
          disabled={locked}
          variant="submit"
          onClick={() => decide('approve')}
        >
          {status === 'submitting' ? localize('com_ui_submitting') : title}
        </Button>
        <Button className="min-h-11" disabled={locked} onClick={() => decide('reject')}>
          {localize(share ? 'com_ui_website_skip' : 'com_ui_cancel')}
        </Button>
      </div>
    </section>
  );
}
