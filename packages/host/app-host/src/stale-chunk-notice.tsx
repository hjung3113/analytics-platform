import { createRoot, type Root } from 'react-dom/client';
import { isChunkLoadFailure } from '@ap/kernel/host';
import { Alert, AlertDescription, AlertTitle, Button } from '@ap/ui';

/** Fixed copy, `@ap/ui` only; no error text, URL or stack (same rule as `StartupFailure`). */
function StaleChunkNotice({ onReload }: { onReload: () => void }) {
  return (
    <div className="pointer-events-auto flex flex-col gap-2 rounded-md bg-surface-card shadow-lg">
      <Alert>
        <AlertTitle>새 버전이 배포되었습니다</AlertTitle>
        <AlertDescription>작성 중인 내용이 있으면 먼저 저장한 뒤 새로 고쳐 주세요.</AlertDescription>
      </Alert>
      <Button type="button" onClick={onReload}>새로 고침</Button>
    </div>
  );
}

let uninstall: (() => void) | null = null;
let ahead = 0;
const aheadFailures = new Set<{ error: unknown }>();
/** Downloads already counted: menus can share one (a chart engine), and it still fails with one event. */
const counted = new WeakSet<Promise<unknown>>();

/**
 * Runs downloads made ahead of need. Their own failures show no notice: whatever needs the code loads it again and reports its own.
 * Vite sends one event per failed import, and imports that wait on the same stylesheet fail with the same error object. So each failed
 * download here accounts for one event with its error; any event beyond that comes from code that is needed now and shows the notice.
 * The event comes before the rejection, so a failure still unmatched a task later had no event and is dropped.
 */
export function downloadAhead(start: () => readonly Promise<unknown>[] | undefined): void {
  let downloads: readonly Promise<unknown>[];
  try { downloads = start() ?? []; } catch { return; }
  for (const download of downloads) {
    if (counted.has(download)) continue;
    counted.add(download);
    ahead += 1;
    void download.then(
      () => { ahead -= 1; },
      (error: unknown) => {
        ahead -= 1;
        const failure = { error };
        aheadFailures.add(failure);
        setTimeout(() => { aheadFailures.delete(failure); });
      },
    );
  }
}

/** Drops the installed listeners and the notice (the next `installStaleChunkNotice` does this first, so the handler is installed once). */
export function removeStaleChunkNotice(): void { uninstall?.(); uninstall = null; }

/**
 * After a deploy the old page's lazy chunks 404. `vite:preloadError` (a failed preload) and an `unhandledrejection` of a chunk-load failure
 * show one non-blocking notice with a reload button. It never reloads by itself: a draft being written would be lost. A failure a boundary
 * catches (menu screen, shell region) is handled by that boundary and rejects nothing, so it gets no second notice.
 */
export function installStaleChunkNotice(reload: () => void = () => window.location.reload()): () => void {
  removeStaleChunkNotice();
  let host: HTMLElement | null = null;
  let root: Root | null = null;
  let removed = false;
  const show = () => {
    if (host !== null) return;
    host = document.createElement('div');
    host.setAttribute('data-stale-chunk-notice', '');
    host.className = 'pointer-events-none fixed inset-x-0 bottom-4 z-[100] mx-auto w-full max-w-sm px-4';
    document.body.append(host);
    root = createRoot(host);
    root.render(<StaleChunkNotice onReload={reload} />);
  };
  // Never `preventDefault()` here: Vite then rethrows the original import rejection, which the nearest boundary needs to recognise a chunk failure (a prevented event makes the import resolve to `undefined` and the lazy slot's retry then fails for good).
  const onPreloadError = (event: Event) => {
    if (ahead === 0 && aheadFailures.size === 0) { show(); return; }
    // Vite sends the event before it rejects the import with the same error: look once the rejection has reached `downloadAhead`.
    const error = (event as Event & { payload?: unknown }).payload;
    setTimeout(() => {
      const early = [...aheadFailures].find(failure => failure.error === error);
      if (early) aheadFailures.delete(early);
      else if (!removed) show();
    });
  };
  const onRejection = (event: Event) => { if (isChunkLoadFailure((event as PromiseRejectionEvent).reason)) show(); };
  window.addEventListener('vite:preloadError', onPreloadError);
  window.addEventListener('unhandledrejection', onRejection);
  uninstall = () => {
    removed = true;
    window.removeEventListener('vite:preloadError', onPreloadError);
    window.removeEventListener('unhandledrejection', onRejection);
    root?.unmount();
    host?.remove();
    root = null;
    host = null;
  };
  return removeStaleChunkNotice;
}
