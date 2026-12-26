import { useEffect, useRef, useState, useLayoutEffect } from 'react';
import { cn } from '@librechat/client';
import { HelpCircle } from 'lucide-react';
import { useStore, useAtomValue } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { Constants, QueryKeys } from 'librechat-data-provider';
import { sideChatAtom, sideChatBesideAtom, sideChatRequestAtom } from '@librechat/chat/react';
import type { HelpSourceSelection, TMessage } from 'librechat-data-provider';
import { applyDraftApproval, fetchConversationRecord } from '~/utils/draftApproval';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext, useLocalize } from '~/hooks';
import { getHelpSession } from './useHelpSession';
import { registerHelpOrigin } from './entry';
import { currentWorkSource } from './Source';
type Point = { x: number; y: number };
type Layout = Point & { dock: 'left' | 'right' | null };
const key = 'garden-help-layout-v1';
const viewport = () => ({
  width: window.visualViewport?.width ?? innerWidth,
  height: window.visualViewport?.height ?? innerHeight,
  top: window.visualViewport?.offsetTop ?? 0,
});
function constrain(value?: Layout): Layout {
  const v = viewport();
  let width = v.width < 640 ? 48 : 144;
  if (v.width < 640 && value?.dock) width = 44;
  let x = Math.max(8, Math.min(value?.x ?? v.width - width - 16, v.width - width - 8));
  if (value?.dock === 'left') x = 0;
  else if (value?.dock === 'right') x = v.width - width;
  return {
    x,
    y: Math.max(
      8,
      Math.min(
        value?.y ?? v.height - (v.width < 640 ? 188 : 80),
        v.height - (v.width < 640 ? 188 : 80),
      ),
    ),
    dock: value?.dock ?? null,
  };
}
function storedLayout(): Layout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      value &&
      Number.isFinite(value.x) &&
      Number.isFinite(value.y) &&
      [null, 'left', 'right'].includes(value.dock)
    )
      return constrain(value);
  } catch {
    /* Browser storage is an optional layout preference. */
  }
  return constrain();
}

export default function HelpMount({
  conversationId,
  leafId,
  messages,
}: {
  conversationId?: string | null;
  leafId?: string;
  messages: TMessage[] | null;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { data: config } = useGetStartupConfig();
  const [layout, setLayout] = useState(storedLayout);
  const [view, setView] = useState(viewport);
  const opener = useRef<HTMLButtonElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    start: Layout;
    next: Layout;
    moved: boolean;
    pointerId: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const store = useStore();
  const client = useQueryClient();
  const side = useAtomValue(sideChatAtom);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [origin, setOrigin] = useState<{
    id: string;
    work: string;
    selection?: HelpSourceSelection;
  }>();
  const work = conversationId && conversationId !== Constants.NEW_CONVO ? conversationId : '';
  const opened = side?.conversation.gardenHelp === true;
  const blank = useRef<string>();
  const previous = useRef(false);
  const attempt = useRef<object>();
  useLayoutEffect(() => {
    setOrigin(undefined);
    setBusy(false);
    setFailed(false);
    blank.current = undefined;
    return () => {
      if (attempt.current && store.get(sideChatRequestAtom) === attempt.current)
        store.set(sideChatRequestAtom, null);
      attempt.current = undefined;
    };
  }, [store, work, user?.id]);

  useLayoutEffect(() => {
    if (!origin || !user?.id || origin.work !== work) return;
    return registerHelpOrigin(
      user.id,
      origin.id,
      () =>
        origin.selection ??
        (work ? currentWorkSource({ conversationId: work, leafId, messages }) : undefined),
    );
  }, [work, user?.id, origin, leafId, messages]);

  const show = async (selection?: HelpSourceSelection) => {
    const beside = store.get(sideChatBesideAtom);
    if (!user?.id || attempt.current) return;
    if (!beside || (beside.conversationId && beside.conversationId !== conversationId)) {
      setFailed(true);
      return;
    }
    const token = {};
    attempt.current = token;
    setBusy(true);
    setFailed(false);
    store.set(sideChatRequestAtom, token);
    const wanted = () =>
      store.get(sideChatRequestAtom) === token && store.get(sideChatBesideAtom) === beside;
    try {
      const query: Record<string, string> = work
        ? { work }
        : { thread: (blank.current ??= crypto.randomUUID()) };
      const session = await getHelpSession(user.id, new URLSearchParams(query).toString());
      if (!wanted()) return;
      const id = session.conversationId;
      const record = await client.fetchQuery([QueryKeys.conversation, id], (ctx) =>
        fetchConversationRecord(client, id, ctx),
      );
      if (!wanted()) return;
      if (!record || record.conversationId !== id || !record.gardenHelp)
        throw new Error('INVALID_HELP_CHAT');
      setOrigin({ id, work, selection });
      store.set(sideChatAtom, { conversation: applyDraftApproval(client, record) });
    } catch {
      if (wanted()) setFailed(true);
    } finally {
      if (store.get(sideChatRequestAtom) === token) store.set(sideChatRequestAtom, null);
      if (attempt.current === token) {
        attempt.current = undefined;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    const open = (event: Event) => {
      const source = (event as CustomEvent<HelpSourceSelection>).detail;
      if (source?.kind === 'settings') void show(source);
    };
    window.addEventListener('garden-help-open', open);
    return () => window.removeEventListener('garden-help-open', open);
  });
  useEffect(() => {
    if (previous.current && !opened && side === null)
      opener.current?.focus({ preventScroll: true });
    previous.current = opened;
  }, [opened, side]);
  const persist = (next: Layout) => {
    setLayout(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Layout failure does not interrupt chat. */
    }
  };
  useEffect(() => {
    const resize = () => {
      setView(viewport());
      setLayout((old) => constrain(old));
    };
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('scroll', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('scroll', resize);
    };
  }, []);

  if (!config?.gardenHelp || opened || new URLSearchParams(location.search).has('gardenHelp'))
    return null;
  const mobile = view.width < 640;
  const label = busy ? 'com_ui_loading' : 'com_ui_help_name';
  const docked = mobile && layout.dock != null;
  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || drag.current) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      start: layout,
      next: layout,
      moved: false,
      pointerId: event.pointerId,
    };
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const origin = drag.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    const dx = event.clientX - origin.x,
      dy = event.clientY - origin.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) origin.moved = true;
    if (!origin.moved) return;
    origin.next = constrain({ x: origin.start.x + dx, y: origin.start.y + dy, dock: null });
    setLayout(origin.next);
  };
  const onPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    const origin = drag.current;
    if (!origin || origin.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!origin.moved) return;
    suppressClick.current = true;
    // Suppress only the click synthesized by a launcher drag.
    setTimeout(() => {
      suppressClick.current = false;
    }, 0);
    let dock: Layout['dock'] = null;
    if (mobile && (event.clientX <= 12 || origin.next.x <= 12)) dock = 'left';
    else if (mobile && (event.clientX >= view.width - 12 || origin.next.x + 48 >= view.width - 12))
      dock = 'right';
    persist(constrain({ ...origin.next, dock }));
  };
  const dragProps = {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: () => {
      if (drag.current) setLayout(drag.current.start);
      drag.current = null;
    },
  };
  let launcherWidth = mobile ? 48 : 144;
  if (docked) launcherWidth = 44;
  return (
    <>
      <div
        className="fixed z-50 flex items-center"
        style={{ left: layout.x, top: view.top + layout.y }}
      >
        {failed && (
          <span
            role="alert"
            className="bg-surface-primary text-text-primary absolute end-0 bottom-full mb-1 w-44 rounded-lg p-2 text-sm shadow"
          >
            {localize('com_ui_help_unavailable')}
          </span>
        )}
        <button
          disabled={busy}
          aria-busy={busy}
          ref={opener}
          type="button"
          title={localize('com_ui_help_move')}
          aria-label={localize('com_ui_help_name')}
          style={{
            width: launcherWidth,
            height: docked ? 64 : 48,
          }}
          className="garden-help-launcher border-border-light bg-surface-primary text-text-primary focus-visible:outline-border-heavy relative flex touch-none items-center justify-center gap-2 rounded-full border text-sm focus-visible:outline focus-visible:outline-2"
          {...dragProps}
          onClick={(event) => {
            if (event.detail !== 0 && suppressClick.current) {
              suppressClick.current = false;
              return;
            }
            suppressClick.current = false;
            void show();
          }}
        >
          {docked && (
            <span
              aria-hidden="true"
              className={cn(
                'bg-surface-tertiary absolute top-0 flex h-16 w-6 items-center justify-center rounded-xl text-xl',
                layout.dock === 'left' ? 'left-0' : 'right-0',
              )}
            >
              ?
            </span>
          )}
          {!docked && <HelpCircle aria-hidden="true" className={mobile ? 'size-6' : 'size-4'} />}
          {!docked && !mobile && localize(failed ? 'com_ui_retry' : label)}
        </button>
      </div>
    </>
  );
}
