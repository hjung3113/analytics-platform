import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const FEATURE_API = '/_mock/wp8-grants';
const WORKSPACE = 'd1000000-0000-4000-8000-000000000001';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: 'Sample Reviewer' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const EMPTY_PAGE = { items: [], page: { has_more: false } };

const FIXTURE = '/src/dev/fixtures/held-surfaces/index.html';

/**
 * Pins where focus goes in the detail drawer when its focused control can no longer hold it (#4819, #5033, docs §26). The drawer holds it, the
 * screen (`#platform-main`) while the drawer is covered. A control that is enabled again gets it back; the next content change gives a held focus to the tab.
 * `BODY` stands where a person pressed, where code let go of a control that could keep the focus, and where the control was not the shell's.
 * These run in a browser because jsdom does not take focus from a control that becomes `inert`, undrawn or `disabled`.
 */
const TABLE: Record<string, readonly (readonly [step: string, focus: string])[]> = {
  'gone: removed': [['remove', 'tab'], ['change', 'tab']],
  'gone: its parent removed': [['removeParent', 'tab']],
  'gone: replaced by a new control': [['replace', 'tab']],
  'gone: blur() and removal in one task': [['blurAndRemove', 'tab']],
  'control hidden, then shown': [['hide', 'drawer'], ['show', 'drawer'], ['change', 'tab']],
  'control hidden, then content changes': [['hide', 'drawer'], ['change', 'tab'], ['show', 'tab']],
  'control inert': [['inert', 'drawer'], ['change', 'tab'], ['release', 'tab']],
  'control undrawn': [['undraw', 'drawer'], ['change', 'tab'], ['draw', 'tab']],
  'drawer covered, control stays': [['cover', 'screen'], ['change', 'screen'], ['uncover', 'screen'], ['change', 'tab']],
  'disabled during a request': [['disable', 'drawer'], ['change', 'tab'], ['enable', 'tab'], ['remove', 'tab'], ['change', 'tab']],
  'disabled and enabled without a change': [['disable', 'drawer'], ['enable', 'control'], ['change', 'control']],
  'fieldset disabled': [['disableFieldset', 'drawer'], ['change', 'tab']],
  'disabled in the commit that changes the content': [['disableAndChange', 'drawer'], ['change', 'tab']],
  'inert in the commit that changes the content': [['inertAndChange', 'drawer'], ['change', 'tab']],
  'undrawn in the commit that changes the content': [['undrawAndChange', 'drawer'], ['change', 'tab']],
  'aria-disabled': [['ariaDisable', 'control'], ['change', 'control']],
  'disabled and enabled in one task': [['disableAndEnable', 'control'], ['change', 'control']],
  'focus moved outside, then the control goes': [['moveOutside', 'outside'], ['remove', 'outside'], ['change', 'outside']],
  'focus moved outside, then that element goes': [['moveOutside', 'outside'], ['change', 'outside'], ['removeOutside', 'BODY'], ['change', 'BODY']],
  'press outside, then the control goes': [['pressOutside', 'BODY'], ['change', 'BODY'], ['remove', 'BODY'], ['change', 'BODY']],
  'press outside with its default prevented, then the control goes': [['pressOutsidePrevented', 'control'], ['remove', 'tab']],
  'blur() by code': [['blur', 'BODY'], ['change', 'tab']],
  ...Object.fromEntries(['cover', 'coverAndHide'].flatMap(cover => ['remove', 'switchTab'].flatMap(goes => [
    // Picking a tab is a press: the person has the focus on the screen then.
    [`drawer covered (${cover}), control goes later (${goes})`, [[cover, 'screen'], [goes, 'screen'], ['uncover', 'screen'], ['change', goes === 'switchTab' ? 'screen' : 'tab']]],
    [`drawer covered (${cover}), control goes at once (${goes})`, [[`${cover}+${goes}`, 'screen'], ['uncover', 'screen'], ['change', 'tab']]],
  ]))),
};

async function openEquipmentSecondTab(page: Page) {
  await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
  await page.getByRole('row').getByRole('button', { name: /보기$/ }).first().click();
  const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
  const tabs = drawer.getByRole('tab');
  await expect(tabs.nth(1)).toBeVisible();
  await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  return { drawer, tabs, panel: drawer.getByRole('tabpanel') };
}

/** Runs every row in one open drawer: each row starts on the second tab with a new focused control. */
function runTable(page: Page, table: typeof TABLE) {
  return page.evaluate(async table => {
    const dialog = document.querySelector<HTMLElement>('[aria-label="상세 패널"] [role="dialog"]')!;
    const cover = dialog.parentElement!;
    // Longer than Chrome needs to drop focus from a disabled, inert or undrawn control: it does so when it draws the next frame.
    const settle = async () => {
      for (let frame = 0; frame < 4; frame += 1) await new Promise(done => { requestAnimationFrame(done); });
      await new Promise(done => { setTimeout(done, 30); });
    };
    const shownPanel = () => dialog.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
    const select = (index: number) => {
      dialog.querySelectorAll('[role="tab"]')[index]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    };
    // A tab reads its content when it opens: the row starts, or goes on, only after that content is drawn.
    const drawn = async (index: number) => {
      const tab = dialog.querySelectorAll('[role="tab"]')[index]!;
      while (tab.getAttribute('aria-selected') !== 'true' || !shownPanel().hasChildNodes() || dialog.querySelector('[aria-busy="true"]')) await settle();
      await settle();
    };
    const results: Record<string, [string, string][]> = {};
    for (const [name, steps] of Object.entries(table)) {
      select(1);
      await drawn(1);
      const box = document.createElement('fieldset');
      const own = document.createElement('button');
      const outside = document.createElement('button');
      box.append(own);
      shownPanel().append(box);
      document.body.append(outside);
      // A control that leaves with its tab must be one React drew; a `display: contents` wrapper cannot take focus.
      const byTab = steps.some(([step]) => step.includes('switchTab'));
      const control = byTab ? [...shownPanel().querySelectorAll<HTMLElement>('*')].find(node => node.getClientRects().length > 0)! : own;
      control.tabIndex = 0;
      await settle();
      control.focus();
      await settle();
      const change = () => { shownPanel().append(document.createElement('span')); };
      const actions: Record<string, () => void> = {
        change,
        remove: () => { control.remove(); },
        removeParent: () => { box.remove(); },
        replace: () => { control.replaceWith(document.createElement('button')); },
        blurAndRemove: () => { control.blur(); control.remove(); },
        blur: () => { control.blur(); },
        hide: () => { control.hidden = true; },
        show: () => { control.hidden = false; },
        inert: () => { box.inert = true; },
        release: () => { box.inert = false; },
        inertAndChange: () => { box.inert = true; change(); },
        undraw: () => { box.style.display = 'none'; },
        draw: () => { box.style.display = ''; },
        undrawAndChange: () => { box.style.display = 'none'; change(); },
        disable: () => { own.disabled = true; },
        enable: () => { own.disabled = false; },
        disableAndChange: () => { own.disabled = true; change(); },
        disableAndEnable: () => { own.disabled = true; own.disabled = false; },
        disableFieldset: () => { box.disabled = true; },
        ariaDisable: () => { own.setAttribute('aria-disabled', 'true'); },
        moveOutside: () => { outside.focus(); },
        removeOutside: () => { outside.remove(); },
        pressOutside: () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); control.blur(); },
        pressOutsidePrevented: () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); },
        cover: () => { cover.inert = true; },
        coverAndHide: () => { cover.inert = true; cover.hidden = true; },
        uncover: () => { cover.inert = false; cover.hidden = false; },
        switchTab: () => { select(0); },
      };
      const focused = () => {
        const active = document.activeElement;
        if (active === document.body) return 'BODY';
        if (active === control) return 'control';
        if (active === outside) return 'outside';
        if (active === dialog) return 'drawer';
        if (active?.id === 'platform-main') return 'screen';
        return active?.matches('[role="tab"][aria-selected="true"]') && dialog.contains(active) ? 'tab' : `other: ${active?.outerHTML.slice(0, 80)}`;
      };
      const seen: [string, string][] = focused() === 'control' ? [] : [['start', focused()]];
      for (const [step] of steps) {
        for (const action of step.split('+')) actions[action]!();
        await (step.includes('switchTab') ? drawn(0) : settle());
        seen.push([step, focused()]);
      }
      results[name] = seen;
      box.remove();
      outside.remove();
    }
    return results;
  }, table);
}

test.describe('상세 서랍에서 초점을 가진 컨트롤이 더 이상 초점을 가질 수 없을 때 (#4819, §26)', () => {
  // In parts, so one test stays far inside the CI time limit.
  const rows = Object.entries(TABLE);
  const PART = 4;
  for (let start = 0; start < rows.length; start += PART) test(`사라짐, 가려짐, 꺼짐마다 초점이 정해진 자리에 있다 (${start / PART + 1})`, async ({ page }) => {
    const part = Object.fromEntries(rows.slice(start, start + PART));
    await openEquipmentSecondTab(page);
    expect(await runTable(page, part)).toEqual(part);
  });

  test('브라우저 뒤로 가기로 초점을 가진 탭 본문이 숨으면 선택된 탭이 받는다', async ({ page }, testInfo) => {
    const { tabs, panel } = await openEquipmentSecondTab(page);
    await panel.focus();
    await expect(panel).toBeFocused();
    await page.goBack();
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.first()).toBeFocused();
    await evidence(page, testInfo, 'drawer-focus-hidden-tab');
  });

  test('창을 넓혀 초점을 가진 이동 줄이 숨으면 선택된 탭이 받는다', async ({ page }, testInfo) => {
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
    const opener = page.getByRole('table', { name: 'VOC 목록' }).getByRole('button', { name: voc.title });
    await opener.press('Enter');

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
    await evidence(page, testInfo, 'drawer-focus-navigation-hidden');
  });

  test('서랍에서 연 확인 대화상자: 버튼이 사라지면 대화상자가, 취소하면 연 버튼이 받는다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog');
    await page.getByRole('button', { name: 'A-100 수정' }).click();
    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    const opener = drawer.getByRole('button', { name: '비활성화', exact: true });
    await opener.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.evaluate(node => {
      const button = document.createElement('button');
      node.append(button);
      button.focus();
      node.setAttribute('data-test-focus-arrivals', '0');
      node.addEventListener('focusin', event => {
        if (event.target === node) {
          const arrivals = Number(node.getAttribute('data-test-focus-arrivals'));
          node.setAttribute('data-test-focus-arrivals', String(arrivals + 1));
        }
      });
    });
    await dialog.evaluate(node => { node.lastElementChild!.remove(); });
    await expect(dialog).toBeFocused();
    await expect(dialog).toHaveAttribute('data-test-focus-arrivals', '1');
    await dialog.getByRole('button', { name: '취소', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await evidence(page, testInfo, 'drawer-focus-dialog-cancelled');
  });

  test.describe('Strict Mode 화면', () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(`${FIXTURE}?scene=drawer-focus`);
      await expect(page.getByRole('dialog').getByRole('tab')).toHaveCount(2);
    });
    /** Presses a control outside the drawer from code: the person's focus must not move there. */
    const press = (page: Page, name: string) => page.getByRole('button', { name, includeHidden: true }).evaluate((node: HTMLElement) => { node.click(); });

    for (const goes of [false, true]) test(`읽는 동안 가려진 본문의 컨트롤이 ${goes ? '사라져도' : '남아도'} 답이 오면 선택된 탭이 받는다`, async ({ page }) => {
      await page.getByRole('button', { name: '본문 동작', exact: true }).focus();
      await press(page, '조회 전환');
      await expect(page.getByRole('dialog')).toBeFocused();
      if (goes) await press(page, '본문 동작 전환');
      await press(page, '조회 전환');
      await expect(page.getByRole('tab', { selected: true })).toBeFocused();
    });

    test('본문의 컨트롤이 사라지면 선택된 탭이 받는다', async ({ page }) => {
      await page.getByRole('button', { name: '본문 동작', exact: true }).focus();
      await press(page, '본문 동작 전환');
      await expect(page.getByRole('tab', { selected: true })).toBeFocused();
    });
    test('멈춘 서랍에서도 본문의 컨트롤이 사라지면 선택된 탭이 받는다', async ({ page }) => {
      await page.getByRole('button', { name: '본문 동작', exact: true }).focus();
      await press(page, '멈춤 전환');
      await expect(page.getByRole('button', { name: '본문 동작', exact: true })).toBeFocused();
      await press(page, '본문 동작 전환');
      await expect(page.getByRole('tab', { selected: true })).toBeFocused();
    });

    test('열린 목록 안의 컨트롤이 사라지면 목록이 초점을 받는다', async ({ page }) => {
      const opener = page.getByRole('button', { name: '서랍 안 목록' });
      await opener.click();
      const popover = page.getByRole('dialog').filter({ hasText: /^목록 내용/ });
      await page.getByRole('button', { name: '사라지는 동작' }).press('Enter');
      await expect(page.getByRole('button', { name: '사라지는 동작' })).toHaveCount(0);
      await expect(popover).toBeFocused();
      await press(page, '본문 동작 전환');
      await expect(page.getByRole('tab', { selected: true })).toBeFocused();
    });

    test('목록이 비활성 버튼의 초점을 잠시 맡고 버튼이 켜지면 돌려준다', async ({ page }) => {
      const opener = page.getByRole('button', { name: '서랍 안 목록' });
      await opener.click();
      const popover = page.getByRole('dialog').filter({ hasText: /^목록 내용/ });
      const action = popover.getByRole('button', { name: '사라지는 동작' });
      await action.focus();
      // Exercise the browser's native blur when pending work disables the focused control.
      await action.evaluate((node: HTMLButtonElement) => { node.disabled = true; });
      await expect(popover).toBeFocused();
      await action.evaluate((node: HTMLButtonElement) => { node.disabled = false; });
      await expect(action).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(popover).toBeHidden();
      await expect(opener).toBeFocused();
    });
  });
});
