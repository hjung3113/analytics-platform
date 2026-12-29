// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { knowledgeRegistry } from '../../test-support';
import { EvidenceEditor } from '../ItemFormParts';
import { SubjectPicker } from '../ItemSubjects';
import { emptyEvidence, type EvidenceRow } from '../itemWriteModel';
import type { SubjectPick } from '../subjectModel';

const specQuery = {
  status: 'done' as const,
  response: { outcome: 'ok' as const, data: { modules: [], events: [] } },
  refetch: vi.fn(),
};
let spec: { status: 'done'; response: { outcome: 'ok'; data: { modules: never[]; events: never[] } | null }; refetch: () => void } = specQuery;
vi.mock('../useSubjectData', () => ({ useSubjectPickerSpec: () => spec }));

afterEach(() => { cleanup(); spec = specQuery; });

const ev = (ref: string): EvidenceRow => ({ ...emptyEvidence(), sourceRef: ref });

function EvidenceHarness({ initial }: { initial: EvidenceRow[] }) {
  const [rows, setRows] = useState(initial);
  return <I18nProvider><EvidenceEditor uid="test" rows={rows} onChange={setRows} errors={{}} /></I18nProvider>;
}

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog' });
const session = testSession(['knowledge:catalog-manage', 'knowledge:item-publish', 'platform:view']);
const adapter = testAdapter({ session: () => session });

function SubjectHarness({ initial }: { initial: SubjectPick[] }) {
  const [picks, setPicks] = useState(initial);
  return (
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <SubjectPicker modelId="m-1" picks={picks} onChange={setPicks} />
      </PlatformProvider>
    </I18nProvider>
  );
}

describe('EvidenceEditor row focus (#5063)', () => {
  it('moves focus to the next row, previous row, and add button when removing rows', async () => {
    render(<EvidenceHarness initial={[ev('r1'), ev('r2'), ev('r3')]} />);
    const mid = screen.getByRole('button', { name: '근거 2 빼기' });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '근거 2 빼기' }));

    const last = screen.getByRole('button', { name: '근거 2 빼기' });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '근거 1 빼기' }));

    const only = screen.getByRole('button', { name: '근거 1 빼기' });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '근거 추가' }));
  });
});

describe('SubjectPicker row focus (#5063)', () => {
  const picks: SubjectPick[] = [
    { kind: 'module', key: 'M1', relation: 'about' },
    { kind: 'module', key: 'M2', relation: 'about' },
    { kind: 'module', key: 'M3', relation: 'about' },
  ];

  it('moves focus to the next row, previous row, and search input when removing picks', async () => {
    render(<SubjectHarness initial={picks} />);
    const mid = screen.getByRole('button', { name: 'M2 빼기' });
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'M3 빼기' }));

    const last = screen.getByRole('button', { name: 'M3 빼기' });
    last.focus();
    await act(async () => { fireEvent.click(last); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'M1 빼기' }));

    const only = screen.getByRole('button', { name: 'M1 빼기' });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement).toBe(screen.getByLabelText('대상 검색'));
  });

  it('goes to the title of the list after the only pick where there is no search', async () => {
    spec = { ...specQuery, response: { outcome: 'ok', data: null } };
    render(<SubjectHarness initial={picks.slice(0, 1)} />);
    expect(screen.queryByLabelText('대상 검색')).toBeNull();
    const only = screen.getByRole('button', { name: 'M1 빼기' });
    only.focus();
    await act(async () => { fireEvent.click(only); });
    expect(document.activeElement === screen.getByRole('heading', { name: /선택한 대상/ })).toBe(true);
  });
});
