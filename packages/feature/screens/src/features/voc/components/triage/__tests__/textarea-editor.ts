import type { TipTapDoc } from '@ap/ui';
import * as React from 'react';

const textOf = (doc: TipTapDoc | null | undefined) =>
  (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';

/** TipTap does not run in jsdom: a textarea holds the text of the document the composer controls. For `vi.mock('@ap/ui')`. */
export function TextareaEditor({ value, onChange }: { value?: TipTapDoc | null; onChange?: (doc: TipTapDoc) => void }) {
  return React.createElement('textarea', {
    'data-testid': 'draft-editor',
    value: textOf(value),
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
      onChange?.({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
      } as TipTapDoc),
  });
}
