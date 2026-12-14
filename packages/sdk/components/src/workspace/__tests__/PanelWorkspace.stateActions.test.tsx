import { useEffect, useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { PointerEventsCheckLevel, type UserEvent } from '@testing-library/user-event';
import { groupId, NO_FEATURES, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, type AnalysisSelectionChip } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { NextAnalysisBridge } from '../../chart/NextAnalysisBridge';
import { group, installResizeObserver } from '../../dock/__tests__/harness';
import { AnalysisSelectionChipZone } from '../../filters/AnalysisSelectionChipZone';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { workspaceStorageKeys, writeWorkspacePreference } from '../state/storage';
import type { Command, Ctx } from '../state/types';

const WIDE_WIDTH = 1200;
const WIDE_HEIGHT = 650;
const NARROW_WIDTH = 600;
const INITIAL_FROM = '2026-09-01T00:00:00';
const INITIAL_TO = '2026-09-02T00:00:00';
const UPDATED_FROM = '2026-09-10T00:00:00';
const UPDATED_TO = '2026-09-11T00:00:00';
const INITIAL_TAG = 'menu-v1';
const UPDATED_TAG = 'menu-v2';
const DRAFT_VALUE = 'keep-local-draft';
const DRAG_START_X = 5;
const DRAG_TARGET_X = 250;
const DRAG_Y = 140;
const GROUP_TOP = 100;
const GROUP_SIZE = 200;
const FLOAT_BOX = { x: 8, y: 8, width: 560, height: 440 };

const SUBJECT_ID = 'selector';
const PERSIST_KEY = 'state-actions';
const SUBJECT_TITLE = '선택기';
const SUBJECT_MENU_LABEL = '선택기 동작';
const BODY_ACTION_LABEL = '선택기 본문 동작';
const DRAFT_INPUT_LABEL = '선택기 메모';
const SELECTION_HOLD_ITEM = '분석 선택 붙잡기 · equipment E1';

const PANEL_STATES = [
  'dockedActive',
  'dockedInactive',
  'maximized',
  'collapsedLeft',
  'collapsedTop',
  'peekedLeft',
  'peekedTop',
  'floating',
  'hidden',
  'narrowDocked',
  'narrowProjected',
] as const;

type PanelState = (typeof PANEL_STATES)[number];
type ResultingState = PanelState | 'narrowDockedInactive';

const ACTIONS = [
  'clickTabOrChip',
  'clickBody',
  'contextDelivery',
  'selectionDrop',
  'selectionMenuHold',
  'collapse',
  'expand',
  'outsideClick',
  'escape',
] as const;

type Action = (typeof ACTIONS)[number];
type LocalStateExpectation = 'preserved' | 'unmounted' | 'freshMount';
type AbsentControl = 'tabAndChip' | 'visibleBody' | 'dropTarget' | 'panelMenu' | 'collapseControl' | 'expandControl';

type Expected =
  | {
      kind: 'notOffered';
      next: PanelState;
      localState: 'preserved' | 'unmounted';
      absentControl: AbsentControl;
    }
  | {
      kind: 'effect';
      next: ResultingState;
      localState: LocalStateExpectation;
      bodyClicked?: boolean;
      contextDelivered?: 'immediate' | 'onReveal';
      selectionDelivered?: boolean;
      focusEdge?: 'left' | 'top';
      clearsFloatOnWiden?: boolean;
    };

/**
 * Contract matrix for PanelWorkspace panel states × user/platform actions
 * (`docs/contract/components/13-04-panelworkspace-edge-collapse-peek-float.md`,
 * `docs/contract/layout/12-08-panelworkspace.md`, `12-08-toolbar-and-panel-removal.md`).
 *
 * Typing with `Record<PanelState, Record<Action, Expected>>` ensures every new state or action
 * fails typecheck until its full row/column is specified.
 */
const STATE_ACTION_TABLE: Record<PanelState, Record<Action, Expected>> = {
  dockedActive: {
    clickTabOrChip:    { kind: 'effect',     next: 'dockedActive',  localState: 'preserved' },
    clickBody:         { kind: 'effect',     next: 'dockedActive',  localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect',     next: 'dockedActive',  localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect',     next: 'dockedActive',  localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect',     next: 'dockedActive',  localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'effect',     next: 'collapsedLeft', localState: 'unmounted', focusEdge: 'left' },
    expand:            { kind: 'notOffered', next: 'dockedActive',  localState: 'preserved', absentControl: 'expandControl' },
    outsideClick:      { kind: 'effect',     next: 'dockedActive',  localState: 'preserved' },
    escape:            { kind: 'effect',     next: 'dockedActive',  localState: 'preserved' },
  },
  dockedInactive: {
    clickTabOrChip:    { kind: 'effect',     next: 'dockedActive',   localState: 'preserved' },
    clickBody:         { kind: 'notOffered', next: 'dockedInactive', localState: 'preserved', absentControl: 'visibleBody' },
    contextDelivery:   { kind: 'effect',     next: 'dockedInactive', localState: 'preserved', contextDelivered: 'onReveal' },
    selectionDrop:     { kind: 'notOffered', next: 'dockedInactive', localState: 'preserved', absentControl: 'dropTarget' },
    selectionMenuHold: { kind: 'notOffered', next: 'dockedInactive', localState: 'preserved', absentControl: 'panelMenu' },
    collapse:          { kind: 'notOffered', next: 'dockedInactive', localState: 'preserved', absentControl: 'collapseControl' },
    expand:            { kind: 'notOffered', next: 'dockedInactive', localState: 'preserved', absentControl: 'expandControl' },
    outsideClick:      { kind: 'effect',     next: 'dockedInactive', localState: 'preserved' },
    escape:            { kind: 'effect',     next: 'dockedInactive', localState: 'preserved' },
  },
  maximized: {
    clickTabOrChip:    { kind: 'effect',     next: 'maximized',    localState: 'preserved' },
    clickBody:         { kind: 'effect',     next: 'maximized',    localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect',     next: 'maximized',    localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect',     next: 'maximized',    localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect',     next: 'maximized',    localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'effect',     next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
    expand:            { kind: 'effect',     next: 'dockedActive', localState: 'preserved' },
    outsideClick:      { kind: 'effect',     next: 'maximized',    localState: 'preserved' },
    escape:            { kind: 'effect',     next: 'dockedActive', localState: 'preserved' },
  },
  collapsedLeft: {
    clickTabOrChip:    { kind: 'effect',     next: 'peekedLeft',    localState: 'freshMount' },
    clickBody:         { kind: 'notOffered', next: 'collapsedLeft', localState: 'unmounted', absentControl: 'visibleBody' },
    contextDelivery:   { kind: 'effect',     next: 'collapsedLeft', localState: 'unmounted', contextDelivered: 'onReveal' },
    selectionDrop:     { kind: 'notOffered', next: 'collapsedLeft', localState: 'unmounted', absentControl: 'dropTarget' },
    selectionMenuHold: { kind: 'notOffered', next: 'collapsedLeft', localState: 'unmounted', absentControl: 'panelMenu' },
    collapse:          { kind: 'notOffered', next: 'collapsedLeft', localState: 'unmounted', absentControl: 'collapseControl' },
    expand:            { kind: 'notOffered', next: 'collapsedLeft', localState: 'unmounted', absentControl: 'expandControl' },
    outsideClick:      { kind: 'effect',     next: 'collapsedLeft', localState: 'unmounted' },
    escape:            { kind: 'effect',     next: 'collapsedLeft', localState: 'unmounted' },
  },
  collapsedTop: {
    clickTabOrChip:    { kind: 'effect',     next: 'peekedTop',    localState: 'freshMount' },
    clickBody:         { kind: 'notOffered', next: 'collapsedTop', localState: 'unmounted', absentControl: 'visibleBody' },
    contextDelivery:   { kind: 'effect',     next: 'collapsedTop', localState: 'unmounted', contextDelivered: 'onReveal' },
    selectionDrop:     { kind: 'notOffered', next: 'collapsedTop', localState: 'unmounted', absentControl: 'dropTarget' },
    selectionMenuHold: { kind: 'notOffered', next: 'collapsedTop', localState: 'unmounted', absentControl: 'panelMenu' },
    collapse:          { kind: 'notOffered', next: 'collapsedTop', localState: 'unmounted', absentControl: 'collapseControl' },
    expand:            { kind: 'notOffered', next: 'collapsedTop', localState: 'unmounted', absentControl: 'expandControl' },
    outsideClick:      { kind: 'effect',     next: 'collapsedTop', localState: 'unmounted' },
    escape:            { kind: 'effect',     next: 'collapsedTop', localState: 'unmounted' },
  },
  peekedLeft: {
    clickTabOrChip:    { kind: 'effect', next: 'collapsedLeft', localState: 'unmounted', focusEdge: 'left' },
    clickBody:         { kind: 'effect', next: 'peekedLeft',    localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect', next: 'peekedLeft',    localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect', next: 'peekedLeft',    localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect', next: 'peekedLeft',    localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'effect', next: 'collapsedLeft', localState: 'unmounted', focusEdge: 'left' },
    expand:            { kind: 'effect', next: 'dockedActive',  localState: 'preserved' },
    outsideClick:      { kind: 'effect', next: 'collapsedLeft', localState: 'unmounted', focusEdge: 'left' },
    escape:            { kind: 'effect', next: 'collapsedLeft', localState: 'unmounted', focusEdge: 'left' },
  },
  peekedTop: {
    clickTabOrChip:    { kind: 'effect', next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
    clickBody:         { kind: 'effect', next: 'peekedTop',    localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect', next: 'peekedTop',    localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect', next: 'peekedTop',     localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect', next: 'peekedTop',    localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'effect', next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
    expand:            { kind: 'effect', next: 'dockedActive', localState: 'preserved' },
    outsideClick:      { kind: 'effect', next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
    escape:            { kind: 'effect', next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
  },
  floating: {
    clickTabOrChip:    { kind: 'effect', next: 'floating',     localState: 'preserved' },
    clickBody:         { kind: 'effect', next: 'floating',     localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect', next: 'floating',     localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect', next: 'floating',     localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect', next: 'floating',     localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'effect', next: 'collapsedTop', localState: 'unmounted', focusEdge: 'top' },
    expand:            { kind: 'effect', next: 'dockedActive', localState: 'preserved' },
    outsideClick:      { kind: 'effect', next: 'floating',     localState: 'preserved' },
    escape:            { kind: 'effect', next: 'floating',     localState: 'preserved' },
  },
  hidden: {
    clickTabOrChip:    { kind: 'notOffered', next: 'hidden',       localState: 'unmounted', absentControl: 'tabAndChip' },
    clickBody:         { kind: 'notOffered', next: 'hidden',       localState: 'unmounted', absentControl: 'visibleBody' },
    contextDelivery:   { kind: 'effect',     next: 'hidden',       localState: 'unmounted', contextDelivered: 'onReveal' },
    selectionDrop:     { kind: 'notOffered', next: 'hidden',       localState: 'unmounted', absentControl: 'dropTarget' },
    selectionMenuHold: { kind: 'notOffered', next: 'hidden',       localState: 'unmounted', absentControl: 'panelMenu' },
    collapse:          { kind: 'notOffered', next: 'hidden',       localState: 'unmounted', absentControl: 'collapseControl' },
    expand:            { kind: 'effect',     next: 'dockedActive', localState: 'freshMount' },
    outsideClick:      { kind: 'effect',     next: 'hidden',       localState: 'unmounted' },
    escape:            { kind: 'effect',     next: 'hidden',       localState: 'unmounted' },
  },
  narrowDocked: {
    clickTabOrChip:    { kind: 'effect',     next: 'narrowDocked', localState: 'preserved' },
    clickBody:         { kind: 'effect',     next: 'narrowDocked', localState: 'preserved', bodyClicked: true },
    contextDelivery:   { kind: 'effect',     next: 'narrowDocked', localState: 'preserved', contextDelivered: 'immediate' },
    selectionDrop:     { kind: 'effect',     next: 'narrowDocked', localState: 'preserved', selectionDelivered: true },
    selectionMenuHold: { kind: 'effect',     next: 'narrowDocked', localState: 'preserved', selectionDelivered: true },
    collapse:          { kind: 'notOffered', next: 'narrowDocked', localState: 'preserved', absentControl: 'collapseControl' },
    expand:            { kind: 'notOffered', next: 'narrowDocked', localState: 'preserved', absentControl: 'expandControl' },
    outsideClick:      { kind: 'effect',     next: 'narrowDocked', localState: 'preserved' },
    escape:            { kind: 'effect',     next: 'narrowDocked', localState: 'preserved' },
  },
  narrowProjected: {
    clickTabOrChip:    { kind: 'notOffered', next: 'narrowProjected',      localState: 'unmounted', absentControl: 'tabAndChip' },
    clickBody:         { kind: 'notOffered', next: 'narrowProjected',      localState: 'unmounted', absentControl: 'visibleBody' },
    contextDelivery:   { kind: 'effect',     next: 'narrowProjected',      localState: 'unmounted', contextDelivered: 'onReveal' },
    selectionDrop:     { kind: 'notOffered', next: 'narrowProjected',      localState: 'unmounted', absentControl: 'dropTarget' },
    selectionMenuHold: { kind: 'notOffered', next: 'narrowProjected',      localState: 'unmounted', absentControl: 'panelMenu' },
    collapse:          { kind: 'notOffered', next: 'narrowProjected',      localState: 'unmounted', absentControl: 'collapseControl' },
    expand:            { kind: 'effect',     next: 'narrowDockedInactive', localState: 'freshMount', clearsFloatOnWiden: true },
    outsideClick:      { kind: 'effect',     next: 'narrowProjected',      localState: 'unmounted' },
    escape:            { kind: 'effect',     next: 'narrowProjected',      localState: 'unmounted' },
  },
};

const label = (text: string) => ({ ko: text, en: text });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('analysis'), space: spaceId('mars'), label: label('Analysis'), icon: House }],
  menus: [{
    id: 'home', group: groupId('analysis'), primary: true, path: '/', icon: House,
    label: label('Home'), description: label(''), permission: 'platform:view', requiresScope: false,
    context: { ...noContext, time: 'apply' }, pageType: 'analysis', query: { mode: 'live' }, features: NO_FEATURES,
    pageKeys: ['equipment'], repeatedPageKeys: ['equipment'], contextResetKeys: ['equipment'],
    panels: [{
      id: 'trend', title: label('추세'), grain: 'run', queryInputs: {}, displayInputs: {}, endpoints: [],
      outputs: [{ key: 'equipment', action: 'select', selection: { dimension: 'equipment', shape: 'set' } }],
    }],
  }],
});

const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: label('u') } });
const adapter = testAdapter({ session: () => session });

const PRESET_LAYOUT: PanelWorkspaceLayout = {
  type: 'branch',
  dir: 'row',
  sizes: [1, 1],
  children: [group(['trend']), group([SUBJECT_ID, 'detail'], SUBJECT_ID)],
};
const PRESETS = [{ id: 'balanced', label: label('균형'), layout: PRESET_LAYOUT }];
const WORKSPACE_KEYS = workspaceStorageKeys('u1', 'home', PERSIST_KEY);
const WORKSPACE_CTX: Ctx = {
  spec: {
    panelIds: ['trend', SUBJECT_ID, 'detail'],
    primaryId: 'trend',
    presets: PRESETS,
    initialPreset: 'balanced',
    initialMode: 'fit',
  },
  viewport: null,
};

function seedStateCommands(commands: readonly Command[]) {
  const initial = initializedWorkspace(WORKSPACE_CTX, { mode: 'fit' });
  const seeded = commands.reduce((current, command) => applyCommand(current, command, WORKSPACE_CTX), initial);
  writeWorkspacePreference(WORKSPACE_KEYS, seeded);
}

const observer = installResizeObserver();
const elementFromPoint = vi.fn<Document['elementFromPoint']>();

beforeAll(() => { observer.resize(WIDE_WIDTH, WIDE_HEIGHT); });
afterAll(() => { observer.restore(); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  observer.resize(WIDE_WIDTH, WIDE_HEIGHT);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: elementFromPoint });
  elementFromPoint.mockReset();
  window.history.replaceState(null, '', `/?v=1&from=${INITIAL_FROM}&to=${INITIAL_TO}&equipment=E1`);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

type Controls = { updateContext: () => void };

function SubjectBody({ renderTag, onBodyClick, onMount }: { renderTag: string; onBodyClick: () => void; onMount: () => void }) {
  const { global } = usePlatform();
  const [draft, setDraft] = useState('');
  const [clicks, setClicks] = useState(0);
  useEffect(() => { onMount(); }, [onMount]);
  return (
    <div>
      <input aria-label={DRAFT_INPUT_LABEL} value={draft} onChange={event => { setDraft(event.target.value); }} />
      <button type="button" onClick={() => { setClicks(current => current + 1); onBodyClick(); }}>{BODY_ACTION_LABEL}</button>
      <output data-testid="subject-context">{`${global.from ?? ''}|${renderTag}`}</output>
      <output data-testid="subject-clicks">{clicks}</output>
    </div>
  );
}

function Harness({ controls, onBodyClick, onDrop, onMount }: {
  controls: Controls;
  onBodyClick: () => void;
  onDrop: (chip: AnalysisSelectionChip) => void;
  onMount: () => void;
}) {
  const { setGlobal } = usePlatform();
  const [renderTag, setRenderTag] = useState(INITIAL_TAG);
  useLayoutEffect(() => {
    controls.updateContext = () => {
      act(() => {
        setGlobal({ from: UPDATED_FROM, to: UPDATED_TO });
        setRenderTag(UPDATED_TAG);
      });
    };
  }, [controls, setGlobal]);
  const panels: PanelWorkspacePanel[] = [
    { id: 'trend', title: label('추세'), primary: true, render: () => <button type="button">추세 본문</button> },
    {
      id: SUBJECT_ID,
      title: label(SUBJECT_TITLE),
      collapse: { summary: label('요약') },
      analysisSelectionDrop: { onDrop },
      render: () => <SubjectBody renderTag={renderTag} onBodyClick={onBodyClick} onMount={onMount} />,
    },
    { id: 'detail', title: label('상세'), render: () => <button type="button">상세 본문</button> },
  ];
  return (
    <NextAnalysisBridge>
      <button type="button" data-testid="outside-surface">작업 영역 바깥</button>
      <section aria-label="Selection bar"><AnalysisSelectionChipZone /></section>
      <PanelWorkspace
        panels={panels}
        presets={PRESETS}
        initialPreset="balanced"
        initialMode="fit"
        persistKey={PERSIST_KEY}
        label={label('작업 영역 패널')}
      />
    </NextAnalysisBridge>
  );
}

const queryTab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`);
const queryBody = (id: string) => document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const queryFloating = (id: string) => document.querySelector<HTMLElement>(`[data-dock-floating="${id}"]`);
const queryEdgeChip = (id: string, edge?: 'left' | 'top') => document.querySelector<HTMLElement>(
  edge ? `[data-workspace-edge="${edge}"] [data-workspace-edge-panel="${id}"]` : `[data-workspace-edge-panel="${id}"]`,
);
const queryDraftInput = () => queryBody(SUBJECT_ID)?.querySelector<HTMLInputElement>(`input[aria-label="${DRAFT_INPUT_LABEL}"]`) ?? null;

function dispatchPointer(target: Window | Element, type: string, x: number, button = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX: x, clientY: DRAG_Y });
  fireEvent(target, Object.assign(event, { pointerId: 1, isPrimary: true }));
}

function mockDockGroupRects(container: HTMLElement) {
  const groups = [...container.querySelectorAll<HTMLElement>('.dv-groupview')];
  groups.forEach((item, index) => {
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(new DOMRect(index * GROUP_SIZE, GROUP_TOP, GROUP_SIZE, GROUP_SIZE));
  });
}

async function chooseSubjectMenuItem(user: UserEvent, itemName: string) {
  await user.click(screen.getByRole('button', { name: SUBJECT_MENU_LABEL }));
  await user.click(await screen.findByRole('menuitem', { name: itemName }));
}

async function restoreSubjectFromHidden(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: '숨긴 패널 1' }));
  await user.click(await screen.findByRole('menuitem', { name: `${SUBJECT_TITLE} 다시 보기` }));
}

function seedLocalDraft() {
  const input = queryDraftInput();
  if (!input) throw new Error('Expected mounted subject input to seed local state');
  fireEvent.change(input, { target: { value: DRAFT_VALUE } });
  expect(input.value).toBe(DRAFT_VALUE);
}

async function mountInState(state: PanelState) {
  const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
  const controls: Controls = { updateContext: () => {} };
  const onBodyClick = vi.fn();
  const onDrop = vi.fn();
  let mountCount = 0;
  const onMount = () => { mountCount += 1; };

  switch (state) {
    case 'collapsedLeft':
    case 'peekedLeft':
      seedStateCommands([{ type: 'collapse', panelId: SUBJECT_ID, edge: 'left' }]);
      break;
    case 'collapsedTop':
    case 'peekedTop':
      seedStateCommands([{ type: 'collapse', panelId: SUBJECT_ID, edge: 'top' }]);
      break;
    case 'floating':
      seedStateCommands([{ type: 'float', panelId: SUBJECT_ID, box: FLOAT_BOX }]);
      break;
    case 'hidden':
      seedStateCommands([{ type: 'hide', panelId: SUBJECT_ID }]);
      break;
    case 'narrowDocked':
      observer.resize(NARROW_WIDTH, WIDE_HEIGHT);
      break;
    case 'narrowProjected':
      seedStateCommands([{ type: 'float', panelId: SUBJECT_ID, box: FLOAT_BOX }]);
      observer.resize(NARROW_WIDTH, WIDE_HEIGHT);
      break;
    default:
      break;
  }

  const view = render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <Harness controls={controls} onBodyClick={onBodyClick} onDrop={onDrop} onMount={onMount} />
      </PlatformProvider>
    </I18nProvider>,
  );
  await screen.findByRole('tab', { name: '추세' });

  switch (state) {
    case 'dockedActive':
      await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'true'));
      seedLocalDraft();
      break;
    case 'dockedInactive':
      await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'true'));
      seedLocalDraft();
      await user.click(queryTab('detail')!);
      await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'false'));
      break;
    case 'maximized':
      await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'true'));
      seedLocalDraft();
      await user.click(screen.getByRole('button', { name: `${SUBJECT_TITLE} 최대화` }));
      await waitFor(() => expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument());
      break;
    case 'collapsedLeft':
    case 'collapsedTop':
    case 'hidden':
    case 'narrowProjected':
      break;
    case 'peekedLeft':
      await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, 'left')).not.toBeNull());
      await user.click(queryEdgeChip(SUBJECT_ID, 'left')!);
      await waitFor(() => expect(queryFloating(SUBJECT_ID)).not.toBeNull());
      seedLocalDraft();
      break;
    case 'peekedTop':
      await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, 'top')).not.toBeNull());
      await user.click(queryEdgeChip(SUBJECT_ID, 'top')!);
      await waitFor(() => expect(queryFloating(SUBJECT_ID)).not.toBeNull());
      seedLocalDraft();
      break;
    case 'floating':
      await waitFor(() => expect(queryFloating(SUBJECT_ID)).not.toBeNull());
      seedLocalDraft();
      break;
    case 'narrowDocked':
      await waitFor(() => expect(document.querySelector('[data-dock-narrow]')).toHaveAttribute('data-dock-narrow', 'true'));
      await user.click(queryTab(SUBJECT_ID)!);
      await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'true'));
      seedLocalDraft();
      break;
  }

  await assertState(state);
  return {
    user,
    controls,
    container: view.container,
    onBodyClick,
    onDrop,
    mounts: () => mountCount,
  };
}

type StateShape = {
  narrow: 'true' | 'false';
  body: 'visible' | 'inert' | 'unmounted';
  tab: 'selected' | 'unselected' | 'absent';
  floating: 'none' | 'peek' | 'persistent';
  edge: null | { side: 'left' | 'top'; open: boolean };
  hiddenCount: 0 | 1;
  maximized?: boolean;
};

const STATE_SHAPES: Record<ResultingState, StateShape> = {
  dockedActive:         { narrow: 'false', body: 'visible',   tab: 'selected',   floating: 'none',       edge: null,                          hiddenCount: 0, maximized: false },
  dockedInactive:       { narrow: 'false', body: 'inert',     tab: 'unselected', floating: 'none',       edge: null,                          hiddenCount: 0 },
  maximized:            { narrow: 'false', body: 'visible',   tab: 'selected',   floating: 'none',       edge: null,                          hiddenCount: 0, maximized: true },
  collapsedLeft:        { narrow: 'false', body: 'unmounted', tab: 'absent',     floating: 'none',       edge: { side: 'left', open: false }, hiddenCount: 0 },
  collapsedTop:         { narrow: 'false', body: 'unmounted', tab: 'absent',     floating: 'none',       edge: { side: 'top',  open: false }, hiddenCount: 0 },
  peekedLeft:           { narrow: 'false', body: 'visible',   tab: 'selected',   floating: 'peek',       edge: { side: 'left', open: true },  hiddenCount: 0 },
  peekedTop:            { narrow: 'false', body: 'visible',   tab: 'selected',   floating: 'peek',       edge: { side: 'top',  open: true },  hiddenCount: 0 },
  floating:             { narrow: 'false', body: 'visible',   tab: 'selected',   floating: 'persistent', edge: null,                          hiddenCount: 0 },
  hidden:               { narrow: 'false', body: 'unmounted', tab: 'absent',     floating: 'none',       edge: null,                          hiddenCount: 1 },
  narrowDocked:         { narrow: 'true',  body: 'visible',   tab: 'selected',   floating: 'none',       edge: null,                          hiddenCount: 0 },
  narrowDockedInactive: { narrow: 'true',  body: 'inert',     tab: 'unselected', floating: 'none',       edge: null,                          hiddenCount: 0 },
  narrowProjected:      { narrow: 'true',  body: 'unmounted', tab: 'absent',     floating: 'none',       edge: null,                          hiddenCount: 1 },
};

async function assertState(state: ResultingState) {
  const shape = STATE_SHAPES[state];
  await waitFor(() => {
    expect(document.querySelector('[data-dock-narrow]')).toHaveAttribute('data-dock-narrow', shape.narrow);

    const body = queryBody(SUBJECT_ID);
    if (shape.body === 'unmounted') {
      expect(body).toBeNull();
    } else if (shape.body === 'visible') {
      expect(body).toHaveAttribute('data-dock-visible', 'true');
      expect(body).not.toHaveAttribute('inert');
    } else {
      expect(body).toHaveAttribute('data-dock-visible', 'false');
      expect(body).toHaveAttribute('inert');
    }

    const tab = queryTab(SUBJECT_ID);
    if (shape.tab === 'absent') {
      expect(tab).toBeNull();
    } else {
      expect(tab).toHaveAttribute('aria-selected', shape.tab === 'selected' ? 'true' : 'false');
    }

    const floating = queryFloating(SUBJECT_ID);
    if (shape.floating === 'none') {
      expect(floating).toBeNull();
    } else {
      expect(floating).not.toBeNull();
      const floatControls = floating?.querySelector('[data-workspace-float-controls]') ?? null;
      if (shape.floating === 'persistent') expect(floatControls).not.toBeNull();
      else expect(floatControls).toBeNull();
    }

    const leftChip = queryEdgeChip(SUBJECT_ID, 'left');
    const topChip = queryEdgeChip(SUBJECT_ID, 'top');
    if (shape.edge === null) {
      expect(leftChip).toBeNull();
      expect(topChip).toBeNull();
    } else {
      const present = shape.edge.side === 'left' ? leftChip : topChip;
      const absent = shape.edge.side === 'left' ? topChip : leftChip;
      const openFlag = String(shape.edge.open);
      expect(absent).toBeNull();
      expect(present).toHaveAttribute('aria-expanded', openFlag);
      expect(present).toHaveAttribute('aria-pressed', openFlag);
    }

    const hiddenButton = screen.getByRole('button', { name: `숨긴 패널 ${shape.hiddenCount}` });
    if (shape.hiddenCount === 0) expect(hiddenButton).toBeDisabled();
    else expect(hiddenButton).toBeEnabled();

    if (shape.maximized === true) {
      expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
      expect(queryBody('trend')).toHaveAttribute('data-dock-visible', 'false');
    } else if (shape.maximized === false) {
      expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
    }
  });
}

async function assertAbsentControl(control: AbsentControl, context: { user: UserEvent; container: HTMLElement; onDrop: Mock; localState: 'preserved' | 'unmounted' }) {
  const { user, container, onDrop, localState } = context;
  switch (control) {
    case 'tabAndChip':
      expect(queryTab(SUBJECT_ID)).toBeNull();
      expect(queryEdgeChip(SUBJECT_ID)).toBeNull();
      break;
    case 'visibleBody':
      if (localState === 'unmounted') {
        expect(queryBody(SUBJECT_ID)).toBeNull();
        expect(screen.queryByRole('button', { name: BODY_ACTION_LABEL })).toBeNull();
      } else {
        expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'false');
        expect(queryBody(SUBJECT_ID)).toHaveAttribute('inert');
      }
      break;
    case 'dropTarget': {
      mockDockGroupRects(container);
      const chip = screen.getByRole('region', { name: 'Selection bar' }).querySelector<HTMLButtonElement>('[data-analysis-chip-edit="equipment"]')!;
      const fallbackHit = queryBody('trend') ?? container;
      elementFromPoint.mockReturnValue(fallbackHit);
      dispatchPointer(chip, 'pointerdown', DRAG_START_X);
      dispatchPointer(window, 'pointermove', DRAG_TARGET_X);
      expect(container.querySelector(`[data-selection-drop-panel="${SUBJECT_ID}"]`)).toBeNull();
      dispatchPointer(window, 'pointerup', DRAG_TARGET_X);
      expect(onDrop).not.toHaveBeenCalled();
      break;
    }
    case 'panelMenu':
      expect(screen.queryByRole('button', { name: SUBJECT_MENU_LABEL })).toBeNull();
      break;
    case 'collapseControl': {
      expect(screen.queryByRole('button', { name: '접기' })).toBeNull();
      const trigger = screen.queryByRole('button', { name: SUBJECT_MENU_LABEL });
      if (trigger) {
        await user.click(trigger);
        await screen.findByRole('menu');
        expect(screen.queryByRole('menuitem', { name: '왼쪽으로 접기' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: '위로 접기' })).toBeNull();
        expect(screen.queryByRole('menuitem', { name: '띄우기' })).toBeNull();
        await user.keyboard('{Escape}');
      }
      break;
    }
    case 'expandControl':
      expect(screen.queryByRole('button', { name: '고정해서 펼치기' })).toBeNull();
      expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
      expect(screen.getByRole('button', { name: '숨긴 패널 0' })).toBeDisabled();
      break;
  }
}

async function runAction(state: PanelState, action: Action, context: { user: UserEvent; controls: Controls; container: HTMLElement }) {
  const { user, controls, container } = context;
  switch (action) {
    case 'clickTabOrChip': {
      const target = queryEdgeChip(SUBJECT_ID) ?? queryTab(SUBJECT_ID);
      if (!target) throw new Error(`No tab or edge chip in state ${state}`);
      await user.click(target);
      break;
    }
    case 'clickBody':
      await user.click(screen.getByRole('button', { name: BODY_ACTION_LABEL }));
      break;
    case 'contextDelivery':
      controls.updateContext();
      break;
    case 'selectionDrop': {
      mockDockGroupRects(container);
      const chip = screen.getByRole('region', { name: 'Selection bar' }).querySelector<HTMLButtonElement>('[data-analysis-chip-edit="equipment"]')!;
      elementFromPoint.mockImplementation(() => queryBody(SUBJECT_ID) ?? queryBody('trend') ?? container);
      dispatchPointer(chip, 'pointerdown', DRAG_START_X);
      dispatchPointer(window, 'pointermove', DRAG_TARGET_X);
      dispatchPointer(window, 'pointerup', DRAG_TARGET_X);
      break;
    }
    case 'selectionMenuHold':
      await chooseSubjectMenuItem(user, SELECTION_HOLD_ITEM);
      break;
    case 'collapse': {
      const closeButton = screen.queryByRole('button', { name: '접기' });
      if (closeButton) {
        await user.click(closeButton);
      } else {
        const edgeItem = state === 'maximized' ? '위로 접기' : '왼쪽으로 접기';
        await chooseSubjectMenuItem(user, edgeItem);
      }
      break;
    }
    case 'expand': {
      const pinButton = screen.queryByRole('button', { name: '고정해서 펼치기' });
      const restoreButton = screen.queryByRole('button', { name: '원래 크기로' });
      if (pinButton) await user.click(pinButton);
      else if (restoreButton) await user.click(restoreButton);
      else await restoreSubjectFromHidden(user);
      break;
    }
    case 'outsideClick':
      await user.click(screen.getByTestId('outside-surface'));
      break;
    case 'escape': {
      const visibleSubject = queryBody(SUBJECT_ID)?.dataset.dockVisible === 'true';
      const activeDetail = queryBody('detail')?.dataset.dockVisible === 'true'
        ? queryBody('detail')?.querySelector<HTMLElement>('button')
        : null;
      const activeTrend = queryBody('trend')?.dataset.dockVisible === 'true'
        ? queryBody('trend')?.querySelector<HTMLElement>('button')
        : null;
      const focusTarget = (visibleSubject ? queryDraftInput() : null)
        ?? queryEdgeChip(SUBJECT_ID)
        ?? activeDetail
        ?? activeTrend
        ?? within(document.querySelector('[data-panel-workspace]')!).queryAllByRole('button')[0]!;
      act(() => { focusTarget.focus(); });
      await user.keyboard('{Escape}');
      break;
    }
  }
}

async function revealPanelToVerifyContext(state: PanelState, user: UserEvent) {
  switch (state) {
    case 'dockedInactive':
      await user.click(queryTab(SUBJECT_ID)!);
      break;
    case 'collapsedLeft':
      await user.click(queryEdgeChip(SUBJECT_ID, 'left')!);
      break;
    case 'collapsedTop':
      await user.click(queryEdgeChip(SUBJECT_ID, 'top')!);
      break;
    case 'hidden':
      await restoreSubjectFromHidden(user);
      break;
    case 'narrowProjected':
      await restoreSubjectFromHidden(user);
      await waitFor(() => expect(queryTab(SUBJECT_ID)).not.toBeNull());
      await user.click(queryTab(SUBJECT_ID)!);
      break;
    default:
      throw new Error(`Unexpected onReveal state: ${state}`);
  }
  await waitFor(() => expect(queryBody(SUBJECT_ID)).toHaveAttribute('data-dock-visible', 'true'));
}

describe('PanelWorkspace state × action contract table (#4032)', () => {
  const cases = PANEL_STATES.flatMap(state => ACTIONS.map(action => ({ state, action, expected: STATE_ACTION_TABLE[state][action] })));

  it.each(cases)('$state × $action', async ({ state, action, expected }) => {
    const ctx = await mountInState(state);
    const mountsBefore = ctx.mounts();

    if (expected.kind === 'notOffered') {
      await assertAbsentControl(expected.absentControl, {
        user: ctx.user,
        container: ctx.container,
        onDrop: ctx.onDrop,
        localState: expected.localState,
      });
      await assertState(expected.next);
      if (expected.localState === 'preserved') {
        expect(ctx.mounts()).toBe(mountsBefore);
        expect(queryDraftInput()?.value).toBe(DRAFT_VALUE);
      } else {
        expect(queryBody(SUBJECT_ID)).toBeNull();
      }
      return;
    }

    await runAction(state, action, { user: ctx.user, controls: ctx.controls, container: ctx.container });
    await assertState(expected.next);

    if (expected.localState === 'preserved') {
      expect(ctx.mounts()).toBe(mountsBefore);
      expect(queryDraftInput()?.value).toBe(DRAFT_VALUE);
    } else if (expected.localState === 'unmounted') {
      expect(queryBody(SUBJECT_ID)).toBeNull();
    } else {
      expect(queryBody(SUBJECT_ID)).not.toBeNull();
      expect(ctx.mounts()).toBeGreaterThan(mountsBefore);
    }

    if (expected.bodyClicked) {
      expect(ctx.onBodyClick).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('subject-clicks')).toHaveTextContent('1');
    }

    if (expected.selectionDelivered === true) {
      expect(ctx.onDrop).toHaveBeenCalledTimes(1);
      expect(ctx.onDrop).toHaveBeenCalledWith(expect.objectContaining({ key: 'equipment', selection: { shape: 'set', values: ['E1'] } }));
    } else if (expected.selectionDelivered === false) {
      expect(ctx.onDrop).not.toHaveBeenCalled();
    }

    if (expected.focusEdge) {
      const chip = queryEdgeChip(SUBJECT_ID, expected.focusEdge);
      await waitFor(() => expect(chip).toHaveFocus());
    }

    if (expected.contextDelivered === 'immediate') {
      await waitFor(() => expect(screen.getByTestId('subject-context')).toHaveTextContent(`${UPDATED_FROM}|${UPDATED_TAG}`));
    } else if (expected.contextDelivered === 'onReveal') {
      await revealPanelToVerifyContext(state, ctx.user);
      await waitFor(() => expect(screen.getByTestId('subject-context')).toHaveTextContent(`${UPDATED_FROM}|${UPDATED_TAG}`));
      if (expected.localState === 'preserved') {
        expect(ctx.mounts()).toBe(mountsBefore);
        expect(queryDraftInput()?.value).toBe(DRAFT_VALUE);
      }
    }

    if (expected.clearsFloatOnWiden) {
      observer.resize(WIDE_WIDTH, WIDE_HEIGHT);
      await assertState('dockedActive');
    }
  });
});

describe('PanelWorkspace peek and selection chip press (#4077)', () => {
  const peekEdges = [
    { state: 'peekedLeft' as const, collapsed: 'collapsedLeft' as const, edge: 'left' as const },
    { state: 'peekedTop' as const, collapsed: 'collapsedTop' as const, edge: 'top' as const },
  ];

  it.each(peekEdges)('keeps $state open on a plain click on the draggable selection chip and closes editor before peek on Escape', async ({ state, collapsed, edge }) => {
    const ctx = await mountInState(state);
    const mountsBefore = ctx.mounts();
    const chip = screen.getByRole('region', { name: 'Selection bar' }).querySelector<HTMLButtonElement>('[data-analysis-chip-edit="equipment"]')!;
    expect(chip).toHaveClass('cursor-grab');

    await ctx.user.click(chip);
    await assertState(state);
    expect(ctx.mounts()).toBe(mountsBefore);
    expect(queryDraftInput()?.value).toBe(DRAFT_VALUE);
    expect(ctx.onDrop).not.toHaveBeenCalled();

    const editor = await screen.findByRole('dialog', { name: 'equipment E1' });
    await waitFor(() => expect(editor.contains(document.activeElement)).toBe(true));

    await ctx.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'equipment E1' })).toBeNull());
    await assertState(state);
    await waitFor(() => expect(chip).toHaveFocus());

    await ctx.user.keyboard('{Escape}');
    await assertState(collapsed);
    await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, edge)).toHaveFocus());
  });

  it.each(peekEdges)('dismisses $state when pressing the draggable selection chip with a button startGesture refuses', async ({ state, collapsed, edge }) => {
    const ctx = await mountInState(state);
    const chip = screen.getByRole('region', { name: 'Selection bar' }).querySelector<HTMLButtonElement>('[data-analysis-chip-edit="equipment"]')!;
    expect(chip).toHaveClass('cursor-grab');

    dispatchPointer(chip, 'pointerdown', DRAG_START_X, 2);
    await assertState(collapsed);
    dispatchPointer(window, 'pointerup', DRAG_START_X, 2);
    await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, edge)).toHaveFocus());
    expect(screen.queryByRole('dialog', { name: 'equipment E1' })).toBeNull();
    expect(ctx.onDrop).not.toHaveBeenCalled();
  });

  it.each(peekEdges)('dismisses $state when pressing elsewhere in the context bar', async ({ state, collapsed, edge }) => {
    const ctx = await mountInState(state);
    await ctx.user.click(screen.getByRole('region', { name: 'Selection bar' }));
    await assertState(collapsed);
    await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, edge)).toHaveFocus());

    await ctx.user.click(queryEdgeChip(SUBJECT_ID, edge)!);
    await assertState(state);
    await ctx.user.click(within(screen.getByRole('region', { name: 'Selection bar' })).getByRole('button', { name: '모두 지우기' }));
    await assertState(collapsed);
    await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, edge)).toHaveFocus());
  });

  it('dismisses an outer workspace peek when pressing a nested workspace’s draggable selection chip', async () => {
    const nestedRegistry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('analysis'), space: spaceId('mars'), label: label('Analysis'), icon: House }],
      menus: [{
        id: 'home', group: groupId('analysis'), primary: true, path: '/', icon: House,
        label: label('Home'), description: label(''), permission: 'platform:view', requiresScope: false,
        context: { ...noContext, time: 'apply' }, pageType: 'analysis', query: { mode: 'live' }, features: NO_FEATURES,
        pageKeys: ['equipment', 'nestedEquipment'], repeatedPageKeys: ['equipment', 'nestedEquipment'], contextResetKeys: ['equipment', 'nestedEquipment'],
        panels: [
          {
            id: 'trend', title: label('추세'), grain: 'run', queryInputs: {}, displayInputs: {}, endpoints: [],
            outputs: [{ key: 'equipment', action: 'select', selection: { dimension: 'equipment', shape: 'set' } }],
          },
          {
            id: 'nested-source', title: label('중첩 소스'), grain: 'run', queryInputs: {}, displayInputs: {}, endpoints: [],
            outputs: [{ key: 'nestedEquipment', action: 'select', selection: { dimension: 'equipment', shape: 'set' } }],
          },
        ],
      }],
    });
    window.history.replaceState(null, '', `/?v=1&from=${INITIAL_FROM}&to=${INITIAL_TO}&equipment=E1&nestedEquipment=E2`);
    seedStateCommands([{ type: 'collapse', panelId: SUBJECT_ID, edge: 'left' }]);
    const outerDrop = vi.fn();
    const nestedDrop = vi.fn();
    const nestedPresets = [{ id: 'nested', label: label('중첩'), layout: group(['nested-source', 'nested-target']) }];
    const nestedPanels: PanelWorkspacePanel[] = [
      { id: 'nested-source', title: label('중첩 소스'), primary: true, render: () => <div>중첩 소스 본문</div> },
      { id: 'nested-target', title: label('중첩 대상'), analysisSelectionDrop: { onDrop: nestedDrop }, render: () => <div>중첩 대상 본문</div> },
    ];
    const outerPanels: PanelWorkspacePanel[] = [
      {
        id: 'trend',
        title: label('추세'),
        primary: true,
        render: () => (
          <PanelWorkspace
            panels={nestedPanels}
            presets={nestedPresets}
            initialPreset="nested"
            initialMode="fit"
            persistKey="nested-child"
            label={label('중첩 작업 영역')}
          />
        ),
      },
      { id: SUBJECT_ID, title: label(SUBJECT_TITLE), analysisSelectionDrop: { onDrop: outerDrop }, render: () => <div>바깥 대상 본문</div> },
      { id: 'detail', title: label('상세'), render: () => <div>상세 본문</div> },
    ];
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    render(
      <I18nProvider>
        <PlatformProvider registry={nestedRegistry} adapter={adapter}>
          <NextAnalysisBridge>
            <section aria-label="Selection bar"><AnalysisSelectionChipZone /></section>
            <PanelWorkspace
              panels={outerPanels}
              presets={PRESETS}
              initialPreset="balanced"
              initialMode="fit"
              persistKey={PERSIST_KEY}
              label={label('바깥 작업 영역')}
            />
          </NextAnalysisBridge>
        </PlatformProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(queryEdgeChip(SUBJECT_ID, 'left')).not.toBeNull());
    await user.click(queryEdgeChip(SUBJECT_ID, 'left')!);
    await waitFor(() => expect(queryFloating(SUBJECT_ID)).not.toBeNull());

    const nestedChip = screen.getByRole('region', { name: 'Selection bar' }).querySelector<HTMLButtonElement>('[data-analysis-chip-edit="nestedEquipment"]')!;
    expect(nestedChip).toHaveClass('cursor-grab');
    dispatchPointer(nestedChip, 'pointerdown', DRAG_START_X);
    await waitFor(() => expect(queryFloating(SUBJECT_ID)).toBeNull());
    dispatchPointer(window, 'pointerup', DRAG_START_X);
    expect(outerDrop).not.toHaveBeenCalled();
  });
});
