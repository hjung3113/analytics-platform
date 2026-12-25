import { useId, useState } from 'react';
import { useI18n } from '@ap/kernel';
import { Input } from '@ap/ui';
import { Reasons, reveal } from './Setting';
import { T } from './text';
import type { ColorDraft } from './useColorDraft';

/** The one colour a person picks; the others follow from it. A refused colour stays in the field with every reason. */
export function OwnColor({ draft }: { draft: ColorDraft }) {
  const { tx } = useI18n();
  const id = useId();
  const [left, setLeft] = useState(false);
  const { text, color, type, drag, settle } = draft;
  // An unfinished value is no mistake until the person leaves the field or has filled it.
  const reasons = draft.reasons ?? (left || text.length >= 7 ? [T.hexReason] : []);
  const refused = reasons.length > 0;
  return <div className="grid gap-2">
    <div className="flex items-center gap-2">
      <input type="color" aria-label={tx(T.pick)} value={color} onChange={event => drag(event.target.value)} onBlur={settle}
        className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-border-control bg-surface-card p-1 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring" />
      <span className="w-32"><Input inputSize="toolbar" inputFont="mono" aria-label={tx(T.hex)} aria-invalid={refused || undefined} aria-describedby={refused ? id : undefined}
        maxLength={7} spellCheck={false} value={text} onChange={event => { setLeft(false); type(event.target.value); }} onBlur={() => setLeft(true)} /></span>
    </div>
    {refused && <div key={reasons.length} ref={reveal}><Reasons id={id} reasons={reasons}><p className="text-text-secondary">{tx(T.unchanged)}</p></Reasons></div>}
  </div>;
}
