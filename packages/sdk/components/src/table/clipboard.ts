type ClipboardPayload = { tsv: string; html: string };

/** Feature detection keeps the copy path synchronous on in-house HTTP. */
export function hasAsyncClipboard(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof navigator.clipboard?.write === 'function' && typeof ClipboardItem !== 'undefined';
}

/** Start the write during the gesture, even when a server read will fill the blobs later. */
export function writeClipboard(content: ClipboardPayload | Promise<ClipboardPayload>): Promise<void> {
  function blob(key: keyof ClipboardPayload, type: string) {
    if (!(content instanceof Promise)) return new Blob([content[key]], { type });
    const pending = content.then(payload => new Blob([payload[key]], { type }));
    // A browser that rejects the ClipboardItem may never consume its input.
    pending.catch(() => {});
    return pending;
  }
  return navigator.clipboard.write([new ClipboardItem({
    'text/plain': blob('tsv', 'text/plain'), 'text/html': blob('html', 'text/html'),
  })]);
}

/** The copy event can target the selection's node or document body. */
export function copyWithClipboardEvent({ tsv, html }: ClipboardPayload): boolean {
  let handled = false;
  function onCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData('text/plain', tsv);
    event.clipboardData.setData('text/html', html);
    event.preventDefault();
    handled = true;
  }
  document.addEventListener('copy', onCopy, true);
  try {
    return document.execCommand('copy') && handled;
  } catch {
    // The browser can refuse execCommand. Both callers announce that copying failed.
    return false;
  } finally {
    document.removeEventListener('copy', onCopy, true);
  }
}
