import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const key = 'test:primary-row';
const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]) => ({ type: 'group' as const, panels });
const panel = (id: string) => ({ id, title: title(id), render: () => <div>{id} body</div> });
const inRow = (id: string) => ({ ...panel(id), placement: { row: 'answers' } });
const beside = (...children: ReturnType<typeof group>[]) => ({ type: 'branch' as const, dir: 'row' as const, sizes: children.map(() => 1), children });

/** Nothing is written until the user edits: hide the former primary, then read what was saved. */
async function savedAfterHidingCurrent(storage: ReturnType<typeof memoryStorage>) {
  fireEvent.keyDown(screen.getByRole('tab', { name: 'current' }), { key: 'F10', shiftKey: true });
  await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  fireEvent(window, new Event('pagehide'));
  return (JSON.parse(storage.getItem(`${key}:v2`)!) as WorkspaceState).layout;
}
const answersBelowTree = { mode: 'fit', root: { dir: 'column', children: [
  { panels: ['tree'] },
  { dir: 'row', children: [{ panels: ['answer'] }, { panels: ['spread'] }] },
] } };

it('brings a new primary panel into a saved layout with its shared row, in front', async () => {
  const storage = memoryStorage();
  seedWorkspacePreference({ panelIds: ['tree', 'current'], primaryId: 'current', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: beside(group('tree'), group('current')) }] }, {}, { key, storage });
  render(<I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={[panel('tree'), panel('current'), { ...inRow('answer'), primary: true }, inRow('spread')]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: beside(group('tree'), group('answer', 'current'), group('spread')) }]} />
  </I18nProvider>);

  await screen.findByRole('tab', { name: 'spread' });
  const primary = document.querySelector('[data-workspace-primary]');
  expect(primary?.getAttribute('data-dock-panel')).toBe('answer');
  expect(primary?.getAttribute('data-dock-visible')).toBe('true');
  expect(await savedAfterHidingCurrent(storage)).toMatchObject(answersBelowTree);
});

it('keeps a row primary in front when the row leaves and returns', async () => {
  const storage = memoryStorage();
  seedWorkspacePreference({ panelIds: ['tree', 'current'], primaryId: 'current', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: beside(group('tree'), group('current')) }] }, {}, { key, storage });
  const workspace = (linked: boolean) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={linked ? [panel('tree'), panel('current'), { ...inRow('answer'), primary: true }, inRow('spread')]
        : [panel('tree'), { ...panel('current'), primary: true }]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'),
        layout: linked ? beside(group('tree'), group('answer', 'current'), group('spread')) : beside(group('tree'), group('current')) }]} />
  </I18nProvider>;
  const { rerender } = render(workspace(true));
  for (const linked of [false, true]) {
    await screen.findByRole('tab', { name: linked ? 'current' : 'spread' });
    rerender(workspace(linked));
  }
  await screen.findByRole('tab', { name: 'spread' });

  const primary = document.querySelector('[data-workspace-primary]');
  expect(primary?.getAttribute('data-dock-panel')).toBe('answer');
  expect(primary?.getAttribute('data-dock-visible')).toBe('true');
  expect(await savedAfterHidingCurrent(storage)).toMatchObject(answersBelowTree);
});

const primaryIsInFront = (id: string) => {
  const primary = document.querySelector('[data-workspace-primary]');
  expect(primary?.getAttribute('data-dock-panel')).toBe(id);
  expect(primary?.getAttribute('data-dock-visible')).toBe('true');
};

it('puts a former primary in front when it returns after being hidden', async () => {
  const storage = memoryStorage();
  const workspace = (linked: boolean) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={linked ? [panel('tree'), panel('current'), { ...inRow('answer'), primary: true }]
        : [panel('tree'), { ...panel('current'), primary: true }]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'),
        layout: linked ? beside(group('tree'), group('answer', 'current')) : beside(group('tree'), group('current')) }]} />
  </I18nProvider>;
  const { rerender } = render(workspace(true));
  fireEvent.keyDown(await screen.findByRole('tab', { name: 'current' }), { key: 'F10', shiftKey: true });
  await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  rerender(workspace(false));

  await screen.findByRole('tab', { name: 'current' });
  primaryIsInFront('current');
});

it.each([['alone', []], ['with another new panel', ['extra']]] as const)(
  'keeps a row primary when the saved layout holds only its row, %s', async (_, extra) => {
    const storage = memoryStorage();
    seedWorkspacePreference({ panelIds: ['spread'], primaryId: 'spread', initialMode: 'fit', initialPreset: 'step',
      presets: [{ id: 'step', layout: group('spread') }] }, {}, { key, storage });
    render(<I18nProvider>
      <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
        panels={[inRow('spread'), { ...inRow('answer'), primary: true }, ...extra.map(panel)]}
        initialPreset="step" initialMode="fit" compactBelow={0}
        presets={[{ id: 'step', label: title('Step'), layout: group('answer', 'spread', ...extra) }]} />
    </I18nProvider>);

    await screen.findByRole('tab', { name: 'answer' });
    primaryIsInFront('answer');
  });

it('shows the new primary when a saved tab slot would return it behind another tab', async () => {
  const storage = memoryStorage();
  const linkedLayout = beside(group('tree'), group('current'), group('answer'));
  // The user moved the answer into the tree's tabs and then looked at the tree.
  seedWorkspacePreference({ panelIds: ['tree', 'current', 'answer'], primaryId: 'answer', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: linkedLayout }] }, { commands: [
    { type: 'move', panelId: 'answer', target: { panelId: 'tree', position: 'center' } }, { type: 'activate', panelId: 'tree' },
  ] }, { key, storage });
  const workspace = (linked: boolean) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={linked ? [panel('tree'), panel('current'), { ...inRow('answer'), primary: true }]
        : [panel('tree'), { ...panel('current'), primary: true }]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: linked ? linkedLayout : beside(group('tree'), group('current')) }]} />
  </I18nProvider>;
  const { rerender } = render(workspace(true));
  for (const linked of [false, true]) {
    await screen.findByRole('tab', { name: 'current' });
    rerender(workspace(linked));
  }

  await screen.findByRole('tab', { name: 'answer' });
  primaryIsInFront('answer');
});

it('puts a former primary in front when a later visit restores it from hidden', async () => {
  const storage = memoryStorage();
  seedWorkspacePreference({ panelIds: ['tree', 'current', 'answer'], primaryId: 'answer', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: beside(group('tree'), group('answer', 'current')) }] },
    { commands: [{ type: 'hide', panelId: 'current' }] }, { key, storage });
  render(<I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={[panel('tree'), { ...panel('current'), primary: true }]} initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: beside(group('tree'), group('current')) }]} />
  </I18nProvider>);

  await screen.findByRole('tab', { name: 'current' });
  primaryIsInFront('current');
});

it('keeps the tab the user was reading when a panel already on screen becomes primary', async () => {
  const storage = memoryStorage();
  const linkedLayout = beside(group('tree', 'current'), group('answer'));
  seedWorkspacePreference({ panelIds: ['tree', 'current', 'answer'], primaryId: 'answer', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: linkedLayout }] }, { commands: [{ type: 'activate', panelId: 'tree' }] }, { key, storage });
  const workspace = (linked: boolean) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={linked ? [panel('tree'), panel('current'), { ...inRow('answer'), primary: true }]
        : [panel('tree'), { ...panel('current'), primary: true }]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: linked ? linkedLayout : beside(group('tree', 'current')) }]} />
  </I18nProvider>;
  const { rerender } = render(workspace(true));
  await screen.findByRole('tab', { name: 'answer' });
  rerender(workspace(false));

  await screen.findByRole('tab', { name: 'current' });
  expect(screen.getByRole('tab', { name: 'tree' }).getAttribute('aria-selected')).toBe('true');
});

it('shows the result when the tab the user was reading beside it leaves with its step', async () => {
  const storage = memoryStorage();
  const linkedLayout = group('tree', 'answer', 'current');
  seedWorkspacePreference({ panelIds: ['tree', 'answer', 'current'], primaryId: 'answer', initialMode: 'fit', initialPreset: 'step',
    presets: [{ id: 'step', layout: linkedLayout }] }, { commands: [{ type: 'activate', panelId: 'answer' }] }, { key, storage });
  const workspace = (linked: boolean) => <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={linked ? [panel('tree'), { ...panel('answer'), primary: true }, panel('current')]
        : [panel('tree'), { ...panel('current'), primary: true }]}
      initialPreset="step" initialMode="fit" compactBelow={0}
      presets={[{ id: 'step', label: title('Step'), layout: linked ? linkedLayout : group('tree', 'current') }]} />
  </I18nProvider>;
  const { rerender } = render(workspace(true));
  await screen.findByRole('tab', { name: 'answer' });
  rerender(workspace(false));

  await screen.findByRole('tab', { name: 'current' });
  primaryIsInFront('current');
});

/** `detail` is the step tab beside the result. A host may drop it and report it gone for good in one render. */
function BesideResult({ storage, compact, gone, onRemove = () => {} }: {
  storage: ReturnType<typeof memoryStorage>; compact: boolean; gone: boolean; onRemove?: () => void;
}) {
  const layout = group('detail', 'notes', 'result');
  return <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="primary-row" persistence={{ key, storage }}
      panels={[...(gone ? [] : [{ ...panel('detail'), onRemove }]), panel('notes'), { ...panel('result'), primary: true }]}
      removedPanels={gone ? { ids: ['detail'], seq: 1 } : null}
      initialPreset="step" initialMode="fit" compactBelow={compact ? 2000 : 0} {...(compact ? { compactLayout: layout } : {})}
      presets={[{ id: 'step', label: title('Step'), layout }]} />
  </I18nProvider>;
}
const selected = (id: string) => screen.getByRole('tab', { name: id }).getAttribute('aria-selected');
async function putDetailInFront() {
  await userEvent.click(await screen.findByRole('tab', { name: 'notes' }));
  await userEvent.click(screen.getByRole('tab', { name: 'detail' }));
  expect(selected('detail')).toBe('true');
}

it.each([false, true])('shows the result when the front tab leaves and is removed for good at once (compact: %s)', async compact => {
  const storage = memoryStorage();
  const { rerender } = render(<BesideResult storage={storage} compact={compact} gone={false} />);
  await putDetailInFront();
  rerender(<BesideResult storage={storage} compact={compact} gone />);

  expect(screen.queryByRole('tab', { name: 'detail' })).toBeNull();
  expect(selected('result')).toBe('true');
});

it.each([false, true])('shows the next tab, as before, when the user deletes the front tab (compact: %s)', async compact => {
  const storage = memoryStorage();
  const view = (gone: boolean) => <BesideResult storage={storage} compact={compact} gone={gone} onRemove={() => rerender(view(true))} />;
  const { rerender } = render(view(false));
  await putDetailInFront();
  await userEvent.click(screen.getByRole('button', { name: 'detail 동작' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));

  expect(screen.queryByRole('tab', { name: 'detail' })).toBeNull();
  expect(selected('notes')).toBe('true');
});
