/**
 * The id of the window's live tab (ADR-0190): one small `sessionStorage` value per person, so a reload of the window finds it again.
 * With one tab nothing else is needed at startup, so this imports nothing.
 */
const newId = () => {
  try { return `t${crypto.randomUUID().slice(0, 8)}`; } catch { return `t${Math.random().toString(36).slice(2, 10)}`; }
};

/** Where `sessionStorage` is blocked the id is new on each call, and the caller keeps it for as long as the document lives. */
export function windowTabId(userId: string): string {
  const key = `platform:tab:${userId}`;
  try {
    const held = sessionStorage.getItem(key);
    if (held) return held;
  } catch { /* blocked storage */ }
  const id = newId();
  try { sessionStorage.setItem(key, id); } catch { /* blocked storage */ }
  return id;
}
