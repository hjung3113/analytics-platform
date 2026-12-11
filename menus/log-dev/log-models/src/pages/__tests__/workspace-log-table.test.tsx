// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RoundWorkspace } from '@ap/contracts';
import type { Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { I18nProvider } from '@ap/kernel';
import { WorkspaceLogTable } from '../WorkspaceLogs';

const { read } = vi.hoisted(() => ({ read: vi.fn(() => ({ status: 'loading', data: null })) }));
vi.mock('../lifecycleApi', () => ({ lifecycleApi: { useRead: read } }));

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

function show() {
  render(<I18nProvider><WorkspaceLogTable ui={ui as Presentation} round={round} /></I18nProvider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('renders each file result and locale-formatted line count', () => {
  show();
  for (const [index, label] of ['대기', '통과', '실패', '미확인'].entries()) {
    expect(within(screen.getAllByRole('row')[index]!).getByText(label)).toBeTruthy();
  }
  expect(screen.getAllByText('1,000')).toHaveLength(4);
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
