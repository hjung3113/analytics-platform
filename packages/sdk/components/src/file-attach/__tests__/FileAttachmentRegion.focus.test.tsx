import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { afterEach, expect, it } from 'vitest';
import { useFileAttachmentPreview, type FileCitationDraft } from '../useFileAttachments';

afterEach(cleanup);

type Composer = ReturnType<typeof useFileAttachmentPreview>['composer'];
const file = { id: 'f1', name: 'a.csv', sizeBytes: 10 };
const citation = (rowFrom: number) => ({ file, reference: { attachmentId: 'f1', sheet: null, rowFrom, rowTo: rowFrom + 1, sha256: 'a'.repeat(64), delimiter: ',' as const } });

/** One component keeps the draft, and hands the chips to another part of the screen, which draws them in a commit of its own. */
function createSlot() {
  let composer: Composer | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => composer,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish: (next: Composer) => { composer = next; for (const listener of listeners) listener(); },
  };
}
function Drawn({ slot }: { slot: ReturnType<typeof createSlot> }) {
  return useSyncExternalStore(slot.subscribe, slot.get)?.(false) ?? null;
}
function Owner({ slot }: { slot: ReturnType<typeof createSlot> | null }) {
  const [draft, updateDraft] = useState<FileCitationDraft | null>({ citations: [citation(1), citation(3), citation(5)], overLimit: false });
  const { composer } = useFileAttachmentPreview({
    files: [{ id: 'f1', fileName: 'a.csv', sizeBytes: 10 }], canCite: true, draft, updateDraft,
    fetchPreview: async () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' }),
  });
  useLayoutEffect(() => { slot?.publish(composer); }, [slot, composer]);
  return slot ? null : composer(false);
}

it.each(['the component that keeps the draft', 'another part of the screen'])('removing a citation goes to the next one, else the previous one, where %s draws them (#5063)', async drawer => {
  const slot = drawer === 'another part of the screen' ? createSlot() : null;
  render(<I18nProvider><Owner slot={slot} />{slot && <Drawn slot={slot} />}</I18nProvider>);
  const removes = () => screen.getAllByRole('button', { name: '인용 제거' });
  const [first, middle, last] = removes();
  middle!.focus();
  await act(async () => { fireEvent.click(middle!); });
  expect(removes()).toHaveLength(2);
  expect(document.activeElement === last).toBe(true);
  await act(async () => { fireEvent.click(last!); });
  expect(document.activeElement === first).toBe(true);
});
