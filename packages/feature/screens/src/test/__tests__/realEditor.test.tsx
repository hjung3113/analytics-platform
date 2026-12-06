// The bubble menu debounces its update by 250 ms and its destroy() leaves that timer running (@tiptap/extension-bubble-menu
// 3.23.5). A timer still pending when the file's jsdom is torn down throws `document is not defined` (#3283).

import { HELLO_WORLD_DOC, RealEditorHarness, useEditorTimerCleanup, useJsdomRangeGeometry } from '../realEditor';
import type { TipTapEditor } from '../../ui/index';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('real editor harness cleanup', () => {
  useJsdomRangeGeometry();
  useEditorTimerCleanup();

  const fromBubbleMenu: string[] = [];
  afterEach(() => vi.restoreAllMocks());

  it('leaves a bubble-menu update pending at the end of a test', async () => {
    let editor: TipTapEditor | null = null;
    render(<RealEditorHarness surface="voc-description" value={HELLO_WORLD_DOC} onEditor={(e) => { editor = e; }} renderToolbar={() => null} />);
    await waitFor(() => expect(editor).not.toBeNull());
    const live = editor as unknown as TipTapEditor;
    live.commands.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    live.commands.setTextSelection({ from: 1, to: 6 });
    expect(live.view.hasFocus()).toBe(true);
  });

  it('the pending update does not run after cleanup', async () => {
    const activeElement = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement');
    vi.spyOn(Document.prototype, 'activeElement', 'get').mockImplementation(function (this: Document) {
      const stack = new Error().stack ?? '';
      if (stack.includes('extension-bubble-menu')) fromBubbleMenu.push(stack);
      return activeElement?.get?.call(this) as Element | null;
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fromBubbleMenu).toEqual([]);
  });
});
