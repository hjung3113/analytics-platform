// #4748: steps with other panels keep one arrangement. «기본 배치» gives every one of them back as it was declared, whichever step it is pressed at.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const key = 'test:reset-steps';
const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]) => ({ type: 'group' as const, panels });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: ReturnType<typeof group>[]) => ({ type: 'branch' as const, dir, sizes, children });
const panel = (id: string) => ({ id, title: title(id), render: () => <div>{id} body</div> });
const main = { ...panel('main'), primary: true };
const STEPS = {
  list: { panels: [panel('tree'), main], layout: branch('row', [20, 80], group('tree'), group('main')) },
  compare: { panels: [panel('tree'), panel('previous'), main], layout: branch('row', [20, 27, 53], group('tree'), group('previous'), group('main')) },
  detail: { panels: [panel('tree'), panel('previous'), main, panel('spread')], layout: branch('row', [25, 45, 30], group('tree', 'previous'), group('main'), group('spread')) },
};
type Step = keyof typeof STEPS;
const steps = Object.keys(STEPS) as Step[];
const every = ['tree', 'previous', 'main', 'spread'];

function setup(mode: 'fit' | 'stack', { stepped = true } = {}) {
  const storage = memoryStorage();
  const workspace = (step: Step) => {
    const { panels, layout } = STEPS[step];
    return <I18nProvider>
      <PanelWorkspace label={title('Workspace')} persistKey="reset-steps" persistence={{ key, storage }} panels={panels}
        awayPanels={stepped ? every.filter(id => !panels.some(each => each.id === id)) : undefined} defaultLayoutRevision={step === 'detail' ? 'detail' : 'compare'}
        initialPreset="step" initialMode={mode} compactBelow={0} presets={[{ id: 'step', label: title('Step'), layout }]} />
    </I18nProvider>;
  };
  let view: ReturnType<typeof render> | undefined;
  const save = () => { fireEvent(window, new Event('pagehide')); };
  const open = async (step: Step) => {
    save();
    view?.unmount();
    view = render(workspace(step));
    await waitFor(() => { expect(groupsOnScreen().flat().sort()).toEqual(STEPS[step].panels.map(({ id }) => id).sort()); });
  };
  const go = (step: Step) => { view!.rerender(workspace(step)); };
  const record = () => {
    save();
    const saved = storage.getItem(`${key}:v2`);
    return saved === null ? null : JSON.parse(saved) as WorkspaceState;
  };
  return { storage, open, go, record };
}
const borders = () => [...document.querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="vertical"]')];
const shown = () => ({
  mode: document.querySelector('[data-workspace-mode]')?.getAttribute('data-workspace-mode'),
  groups: groupsOnScreen(), columns: borders().map(border => Number(border.getAttribute('aria-valuenow'))),
});
const widen = () => { for (let i = 0; i < 4; i++) fireEvent.keyDown(borders()[0]!, { key: 'ArrowRight' }); };
const reset = () => { fireEvent.click(screen.getByRole('button', { name: '기본 배치' })); };
const choose = async (id: string, name: string) => {
  fireEvent.keyDown(await screen.findByRole('tab', { name: id }), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

describe.each(['fit', 'stack'] as const)('«기본 배치» with steps, %s', mode => {
  const declared = async () => {
    const untouched = setup(mode), seen = {} as Record<Step, ReturnType<typeof shown>>;
    for (const step of steps) { await untouched.open(step); seen[step] = shown(); }
    cleanup();
    return seen;
  };
  const pairs = steps.flatMap(edited => steps.map(pressed => [edited, pressed] as const));

  it.each(pairs)('puts every step back after a width at %s, pressed at %s', async (edited, pressed) => {
    const as = await declared(), { open, go } = setup(mode);
    await open(edited);
    widen();
    expect(shown().columns).not.toEqual(as[edited].columns);
    go(pressed);
    reset();
    for (const step of [...steps, pressed]) { go(step); expect(shown()).toEqual(as[step]); }
    for (const step of steps) { await open(step); expect(shown()).toEqual(as[step]); }
    // Opened from the record at one step, and then on to another.
    for (const step of steps) { go(step); expect(shown()).toEqual(as[step]); }
  });

  it.each([['숨기기'], ['왼쪽으로 접기'], ['main 묶음으로 옮기기']] as const)('puts every step back after %s', async name => {
    const as = await declared(), { open, go } = setup(mode);
    await open('compare');
    await choose('tree', name);
    go('detail');
    reset();
    for (const step of steps) { go(step); expect(shown()).toEqual(as[step]); }
    for (const step of steps) { await open(step); expect(shown()).toEqual(as[step]); }
  });

  it('keeps the width given after it, also when the page is reloaded', async () => {
    const { open, record } = setup(mode);
    await open('compare');
    widen();
    reset();
    widen();
    const wide = shown();
    expect(record()?.layout).toHaveProperty(mode === 'fit' ? 'root' : 'rows');
    await open('compare');
    expect(shown()).toEqual(wide);
  });

  it('stores nothing when nobody arranged anything', async () => {
    const { open, record } = setup(mode);
    for (const step of steps) {
      await open(step);
      reset();
      expect(record()).toBeNull();
    }
  });
});

it('leaves the record of a workspace without steps as it was', async () => {
  const { open, record } = setup('fit', { stepped: false });
  await open('compare');
  widen();
  reset();
  expect(record()).toMatchObject({ version: 2, preset: 'step', layout: { mode: 'fit', root: { type: 'branch', dir: 'row' } } });
});
