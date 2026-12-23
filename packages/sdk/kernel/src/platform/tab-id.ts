/**
 * Where a window's live tabs start (ADR-0190): one small `sessionStorage` value per person, so a reload of the window finds the tab it
 * showed. With one tab nothing else is needed at startup, so this imports nothing.
 */
/** `at`: the address the tab shows, held only while the person has several tabs; null says there is one. */
type WindowTab = { tab: string; at: string | null };
/** What this document knows: a person keeps theirs for as long as it lives, also where `sessionStorage` is blocked or gets cleared. */
const known = new Map<string, WindowTab>();

const tabKey = (userId: string) => `platform:tab:${userId}`;
/** A key of its own, so a version that knows one tab reads the id as before. */
const addressKey = (userId: string) => `platform:tab-at:${userId}`;

const newId = () => {
  try { return `t${crypto.randomUUID().slice(0, 8)}`; } catch { return `t${Math.random().toString(36).slice(2, 10)}`; }
};

function readStored(userId: string): WindowTab | undefined {
  try {
    const tab = sessionStorage.getItem(tabKey(userId));
    if (tab) return { tab, at: sessionStorage.getItem(addressKey(userId)) };
  } catch { /* blocked storage */ }
}
const read = (userId: string) => readStored(userId) ?? known.get(userId);

/** Says which tab the window shows; `at` is its address while the person has several, else null. */
export function keepWindowTab(userId: string, tab: string, at: string | null): void {
  known.set(userId, { tab, at });
  const stored = readStored(userId);
  if (stored?.tab === tab && stored.at === at) return;
  try {
    sessionStorage.setItem(tabKey(userId), tab);
    if (at === null) sessionStorage.removeItem(addressKey(userId)); else sessionStorage.setItem(addressKey(userId), at);
  } catch { /* blocked storage */ }
}

export const hasSeveralTabs = (userId: string): boolean => read(userId)?.at != null;

/**
 * The tab a document opens in when the history entry names none of the person's own; `isShown` compares its address with the one a tab
 * showed. With one tab it is that one. With several it is the shown one only at the address it showed, as after a login; any other
 * address, such as a pasted link, gets a new tab and overwrites none. It keeps nothing: `keepWindowTab` does once the tab is shown.
 */
export function openingTab(userId: string, isShown: (at: string) => boolean): string {
  const held = read(userId);
  return held && (held.at === null || isShown(held.at)) ? held.tab : newId();
}
