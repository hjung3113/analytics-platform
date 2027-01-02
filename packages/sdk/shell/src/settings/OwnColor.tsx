import { useId, useState } from 'react';
import { useI18n } from '@ap/kernel';
import { ColorField } from '@ap/ui';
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
    <ColorField pickerLabel={tx(T.pick)} hexLabel={tx(T.hex)} color={color} text={text}
      invalid={refused} describedBy={refused ? id : undefined}
      onNativeInput={drag} onNativeBlur={settle}
      onText={value => { setLeft(false); type(value); }} onHexBlur={() => setLeft(true)} />
    {refused && <div key={reasons.length} ref={reveal}><Reasons id={id} reasons={reasons}><p className="text-text-secondary">{tx(T.unchanged)}</p></Reasons></div>}
  </div>;
}
