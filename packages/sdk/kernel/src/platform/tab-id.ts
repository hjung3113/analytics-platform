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

function read(userId: string): WindowTab | undefined {
  try {
    const tab = sessionStorage.getItem(tabKey(userId));
    if (tab) return { tab, at: sessionStorage.getItem(addressKey(userId)) };
  } catch { /* blocked storage */ }
  return known.get(userId);
}

/** Says which tab the window shows; `at` is its address while the person has several, else null. */
export function keepWindowTab(userId: string, tab: string, at: string | null): void {
  const held = read(userId);
  if (held?.tab !== tab || held.at !== at) write(userId, { tab, at });
}

function write(userId: string, { tab, at }: WindowTab) {
  known.set(userId, { tab, at });
  try {
    sessionStorage.setItem(tabKey(userId), tab);
    if (at === null) sessionStorage.removeItem(addressKey(userId)); else sessionStorage.setItem(addressKey(userId), at);
  } catch { /* blocked storage */ }
}

export const hasSeveralTabs = (userId: string): boolean => read(userId)?.at != null;

/**
 * The tab a document opens `address` in when the history entry names none of the person's own. With one tab it is that one. With several
 * it is the shown one only at the address it showed, as after a login; any other address, such as a pasted link, gets a new tab and
 * overwrites none. `addsHidden`: the link names conditions that the address of a shown tab never says, so it is another one.
 */
export function openingTab(userId: string, address: string, addsHidden: boolean): string {
  const held = read(userId);
  const same = held && (held.at === null || (held.at === address && !addsHidden));
  const opened = same ? held : { tab: newId(), at: held ? address : null };
  write(userId, opened);
  return opened.tab;
}
