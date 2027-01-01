import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { PaneScreenProvider } from '@ap/kernel/host';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformPageTitleLead, useHeaderOverflowDialog } from '../pageHost';
import { PlatformPage } from '../PlatformPage';
import { groupId, spaceId } from '@ap/contracts';

const features = { export: false, savedView: false, annotate: false, compare: false };
const menu = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('overview'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'overview' as const, features, pageKeys: [], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...menu('home', '/', { features: { ...features, board: true } }), primary: true },
  ],
});

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    vi.stubGlobal(name, memoryStorage());
  }
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

/** A button in the `⋯` menu that hands a dialog to the header overflow host. */
function OverflowDialogAction() {
  const show = useHeaderOverflowDialog();
  return <Button type="button" variant="ghost" size="sm" onClick={() => show?.(control => <Dialog open onOpenChange={open => { if (!open) control.close(); }}>
    <DialogContent closeLabel="닫기" onCloseAutoFocus={control.onCloseAutoFocus}><DialogTitle>열기 창</DialogTitle><DialogDescription>설명</DialogDescription></DialogContent>
  </Dialog>)}>창으로 열기…</Button>;
}

function mount(url: string, ui: ReactNode, permissions: string[] = ['platform:view']) {
  window.history.replaceState(null, '', url);
  const session = testSession(permissions as never);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>{ui}</PlatformProvider></I18nProvider>);
}
const more = () => screen.getByRole('button', { name: '더보기' });
const openMore = () => { fireEvent.click(more()); };
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 30)));

describe('PlatformPage ⋯ overflow dialog host', () => {
  it('keeps the item\'s dialog open after the menu closes, does not pull focus to 더보기, and returns focus there when it closes', async () => {
    mount('/', <PlatformPage secondaryActions={<OverflowDialogAction />}><p>body</p></PlatformPage>);
    await settle();
    openMore();
    fireEvent.click(await screen.findByRole('button', { name: '창으로 열기…' }));
    await settle();
    const dialog = await screen.findByRole('dialog', { name: '열기 창' });
    expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(more()).toHaveFocus();
  });
});

describe('PlatformPage title lead (#2727)', () => {
  const lead = <span data-testid="lead">Scope chip</span>;
  it('draws the host lead first in a main screen title row, before the breadcrumb', async () => {
    mount('/', <PlatformPageTitleLead.Provider value={lead}><PlatformPage><p>body</p></PlatformPage></PlatformPageTitleLead.Provider>);
    await settle();
    expect(screen.getByTestId('lead').closest('[data-title-lead]')!.nextElementSibling).toBe(screen.getByRole('navigation', { name: '이동 경로' }));
  });

  it('draws no lead in a pane', async () => {
    mount('/', <PlatformPageTitleLead.Provider value={lead}><PaneScreenProvider paneId="p1" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><PlatformPage><p>pane body</p></PlatformPage></PaneScreenProvider></PlatformPageTitleLead.Provider>);
    await settle();
    expect(screen.getByText('pane body')).toBeInTheDocument();
    expect(screen.queryByTestId('lead')).toBeNull();
  });
});
