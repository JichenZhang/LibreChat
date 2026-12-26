import { useEffect, useState } from 'react';
import { Button } from '@librechat/client';
import { useLocation, useNavigate } from 'react-router-dom';
import useHelpSession from '~/components/Chat/help/useHelpSession';
import { useLocalize } from '~/hooks';

export default function HelpRoute() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const localize = useLocalize();
  const [thread] = useState(() => crypto.randomUUID());
  const source = new URLSearchParams(search);
  const entry = new URLSearchParams({ thread });
  for (const key of ['document', 'version', 'section', 'heading']) {
    const value = source.get(key);
    if (value !== null) entry.set(key, value);
  }
  const session = useHelpSession(true, entry.toString());
  const conversationId = session.data?.conversationId;
  useEffect(() => {
    if (!conversationId) return;
    navigate(`/c/${encodeURIComponent(conversationId)}?gardenHelp=1`, { replace: true });
  }, [conversationId, navigate]);
  return (
    <div className="p-4" role="status">
      <p>{localize(session.isError ? 'com_ui_help_unavailable' : 'com_ui_loading')}</p>
      {session.isError && (
        <Button onClick={() => session.refetch()}>{localize('com_ui_retry')}</Button>
      )}
    </div>
  );
}
