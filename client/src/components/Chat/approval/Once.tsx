import { useEffect } from 'react';
import { Button } from '@librechat/client';
import type { Agents } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useApprovalContext, useResumeSubmit } from '../Messages/Content/ApprovalContext';
import { useLocalize } from '~/hooks';

export default function Once({
  pending,
  title,
  label,
  error,
  children,
}: {
  pending: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
  title: string;
  label: string;
  error: string;
  children: ReactNode;
}) {
  const localize = useLocalize();
  const { registerToolCall, unregisterToolCall, setDecision, getStatus } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const request = pending.payload.action_requests[0];
  useEffect(() => {
    registerToolCall(pending.actionId, request.tool_call_id);
    return () => unregisterToolCall(pending.actionId, request.tool_call_id);
  }, [pending.actionId, request.tool_call_id, registerToolCall, unregisterToolCall]);
  const status = getStatus(pending.actionId);
  const locked = ['submitting', 'submitted', 'expired'].includes(status);
  const decide = (decision: 'approve' | 'reject') => {
    setDecision(pending.actionId, request.tool_call_id, {
      tool_call_id: request.tool_call_id,
      decision,
      scope: 'once',
    });
    submitToolApproval(pending.actionId);
  };
  return (
    <section
      aria-label={title}
      className="border-border-light bg-surface-primary text-text-primary absolute bottom-24 z-10 flex max-h-[calc(100dvh-7rem)] w-full flex-col overflow-hidden rounded-xl border p-4 text-base"
    >
      <div
        className="min-h-0 flex-1 space-y-3 overflow-y-auto"
        tabIndex={0}
        role="region"
        aria-label={label}
      >
        <h2 className="text-lg font-semibold">{title}</h2>
        {children}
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
          {localize('com_ui_cancel')}
        </Button>
      </div>
    </section>
  );
}
