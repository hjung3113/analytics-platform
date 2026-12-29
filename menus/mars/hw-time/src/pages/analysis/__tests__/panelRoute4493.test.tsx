// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type MenuView } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

/**
 * The buttons with which the release saved the «Module · Motion별» chart under a second name (#4493), pressed on the rendered workspace
 * from an empty view store. There a hold kept the closed chart's name, so the chart added again got a number.
 */
let views: SavedViews;
let pins: readonly string[];
function Probe() { views = useSavedViews(); pins = usePlatform().pageParams('pins'); return null; }

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1&motionEquipment=PHOTO0105', answer,
    { savedViews: createFakeSavedViewStore([]), children: <Probe />, realWorkspace: true, showDetail: true, realChart: 'hw-current' });
  await waitFor(() => expect(views.status).toBe('ready'));
  await settle();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const chart = 'PM1 · Motion별', heldTable = '원본 표 · 선택 유지 중', table = '원본 표';
/** The tabs of the panels beyond the step's own. */
const tabs = () => screen.getAllByRole('tab').map(tab => tab.getAttribute('aria-label') ?? tab.textContent ?? '').filter(name => /Motion별|원본 표/.test(name)).sort();
async function add(name: string, pin = false) {
  const picker = within(await openPanelPicker());
  if (!picker.queryByRole('checkbox', { name: '추가하면 고정', checked: pin })) fireEvent.click(picker.getByRole('checkbox', { name: '추가하면 고정' }));
  fireEvent.click(picker.getByRole('option', { name }));
  await settle();
}
async function holdInSettings() {
  fireEvent.keyDown(await screen.findByRole('tab', { name: table }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: '패널 설정' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: table })).getByRole('radio', { name: '선택 유지' }));
  await settle();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
async function save(name: string): Promise<MenuView> {
  const result = await act(() => views.saveAs({ name, kind: 'menu-view' }));
  if (!result.ok || result.value.view.kind !== 'menu-view') throw new Error('not saved');
  return result.value.view;
}
async function open({ id }: MenuView) {
  await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
  await settle();
}
async function upAndBack() {
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  await act(async () => { window.history.back(); });
  await settle();
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drillModule')).toBe('PM1'));
}
const names = ({ panels }: MenuView) => panels?.instances.map(({ id, source }) => `${id}<${source.kind === 'declared' ? source.panel : 'chart'}>`) ?? null;
const savedPins = ({ page }: MenuView) => (page as readonly (readonly [string, string])[]).filter(([key]) => key === 'pins');
const heldInputs = ({ panels }: MenuView) => panels?.instances.flatMap(({ inputs }) => inputs.filter(({ mode }) => mode === 'hold'));
const held = (source: string) => [{ key: 'motionEquipment', from: `${source}.motionEquipment`, mode: 'hold', value: { shape: 'set', values: ['PHOTO0105'] } }];

it.each([['without the pin', false], ['with the pin', true]])('route A: the chart added again %s is saved under its own name and opens once', async (_name, pin) => {
  await add(chart); await add(table);
  await holdInSettings();
  await open(await save('first'));
  expect(tabs()).toEqual([chart, heldTable].sort());
  await upAndBack();
  expect(tabs()).toEqual([heldTable]);
  await add(chart, pin);
  const second = await save('second');
  expect(names(second)?.sort()).toEqual(['held-source<moduleMotions>', 'moduleMotions<moduleMotions>', 'table<table>']);

  await open(second);
  expect(tabs()).toEqual([chart, heldTable].sort());
  expect(pins).toEqual(pin ? ['moduleMotions'] : []);
  const third = await save('third');
  expect(third.panels).toEqual(second.panels);
  expect(savedPins(third)).toEqual(pin ? [['pins', 'moduleMotions']] : []);
  expect(heldInputs(third)).toEqual(held('held-source'));
});

it.each([['without a pin', false], ['with its pin', true]])('route B: a following table added beside the held one %s names the step’s own chart, saved once under its own name', async (_name, pin) => {
  await add(table);
  await holdInSettings();
  await open(await save('first'));
  await upAndBack();
  expect(tabs()).toEqual([heldTable]);
  const step = await screen.findByRole('tab', { name: '현재 단계' });
  step.focus();
  fireEvent.keyDown(step, { key: 'Enter' });
  fireEvent.click(within(await screen.findByRole('group', { name: '다음 분석' })).getByRole('button', { name: '새 패널' }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: '새 패널' })).getByRole('option', { name: table }));
  await settle();
  if (pin) {
    fireEvent.click(screen.getByRole('button', { name: `${table} 고정` }));
    await settle();
  }
  const second = await save('second');
  expect(names(second)?.sort()).toEqual(['current<moduleMotions>', 'table-2<table>', 'table<table>']);

  await open(second);
  expect(tabs()).toEqual([table, heldTable].sort());
  expect(pins).toEqual(pin ? ['table'] : []);
  const third = await save('third');
  expect(third.panels).toEqual(second.panels);
  expect(savedPins(third)).toEqual(pin ? [['pins', 'table']] : []);
  expect(heldInputs(third)).toEqual(held('current'));
});
