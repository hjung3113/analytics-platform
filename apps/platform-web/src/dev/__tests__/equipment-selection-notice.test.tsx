import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseQuery, type AddressMode } from '@ap/contracts';
import { createBasePathLocation, I18nProvider, PlatformLink, PlatformProvider, usePlatform } from '@ap/kernel';
import { getRole, setRole } from '@ap/mock-server';
import { AppShell, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { featureSlot } from '../../feature-systems';
import { registry } from '../../menus';
import { spaceSystems } from '../../space-systems';

const previousRole = getRole();
const base = '/preview';
const master = '/mars/equipment-master';
const detail = '/mars/equipment-detail/PHOTO0103';
const scope = '?v=1&scopeId=MEM';
const applied = '&selectedEquipmentIds=PHOTO0105';
const replaces = '설비 선택이 바뀝니다.';
const clears = '설비 선택이 해제됩니다.';

async function mount(href: string, { shell = false, children, mode = 'v1' }: { shell?: boolean; children?: React.ReactNode; mode?: AddressMode } = {}) {
  if (shell) setRole('admin');
  const assembly = await createAssembly({ registry }) as Assembly;
  window.history.replaceState(null, '', base + href);
  if (shell && assembly.spaceSystems) {
    const search = assembly.spaceSystems;
    spaceSystems.start(['section22'], search);
  }
  const content = children ?? <RouteOutlet />;
  render(<I18nProvider>
    <PlatformProvider registry={registry} adapter={assembly.adapter} equipmentAxes={EQUIPMENT_AXES}
      location={createBasePathLocation(base)} addressMode={mode} addressStates={assembly.addressStates} slots={shell ? { features: featureSlot() } : undefined}>
      {shell ? <AppShell>{content}</AppShell> : content}
    </PlatformProvider>
  </I18nProvider>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  spaceSystems.reset();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

function AppliedSelection() {
  const { global } = usePlatform();
  return <output aria-label="Applied equipment">{global.selection?.join(', ')}</output>;
}

function address(link: HTMLElement) {
  const href = link.getAttribute('href');
  expect(href).toMatch(/^\/preview\//);
  return new URL(href!, window.location.origin);
}

function expectNotice(link: HTMLElement, notice: string) {
  expect(link).toHaveAccessibleDescription(expect.stringContaining(notice));
  expect(within(link).getByText(notice)).toBeVisible();
}

describe('§22 equipment selection changes', () => {
  it('describes the replacement on Equipment Detail and preserves the query requirement', async () => {
    await mount(detail + scope + applied + '&tab=analysis');
    const link = await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' });
    expect(address(link).pathname).toBe(base + '/mars/cycle-time');
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
    expect(link.getAttribute('aria-describedby')?.split(/\s+/).length).toBeGreaterThan(1);
  });

  it('guards the bulk analysis link after selecting a different equipment row', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
    await mount(master + scope + applied + '&selectedEquipmentIds=PHOTO0103&q=PHOTO0103');
    const row = await screen.findByRole('row', { name: /PHOTO0103/ });
    fireEvent.click(within(row).getByRole('checkbox'));
    const link = await screen.findByRole('link', { name: '선택 설비로 분석' });
    expect(address(link).pathname).toBe(base + '/mars/productivity-overview');
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
  });

  it('guards all per-equipment Cycle Time destinations and preserves their titles', async () => {
    const period = '&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
    await mount('/mars/productivity-overview' + scope + period + '&roomNames=PHOTO');
    const links = await screen.findAllByRole('link', { name: '사이클타임 상세' });
    for (const link of links) {
      const url = address(link);
      const row = link.closest('li');
      expect(url.pathname).toBe(base + '/mars/cycle-time');
      const { selection } = parseQuery(url.search).global;
      expect(selection).toHaveLength(1);
      expect(row).toHaveTextContent(selection![0]);
      expect(link).toHaveAttribute('title', '설비 선택을 이 설비로 바꾸고 사이클타임 상세로 이동합니다.');
      expectNotice(link, replaces);
    }
  });

  it('keeps all three scoped feature destinations cleared and retains their return address', async () => {
    await mount(master + scope + applied, { shell: true });
    const toggle = await screen.findByRole('button', { name: '설비관리' });
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    const features = await screen.findByRole('navigation', { name: '기능 · MARS' });
    const links = within(features).getAllByRole('link');
    expect(links).toHaveLength(3);
    for (const link of links) {
      const url = address(link);
      expect(parseQuery(url.search).global.selection).toBeNull();
      const origin = new URL(url.searchParams.get('returnTo')!, window.location.origin);
      expect(origin.pathname).toBe(master);
      expect(parseQuery(origin.search).global.selection).toEqual(['PHOTO0105']);
      expectNotice(link, clears);
    }
    Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
    fireEvent.click(within(features).getByRole('link', { name: 'Task · MARS, 기능' }));
    const back = await screen.findByRole('link', { name: '← 설비 마스터로 돌아가기' });
    expect(parseQuery(address(back).search).global.selection).toEqual(['PHOTO0105']);
    expectNotice(back, replaces);
  });

  it('describes the clear on the home exit for a forbidden scope', async () => {
    await mount(master + '?v=1&scopeId=XIA' + applied);
    const link = await screen.findByRole('link', { name: '홈으로' });
    expect(address(link).pathname).toBe(base + '/home');
    expect(parseQuery(address(link).search).global).toMatchObject({ scopeId: null, selection: null });
    expectNotice(link, clears);
  });

  it.each(['v1', 'state'] as const)('describes an accepted address-only return in %s mode and restores the original selection', async mode => {
    const origin = master + scope + '&selectedEquipmentIds=PHOTO0103';
    await mount(detail + scope + applied + '&returnTo=' + encodeURIComponent(origin), {
      mode, children: <><RouteOutlet /><AppliedSelection /></>,
    });
    const link = await screen.findByRole('link', { name: '← 이전 화면으로 돌아가기' });
    expect(address(link).pathname).toBe(base + master);
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expectNotice(link, replaces);
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByLabelText('Applied equipment')).toHaveTextContent('PHOTO0103'));
    expect(window.location.pathname).toBe(base + master);
  });

  it('does not describe a same-equipment Cycle Time destination', async () => {
    await mount(detail + scope + '&equipmentIds=PHOTO0103&tab=analysis');
    const link = await screen.findByRole('link', { name: '이 설비로 사이클타임 상세' });
    expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103']);
    expect(link).not.toHaveAccessibleDescription(expect.stringContaining(replaces));
  });

  it('compares the applied set and independent object ID, and follows the latest applied context', async () => {
    function Links() {
      const { linkTo, setGlobal } = usePlatform();
      return <>
        <PlatformLink href={linkTo('equipment-detail', { params: { equipmentId: 'PHOTO0103' } })}>Object</PlatformLink>
        <PlatformLink href={linkTo('cycle-time', { global: { selection: ['PHOTO0105', 'PHOTO0103'] } })}>Same set</PlatformLink>
        <PlatformLink href={linkTo('cycle-time', { global: { selection: [] } })}>Empty selection</PlatformLink>
        <button type="button" onClick={() => setGlobal({ selection: [] })}>Apply empty</button>
      </>;
    }
    await mount(master + scope + '&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105', { children: <Links /> });
    for (const name of ['Object', 'Same set']) {
      const link = screen.getByRole('link', { name });
      expect(parseQuery(address(link).search).global.selection).toEqual(['PHOTO0103', 'PHOTO0105']);
      expect(link).not.toHaveAccessibleDescription();
    }
    const empty = screen.getByRole('link', { name: 'Empty selection' });
    expect(address(empty).searchParams.get('equipmentSelection')).toBe('none');
    expectNotice(empty, clears);
    fireEvent.click(screen.getByRole('button', { name: 'Apply empty' }));
    expect(empty).not.toHaveAccessibleDescription();
    expectNotice(screen.getByRole('link', { name: 'Same set' }), replaces);
  });
});
