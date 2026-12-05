import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { DetailDrawer } from '../DetailDrawer';

// #3662: `reveal` brings a detail in front again when the user opens it again: nothing while it is in front (no redraw, no new read),
// a new takeover while another drawer (panel settings) borrows the slot.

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
