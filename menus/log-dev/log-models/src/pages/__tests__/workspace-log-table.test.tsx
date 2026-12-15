// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RoundLogEntryPreview, RoundWorkspace } from '@ap/contracts';
import type { Presentation, ReadState } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { I18nProvider } from '@ap/kernel';
import { WorkspaceLogTable } from '../WorkspaceLogs';

const { read } = vi.hoisted(() => ({ read: vi.fn<() => ReadState<RoundLogEntryPreview>>() }));
vi.mock('../lifecycleApi', () => ({ protectedLifecycleApi: { useRead: read } }));

type Round = RoundWorkspace['rounds'][number];
const id = '14470000-0000-4000-8000-000000393313';
const name = 'log-2026-11-03T00.gz';
const hash = 'a1b2c3d4'.repeat(8);
const fileRef = `${id}#${name}`;
const round = {
  id,
  roundLogFiles: { rows: (['pending', 'pass', 'fail', 'unconfirmed'] as const).map((result, index) => ({
    fileRef: index === 2 ? fileRef : `${id}#${index}`, entryName: index === 2 ? name : `synthetic-${index}.gz`,
    contentSha256: hash, lineCount: 1000, result, deleted: false, firstFailure: index === 2 ? { line: 2, ruleId: 'synthetic' } : null,
  })) },
} as Round;

const ui = {
  table: ({ rows, columns }) => <table><tbody>{rows.map(row => <tr key={row.id}>{columns.map(column =>
    <td key={column.id}>{column.cell?.(row)}</td>)}</tr>)}</tbody></table>,
  drawer: ({ body }) => <section>{body}</section>,
} satisfies Partial<Presentation>;

function table(target: Round) {
  return <I18nProvider><WorkspaceLogTable ui={ui as Presentation} round={target} /></I18nProvider>;
}

function show(target: Round = round) {
  return render(table(target));
}

function pending(): ReadState<RoundLogEntryPreview> {
  return { status: 'loading', data: null, retry: vi.fn() };
}

read.mockImplementation(pending);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); read.mockReset().mockImplementation(pending); });

it('renders each file result and locale-formatted line count', () => {
  show();
  for (const [entryName, label] of [
    ['synthetic-0.gz', '대기'],
    ['synthetic-1.gz', '통과'],
    [name, '실패'],
    ['synthetic-3.gz', '미확인'],
  ] as const) {
    const row = screen.getByText(entryName).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText(label)).toBeTruthy();
  }
  expect(screen.getAllByText('1,000')).toHaveLength(4);
});

it('orders files by natural filename and keeps server order for equal names', () => {
  const unsorted = {
    id,
    roundLogFiles: {
      rows: [
        { fileRef: `${id}#a`, entryName: 'synthetic-10.gz', contentSha256: hash, lineCount: 10, result: 'pending', deleted: false, firstFailure: null },
        { fileRef: `${id}#b`, entryName: 'synthetic-2.gz', contentSha256: hash, lineCount: 20, result: 'pass', deleted: false, firstFailure: null },
        { fileRef: `${id}#c`, entryName: 'synthetic-2.gz', contentSha256: hash, lineCount: 30, result: 'unconfirmed', deleted: false, firstFailure: null },
        { fileRef: `${id}#d`, entryName: 'synthetic-1.gz', contentSha256: hash, lineCount: 40, result: 'fail', deleted: false, firstFailure: null },
      ],
    },
  } as Round;
  show(unsorted);
  const rows = screen.getAllByRole('row');
  expect(rows.map(row => within(row).getByText(/^synthetic-\d+\.gz$/).textContent)).toEqual([
    'synthetic-1.gz',
    'synthetic-2.gz',
    'synthetic-2.gz',
    'synthetic-10.gz',
  ]);
  expect(within(rows[1]!).getByText('20')).toBeTruthy();
  expect(within(rows[2]!).getByText('30')).toBeTruthy();
});

it('shows the full hash on focus and copies the same full value', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('isSecureContext', true);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    show();
    const button = screen.getAllByRole('button', { name: '복사 a1b2c3d4' })[0]!;
    act(() => button.focus());
    expect((await screen.findByRole('tooltip')).textContent).toBe(hash);
    await act(async () => { fireEvent.click(button); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(hash);
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('opens an excerpt at the failing file and line', () => {
  show();
  fireEvent.click(screen.getByRole('button', { name }));
  expect(read).toHaveBeenCalledWith('roundLogEntryPreview', { roundId: id, fileRef, line: 2, limit: 5 });
});

it('reveals archive rows only for the selected file and digest', () => {
  const { rerender } = show();
  const answer: ReadState<RoundLogEntryPreview> = {
    status: 'done',
    data: {
      fileRef: `${id}#other.gz`, sha256: hash, lineCount: 1000, nextFrom: null,
      rows: [{ row: 2, cells: ['synthetic archive data'] }],
      truncated: { cells: false, columns: false }, encodingReplaced: false,
    },
    protection: { key: 'archive-read', gateClosed: false, refreshEpoch: 0, outcome: 'answered' },
    retry: vi.fn(),
  };
  read.mockReturnValue(answer);
  fireEvent.click(screen.getByRole('button', { name }));
  expect(screen.queryByText(/synthetic archive data/)).toBeNull();

  read.mockReturnValue({ ...answer, data: { ...answer.data!, fileRef, sha256: 'c0'.repeat(32) } });
  rerender(table(round));
  expect(screen.queryByText(/synthetic archive data/)).toBeNull();

  read.mockReturnValue({ ...answer, data: { ...answer.data!, fileRef } });
  rerender(table(round));
  expect(screen.getByText(/synthetic archive data/)).toBeTruthy();

  const replaced = { ...round, roundLogFiles: { ...round.roundLogFiles,
    rows: round.roundLogFiles.rows.map(row => row.fileRef === fileRef ? { ...row, contentSha256: 'c0'.repeat(32) } : row),
  } };
  rerender(table(replaced));
  expect(screen.queryByText(/synthetic archive data/)).toBeNull();
  expect(screen.getByRole('button', { name })).toBeTruthy();
});
