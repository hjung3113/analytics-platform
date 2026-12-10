/// <reference types="@testing-library/jest-dom" />
// WP-5b-1 item 6: a URL pasted over selected text makes a link on the surfaces that have links; a disallowed scheme does not.
import { act, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { clipboard, mountEditor } from './clipboard-helpers';

const start = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see the guide here' }] }] } as const;
const marks = (editor: Awaited<ReturnType<typeof mountEditor>>['editor']) => JSON.stringify(editor.getJSON());

describe('a URL pasted over a selection', () => {
  it.each(['comment', 'voc-description'] as const)('makes a link on %s', async surface => {
    const { editor } = await mountEditor(surface, start as never);
    act(() => { editor.commands.setTextSelection({ from: 9, to: 14 }); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'https://example.com/guide' }) });
    expect(marks(editor)).toContain('"type":"link"');
    expect(marks(editor)).toContain('"href":"https://example.com/guide"');
    expect(editor.getText()).toBe('see the guide here');
  });

  it.each(['comment', 'voc-description'] as const)('does not make a link from a javascript: URL on %s', async surface => {
    const { editor } = await mountEditor(surface, start as never);
    act(() => { editor.commands.setTextSelection({ from: 9, to: 14 }); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'javascript:alert(1)' }) });
    expect(marks(editor)).not.toContain('"type":"link"');
    expect(marks(editor)).not.toContain('href');
  });
});
