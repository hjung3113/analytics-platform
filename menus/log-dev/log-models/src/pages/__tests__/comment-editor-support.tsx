import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RichEditor } from '@ap/ui';

function Loaded({ onLoad }: { onLoad: () => void }) {
  useEffect(onLoad, [onLoad]);
  return null;
}

/**
 * Mounts the real comment editor once and resolves when it is live. Its code is a lazy chunk that React keeps for the rest
 * of the file, so call this in `beforeAll`: otherwise the first wait for the editor inside a test also pays for the import (#4079).
 */
export async function loadCommentEditor(): Promise<void> {
  let fail: (error: unknown) => void = () => {};
  const root = createRoot(document.createElement('div'), { onUncaughtError: error => fail(error) });
  try {
    await new Promise<void>((resolve, reject) => {
      fail = reject;
      root.render(<RichEditor surface="comment" toolbar={editor => editor && <Loaded onLoad={resolve} />} />);
    });
  } finally {
    root.unmount();
  }
}
