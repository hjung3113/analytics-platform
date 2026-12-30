import type { Page } from '@playwright/test';
import { PRODUCTIVITY } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, mainHeading, signInAs } from './support';

// #5033: lost focus when a focused control disappears or a closing dialog returns focus to a hidden card.
type Node = { type: 'group'; panes: string[]; active: string } | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: Node[] };
const PERIOD = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';

const card = (page: Page, id: string) => page.locator(id === '' ? '#platform-main' : `#platform-side-${id}`);
const dock = (page: Page) => page.locator('[data-pane-dock]');
const paneTab = (page: Page, id: string) => dock(page).locator(`[role="tab"][data-tab-panel-id="${id}"]`);

const focusState = (page: Page) => page.evaluate(() => {
  const active = document.activeElement;
  const host = active?.closest('#platform-main, [data-side-screen]') as HTMLElement | null;
  return {
    onBody: active === null || active === document.body,
    inVisibleCard: Boolean(host && !host.hidden && !host.hasAttribute('inert')),
  };
});

type Shape = 'grouped' | 'beside';
async function openPair(page: Page, shape: Shape) {
  const panes = [
    { id: 'p0', previous: null, screen: { menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` } },
    { id: 'p1', previous: null, screen: { menuId: 'cycle-time', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` } },
  ];
  const group = (id: string): Node => ({ type: 'group', panes: [id], active: id });
  const tree: Node = shape === 'grouped' ? { type: 'group', panes: ['p0', 'p1'], active: 'p1' }
    : { type: 'branch', dir: 'row', sizes: [50, 50], children: [group('p0'), group('p1')] };
  await page.addInitScript(board => {
    if (!localStorage.getItem('platform:board:v2:engineer')) localStorage.setItem('platform:board:v2:engineer', board);
  }, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '묶음 점검', panes, selectedPaneId: 'p1', tree }] }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await page.getByRole('button', { name: /^탭 배치 저장 및 열기/ }).click();
  await page.getByRole('dialog', { name: '탭 배치 저장 및 열기', exact: true }).getByRole('button', { name: /^묶음 점검,.*새 탭에서 열기$/ }).click();
  await expect(card(page, 'p1')).toBeVisible();
  if (shape === 'beside') { await expect(card(page, '')).toBeVisible(); return; }
  await expect(paneTab(page, 'p1')).toBeAttached();
  await expect(card(page, '')).toBeHidden();
}

/** Where the focus is: the card itself, a control in it, or no card. */
const focusPlace = (page: Page) => page.evaluate(() => {
  const active = document.activeElement;
  if (!active || active === document.body) return 'nobody';
  if (active.matches('#platform-main, [data-side-screen]')) return active.id;
  return (active as HTMLElement).dataset.lostProbe ?? active.tagName;
});
/** Two frames and a task: whoever takes a loss has acted by then. */
const settled = (page: Page) => page.evaluate(() => new Promise<void>(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50)));
}));
/** Puts two buttons in `place`, outside every focus home, and focuses the first. */
async function putProbe(page: Page, place: string) {
  await page.locator(place).first().evaluate(host => {
    const wrap = document.createElement('div');
    wrap.dataset.lostWrap = '';
    for (const name of ['going', 'staying']) {
      const control = document.createElement('button');
      control.type = 'button';
      control.dataset.lostProbe = name;
      control.textContent = name;
      wrap.append(control);
    }
    const going = document.createElement('div');
    going.append(wrap.firstElementChild!);
    wrap.prepend(going);
    host.prepend(wrap);
  });
  await page.locator('[data-lost-probe="going"]').focus();
  await expect(page.locator('[data-lost-probe="going"]')).toBeFocused();
}
/** An empty place to press. */
const putPad = (page: Page) => page.evaluate(() => {
  const pad = document.createElement('div');
  pad.dataset.lostPad = '';
  pad.style.cssText = 'position:fixed;inset:0 auto auto 0;width:24px;height:24px;z-index:9999';
  document.body.append(pad);
});
type Way = 'removed' | 'hidden' | 'inert' | 'disabled';
const lose = (page: Page, way: Way) => page.locator('[data-lost-probe="going"]').evaluate((control, way) => {
  if (way === 'removed') control.remove();
  else (way === 'inert' ? control.parentElement! : control).setAttribute(way, '');
}, way);

/** What goes, the arrangement, and who has the focus then. */
const LOSSES: { what: string; shape: Shape; place: string; heir: string }[] = [
  { what: '본 화면의 컨트롤', shape: 'beside', place: '#platform-main', heir: 'platform-main' },
  { what: '옆 화면의 컨트롤', shape: 'beside', place: '#platform-side-p1', heir: 'platform-side-p1' },
  { what: '화면 밖 셸의 컨트롤', shape: 'beside', place: '[data-toast-anchor]', heir: 'platform-main' },
  { what: '본 화면이 탭 뒤에 있을 때 셸의 컨트롤', shape: 'grouped', place: '[data-toast-anchor]', heir: 'platform-side-p1' },
];
for (const { what, shape, place, heir } of LOSSES) {
  test(`${what}이 사라지거나 가려지거나 꺼지면 앞에 있는 화면이 포커스를 받는다`, async ({ page }) => {
    await openPair(page, shape);
    const seen: Record<string, string> = {};
    for (const way of ['removed', 'hidden', 'inert', 'disabled'] as const) {
      await putProbe(page, place);
      await lose(page, way);
      await settled(page);
      seen[way] = await focusPlace(page);
      await page.evaluate(() => { document.querySelector('[data-lost-wrap]')?.remove(); });
    }
    expect(seen).toEqual({ removed: heir, hidden: heir, inert: heir, disabled: heir });
  });
}

test('너비 조절 손잡이에 포커스를 두고 창을 좁혀 손잡이가 사라지면 본 화면이 포커스를 받는다', async ({ page }) => {
  await openPair(page, 'beside');
  const handle = page.getByRole('separator', { name: '두 화면 너비 조절', exact: true });
  await handle.focus();
  await expect(handle).toBeFocused();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(handle).toHaveCount(0);
  await expect.poll(() => focusPlace(page)).toBe('platform-main');
});

test('컨트롤이 사라진 뒤 페이지가 늦게 정한 자리는 셸이 빼앗지 않는다', async ({ page }) => {
  await openPair(page, 'beside');
  await putProbe(page, '#platform-side-p1');
  await lose(page, 'removed');
  await settled(page);
  expect(await focusPlace(page)).toBe('platform-side-p1');
  await page.locator('[data-lost-probe="staying"]').focus();
  await settled(page);
  expect(await focusPlace(page)).toBe('staying');
});

test('꺼진 컨트롤이 다시 켜지면 돌려주고, 그 전에 사람이 움직였으면 돌려주지 않는다', async ({ page }) => {
  await openPair(page, 'beside');
  const seen: string[] = [];
  let [chosen, kept] = ['', ''];
  const active = () => page.evaluate(() => { const at = document.activeElement!; return `${at.tagName}#${at.id} ${at.getAttribute('aria-label') ?? at.textContent}`; });
  for (const moves of [false, true]) {
    await putProbe(page, '#platform-side-p1');
    await lose(page, 'disabled');
    await settled(page);
    if (moves) { await page.keyboard.press('Tab'); chosen = await active(); }
    await page.locator('[data-lost-probe="going"]').evaluate(control => { control.removeAttribute('disabled'); });
    await settled(page);
    seen.push(await focusPlace(page));
    kept = await active();
    await page.evaluate(() => { document.querySelector('[data-lost-wrap]')?.remove(); });
  }
  expect(seen[0]).toBe('going');
  expect(['BODY', 'nobody', 'going', 'platform-side-p1']).not.toContain(seen[1]);
  expect(kept).toBe(chosen);
});

test('빈 곳을 눌러 포커스를 놓는 순간 컨트롤이 스스로 닫혀도 유실이 아니다', async ({ page }) => {
  await openPair(page, 'beside');
  await putProbe(page, '#platform-side-p1');
  await page.locator('[data-lost-probe="going"]').evaluate(control => { control.addEventListener('blur', () => { control.remove(); }, { once: true }); });
  await putPad(page);
  await page.locator('[data-lost-pad]').click();
  await settled(page);
  await expect(page.locator('[data-lost-probe="going"]')).toHaveCount(0);
  expect(await focusPlace(page)).toBe('nobody');
});

test('닫히는 창이 포커스를 돌려주는 동안 셸은 어느 화면에도 주지 않는다', async ({ page }) => {
  await openPair(page, 'beside');
  await putProbe(page, '#platform-side-p1');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('combobox', { name: '메뉴 검색', exact: true })).toBeFocused();
  await page.evaluate(() => {
    const log: string[] = [];
    (window as unknown as { cards: string[] }).cards = log;
    document.addEventListener('focusin', ({ target }) => {
      if ((target as Element).matches('#platform-main, [data-side-screen]')) log.push((target as Element).id);
    }, true);
  });
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-lost-probe="going"]')).toBeFocused();
  await settled(page);
  expect(await page.evaluate(() => (window as unknown as { cards: string[] }).cards)).toEqual([]);
});

for (const shape of ['beside', 'grouped'] as const) {
  test(`빈 곳을 누른 포커스는 유실이 아니다 (${shape})`, async ({ page }) => {
    await openPair(page, shape);
    await putProbe(page, '[data-toast-anchor]');
    await putPad(page);
    await page.locator('[data-lost-pad]').click();
    await page.evaluate(() => { document.querySelector('[data-lost-wrap]')?.remove(); });
    await settled(page);
    expect(await focusPlace(page)).toBe('nobody');
  });
}

test('메뉴 검색 중 뒤로 가기로 여는 쪽 카드가 가려진 뒤 Esc로 닫아도 포커스가 보이는 카드에 남는다 (E2-2)', async ({ page }) => {
  await openPair(page, 'grouped');

  await card(page, 'p1').getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(card(page, 'p1')).toHaveCount(0);
  await expect(card(page, '')).toBeVisible();

  const opener = card(page, '').locator('[data-platform-page-content] button:visible:not([disabled])').first();
  await opener.focus();
  await expect(opener).toBeFocused();

  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: '메뉴 검색', exact: true });
  await expect(search).toBeFocused();

  await page.goBack();
  await expect(paneTab(page, 'p1')).toBeAttached();
  await expect(card(page, 'p1')).toBeVisible();
  await expect(card(page, '')).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);

  await expect.poll(() => focusState(page)).toEqual({ onBody: false, inVisibleCard: true });
});

test.describe('포커스를 잃은 작업 영역 컨트롤', () => {
  const panel = (page: Page) => page.locator('[data-dock-panel="motion-breakdown"][data-dock-visible="true"]');
  const probe = (page: Page) => panel(page).locator('[data-focus-probe]');

  test.beforeEach(async ({ page }) => {
    await page.goto(SOURCE);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole('button').first()).toBeVisible();
    await panel(page).evaluate(element => {
      const wrap = document.createElement('div');
      const control = document.createElement('button');
      control.type = 'button';
      control.dataset.focusProbe = '';
      control.textContent = '포커스 점검';
      wrap.append(control);
      element.prepend(wrap);
    });
    await probe(page).focus();
    await expect(probe(page)).toBeFocused();
  });

  for (const attribute of ['hidden', 'inert', 'disabled'] as const) {
    test(`${attribute} 상태가 되면 작업 영역 패널이 포커스를 받는다`, async ({ page }, testInfo) => {
      await probe(page).evaluate((control, attribute) => {
        (attribute === 'inert' ? control.parentElement! : control).setAttribute(attribute, '');
      }, attribute);
      await expect(panel(page)).toBeFocused();
      await evidence(page, testInfo, `focus-home-${attribute}`);
    });
  }

  for (const tab of [false, true]) {
    test(`다시 활성화된 컨트롤의 포커스 복귀 (Tab 이동=${tab})`, async ({ page }, testInfo) => {
      await probe(page).evaluate(control => control.setAttribute('disabled', ''));
      await expect(panel(page)).toBeFocused();
      if (tab) {
        await page.keyboard.press('Tab');
        await expect(panel(page)).not.toBeFocused();
      }
      await probe(page).evaluate(control => control.removeAttribute('disabled'));
      if (tab) await expect(probe(page)).not.toBeFocused();
      else await expect(probe(page)).toBeFocused();
      await evidence(page, testInfo, tab ? 'focus-home-after-tab' : 'focus-home-restored');
    });
  }

  // A press inside a panel focuses the panel itself (tabindex -1), so the empty ground is outside the app.
  test('빈 곳을 누르면 포커스가 본문에 남는다', async ({ page }, testInfo) => {
    await page.evaluate(() => {
      const pad = document.createElement('div');
      pad.dataset.focusProbePad = '';
      pad.style.cssText = 'position:fixed;inset:0 auto auto 0;width:24px;height:24px;z-index:9999';
      document.body.append(pad);
    });
    await page.locator('[data-focus-probe-pad]').click();
    // Two frames: a holder that took the press for a loss would have acted by then.
    const onBody = await page.evaluate(() => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => resolve(document.activeElement === document.body), 0)));
    }));
    expect(onBody).toBe(true);
    await evidence(page, testInfo, 'focus-home-empty-press');
  });
});

test('설정 창 위에 뜬 이탈 질문에 머무르면 포커스가 설정 창의 컨트롤로 돌아간다', async ({ page }) => {
  await signInAs(page, 'engineer');
  await page.goto(PRODUCTIVITY);
  await page.getByRole('link', { name: '사이클타임 상세 보기', exact: true }).click();
  await expect(mainHeading(page)).toHaveText('사이클타임 상세');
  await page.getByRole('button', { name: '응답 시나리오', exact: true }).click();
  const simulation = page.getByTestId('edit-simulation');
  await simulation.getByRole('checkbox', { name: '편집 중 시뮬레이션', exact: true }).click();
  await simulation.getByRole('textbox', { name: '변경 내용', exact: true }).fill('규칙 A 수정');
  await page.keyboard.press('Escape');
  await page.locator('[data-settings-opener]').click();
  await page.getByRole('menuitem', { name: '개인 설정' }).click();
  const back = page.getByRole('dialog', { name: '개인 설정' }).getByRole('button').first();
  await back.focus();
  await expect(back).toBeFocused();

  await page.evaluate(() => { window.history.go(-2); });
  const stay = page.getByRole('alertdialog').getByRole('button', { name: '머무르기', exact: true });
  await expect(stay).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(stay).toHaveCount(0);
  await settled(page);
  await expect(back).toBeFocused();
});
