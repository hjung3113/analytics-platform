import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useFileAttachmentPreview, type FileCitationDraft } from '../useFileAttachments';

afterEach(cleanup);

describe('useFileAttachmentPreview citation row focus (#5063)', () => {
  it('moves focus to next and previous citation chip when removing citations', async () => {
    const file = { id: 'f1', name: 'a.csv', sizeBytes: 10 };
    const initial: FileCitationDraft = {
      citations: [
        { file, reference: { attachmentId: 'f1', sheet: null, rowFrom: 1, rowTo: 2, sha256: 'a'.repeat(64), delimiter: ',' } },
        { file, reference: { attachmentId: 'f1', sheet: null, rowFrom: 3, rowTo: 4, sha256: 'a'.repeat(64), delimiter: ',' } },
        { file, reference: { attachmentId: 'f1', sheet: null, rowFrom: 5, rowTo: 6, sha256: 'a'.repeat(64), delimiter: ',' } },
      ],
      overLimit: false,
    };
    function Harness() {
      const [draft, updateDraft] = useState<FileCitationDraft | null>(initial);
      const preview = useFileAttachmentPreview({
        files: [{ id: 'f1', fileName: 'a.csv', sizeBytes: 10 }],
        canCite: true,
        draft,
        updateDraft,
        fetchPreview: async () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' }),
      });
      return preview.composer(false);
    }
    render(<I18nProvider><Harness /></I18nProvider>);
    const removes = () => screen.getAllByRole('button', { name: '인용 제거' });
    const mid = removes()[1]!;
    const third = removes()[2]!;
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(third);

    const first = removes()[0]!;
    third.focus();
    await act(async () => { fireEvent.click(third); });
    expect(document.activeElement).toBe(first);
  });
});
