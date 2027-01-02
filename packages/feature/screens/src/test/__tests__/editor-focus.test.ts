import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { expect, it, vi } from 'vitest';

it('lets the real editor scroll to its selection, one frame after a focus, without an error outside the test', async () => {
  const failed = vi.fn((event: ErrorEvent) => { event.preventDefault(); });
  window.addEventListener('error', failed);
  const element = document.body.appendChild(document.createElement('div'));
  const editor = new Editor({ element, extensions: [StarterKit], content: '<p>본문</p>' });
  try {
    editor.commands.focus('end');
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    expect(editor.isFocused).toBe(true);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    editor.destroy();
    element.remove();
    window.removeEventListener('error', failed);
  }
});
