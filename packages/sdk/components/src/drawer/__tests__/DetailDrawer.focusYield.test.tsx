import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useRef, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { DetailDrawer } from '../DetailDrawer';

// #3662: a drawer that closes with an explicit focus return (panel settings) hands focus to that return, not to the detail
// that comes back in front of the same slot. The yield belongs to that slot's own handoff, once.

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const, primary: true, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false, board: false } }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

function SlotHost({ name }: { name: string }) {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label={name} />;
}
function Slot({ name, children }: { name: string; children?: ReactNode }) {
  return <DetailPanelSlotProvider>{children}<SlotHost name={name} /></DetailPanelSlotProvider>;
}
const tree = (ui: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{ui}</PlatformProvider></I18nProvider>;
const tabs = (label: string) => [{ id: 'a', label, content: <p>{label}</p> }];
const flushTask = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const closeOf = (name: string) => within(screen.getByRole('dialog', { name })).getByRole('button', { name: '상세 닫기' });

/**
 * Slot two (rendered first): detail A, and B that takes the slot from A. Slot one: detail C, and panel settings with an explicit return over it,
 * so closing settings yields focus to C in slot one; a yield that leaked out of slot one would reach A first.
 */
function TwoSlots({ settingsOpen = false }: { settingsOpen?: boolean }) {
  const [settings, setSettings] = useState(settingsOpen);
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button type="button" ref={trigger}>settings trigger</button>
    <button type="button" onClick={() => setA(true)}>open A</button>
    <button type="button" onClick={() => setB(true)}>open B</button>
    <button type="button" onClick={() => setSettings(true)}>open settings</button>
    <button type="button" onClick={() => setB(false)}>close B</button>
    <button type="button" onClick={() => { setSettings(!settings); setB(false); }}>toggle settings and close B</button>
    <Slot name="two">
      {a && <DetailDrawer title="A" onClose={() => setA(false)} tabs={tabs('Attributes A')} />}
      {b && <DetailDrawer title="B" onClose={() => setB(false)} tabs={tabs('Attributes B')} />}
    </Slot>
    <Slot name="one">
      <DetailDrawer title="C" focusOnOpen={false} onClose={() => {}} tabs={tabs('Attributes C')} />
      {settings && <DetailDrawer title="Settings" closeOnSuperseded returnFocusRef={trigger} onClose={() => setSettings(false)} tabs={tabs('Connection')} />}
    </Slot>
  </>;
}

function openAThenB() {
  fireEvent.click(screen.getByRole('button', { name: 'open A' }));
  fireEvent.click(screen.getByRole('button', { name: 'open B' }));
  expect(screen.getByRole('dialog', { name: 'B' })).toBeTruthy();
}

it('a StrictMode replay of a newly opened explicit-return drawer does not stop another slot\'s resumed detail from taking focus (#3662 R1)', async () => {
  render(<StrictMode>{tree(<TwoSlots />)}</StrictMode>);
  openAThenB();
  // Same task: the replay's cleanup of the new settings content must leave nothing behind that the next resume in slot two reads.
  fireEvent.click(screen.getByRole('button', { name: 'open settings' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'close B' }));
  expect(closeOf('A')).toHaveFocus();
  await flushTask();
  expect(closeOf('A')).toHaveFocus();
});

it('an explicit-return close in one slot does not stop a detail resumed in another slot from taking focus (#3662 R1)', async () => {
  render(tree(<TwoSlots settingsOpen />));
  openAThenB();
  closeOf('Settings').focus();
  fireEvent.click(screen.getByRole('button', { name: 'toggle settings and close B' }));
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(closeOf('A')).toHaveFocus();
  await flushTask();
  expect(closeOf('A')).toHaveFocus();
});

/** One slot: detail A, then panel settings over it whose trigger a confirm dialog hides (`aria-hidden`) while settings close. */
function HiddenTrigger() {
  const [settings, setSettings] = useState(false);
  const [a, setA] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    {/* The page fallback a closing detail uses when its trigger is gone; a waiting resumed detail goes before it. */}
    <main id="platform-main" tabIndex={-1} />
    <div data-testid="trigger-row">
      <button type="button" onClick={() => setA(true)}>open A</button>
      <button type="button" ref={trigger} onClick={() => setSettings(true)}>settings trigger</button>
    </div>
    <Slot name="one">
      {a && <DetailDrawer title="A" onClose={() => setA(false)} tabs={tabs('Attributes A')} />}
      {settings && <DetailDrawer title="Settings" focusOnOpen closeOnSuperseded returnFocusRef={trigger} onClose={() => setSettings(false)} tabs={tabs('Connection')} />}
    </Slot>
  </>;
}

it.each([
  ['usable again', true, 'settings trigger'],
  ['still hidden', false, 'A'],
] as const)('a deferred explicit return (trigger hidden at close, %s) decides focus before the resumed detail (#3662 R2)', async (_case, reveal, expected) => {
  render(tree(<HiddenTrigger />));
  fireEvent.click(screen.getByRole('button', { name: 'open A' }));
  expect(closeOf('A')).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'settings trigger' }));
  expect(closeOf('Settings')).toHaveFocus();
  const row = screen.getByTestId('trigger-row');
  row.setAttribute('aria-hidden', 'true');
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'A' })).toBeTruthy();
  if (reveal) row.removeAttribute('aria-hidden');
  await flushTask();
  await flushTask();
  if (expected === 'A') expect(closeOf('A')).toHaveFocus();
  else expect(document.activeElement).toBe(screen.getByText('settings trigger'));
});

/** `reveal` asks a detail to come in front again: a no-op while it is in front, a new takeover while another drawer holds the slot. */
function Reveal() {
  const [opens, setOpens] = useState(0);
  const [settings, setSettings] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button type="button" onClick={() => setOpens(count => count + 1)}>open A again</button>
    <button type="button" ref={trigger} onClick={() => setSettings(true)}>settings trigger</button>
    <Slot name="one">
      <DetailDrawer title="A" reveal={opens} onClose={() => {}} tabs={tabs('Attributes A')} />
      {settings && <DetailDrawer title="Settings" closeOnSuperseded returnFocusRef={trigger} onClose={() => setSettings(false)} tabs={tabs('Connection')} />}
    </Slot>
  </>;
}

it('reveal keeps a detail already in front and takes the slot back from a drawer that borrowed it (#3662 R3)', () => {
  render(tree(<Reveal />));
  const body = screen.getByText('Attributes A');
  fireEvent.click(screen.getByRole('button', { name: 'open A again' }));
  expect(screen.getByText('Attributes A')).toBe(body);
  fireEvent.click(screen.getByRole('button', { name: 'settings trigger' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'open A again' }));
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'A' })).toBeTruthy();
});
