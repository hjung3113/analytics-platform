// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { resetCatalog, resetImports } from '@ap/menu-log-knowledge/mock';
import { DetailPanelSlotProvider } from '@ap/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ACTIONS, MOCK_DIRECTORY, MOCK_ENDPOINTS } from '../mock-assembly';

const path = '/log-dev/log-knowledge-catalog';
const hint = '여기에 엑셀 범위를 붙여넣으세요';
const samples = 'Preview Maker\tEtch\tPreview Model 1\nPreview Maker\tEtch\tPreview Model 2';
const previousRole = getRole();
let restoreGeometry: () => void;
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  resetCatalog();
  resetImports();
  setRole('admin');
  restoreGeometry = stubCompactTableGeometry(1200);
});
afterEach(() => { cleanup(); restoreGeometry(); setRole(previousRole); window.history.replaceState(null, '', '/'); });

async function open(address = path) {
  const adapter = createMockAdapter({
    registry, permissions: registry.permissions, latency: 0, equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, people: MOCK_DIRECTORY,
  });
  const commands = vi.spyOn(adapter, 'menuAction');
  window.history.replaceState(null, '', address);
  const matched = registry.matchRoute(path);
  if (!matched?.menu.component) throw new Error(`No catalog screen for ${path}`);
  const Screen = matched.menu.component;
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES}><DetailPanelSlotProvider>
    <Suspense fallback={null}><Screen params={matched.params} /></Suspense>
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, { timeout: 8_000 }));
  return commands;
}

function paste(target: HTMLElement, value: string) {
  fireEvent.paste(target, { clipboardData: { getData: (type: string) => type === 'text/plain' ? value : '' } });
}

it.each([path, `${path}?variant=b`])('always opens the catalog paste grid at %s', async address => {
  await open(address);
  const grid = screen.getByRole('table', { name: '붙여넣을 목록' });
  expect(within(grid).getByRole('textbox', { name: '1 · 설비사명' })).toBe(screen.getByPlaceholderText(hint));
  expect(screen.queryByRole('button', { name: '표로 편집' })).toBeNull();
});

it('keeps 검사 pressable, focuses the first invalid cell and politely reports the distinct row count', async () => {
  const commands = await open();
  paste(screen.getByPlaceholderText(hint), '\tEtch\t\nMaker\tEtch\tModel\n\tEtch\tOther');
  const grid = screen.getByRole('table', { name: '붙여넣을 목록' });
  const invalid = within(grid).getByRole('textbox', { name: '1 · 설비사명' });
  const check = screen.getByRole<HTMLButtonElement>('button', { name: '검사' });
  expect(check.disabled).toBe(false);
  expect(check.getAttribute('aria-disabled')).not.toBe('true');
  check.focus();
  fireEvent.click(check);
  expect(document.activeElement).toBe(invalid);
  const summary = screen.getByText(/^2개 행에 오류가 있습니다/);
  expect(summary.getAttribute('aria-live')).toBe('polite');
  expect(commands).not.toHaveBeenCalled();
});

it('links invalid cells to the inline error below their row', async () => {
  await open();
  paste(screen.getByPlaceholderText(hint), 'Preview Maker\tEtch\tPreview Model 1\n\tEtch\tPreview Model 2');

  const grid = screen.getByRole('table', { name: '붙여넣을 목록' });
  const invalid = within(grid).getByRole('textbox', { name: '2 · 설비사명' });
  const rowError = within(grid).getByText('설비사명: 값을 입력해 주세요.');
  expect(invalid.getAttribute('aria-describedby')).toBe(rowError.id);
  expect(invalid.closest('tr')?.nextElementSibling?.contains(rowError)).toBe(true);
  expect(screen.queryByPlaceholderText(hint)).toBeNull();
});

it('goes directly from a clean check to the summary', async () => {
  const commands = await open();
  paste(screen.getByPlaceholderText(hint), samples);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));

  const apply = await screen.findByRole('button', { name: '적용' });
  expect(screen.getByRole('heading', { name: '4. 적용 결과' })).toBeTruthy();
  expect(screen.getByText('아직 아무것도 저장되지 않았습니다')).toBeTruthy();
  expect(screen.getByText(/새로 추가 2행 · 변경 0행.*건너뜀 0 · 오류 제외 0 · 그대로 0행/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '다음 단계' })).toBeNull();
  expect(commands.mock.calls.map(([request]) => request.action)).toEqual(['logKnowledge.importPaste', 'logKnowledge.importValidate']);
  fireEvent.click(apply);
  expect(await screen.findByText('적용했습니다')).toBeTruthy();
});

it.each([
  ['Korean', '설비사명\t공정명\t모델명'],
  ['English', 'vendor_name\tprocess_names\tmodel_name'],
])('asks for data rows when the paste contains only the %s template header', async (_language, header) => {
  const commands = await open();
  paste(screen.getByPlaceholderText(hint), header);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));

  expect(screen.getByText('목록을 붙여넣거나 CSV 파일을 열면 검사할 수 있습니다.')).toBeTruthy();
  expect(commands).not.toHaveBeenCalled();
});

it('stages and applies data rows only when a pasted range includes template headers', async () => {
  const commands = await open();
  const first = 'Preview Maker\tEtch\tPreview Model 1';
  const second = 'Preview Maker\tEtch\tPreview Model 2';
  paste(screen.getByPlaceholderText(hint), `설비사명\t공정명\t모델명\n${first}\nvendor_name\tprocess_names\tmodel_name\n${second}`);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));

  const apply = await screen.findByRole('button', { name: '적용' });
  expect(commands.mock.calls[0]?.[0].input).toEqual({ text: `설비사명\t공정명\t모델명\n${first}\n${second}` });
  fireEvent.click(apply);
  expect(await screen.findByText('적용했습니다')).toBeTruthy();
});

it('stages an alias header range in legacy grid order without its repeated headers', async () => {
  const commands = await open();
  const first = 'Preview Maker\tEtch\tPreview Model 1';
  const second = 'Preview Maker\tEtch\tPreview Model 2';
  paste(screen.getByPlaceholderText(hint), `제조사\t공정\t모델\n${first}\nvendor_name\tprocess_names\tmodel_name\n${second}`);

  const grid = screen.getByRole('table', { name: '붙여넣을 목록' });
  expect(within(grid).getAllByRole('columnheader').map(header => header.textContent)).toEqual(['설비사명필수', '공정명', '모델명필수']);
  expect(within(grid).getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }).value).toBe('Preview Model 1');
  expect(within(grid).getByRole<HTMLInputElement>('textbox', { name: '2 · 공정명' }).value).toBe('Etch');
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  await screen.findByRole('button', { name: '적용' });
  expect(commands.mock.calls[0]?.[0].input).toEqual({ text: `설비사명\t공정명\t모델명\n${first}\n${second}` });
});

it.each([
  ['TSV', 'text/plain', '설비사명\t모델명\t공정명\nMaker\tModel\tEtch'],
  ['HTML', 'text/html', '<table><tr><th>vendor_name</th><th>model_name</th><th>process_names</th></tr><tr><td>Maker</td><td>Model</td><td>Etch</td></tr></table>'],
])('rejects out-of-order %s headers without overwriting or staging the draft', async (_format, mime, range) => {
  const commands = await open();
  const maker = screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' });
  fireEvent.change(maker, { target: { value: 'Keep Maker' } });
  fireEvent.change(screen.getByRole('textbox', { name: '1 · 모델명' }), { target: { value: 'Keep Model' } });
  fireEvent.paste(maker, { clipboardData: { getData: (type: string) => type === mime ? range : '' } });

  expect(maker.value).toBe('Keep Maker');
  expect(screen.getByText(/공정명.*열 순서/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  expect(commands).not.toHaveBeenCalled();
});

it('stages the visible single-line values and omits the absent process column', async () => {
  const commands = await open();
  paste(screen.getByPlaceholderText(hint), 'vendor_name\tmodel_name\n"Preview\nMaker"\tPreview Model 1');

  const grid = screen.getByRole('table', { name: '붙여넣을 목록' });
  expect(within(grid).getByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }).value).toBe('Preview Maker');
  expect(within(grid).queryByRole('columnheader', { name: '공정명' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  await screen.findByRole('button', { name: '적용' });
  expect(commands.mock.calls[0]?.[0].input).toEqual({ text: '설비사명\t모델명\nPreview Maker\tPreview Model 1' });
});

it.each([
  ['text/plain', '제조사\tNotes\t모델\nMaker\tMemo\tModel'],
  ['text/html', '<table><tr><th>Notes</th><th>모델</th><th>제조사</th></tr><tr><td>Memo</td><td>Model</td><td>Maker</td></tr></table>'],
])('preserves the existing grid and names the extra column in a %s paste', async (mime, range) => {
  const commands = await open();
  const maker = screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' });
  const model = screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' });
  fireEvent.change(maker, { target: { value: 'Keep Maker' } });
  fireEvent.change(model, { target: { value: 'Keep Model' } });
  fireEvent.paste(maker, { clipboardData: { getData: (type: string) => type === mime ? range : '' } });
  expect(screen.getByText(/Notes.*CSV 파일로/)).toBeTruthy();
  expect([maker.value, model.value]).toEqual(['Keep Maker', 'Keep Model']);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  expect(commands).not.toHaveBeenCalled();
});

it('enforces the data-row cap even when the pasted header changes the grid columns', async () => {
  const commands = await open();
  const sheet = (count: number) => ['vendor_name\tmodel_name',
    ...Array.from({ length: count }, (_, i) => `Maker\tModel ${i + 1}`)].join('\n');
  paste(screen.getByPlaceholderText(hint), sheet(1001));
  expect(screen.getByText(/1[,.]?000.*파일로 첨부/)).toBeTruthy();
  expect(screen.getByPlaceholderText(hint)).toBeTruthy();
  expect(commands).not.toHaveBeenCalled();
  paste(screen.getByPlaceholderText(hint), sheet(1000));
  const table = screen.getByRole('table', { name: '붙여넣을 목록' });
  expect(within(table).queryByRole('columnheader', { name: '공정명' })).toBeNull();
  expect(table.querySelectorAll('tbody tr')).toHaveLength(1000);
  expect(table.querySelector<HTMLInputElement>('tbody tr:last-child td:nth-child(2) input')?.value).toBe('Model 1000');
});

it('shows mock validation errors in the plan before applying', async () => {
  const commands = await open();
  const row = 'Preview Maker\tEtch\tPreview Model 1';
  paste(screen.getByPlaceholderText(hint), `${row}\n${row}`);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));

  expect(await screen.findByRole('heading', { name: '2. 검사 결과' })).toBeTruthy();
  expect(await screen.findByText(/붙여넣은 목록에 같은 설비사·모델이 이미 있습니다/)).toBeTruthy();
  expect(commands.mock.calls.map(([request]) => request.action)).toEqual(['logKnowledge.importPaste', 'logKnowledge.importValidate']);
});

it('restores the edited grid when returning to the paste step', async () => {
  const commands = await open();
  const name = 'Preview "Maker"';
  fireEvent.change(screen.getByRole('textbox', { name: '1 · 설비사명' }), { target: { value: name } });
  fireEvent.change(screen.getByRole('textbox', { name: '1 · 모델명' }), { target: { value: 'Preview Model 1' } });
  fireEvent.click(screen.getByRole('button', { name: '검사' }));

  await screen.findByRole('heading', { name: '4. 적용 결과' });
  expect(commands.mock.calls[0]?.[0].input).toEqual({ text: '설비사명\t공정명\t모델명\n"Preview ""Maker"""\t\tPreview Model 1' });
  fireEvent.click(screen.getByRole('button', { name: '이전' }));
  fireEvent.click(screen.getByRole('button', { name: '다시 붙여넣기' }));
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }).value).toBe(name);
});
