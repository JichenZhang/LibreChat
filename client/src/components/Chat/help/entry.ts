import type { HelpSourceSelection, TConversation } from 'librechat-data-provider';

type OriginWindow = Window & {
  takeGardenHelpDraft?: (child: Window, id: string) => string | undefined;
  readGardenHelpSource?: (actor: string, helpId: string) => HelpSourceSelection | undefined;
};

/** A live reader belongs to the mounted work page, not to the most recently opened tab. */
export function registerHelpOrigin(
  actor: string,
  helpId: string,
  read: () => HelpSourceSelection | undefined,
) {
  const page: OriginWindow = window;
  const reader = (user: string, id: string) =>
    user === actor && id === helpId ? read() : undefined;
  page.readGardenHelpSource = reader;
  return () => {
    if (page.readGardenHelpSource === reader) delete page.readGardenHelpSource;
  };
}

export function readHelpSource(actor: string, helpId: string, expanded: boolean) {
  try {
    const page: OriginWindow | null = expanded ? window.opener : window;
    if (!page || page.closed || page.location.origin !== location.origin) return;
    return page.readGardenHelpSource?.(actor, helpId);
  } catch {
    // The original tab navigated away or was closed.
    return undefined;
  }
}

const drafts = new WeakMap<Window, { id: string; text: string }>();

export function openHelpTab(
  conversation: Pick<TConversation, 'gardenHelp' | 'conversationId'>,
  draft: string,
) {
  const id = conversation.conversationId;
  if (!conversation.gardenHelp || !id) return;
  const tab = window.open('/c/' + encodeURIComponent(id) + '?gardenHelp=1', '_blank');
  if (!tab) return false;
  drafts.set(tab, { id, text: draft });
  const page: OriginWindow = window;
  page.takeGardenHelpDraft = (child, conversationId) => {
    const entry = drafts.get(child);
    if (!entry || entry.id !== conversationId) return;
    drafts.delete(child);
    return entry.text;
  };
  tab.focus();
  return true;
}

export function takeHelpDraft(id: string) {
  try {
    const origin: OriginWindow | null = window.opener;
    return origin?.takeGardenHelpDraft?.(window, id);
  } catch {
    return undefined;
  }
}
