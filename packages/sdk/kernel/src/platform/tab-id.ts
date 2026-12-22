/**
 * The id of the window's live tab (ADR-0190): one small `sessionStorage` value per person, so a reload of the window finds it again.
 * With one tab nothing else is needed at startup, so this imports nothing.
 */
/** The ids this document has named: a person keeps theirs for as long as it lives, also where `sessionStorage` is blocked or gets cleared. */
const named = new Map<string, string>();

const newId = () => {
  try { return `t${crypto.randomUUID().slice(0, 8)}`; } catch { return `t${Math.random().toString(36).slice(2, 10)}`; }
};

export function windowTabId(userId: string): string {
  const key = `platform:tab:${userId}`;
  try {
    const held = sessionStorage.getItem(key);
    if (held) {
      named.set(userId, held);
      return held;
    }
  } catch { /* blocked storage */ }
  const id = named.get(userId) ?? newId();
  named.set(userId, id);
  try { sessionStorage.setItem(key, id); } catch { /* blocked storage */ }
  return id;
}
