import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const FEATURE_API = '/_mock/wp8-grants';
const WORKSPACE = 'd1000000-0000-4000-8000-000000000001';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: 'Sample Reviewer' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const EMPTY_PAGE = { items: [], page: { has_more: false } };

async function openEquipmentSecondTab(page: Page) {
  await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
  const opener = page.getByRole('row').getByRole('button', { name: /보기$/ }).first();
  await expect(opener).toBeVisible();
  await opener.click();

  const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
  await expect(drawer).toBeVisible();
  const tabs = drawer.getByRole('tab');
  await expect(tabs.nth(1)).toBeVisible();
  await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);

  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const panel = drawer.getByRole('tabpanel');
  await expect(panel).toBeVisible();
  return { drawer, tabs, panel };
}

/**
 * Real-Chrome guards for #4819 (`useFocusFrame` on `DetailDrawer`):
 * - Probe 1: Radix hides a focused tabpanel via history back -> selected tab takes focus.
 * - Probe A: focused child inside a tabpanel disconnects in the same task -> first tab takes focus.
 * - Probe B: explicit `blur()` immediately before the same removal -> first tab still takes focus.
 * - Dialog in a drawer: closing a confirm dialog returns focus to its trigger without the drawer frame taking focus.
 * - `DeclaredNavigation`: widening the window until CSS hides the focused nav hands focus to the drawer's selected tab.
 * - C21: whole drawer `inert` (or `inert`+`hidden`) from outside while focused control goes (React/DOM, before/after check) -> `BODY` while inert, selected tab focused right after release and after a later content change.
 */
test.describe('포커스 프레임 브라우저 계약 (#4819, 06 §26)', () => {
  test('probe 1: Radix가 포커스된 탭 본문을 숨기면 선택된 탭으로 복구한다', async ({ page }, testInfo) => {
    const { tabs, panel } = await openEquipmentSecondTab(page);
    await panel.focus();
    await expect(panel).toBeFocused();

    await page.goBack();
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.first()).toBeFocused();
    await evidence(page, testInfo, 'focus-frame-probe-1-hidden-tab');
  });

  test('probe A: 포커스된 탭 내부 요소가 같은 태스크에서 제거되면 첫 탭으로 복구한다', async ({ page }, testInfo) => {
    const { tabs } = await openEquipmentSecondTab(page);
    const connected = await page.evaluate(async () => {
      const panel = document.querySelector('[aria-label="상세 패널"] [role="tabpanel"]:not([hidden])');
      const firstTab = document.querySelector('[aria-label="상세 패널"] [role="tab"]');
      // A `display: contents` wrapper cannot take focus: use the first child that is drawn.
      const node = [...(panel?.querySelectorAll<HTMLElement>('*') ?? [])].find(element => element.getClientRects().length > 0);
      if (!node || !firstTab) throw new Error('missing tabpanel child or first tab');
      node.tabIndex = -1;
      node.focus();
      if (document.activeElement !== node) throw new Error('the tab content did not take focus');
      firstTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      await Promise.resolve();
      return node.isConnected;
    });
    expect(connected).toBe(false);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.first()).toBeFocused();
    await evidence(page, testInfo, 'focus-frame-probe-a-removal');
  });

  test('probe B: blur() 직후 같은 태스크에서 제거돼도 첫 탭으로 복구한다', async ({ page }, testInfo) => {
    const { tabs } = await openEquipmentSecondTab(page);
    const connected = await page.evaluate(async () => {
      const panel = document.querySelector('[aria-label="상세 패널"] [role="tabpanel"]:not([hidden])');
      const firstTab = document.querySelector('[aria-label="상세 패널"] [role="tab"]');
      // A `display: contents` wrapper cannot take focus: use the first child that is drawn.
      const node = [...(panel?.querySelectorAll<HTMLElement>('*') ?? [])].find(element => element.getClientRects().length > 0);
      if (!node || !firstTab) throw new Error('missing tabpanel child or first tab');
      node.tabIndex = -1;
      node.focus();
      if (document.activeElement !== node) throw new Error('the tab content did not take focus');
      node.blur();
      firstTab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      await Promise.resolve();
      return node.isConnected;
    });
    expect(connected).toBe(false);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.first()).toBeFocused();
    await evidence(page, testInfo, 'focus-frame-probe-b-blur-removal');
  });

  test('서랍 안 확인 대화상자가 닫힐 때 서랍 프레임은 포커스를 가로채지 않는다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog');
    await page.getByRole('button', { name: 'A-100 수정' }).click();

    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await expect(drawer).toBeVisible();
    const deactivate = drawer.getByRole('button', { name: '비활성화', exact: true });
    await expect(deactivate).toBeVisible();
    await deactivate.click();

    const alertDialog = page.getByRole('alertdialog');
    await expect(alertDialog).toBeVisible();
    await page.evaluate(() => {
      const frame = document.querySelector('[aria-label="상세 패널"] [role="dialog"]');
      const hits: string[] = [];
      (window as unknown as { __focusFrameHits?: string[]; __stopFocusFrameHits?: () => void }).__focusFrameHits = hits;
      const onFocusIn = (event: Event) => {
        if (event.target === frame) hits.push('drawer-frame');
      };
      document.addEventListener('focusin', onFocusIn, true);
      (window as unknown as { __stopFocusFrameHits?: () => void }).__stopFocusFrameHits = () => {
        document.removeEventListener('focusin', onFocusIn, true);
      };
    });

    await alertDialog.getByRole('button', { name: '취소', exact: true }).click();
    await expect(alertDialog).toHaveCount(0);
    await expect(deactivate).toBeFocused();
    const hits = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      const win = window as unknown as { __focusFrameHits?: string[]; __stopFocusFrameHits?: () => void };
      win.__stopFocusFrameHits?.();
      return win.__focusFrameHits ?? [];
    });
    expect(hits).toEqual([]);
    await evidence(page, testInfo, 'focus-frame-dialog-in-drawer');
  });

  test('창을 넓혀 DeclaredNavigation이 CSS로 숨겨지면 서랍의 선택된 탭으로 포커스가 이동한다', async ({ page }, testInfo) => {
    const path = '/flow/inbox';
    const at = '2026-07-20T09:00:00.000Z';
    const voc = {
      id: 'd1000000-0000-4000-8000-000000000021',
      display_id: 'VOC-1204',
      title: 'Sample VOC',
      primary_managed_system_id: SYSTEM,
      reporter_id: ACTOR.id,
      reporter_facing_status: 'reviewing',
      triage_state: 'triaged',
      review_postponed_at: null,
      source_context: 'direct_use',
      created_at: at,
      updated_at: at,
      attachment_count: 0,
    };
    await page.setViewportSize({ width: 900, height: 900 });
    await signInAs(page, 'admin');
    await page.addInitScript(featureApiPath => { Object.assign(window, { __apE2E: { featureApiPath } }); }, path);
    const defaults: Record<string, unknown> = {
      '/me': { actor: { ...ACTOR, role_level: 'admin' }, workspace_id: WORKSPACE },
      '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
      '/me/permissions/scope': { scope: { kind: 'all' } },
      '/managed-systems': { items: [{ id: SYSTEM, name: 'Sample System' }], total: 1 },
      '/nav/counts': { counts: {} },
      '/notifications': { ...EMPTY_PAGE, unread_count: 0 },
      '/vocs': { ...EMPTY_PAGE, items: [voc] },
      [`/vocs/${voc.id}`]: {
        ...voc,
        description_rich_content: { type: 'doc', content: [] },
        next_actions: [],
        next_reporter_states: { allowed: [], forbidden: {} },
        linked_execution: { findingRef: null, taskRef: null },
        conversation_timeline: [],
        conversation_page: EMPTY_PAGE.page,
        permission_decisions: {},
        attachments: [],
      },
      [`/vocs/${voc.id}/conversation`]: EMPTY_PAGE,
    };
    await page.route(`**${FEATURE_API}/**`, route => {
      const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
      return route.fulfill({ json: defaults[endpoint] ?? EMPTY_PAGE });
    });

    await page.goto(path);
    await page.getByText(voc.display_id, { exact: true }).first().click();

    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: '크게 보기' }).click();

    const nav = drawer.locator('[data-detail-navigation]');
    await expect(nav).toBeVisible();
    const navButton = nav.getByRole('button').first();
    await navButton.focus();
    await expect(navButton).toBeFocused();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(nav).toBeHidden();
    const selectedTab = drawer.getByRole('tab', { selected: true }).first();
    await expect(selectedTab).toBeFocused();
    await expect(selectedTab).toBeVisible();
    await evidence(page, testInfo, 'focus-frame-declared-navigation-css-hide');
  });

  for (const hide of ['inert', 'inert+hidden'] as const)
    for (const removal of ['react', 'dom'] as const)
      for (const order of ['after-check', 'same-task'] as const)
        test(`C21: 서랍 바깥이 ${hide}인 동안 포커스된 요소가 ${removal}(${order})로 사라진 뒤 풀리면 선택된 탭으로 복구한다`, async ({ page }, testInfo) => {
          await openEquipmentSecondTab(page);
          const result = await page.evaluate(async ({ hide, removal, order }) => {
            const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
            const host = document.querySelector<HTMLElement>('[aria-label="상세 패널"]');
            const dialog = host?.querySelector<HTMLElement>('[role="dialog"]');
            const wrapper = dialog?.parentElement;
            const panel = dialog?.querySelector('[role="tabpanel"]:not([hidden])');
            const node = [...(panel?.querySelectorAll<HTMLElement>('*') ?? [])].find(element => element.getClientRects().length > 0);
            if (!dialog || !wrapper || !node) throw new Error('missing drawer wrapper or tabpanel child');

            const isSelectedTab = () => {
              const selected = dialog.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
              return !!selected && document.activeElement === selected;
            };

            node.tabIndex = -1;
            node.focus();
            const focused = document.activeElement === node;
            wrapper.inert = true;
            if (hide === 'inert+hidden') wrapper.hidden = true;
            if (order === 'after-check') await wait(500);
            if (removal === 'react') {
              dialog.querySelector('[role="tab"]')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
            } else {
              node.remove();
            }
            await wait(500);
            const connected = node.isConnected;
            const whileInertOnBody = document.activeElement === document.body;

            wrapper.inert = false;
            wrapper.hidden = false;
            await wait(500);
            const selectedTabAfterRelease = isSelectedTab();

            const late = document.createElement('span');
            dialog.querySelector('[role="tabpanel"]:not([hidden])')?.append(late);
            await wait(500);
            const selectedTabAfterLaterChange = isSelectedTab();
            return { focused, connected, whileInertOnBody, selectedTabAfterRelease, selectedTabAfterLaterChange };
          }, { hide, removal, order });

          expect(result.focused).toBe(true);
          expect(result.connected).toBe(false);
          expect(result.whileInertOnBody).toBe(true);
          expect(result.selectedTabAfterRelease).toBe(true);
          expect(result.selectedTabAfterLaterChange).toBe(true);
          await evidence(page, testInfo, `focus-frame-c21-${hide.replace('+', '-')}-${removal}-${order}`);
        });
});
