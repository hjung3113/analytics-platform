import { useEffect, useState } from 'react';
import { layoutRevision, validateLayout } from '@eqv/core';
import { TopViewer } from '@eqv/renderer';
import { ViewerZoomControls } from '@eqv/ui';
import { useMessages } from '@ap/kernel';
import { VIEWER_MESSAGES } from './viewer-messages';

/** Structural props: the host hands the Revision it read; this body checks it before drawing anything. */
export type ModelTopViewProps = { layoutId: string; revision: string; document: unknown };

/** Fixed drawing height of a profile section (CSS px); the width follows the section. */
export const MODEL_TOPVIEW_HEIGHT = 320;
const FALLBACK_WIDTH = 720;
/** Korean copy of the disclosure and the mismatch line, for checks that read the default language. */
export const DISCLOSURE = VIEWER_MESSAGES.disclosure.ko;
export const MISMATCH_TEXT = VIEWER_MESSAGES.revisionMismatch.ko;

type Checked = { status: 'checking' } | { status: 'error' } | { status: 'ok'; layout: Extract<ReturnType<typeof validateLayout>, { ok: true }>['layout'] };

/** Width of the element, following resizes; the viewer takes CSS px and has no observer of its own. */
function useWidth(node: HTMLElement | null): number {
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useEffect(() => {
    if (!node) return;
    const read = () => { const w = Math.floor(node.clientWidth); if (w > 0) setWidth(w); };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return width;
}

export default function ModelTopViewBody({ layoutId, revision, document }: ModelTopViewProps) {
  const m = useMessages(VIEWER_MESSAGES);
  const [checked, setChecked] = useState<{ key: string; value: Checked }>({ key: '', value: { status: 'checking' } });
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const width = useWidth(host);
  const key = `${layoutId}|${revision}`;
  useEffect(() => {
    let live = true;
    const result = validateLayout(document);
    if (!result.ok) { setChecked({ key, value: { status: 'error' } }); return; }
    void layoutRevision(result.layout).then(
      hash => { if (live) setChecked({ key, value: hash === revision ? { status: 'ok', layout: result.layout } : { status: 'error' } }); },
      () => { if (live) setChecked({ key, value: { status: 'error' } }); },
    );
    return () => { live = false; };
  }, [key, revision, document]);
  // A result for another Revision is never shown for this one.
  const state: Checked = checked.key === key ? checked.value : { status: 'checking' };
  return <div className="min-w-0 overflow-hidden rounded-md border border-border-subtle bg-surface-card" data-testid="model-topview">
    {state.status === 'checking' && <p role="status" className="break-keep bg-surface-sunken px-3 py-4 text-sm text-text-secondary">{m('revisionChecking')}</p>}
    {state.status === 'error' && <p role="alert" className="break-keep bg-surface-sunken px-3 py-4 text-sm text-text-danger-label">{m('revisionMismatch')}</p>}
    {state.status === 'ok' && <div ref={setHost} className="min-w-0 overflow-hidden">
      <TopViewer layout={state.layout} width={width} height={MODEL_TOPVIEW_HEIGHT}
        renderControls={controls => <ViewerZoomControls controls={controls} labels={{ zoomIn: m('zoomIn'), zoomOut: m('zoomOut'), fit: m('fit') }} />} />
    </div>}
    <p className="break-keep border-t border-border-subtle px-3 py-2 text-xs font-medium text-text-secondary">{m('disclosure')}</p>
  </div>;
}
