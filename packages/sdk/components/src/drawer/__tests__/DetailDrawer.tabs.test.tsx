import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailDrawer } from '../DetailDrawer';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}
const tree = (ui: ReactNode) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>{ui}<SlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>;

describe('DetailDrawer tab row (06 §13, #886 UX-8)', () => {
  it.each([undefined, 'Validation request'])('shortens a UUID header ID with title %s', async title => {
    const id = '12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    render(tree(<DetailDrawer id={id} title={title} onClose={() => {}} tabs={[]} />));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(title ?? '12345678…');
    expect(within(dialog).getByText('12345678…')).toHaveAttribute('title', id);
    expect(dialog).toHaveAccessibleDescription(id);
    expect(dialog).not.toHaveTextContent(id);
  });

  it.each(['VF-001', 'KI-8'])('keeps the existing header for readable ID %s', async id => {
    render(tree(<DetailDrawer id={id} onClose={() => {}} tabs={[]} />));
    const dialog = await screen.findByRole('dialog', { name: id });
    expect(within(dialog).getByRole('heading', { name: id })).not.toHaveAttribute('title');
    expect(dialog).not.toHaveAccessibleDescription();
  });

  it('puts the record ID, linked title, copy, expand and close in one toolbar', async () => {
    render(tree(<DetailDrawer id="EQ1" title="Lithius-Pro" fullPageHref="/equipment/EQ1" copyPage={{}}
      onClose={() => {}} tabs={[{ id: 'a', label: '속성', content: '본문' }]} />));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName('Lithius-Pro');
    expect(within(dialog).getByRole('region', { name: 'Lithius-Pro' })).toHaveTextContent('본문');
    const header = dialog.querySelector('header')!;
    expect(header).toHaveClass('h-toolbar');
    const title = within(header).getByRole('link', { name: 'Lithius-Pro' });
    expect(title).toHaveAttribute('href', '/equipment/EQ1');
    const recordId = within(header).getByText('EQ1');
    expect(recordId).toHaveClass('t-mono');
    expect(recordId.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(header).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      '링크 복사', '크게 보기', '상세 닫기',
    ]);
    expect(within(header).queryByRole('button', { name: '더 보기' })).toBeNull();
  });

  it('uses the requested ID as the drawer name when the record is missing', async () => {
    render(tree(<DetailDrawer missing id="EQ1" onClose={() => {}} />));
    const dialog = await screen.findByRole('dialog', { name: 'EQ1' });
    expect(within(dialog).getByRole('heading', { name: 'EQ1' })).toBeVisible();
  });

  it('keeps arrival focus when an alternate detail identity opts out of claiming focus', async () => {
    const arrival = document.createElement('button'); document.body.append(arrival); arrival.focus();
    const view = render(tree(<DetailDrawer focusOnOpen={false} title="상세" onClose={() => {}} tabs={[{ id: 'a', label: '속성', content: <p>속성 내용</p> }]} />));
    await screen.findByRole('dialog');
    expect(document.activeElement).toBe(arrival);
    view.unmount();
    expect(document.activeElement).toBe(arrival);
    arrival.remove();
  });
  it('draws no tab row for a single tab and shows its content', async () => {
    render(tree(<DetailDrawer title="상세" onClose={() => {}} tabs={[{ id: 'a', label: '속성', content: <p>속성 내용</p> }]} />));
    expect(await screen.findByText('속성 내용')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
    // Still a keyboard-scrollable region, named by the drawer title (as the tabpanel was focusable).
    expect(screen.getByRole('region', { name: '상세' }).getAttribute('tabindex')).toBe('0');
  });

  it('keeps the tab row for two or more tabs', async () => {
    render(tree(<DetailDrawer title="상세" onClose={() => {}} tab="b" tabs={[{ id: 'a', label: '속성', content: <p>속성 내용</p> }, { id: 'b', label: '이력', content: <p>이력 내용</p> }]} />));
    expect(await screen.findByText('이력 내용')).toBeTruthy();
    const list = screen.getByRole('tablist', { name: '상세 탭' });
    expect(list.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: '이력' }).getAttribute('aria-selected')).toBe('true');
  });
});

// The aside clips its overflow, so an outset ring shows only its top edge (#914 A1). jsdom has no layout: pin the classes.
describe('DetailDrawer focus ring stays inside the clipped aside (#914 A1)', () => {
  it.each([
    ['one tab (region)', [{ id: 'a', label: '속성', content: <p>속성 내용</p> }], 'region'],
    ['several tabs (tabpanel)', [{ id: 'a', label: '속성', content: <p>속성 내용</p> }, { id: 'b', label: '이력', content: <p>이력 내용</p> }], 'tabpanel'],
  ] as const)('%s', async (_name, tabs, role) => {
    render(tree(<DetailDrawer title="상세" onClose={() => {}} tabs={[...tabs]} />));
    await screen.findByText('속성 내용');
    const panel = screen.getByRole(role, { name: role === 'region' ? '상세' : undefined });
    expect(panel.className).toContain('focus-visible:ring-inset');
    expect(panel.className).toContain('focus-visible:ring-offset-0');
    expect(panel.className).not.toContain('focus-visible:ring-offset-2');
  });
});

it.each([1, 2])('rejects an unknown controlled tab with %s declared tabs (#2028 SHE-16)', async count => {
  const recover = vi.fn();
  render(tree(<DetailDrawer title="상세" tab="unknown" onTabRecover={recover} onClose={() => {}} tabs={Array.from({ length: count }, (_, i) => ({ id: String(i), label: String(i), content: <p>Private content</p> }))} />));
  expect(await screen.findByRole('alert')).toHaveTextContent('unknown');
  expect(screen.queryByText('Private content')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '값 지우기' }));
  expect(recover).toHaveBeenCalledOnce();
});
