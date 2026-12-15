import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { liveContextActions, PERIOD } from './contract-helpers';
import { browserPreferenceKey, expectAppliedChip, pageConditions, queryEditor, workspaceLayout, contextBar, evidence, expandPageHead, expandQueryBar, fitWorkspace, pickTargetRoom, query, queryBar, settledBox, setScenario, signInAs, tableStatusLine, waitForFiniteAnimations } from './support';

/**
 * Platform contract checks (#44). Each `describe` is one contract area of docs/06; each test is one reported check.
 * Menu screens are only the consumers the contract is observed through — assertions target kernel/shell behavior.
 */

test.describe('토큰 소비 계약 (06 §23, ADR-0011/ADR-0058)', () => {
  test('기능 화면 base 값이 theme보다 우선하고 플랫폼 control 경계는 label 대비를 유지한다', async ({ page }, testInfo) => {
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM');
    // #1218: the page filter row is gone — the toolbar quick search is the screen's platform control (components.md §15).
    const search = page.getByRole('searchbox', { name: '이름 또는 지표 ID' });
    await expect(search).toBeVisible();
    await expect(page.locator('body')).toHaveCSS('font-size', '13px');
    await expect(page.locator('body')).toHaveCSS('font-family', /Pretendard Variable/);
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(236, 239, 243)');
    // Shared toolbar Input primitive (inputSize="toolbar"): 32px surface with 13px text.
    await expect(search).toHaveCSS('font-size', '13px');
    await evidence(page, testInfo, 'feedbackops-token-cascade');
  });
});

test.describe('Mono table typography (#2726)', () => {
  test('the metric ID link keeps the accent color', async ({ page }) => {
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM');
    const id = page.getByRole('table').locator('a.t-mono').first();
    await expect(id).toBeVisible();
    await expect(id).toHaveCSS('color', 'rgb(20, 40, 160)');
  });

  test('the retired software version inherits its muted cell color', async ({ page }) => {
    await signInAs(page, 'admin');
    // B-10 has a retired v3.1 in the mock catalog.
    await page.goto('/log/knowledge/models/00000003-0000-4000-8000-00000000000a?v=1&scopeId=MEM');
    const cell = page.getByRole('table', { name: 'SW 버전 목록' }).getByRole('cell', { name: 'v3.1', exact: true });
    await expect(cell).toHaveCSS('color', 'rgb(91, 102, 120)');
    await expect(cell.locator('.t-mono')).toHaveCSS('color', 'rgb(91, 102, 120)');
  });
});

test.describe('관리 레이아웃 필터 줄 — 레일 없음 (06 §12.6, ADR-0105)', () => {
  for (const [lang, headers] of [
    ['ko', [['action', '작업'], ['source', '출처'], ['targetType', '대상 유형'], ['changes', '변경 필드'], ['original', '원본']]],
    ['en', [['action', 'Action'], ['source', 'Source'], ['targetType', 'Target type'],
      ['changes', 'Changed fields'], ['original', 'Raw']]],
  ] as const) {
    test(`1440 audit filter headers show their full labels (${lang})`, async ({ page }) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await page.goto('/operations/admin-audit?v=1');
      const table = page.getByRole('grid', { name: /변경 감사 목록|Audit trail list/i });
      await expect(table).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; });
      for (const [id, label] of headers) {
        const text = table.locator(`[role="columnheader"][data-column="${id}"]`).getByText(label, { exact: true });
        await expect(text).toBeVisible();
        expect(await text.evaluate(node => node.scrollWidth - node.clientWidth), label).toBeLessThanOrEqual(1);
      }
    });
  }

  // #4037 10-03: the time cell carries `YYYY-MM-DD HH:mm`; its last digit was hidden by the next column.
  test('1440 변경 감사의 시각 칸은 분 끝자리까지 보인다 (#4037)', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/operations/admin-audit?v=1');
    const times = page.getByRole('grid', { name: /변경 감사 목록|Audit trail list/i }).locator('[role="row"][data-row-id] time');
    await expect(times.first()).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    const overflow = await times.evaluateAll(nodes => nodes.map(node => {
      const cell = node.closest<HTMLElement>('[role="cell"], [role="gridcell"], td')!;
      const style = getComputedStyle(cell);
      return node.getBoundingClientRect().right - (cell.getBoundingClientRect().right - parseFloat(style.paddingRight));
    }));
    expect(Math.max(...overflow)).toBeLessThanOrEqual(0.5);
  });

  // #4037 10-07
  test('메뉴 검색 «이력»은 변경 감사를 찾는다 (#4037)', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.goto('/home');
    await page.keyboard.press('Control+K');
    await page.getByRole('combobox', { name: '메뉴 검색' }).fill('이력');
    await expect(page.getByRole('option', { name: /변경 감사/ })).toBeVisible();
  });

  for (const [lang, originalName, viewName, actionsName] of [['ko', '원본', '원본', '동작'], ['en', 'Raw', 'View raw values', 'Actions']] as const) {
    test(`1440 audit keeps its column order with every column before the reason beside pinned Actions (${lang})`, async ({ page }) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await page.goto('/operations/admin-audit?v=1');
      const table = page.getByRole('grid', { name: /변경 감사 목록|Audit trail list/i });
      const original = table.getByRole('columnheader', { name: originalName, exact: true });
      const actions = table.getByRole('columnheader', { name: actionsName, exact: true });
      await expect(original).toBeVisible();
      // The vertical scrollbar of the loaded rows narrows the scrollport, so measure after they are there.
      await expect(table.locator('[role="row"][data-row-id]').first()).toBeVisible();
      expect(await table.getByRole('columnheader').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-column'))))
        .toEqual(['at', 'actor', 'action', 'source', 'targetType', 'targetId', 'changes', 'original', 'reason', '_action']);
      expect(await table.evaluate(node => node.parentElement?.scrollLeft)).toBe(0);
      expect(await actions.evaluate(node => getComputedStyle(node).position)).toBe('sticky');
      const viewRaw = table.getByRole('button', { name: viewName, exact: true }).first();
      await expect(viewRaw).toBeVisible();
      // A classic vertical scrollbar can leave as little as 1425px. Check each width
      // because the action column can switch between compact and full in this range.
      for (let width = 1425; width <= 1440; width += 1) {
        await page.setViewportSize({ width, height: 900 });
        await expect(async () => {
          const originalBox = (await original.boundingBox())!;
          const actionBox = (await actions.boundingBox())!;
          expect(originalBox.x + originalBox.width, `원본 column at ${width}`).toBeLessThanOrEqual(actionBox.x);
          const rawReceivesPointer = await viewRaw.evaluate(button => {
            const { x, y, width, height } = button.getBoundingClientRect();
            const hit = button.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
            return button.contains(hit);
          });
          expect(rawReceivesPointer, `원본 button at ${width}`).toBe(true);
          expect(await table.evaluate(node => node.parentElement?.scrollLeft), `scroll at ${width}`).toBe(0);
        }).toPass({ timeout: 2000 });
      }
    });
  }

  // #1217 (node e2): 변경 감사 and 권한/역할 had the management filter rail; their conditions are the table's filter line now. This describe checks the
  // management layout without a rail: no rail or `필터` button, the filter line above the first row, pinned fields, the hidden `filter` key.
  test('1440 변경 감사는 필터 레일 없이 표 위 필터 줄에 고정 필드를 두고 첫 행이 그 아래에서 시작한다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/operations/admin-audit?v=1');
    const line = page.locator('[data-filter-line]');
    await expect(line).toBeVisible();
    await expect(page.getByRole('region', { name: '필터', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^필터(?: · \d+)?$/ })).toHaveCount(0);
    await expect(line.locator('[data-filter-body]')).toHaveCount(2);
    await expect(line.locator('[data-filter-body]').first()).toHaveAttribute('data-filter-body', 'action');
    await expect(line.locator('[data-filter-body]').nth(1)).toHaveAttribute('data-filter-body', 'actor');
    const firstRow = page.locator('[role="row"][data-row-id]').first();
    await expect(firstRow).toBeVisible();
    const lineBox = (await line.boundingBox())!;
    const rowBox = (await firstRow.boundingBox())!;
    expect(rowBox.y).toBeGreaterThan(lineBox.y + lineBox.height);
    expect(rowBox.y).toBeLessThan(500);
    await evidence(page, testInfo, 'management-audit-filter-line');
  });

  test('1024 변경 감사의 행위자 조건은 편집기에서 걸리고 주소에 보이지 않는다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto('/operations/admin-audit?v=1');
    await page.locator('[data-filter-body="actor"]').click();
    const editor = page.getByRole('dialog', { name: '행위자' });
    await editor.getByRole('textbox', { name: '정확한 ID' }).fill('kim');
    await editor.getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="actor"]')).toContainText('kim');
    expect(query(page).has('actor')).toBe(false);
    expect(query(page).has('filter')).toBe(false);
    await evidence(page, testInfo, 'management-audit-filter-editor');
  });

  test('1440 변경 감사의 필터 줄은 여섯 필드를 제공한다 (고정 둘, 나머지는 + 필터)', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/operations/admin-audit?v=1');
    await page.locator('[data-filter-add]').click();
    await expect(page.locator('[data-filter-pick]')).toHaveCount(6);
    // 대상 ID needs 대상 유형 first.
    await expect(page.locator('[data-filter-pick="targetId"]')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('[data-filter-pick="at"]')).toBeVisible();
    await evidence(page, testInfo, 'management-audit-six-fields');
  });

  test('감사 대상 유형 필터는 알 수 없는 형식 유효 값을 유지하고 잘못된 값은 전체 조회로 넓히지 않는다 (#1091)', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    const table = page.getByLabel('스크롤 가능한 행 영역', { exact: true }).getByRole('grid', { name: /변경 감사 목록|Audit trail list/i });
    const empty = page.getByText('조건에 맞는 결과가 없습니다');
    // Positive control: the unfiltered query has rows, so an empty result below is caused by the type filter.
    await page.goto('/operations/admin-audit');
    await expect(table.getByRole('row').filter({ has: page.getByRole('link', { name: /상세$/ }) }).first()).toBeVisible();
    await expect(empty).toHaveCount(0);
    await page.goto('/operations/admin-audit?filter=targetType:equals:Future.Type%3Av2');
    await expect(page.locator('[data-column-filter-chip="targetType"]')).toContainText('알 수 없는 유형');
    await expect(empty).toBeVisible();
    await expect(table).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // The hidden filter key is read from the link, moved into history state and survives a reload.
    await expect.poll(() => query(page).has('filter')).toBe(false);
    await page.reload();
    await expect(page.locator('[data-column-filter-chip="targetType"]')).toContainText('알 수 없는 유형');
    const persisted = await page.evaluate(() => window.history.state?.apHidden?.pairs);
    expect(persisted).toContainEqual(['filter', 'targetType:equals:Future.Type:v2']);
    await expect(empty).toBeVisible();
    await expect(table).toHaveCount(0);
    await page.goto('/operations/admin-audit?filter=targetType:equals:9bad');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(table).toHaveCount(0);
    await expect(empty).toHaveCount(0);
  });
});

test.describe('PageFilterBar page-key 계약 (#54)', () => {
  // #1217 (node e1): q is the toolbar search (draft + Enter, ADR-0037); 상태·Maker moved into the hidden `filter` key (describe 「표 필터 모델 (#1217)」).
  test('설비 q는 page key를 쓰고 Enter로 적용하며 page를 초기화하고, 필터 초기화는 q와 조건을 함께 지운다', async ({ page }, testInfo) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM&page=2');
    const search = page.getByRole('searchbox', { name: '설비 ID 검색' });
    await expect(search).toBeVisible();
    await expect(page.getByRole('button', { name: '필터 초기화' })).toHaveCount(0);
    await search.fill('PHOTO');
    expect(query(page).has('q')).toBe(false);
    expect(query(page).get('page')).toBe('2');
    await search.press('Enter');
    await expect.poll(() => query(page).get('q')).toBe('PHOTO');
    await expect.poll(() => query(page).has('page')).toBe(false);
    await expect(search).toBeFocused();
    // Emptying the field applies at once.
    await search.fill('');
    await expect.poll(() => query(page).has('q')).toBe(false);

    // A shared link with status/maker conditions; Maker ZZZ matches nothing, so the empty state offers the one clear.
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM&q=PHOTO&filter=status:in:maintenance&filter=maker:in:ZZZ&page=2');
    await expect(page.locator('[data-column-filter-chip="maker"]')).toBeVisible();
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect.poll(() => query(page).has('q')).toBe(false);
    expect(query(page).has('filter')).toBe(false);
    expect(query(page).has('page')).toBe(false);
    await expect(page.locator('[data-column-filter-chip]')).toHaveCount(0);
    await evidence(page, testInfo, 'equipment-filter-page-keys');
  });

  // #1218 (node CAT): q is the toolbar quick search (draft + Enter, ADR-0037); 상태·도메인 are conditions of the
  // hidden `filter` key (ADR-0105), applied per condition from the pinned chips. An unknown condition value is
  // rejected by the table URL warning, never corrected (06 §6).
  test('지표 q는 빠른 검색이고 상태·도메인 조건은 숨은 filter 키에 담기며, 잘못된 조건 값은 경고로 거절한다', async ({ page }, testInfo) => {
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM&page=2');
    const search = page.getByRole('searchbox', { name: '이름 또는 지표 ID' });
    await search.fill('yield');
    expect(query(page).has('q')).toBe(false); // a draft until Enter
    expect(query(page).get('page')).toBe('2');
    await search.press('Enter');
    await expect.poll(() => query(page).get('q')).toBe('yield');
    await expect.poll(() => query(page).has('page')).toBe(false);

    // 상태: a pinned chip editor applies one condition at once; the hidden key never shows in the address.
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM&page=2');
    await page.locator('[data-filter-body="status"]').click();
    await page.getByRole('dialog').getByRole('radio', { name: '발행', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="status"]')).toContainText('발행');
    await expect.poll(() => query(page).has('page')).toBe(false);
    expect(query(page).has('status')).toBe(false);
    expect(query(page).has('filter')).toBe(false);

    // 도메인: a second condition joins the same key (AND across fields).
    await page.locator('[data-filter-body="domain"]').click();
    await page.getByRole('dialog').getByRole('radio', { name: '품질', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="domain"]')).toContainText('품질');
    await page.reload();
    await expect(page.locator('[data-column-filter-chip="status"]')).toContainText('발행');
    await expect(page.locator('[data-column-filter-chip="domain"]')).toContainText('품질');

    // Removing one chip leaves the other: the conditions are per-condition, not a form.
    await page.locator('[data-filter-remove="status"]').click();
    await expect(page.locator('[data-column-filter-chip="status"]')).toHaveCount(0);
    await expect(page.locator('[data-column-filter-chip="domain"]')).toContainText('품질');

    // An unknown enum token is a table URL warning with the field's user name and the raw condition (no key=value).
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM&filter=status:in:bogus');
    await expect(page.getByRole('alert')).toContainText('상태');
    await expect(page.getByRole('alert')).toContainText('status:in:bogus');
    await expect(page.getByRole('alert')).toContainText('등록되지 않은 발행 상태입니다');
    await expect(page.getByRole('alert')).not.toContainText('status=');
    await evidence(page, testInfo, 'metrics-filter-table-model');
  });
});

// 접힘 요약 시각 계약(06 §13, packages/sdk/components/src/filters/DESIGN.md): 접어도 조건을 잘라내지 않는다. ADR-0029.
test.describe('PageFilterBar 접힘 요약 (ADR-0029)', () => {
  test('접힌 요약은 조건을 자르지 않고 항목 단위로 왼쪽 정렬 줄바꿈하며 Enter로 펼친다', async ({ page }, testInfo) => {
    const longRaw = 'x'.repeat(60);
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto(`/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}&percentile=${longRaw}&sort=equipmentId:asc`);
    await expandPageHead(page);
    const bar = page.getByTestId('page-filter-bar');
    await expect(bar).toBeVisible();
    // 등록되지 않은 percentile은 페이지 키 오류이지만 필터 바는 원문을 요약에 그대로 남긴다.
    // #304 FIX1: the alert keeps the field's user name and the full raw value — untruncation is ADR-0029's point.
    await expect(page.getByRole('alert')).toContainText('느린 실행');
    await expect(page.getByRole('alert')).toContainText(longRaw);
    await expect(page.getByRole('alert')).not.toContainText('percentile=');

    // 1024×900 기본값은 사이드바가 접힌다(AppShell innerWidth < 1200). 레일의 현재 섹션 버튼으로 펼친 것을 확인한 뒤 필터를 접는다(#2727).
    const section = page.getByRole('navigation', { name: '시스템 레일' }).locator('button[aria-current="true"][aria-expanded]');
    await expect(section).toHaveAttribute('aria-expanded', 'false');
    await section.click();
    await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();

    const collapse = bar.getByRole('button', { name: '페이지 조건 접기' });
    await collapse.click();
    const expand = bar.getByRole('button', { name: '페이지 조건 펼치기' });
    await expect(expand).toBeFocused();
    await evidence(page, testInfo, 'page-filter-collapsed-summary');

    type Rect = { left: number; top: number; right: number; bottom: number };
    await page.evaluate(() => document.fonts.ready);
    const m = await page.evaluate((raw: string) => {
      const button = [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === '페이지 조건 펼치기');
      const summaryId = button?.getAttribute('aria-describedby');
      const summary = summaryId ? document.getElementById(summaryId) : null;
      if (!button || !summary) throw new Error('접힘 요약 버튼이나 요약 span을 찾지 못했다');
      const box = button.getBoundingClientRect();
      const rectsOf = (node: Node): Rect[] => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()]
          .filter(r => r.width > 0 && r.height > 0)
          .map(r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
      };
      // 세로로 겹치는 rect를 한 밴드로 묶어 시각 줄 수를 센다.
      const bandCount = (rects: Rect[]) => {
        const bands: Rect[] = [];
        for (const r of [...rects].sort((a, b) => a.top - b.top)) {
          const band = bands.find(x => r.top < x.bottom - 0.5 && r.bottom > x.top + 0.5);
          if (band) {
            band.top = Math.min(band.top, r.top);
            band.bottom = Math.max(band.bottom, r.bottom);
          } else bands.push({ ...r });
        }
        return bands.length;
      };
      // (a)용 자료: 요약 전체 rect(텍스트 조각 + 항목 inline-block 박스). 줄 계산에는 쓰지 않는다(F1).
      const elementRects = rectsOf(summary);
      // (d)·(e)용 자료: 요약 안 텍스트 노드만 글자 단위 Range로 측정한다 — 항목 박스가 줄에 섞이지 않는다.
      const chars: { char: string; left: number; top: number; bottom: number }[] = [];
      let valueLines = 0;
      const walker = document.createTreeWalker(summary, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        if (text.includes(raw)) valueLines = bandCount(rectsOf(node));
        let offset = 0;
        for (const ch of text) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + ch.length);
          for (const rect of range.getClientRects()) {
            if (rect.width > 0 && rect.height > 0) chars.push({ char: ch, left: rect.left, top: rect.top, bottom: rect.bottom });
          }
          offset += ch.length;
        }
      }
      // 글자 rect를 y 겹침으로 시각 줄로 묶는다. 줄 시작 x = 그 줄 글자 rect의 최소 left.
      const lines: { left: number; top: number; bottom: number; chars: { char: string; left: number }[] }[] = [];
      for (const c of [...chars].sort((a, b) => a.top - b.top)) {
        let line = lines.find(l => c.top < l.bottom - 0.5 && c.bottom > l.top + 0.5);
        if (!line) {
          line = { left: c.left, top: c.top, bottom: c.bottom, chars: [] };
          lines.push(line);
        }
        line.left = Math.min(line.left, c.left);
        line.chars.push({ char: c.char, left: c.left });
      }
      lines.sort((a, b) => a.top - b.top);
      for (const line of lines) line.chars.sort((a, b) => a.left - b.left);
      // 요약을 자를 수 있는 범위: 요약 span과 그 자손 전부 + 버튼과 그 조상(F2).
      const scoped = new Set<HTMLElement>([summary, ...summary.querySelectorAll<HTMLElement>('*')]);
      for (let el: HTMLElement | null = button; el; el = el.parentElement) scoped.add(el);
      const cutting: string[] = [];
      for (const el of scoped) {
        const s = getComputedStyle(el);
        const clipped = (['hidden', 'clip'].includes(s.overflowX) || ['hidden', 'clip'].includes(s.overflowY))
          && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
        if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' || clipped) cutting.push(`${el.tagName.toLowerCase()}.${el.className}`);
      }
      return {
        button: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        elementRects, lines, cutting, valueLines,
        scrollWidth: button.scrollWidth, clientWidth: button.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        summaryText: summary.textContent ?? '',
      };
    }, longRaw);

    // (a) 요약의 모든 조각(텍스트·항목 박스)이 버튼 박스 안(1px 허용) — 밖으로 나간 글자가 없다.
    expect(m.elementRects.length).toBeGreaterThan(0);
    for (const r of m.elementRects) {
      expect(r.left).toBeGreaterThanOrEqual(m.button.left - 1);
      expect(r.right).toBeLessThanOrEqual(m.button.right + 1);
      expect(r.top).toBeGreaterThanOrEqual(m.button.top - 1);
      expect(r.bottom).toBeLessThanOrEqual(m.button.bottom + 1);
    }
    // (b) 요약이 버튼 폭을 넘지 않고 페이지에도 수평 넘침이 없다.
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.docScrollWidth).toBeLessThanOrEqual(m.innerWidth);
    // (c) 요약·자손·버튼·조상 어디에도 말줄임·line-clamp·실제 잘림(hidden/clip에서 scroll이 client를 넘음)이 없다.
    expect(m.cutting).toEqual([]);
    // (d) 요약이 두 줄 이상이고, 모든 시각 줄(텍스트 기준)의 시작 x가 같다(왼쪽 정렬, 1px 허용).
    expect(m.lines.length).toBeGreaterThanOrEqual(2);
    for (const line of m.lines) expect(Math.abs(line.left - m.lines[0]!.left)).toBeLessThanOrEqual(1);
    // (e) 각 줄의 첫 비공백 글자(그 줄에서 가장 왼쪽 글자 rect의 문자)는 구분점이 아니다 — 구분점은 앞 항목 끝에 붙는다.
    for (const line of m.lines) {
      const first = line.chars.find(c => /\S/.test(c.char));
      expect(first, `줄의 첫 글자를 찾지 못했다: ${line.chars.slice(0, 8).map(c => c.char).join('')}`).toBeDefined();
      expect(first!.char).not.toBe('·');
    }
    // 긴 원문 값 자체도 요약 폭 안에서 감긴다(그 값 텍스트 노드의 시각 줄 2개 이상).
    expect(m.valueLines).toBeGreaterThanOrEqual(2);
    // (f) 긴 원문 전체가 라벨과 함께 요약 텍스트에 있다. (원문 보존 문구는 #304에서 '이 화면에서 쓸 수 없는 값'으로 바뀌었다.)
    expect(m.summaryText).toContain(`느린 실행 기준 이 화면에서 쓸 수 없는 값: ${longRaw}`);

    // 키보드: 요약 버튼에서 Enter → 펼쳐지고 포커스는 접기 토글로 이동한다.
    await expand.press('Enter');
    await expect(collapse).toBeVisible();
    await expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await expect(bar.getByRole('combobox', { name: '느린 실행 기준' })).toBeVisible();
    await expect(bar.getByRole('combobox', { name: '정렬' })).toBeVisible();
    await expect(collapse).toBeFocused();

    // 접힘 기억과 사이드바 상태는 storage state 없이 context마다 격리되지만, 테스트가 남긴 키를 지워 기본값으로 끝낸다.
    await page.evaluate(keys => {
      localStorage.removeItem(keys[0]);
      localStorage.removeItem(keys[1]);
      localStorage.removeItem(keys[2]);
    }, [browserPreferenceKey('page-filter-collapsed', 'cycle-time'), browserPreferenceKey('page-head-collapsed', 'cycle-time'), browserPreferenceKey('sidebar-collapsed', '')]);
  });
});

test.describe('공통 상태 화면 (06 §19)', () => {
  test('상태 원천 미확인은 행을 숨기지 않고 신뢰 상세에 미확인으로 표시한다 (#2037)', async ({ page }, testInfo) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(page.getByRole('table')).toBeVisible();
    await setScenario(page, '상태 원천 미확인');
    const trust = page.getByRole('button', { name: /^데이터 신뢰/ }).first();
    await expect(trust).toHaveAttribute('title', /일부 항목 미확인/);
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
    await trust.click();
    await expect(page.getByRole('dialog').getByText('미확인', { exact: true }).first()).toBeVisible();
    await evidence(page, testInfo, 'table-unknown-status');
  });

  const EQUIPMENT = '/mars/equipment-master?v=1&scopeId=MEM';
  for (const { scenario, title, retry } of [
    { scenario: '서버 오류 (error)', title: '데이터를 불러오지 못했습니다', retry: true },
    { scenario: '시간 초과 (timeout)', title: '조회 시간이 초과되었습니다', retry: true },
    { scenario: '0건 (empty)', title: '조건에 맞는 결과가 없습니다', retry: false },
    { scenario: '권한 거부 (forbidden)', title: '이 Scope에 접근 권한이 없습니다', retry: false },
    { scenario: '조회 과대 (too_large)', title: '조회 범위가 너무 큽니다', retry: false },
  ]) {
    test(`${scenario} → "${title}"`, async ({ page }, testInfo) => {
      await page.goto(EQUIPMENT);
      await expect(page.getByRole('table')).toBeVisible();
      await setScenario(page, scenario);
      const state = page.getByRole('main').getByText(title);
      await expect(state).toBeVisible();
      await expect(page.getByRole('table')).toHaveCount(0);
      if (retry) await expect(page.getByRole('main').getByRole('button', { name: '다시 시도' })).toBeVisible();
      await evidence(page, testInfo, scenario);
    });
  }
});

test.describe('공유 위젯 응답 (06 §19, #55)', () => {
  test('생산성의 같은 오류 네 개는 배너 하나와 이름 있는 간결 상태 네 개로 표시한다', async ({ page }, testInfo) => {
    await page.goto('/mars/productivity-overview?v=1&scopeId=MEM');
    await expect(page.getByRole('heading', { name: '지표 요약' })).toBeVisible();
    await setScenario(page, '서버 오류 (error)');
    const main = page.getByRole('main');
    const banner = main.getByRole('group', { name: '패널 상태 요약' });
    await expect(main.locator('[data-outcome-banner]')).toHaveCount(1);
    await expect(banner).toHaveAttribute('data-outcome-compact', 'true');
    const summary = '패널 4개에 같은 안내가 있습니다';
    await expect(banner.getByText('서버 오류 ·', { exact: true })).toBeVisible();
    await expect(banner.getByText(summary, { exact: true })).toBeVisible();
    for (const action of ['자세히', '모두 다시 시도', '조건 열기']) {
      await expect(banner.getByRole('button', { name: action, exact: true })).toBeVisible();
    }
    await expect(banner).not.toContainText('Correlation ID');
    const traces = new Set<string>();
    for (const name of ['지표 요약', 'Job 처리량 추세', '점유 구성', '확인할 항목']) {
      const panel = main.getByRole('region', { name, exact: true });
      await banner.getByRole('button', { name, exact: true }).click();
      await expect(panel).toBeFocused();
      const state = panel.getByRole('group', { name, exact: true });
      await expect(state.getByText('불러오지 못함', { exact: true })).toBeVisible();
      await expect(state.getByText('데이터를 불러오지 못했습니다')).toHaveCount(0);
      // One retry per panel, in its header chip (no second button in the body).
      await expect(panel.getByRole('button', { name: '다시 시도', exact: true })).toHaveCount(1);
      await expect(state.getByRole('button', { name: '다시 시도', exact: true })).toHaveCount(0);
      await expect(state.getByRole('link')).toHaveCount(0);
      await expect(state).not.toContainText('corr-');
      await panel.getByRole('button', { name: '불러오지 못함', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '불러오지 못함', exact: true });
      const technicalInfo = dialog.getByRole('button', { name: '오류 내용 ▸', exact: true });
      await expect(technicalInfo).toHaveAttribute('aria-expanded', 'false');
      await technicalInfo.click();
      await expect(technicalInfo).toHaveAttribute('aria-expanded', 'true');
      const trace = dialog.getByRole('note', { name: '서버 세부' });
      await expect(trace).toContainText(/^추적 번호: corr-/);
      traces.add(await trace.innerText());
      await technicalInfo.press('Escape');
    }
    expect(traces.size).toBe(4);
    await expect(main.getByRole('alert')).toHaveCount(0);
    await expect(main.locator('[data-outcome-announcer="assertive"]')).toHaveText(summary);
    await expect(main.getByRole('heading', { name: '지표 요약', exact: true })).toHaveCount(1);
    await evidence(page, testInfo, 'shared-error-banner');
  });

  test('지표 요약 카드는 좁아도 값과 비교 칩이 잘리지 않고 칩이 값 아래 줄로 내려온다 (1280, rq18 Q73)', async ({ page }, testInfo) => {
    await page.addInitScript(() => localStorage.setItem('platform:lang', 'en'));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/mars/productivity-overview?v=1&scopeId=MEM&from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00');
    const summary = page.getByRole('main').getByRole('region', { name: 'Metric summary', exact: true });
    // The loaded cycle-time card: both numbers and its change pill (a placeholder shows only «—»).
    const card = summary.getByRole('button').filter({ hasText: 'Cycle time P50 / P95' });
    await expect(card.locator('.t-stat-2')).toBeVisible();
    await expect(card.locator('.t-delta').first()).toBeVisible();
    // Natural tile, any mock text: nothing is cut or outside the tile, and the pill sits under the numbers exactly when the two do not fit one line.
    const natural = await card.evaluate(node => {
      const box = (el: Element) => el.getBoundingClientRect();
      const tile = box(node);
      const pill = node.querySelector('.t-delta') as HTMLElement;
      const numbers = (node.querySelector('.t-stat') as HTMLElement).parentElement as HTMLElement;
      const row = numbers.parentElement as HTMLElement;
      const inside = (el: Element) => box(el).left >= tile.left - 0.5 && box(el).right <= tile.right + 0.5 && box(el).bottom <= tile.bottom + 0.5;
      const cut = [...node.querySelectorAll('.t-stat, .t-stat-2, .t-delta span.truncate')].filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent);
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const fitsOneLine = box(numbers).width + gap + box(pill).width <= box(row).width + 0.01;
      return { cut, allInside: inside(pill) && inside(numbers), wrapped: box(pill).top >= box(numbers).bottom - 1, fitsOneLine };
    });
    expect(natural.cut).toEqual([]);
    expect(natural.allInside).toBe(true);
    expect(natural.wrapped).toBe(!natural.fitsOneLine);
    await evidence(page, testInfo, 'kpi-values-whole');
    // Controlled case, independent of the mock's text: a pinned value pair and pill in a 220px tile (the pair and the pill each fit a line, not together).
    const forced = await card.evaluate(node => {
      const tile = node as HTMLElement;
      tile.style.width = '220px';
      tile.style.maxWidth = '220px';
      const set = (selector: string, text: string) => { (tile.querySelector(selector) as HTMLElement).textContent = text; };
      set('.t-stat', '39.5');
      set('.t-stat-2', '67.2');
      // A flat comparison has no amount span: pin the pill's text itself then.
      const amount = tile.querySelector('.t-delta span.truncate') as HTMLElement | null;
      if (amount) amount.textContent = 'P50 0.5min'; else (tile.querySelector('.t-delta') as HTMLElement).textContent = 'P50 0.5min';
      const box = (el: Element) => el.getBoundingClientRect();
      const numbers = [tile.querySelector('.t-stat'), tile.querySelector('.t-stat-2')].map(el => box(el as Element));
      const pill = box(tile.querySelector('.t-delta') as Element);
      const cut = [...tile.querySelectorAll('.t-stat, .t-stat-2, .t-delta span.truncate')].filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent);
      return { cut, below: pill.top >= Math.max(...numbers.map(rect => rect.bottom)) - 1, inside: [pill, ...numbers].every(rect => rect.left >= box(tile).left - 0.5 && rect.right <= box(tile).right + 0.5 && rect.bottom <= box(tile).bottom + 0.5) };
    });
    expect(forced).toEqual({ cut: [], below: true, inside: true });
  });

  test('권한 거부 네 개도 배너 하나와 패널 이름을 유지한다 (#1994)', async ({ page }, testInfo) => {
    await page.goto('/mars/productivity-overview?v=1&scopeId=MEM');
    await expect(page.getByRole('heading', { name: '지표 요약' })).toBeVisible();
    await setScenario(page, '권한 거부 (forbidden)');
    const main = page.getByRole('main');
    await expect(main.locator('[data-outcome-banner], [data-access-request-banner]')).toHaveCount(1);
    for (const name of ['지표 요약', 'Job 처리량 추세', '점유 구성', '확인할 항목']) {
      const state = main.getByRole('region', { name, exact: true });
      await expect(state.getByText('위 안내 참고(권한 없음)', { exact: true })).toBeVisible();
      await expect(state.getByRole('heading', { name, exact: true })).toHaveCount(1);
    }
    await expect(main.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await evidence(page, testInfo, 'shared-forbidden-banner');
  });

  test('일부 위젯 실패에서 단일 실패는 배너 없이 전체 상태를 유지한다', async ({ page }, testInfo) => {
    // The scenario fails every other query. Equipment detail's change-history tab has two queries (the shared
    // entity read, #2056, and the change log); productivity has four and therefore groups its two equal failures.
    await page.goto('/mars/equipment-detail/PHOTO0103?v=1&scopeId=MEM&tab=audit');
    const loadedHeader = page.getByRole('main').locator('[data-platform-page-content] > [aria-busy]');
    await expect(loadedHeader.getByText('PHOTO0103')).toBeVisible();
    await expect(page.getByRole('tabpanel')).toBeVisible();
    await setScenario(page, '일부 위젯 실패');
    const main = page.getByRole('main');
    await expect(main.getByRole('alert')).toHaveCount(1);
    // The server's own sentence is folded behind «기술 정보» (#1940).
    await main.getByRole('alert').getByRole('button', { name: '기술 정보' }).click();
    await expect(main.getByRole('alert')).toContainText('위젯 쿼리가 실패했습니다(부분 실패 시나리오)');
    await expect(main.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(main.locator('[data-outcome-banner]')).toHaveCount(0);
    await expect(main.locator('[data-widget-state]')).toHaveCount(0);
    await expect(main.getByRole('button', { name: '다시 시도' })).toHaveCount(1);
    await evidence(page, testInfo, 'single-widget-failure');
  });
});

// 사이클타임은 3b에서 PanelWorkspace로 옮겨 갔다. 차트 2개가 한 행에 서는 정렬 검사는 AnalysisLayout 소비자(차트 2개 이상)가 없어
// 내렸다(.planning/backlog.md). 접기·칩·기억·포커스는 남은 소비자인 OperationTime으로 검사한다.
test.describe('분석 레이아웃 접기 (06 §12.6, ADR-0022)', () => {
  test('CLAS는 첫 기간을 자동 적용하고 공정 변경은 적용 전까지 초안에 둔다', async ({ page }) => {
    await signInAs(page, 'engineer');
    await page.goto('/clas/operation-time?v=1&scopeId=MEM');
    const ranking = page.getByRole('region', { name: '설비별 동작시간', exact: true });
    await expect(ranking).toBeVisible();
    expect(query(page).has('from')).toBe(true);
    const bar = queryBar(page);
    await expandQueryBar(page, bar);
    await pickTargetRoom(page, bar, 'PHOTO');
    expect(query(page).get('roomNames')).toBeNull();
    await queryEditor(page, bar).getByRole('button', { name: '적용', exact: true }).click();
    await expect.poll(() => query(page).get('roomNames')).toBe('PHOTO');
    await expect(ranking).toBeVisible();
  });

  test('접힌 차트·분해 영역을 기억하여 칩으로 복원하고 포커스를 옮긴다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/clas/operation-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
    const ranking = page.getByRole('region', { name: '설비별 동작시간', exact: true });
    await expect(ranking).toBeVisible();
    const collapsed = page.getByRole('group', { name: '접힌 항목' });
    await expect(collapsed).toHaveCount(0);

    await page.getByRole('button', { name: '설비별 동작시간 접기' }).click();
    const rankingChip = collapsed.getByRole('button', { name: '설비별 동작시간 펼치기' });
    await expect(rankingChip).toBeVisible();
    await expect(rankingChip).toBeFocused();
    await expect(ranking).toHaveCount(0);
    await evidence(page, testInfo, 'analysis-ranking-collapsed');
    await page.reload();
    await expect(rankingChip).toBeVisible();
    await expect(ranking).toHaveCount(0);
    await evidence(page, testInfo, 'analysis-collapse-persisted');

    await rankingChip.click();
    await expect(page.getByRole('button', { name: '설비별 동작시간 접기' })).toBeFocused();
    await expect(ranking).toBeVisible();
    await expect(collapsed).toHaveCount(0);
    await evidence(page, testInfo, 'analysis-ranking-restored');

    // The breakdown's title carries the equipment id, so match its fixed tail.
    await page.getByRole('button', { name: /모듈별 동작 흐름 접기$/ }).click();
    const flowChip = collapsed.getByRole('button', { name: /모듈별 동작 흐름 펼치기$/ });
    await expect(flowChip).toBeFocused();
    await expect(page.getByRole('button', { name: /모듈별 동작 흐름 접기$/ })).toHaveCount(0);
    await evidence(page, testInfo, 'analysis-breakdown-collapsed');
    await flowChip.click();
    await expect(page.getByRole('button', { name: /모듈별 동작 흐름 접기$/ })).toBeFocused();
    await expect(collapsed).toHaveCount(0);
    await evidence(page, testInfo, 'analysis-breakdown-restored');
  });
});

test.describe('키보드 상세 포커스 복귀 (06 §13·§26)', () => {
  test('권한 목록에서 키보드로 상세를 닫으면 같은 행의 보기로 돌아온다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/operations/admin-roles?v=1');
    try {
      const opener = page.getByRole('row').filter({ has: page.getByRole('button', { name: /보기$/ }) }).first().getByRole('button', { name: /보기$/ });
      await expect(opener).toBeVisible();
      // Reach the action through the keyboard, then activate it without a pointer click.
      for (let attempt = 0; attempt < 100 && !(await opener.evaluate(node => node === document.activeElement)); attempt++) await page.keyboard.press('Tab');
      await expect(opener).toBeFocused();
      await opener.evaluate(node => node.setAttribute('data-focus-return-opener', 'true'));
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: '상세 닫기' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(url => !url.searchParams.has('focus'));
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const sameOpener = page.locator('[data-focus-return-opener]');
      await expect(sameOpener).toHaveCount(1);
      expect(await sameOpener.evaluate(node => node.isConnected)).toBe(true);
      await expect(sameOpener).toBeFocused();
      await evidence(page, testInfo, 'roles-keyboard-focus-return');
    } catch (error) {
      const focusState = await page.evaluate(() => {
        const active = document.activeElement;
        return {
          activeElement: active ? { tag: active.tagName, id: active.id, role: active.getAttribute('role'), label: active.getAttribute('aria-label'), text: active.textContent?.slice(0, 200), connected: active.isConnected } : null,
          hasFocus: document.hasFocus(),
          url: location.href,
          focusKey: new URLSearchParams(location.search).get('focus'),
          detailSlots: Array.from(document.querySelectorAll('aside[aria-label]')).map(slot => ({ label: slot.getAttribute('aria-label'), open: slot.getAttribute('data-open'), hidden: slot.hasAttribute('hidden'), dialogs: slot.querySelectorAll('[role="dialog"]').length })),
          marker: Array.from(document.querySelectorAll('[data-focus-return-opener]')).map(node => ({ connected: node.isConnected, focused: node === active })),
        };
      });
      await testInfo.attach('roles-keyboard-focus-state', { body: JSON.stringify(focusState, null, 2), contentType: 'application/json' });
      throw error;
    }
  });

  // #312: a closing overlay kept mounted by its exit motion stayed the topmost Radix layer and took the next Escape.
  const closeOverlay: Record<string, (page: Page) => Promise<void>> = {
    '툴팁이': async page => {
      await page.getByRole('heading', { level: 1 }).focus();
      await expect(page.getByRole('tooltip')).toHaveCount(1);
    },
    '팝오버가': async page => {
      const trigger = page.getByRole('button', { name: /컬럼|열 설정/ }).first();
      await trigger.click();
      await expect(page.locator('[data-radix-popper-content-wrapper]').first()).toBeVisible();
      await trigger.click();
    },
    '대화상자가': async page => {
      await page.getByRole('button', { name: '메뉴 검색…' }).click();
      await expect(page.getByRole('combobox')).toBeFocused();
      await page.getByRole('button', { name: '닫기' }).click();
    },
  };
  for (const [overlay, close] of Object.entries(closeOverlay)) {
    test(`${overlay} 닫힌 직후의 Escape도 상세를 닫는다`, async ({ page }) => {
      await signInAs(page, 'admin');
      await page.goto('/operations/admin-roles?v=1');
      const opener = page.getByRole('row').filter({ has: page.getByRole('button', { name: /보기$/ }) }).first().getByRole('button', { name: /보기$/ });
      await expect(opener).toBeVisible();
      await close(page);
      // Radix hands focus back to the closed overlay's trigger in a deferred task (FocusScope unmount, setTimeout 0).
      // Let that task run first; under load it otherwise lands after opener.focus() and Enter reopens the overlay.
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
      await opener.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: '상세 닫기' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(url => !url.searchParams.has('focus'), { timeout: 2000 });
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  }
});

test.describe('표 쪽 이동 포커스 (06 §26)', () => {
  test('범위 밖 page 딥링크는 마지막 쪽으로 맞추고 히스토리를 늘리지 않는다 (06 §15, #314)', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM&sort=status:desc&page=9');
    await expect.poll(() => query(page).get('page')).toBe('3');
    expect(query(page).get('sort')).toBe('status:desc');
    await expect(tableStatusLine(page)).toContainText('54건 · 3/3 페이지');
    await expect(page.getByRole('main').locator('[data-row-id]').first()).toBeVisible();
    await evidence(page, testInfo, 'table-page-clamped');
    // replace, not push: one Back leaves the app instead of returning to page=9.
    await page.goBack();
    await expect(page).toHaveURL('about:blank');
  });

  test('마지막 쪽과 첫 쪽에 도달하면 반대쪽 버튼으로 포커스를 옮긴다', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(page.getByText(/1\/2 페이지/)).toBeVisible();
    const next = page.getByRole('button', { name: '다음', exact: true });
    const previous = page.getByRole('button', { name: '이전', exact: true });
    await expect(next).not.toHaveAttribute('aria-disabled');
    await next.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/2\/2 페이지/)).toBeVisible();
    await expect(previous).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/1\/2 페이지/)).toBeVisible();
    await expect(next).toBeFocused();
    await evidence(page, testInfo, 'pager-focus-return');
  });
});

test.describe('표 높이·고정 동작 열 (06 §15, ADR-0037)', () => {
  // #654: the old subject (`/voc` MyVocHistory table) moved to the VOC feature; the short-result case now uses a narrowed equipment table.
  test('짧은 설비 결과는 240px보다 작고 행 영역에 빈 스크롤이 없다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM&q=PHOTO0103');
    const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
    await expect(rows.getByRole('button', { name: /보기$/ }).first()).toBeVisible();
    await expect.poll(() => rows.evaluate(el => el.clientHeight)).toBeGreaterThan(0);
    await expect.poll(() => rows.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(240);
    await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
    await evidence(page, testInfo, 'equipment-short-content-height');
  });

  test('긴 설비 결과는 안쪽에서 스크롤하고 쪽 넘김은 화면 안에 있다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
    await expect(rows.getByRole('button', { name: /보기$/ }).first()).toBeVisible();
    await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    const next = page.getByRole('button', { name: '다음', exact: true });
    await expect.poll(() => next.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= window.innerHeight;
    })).toBe(true);
    await evidence(page, testInfo, 'equipment-cap-pager');
  });

  test('1280px에서 상세를 열어도 본문은 넘치지 않고 건수는 한 줄이다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
    await rows.getByRole('button', { name: /보기$/ }).first().click();
    await expect(page.getByRole('button', { name: '상세 닫기', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('#platform-main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const count = page.getByText(/^\d+건 · \d+\/\d+ 페이지$/);
    await expect(count).toBeVisible();
    await expect.poll(() => count.evaluate(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map(box => box.top)).size;
    })).toBe(1);
    await evidence(page, testInfo, 'equipment-detail-1280');
  });

  test('감사 표는 선택 열 없이 양쪽 스크롤 끝에서도 첫 상세 링크가 보인다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto('/operations/admin-audit?v=1');
    const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
    const table = rows.getByRole('grid', { name: /변경 감사 목록|Audit trail list/i });
    const detail = table.getByRole('row').filter({ has: page.getByRole('link', { name: /상세$/ }) }).first().getByRole('link', { name: /상세$/ });
    await expect(detail).toBeVisible();
    await expect(table.getByRole('checkbox')).toHaveCount(0);
    await expect.poll(() => rows.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    for (const end of ['right', 'left'] as const) {
      await rows.evaluate((el, side) => { el.scrollLeft = side === 'right' ? el.scrollWidth : 0; }, end);
      await expect.poll(() => rows.evaluate((el, side) => side === 'right'
        ? Math.abs(el.scrollWidth - el.clientWidth - el.scrollLeft) <= 1 : el.scrollLeft === 0, end)).toBe(true);
      await expect.poll(() => detail.evaluate(el => {
        const viewport = el.closest('[aria-label="스크롤 가능한 행 영역"]');
        if (!viewport) return false;
        const frame = viewport.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const left = frame.left + viewport.clientLeft, top = frame.top + viewport.clientTop;
        return box.left >= left && box.right <= left + viewport.clientWidth && box.top >= top && box.bottom <= top + viewport.clientHeight;
      })).toBe(true);
      await evidence(page, testInfo, `audit-action-${end}`);
    }
  });

  // #399 AC-3: at 1024 with the expanded sidebar and the docked detail panel the scrollport is ~226px, so the full 128px
  // action column cannot stay pinned; the compact 72px icon form stays pinned and still opens the row's drawer.
  // 992px: since #1217x the default compact page inset (16px) gives the table 32px more than the old 32px inset, so at 1024px the
  // 128px action fits; 992px keeps the scenario "128px does not fit, 72px does" this test pins.
  test('992px 펼친 사이드바·상세 패널에서 동작 열은 72px 아이콘으로 고정되고 눌린다 (#399)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 992, height: 900 });
    await signInAs(page, 'admin');
    await page.addInitScript(keys => localStorage.setItem(keys[0], 'false'), [browserPreferenceKey('sidebar-collapsed', '', 'admin')]);
    await page.goto('/operations/admin-roles?v=1');
    await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();
    const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
    const firstOpen = rows.getByRole('button', { name: / 보기$/ }).first();
    await expect(firstOpen).toBeVisible();
    const id = (await firstOpen.getAttribute('aria-label'))!.replace(/ 보기$/, '');
    await page.goto(`/operations/admin-roles?v=1&focus=${encodeURIComponent(id)}`);
    await expect(page.getByRole('button', { name: '상세 닫기', exact: true })).toBeVisible();
    const open = rows.getByRole('button', { name: `${id} 보기`, exact: true });
    await expect(open).toBeVisible();
    const cell = open.locator('xpath=ancestor::*[@role="cell"][1]');
    await expect.poll(() => cell.evaluate(el => getComputedStyle(el).position)).toBe('sticky');
    await waitForFiniteAnimations(page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog'));
    await expect.poll(() => cell.evaluate(el => Math.round(el.getBoundingClientRect().width))).toBeGreaterThanOrEqual(71);
    await expect.poll(() => cell.evaluate(el => Math.round(el.getBoundingClientRect().width))).toBeLessThanOrEqual(73);
    await evidence(page, testInfo, 'roles-compact-action-1024');
    // Keep the dock open: the table stays compact. Activating another row's compact action switches the drawer to that row.
    const other = rows.getByRole('button', { name: / 보기$/ }).nth(1); // row A (`id`) is the first row
    await expect(other).toBeVisible();
    const otherName = (await other.getAttribute('aria-label'))!;
    const otherId = otherName.replace(/ 보기$/, '');
    const otherCell = other.locator('xpath=ancestor::*[@role="cell"][1]');
    expect(Math.round(await otherCell.evaluate(el => el.getBoundingClientRect().width))).toBeLessThanOrEqual(73);
    await other.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(otherId)}`));
    // Escape closes the dock. At 992px the table is still narrower than 800px with columns scrolled off, so it stays compact
    // (#1942); widening the window gives the full text form, and the same action node keeps the focus.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '상세 닫기', exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => otherCell.evaluate(el => Math.round(el.getBoundingClientRect().width))).toBeGreaterThanOrEqual(127);
    const restored = rows.getByRole('button', { name: otherName, exact: true });
    await expect(restored).toHaveText('보기');
    await expect(restored).toBeFocused();
  });
});

// #556a (ADR-0024 amendment): the Columns popover reorders columns; the header, the saved preference and reset follow.
test.describe('표 고급 기능 (#556)', () => {
  test('선택한 두 행 복사는 머리 줄과 두 행을 실제 클립보드에 쓴다 (#2037)', async ({ page, context }, testInfo) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const rows = page.locator('[role="row"][data-row-id]');
    await expect(rows.nth(1)).toBeVisible();
    const ids = [await rows.nth(0).getAttribute('data-row-id'), await rows.nth(1).getAttribute('data-row-id')];
    await rows.nth(0).getByRole('checkbox').check();
    await rows.nth(1).getByRole('checkbox').check();
    await page.getByRole('button', { name: '2행 복사', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(ids[1]!);
    const lines = (await page.evaluate(() => navigator.clipboard.readText())).trimEnd().split(/\r?\n/).map(line => line.split('\t'));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toEqual(['설비 ID', '상태', '공정', '라인', 'StGroup', '분임조', '설비사', 'Model', '챔버 유형', '유효 시작', '유효 종료일', '변경 시각', '변경자']);
    expect(lines.slice(1).map(cells => cells[0])).toEqual(ids);
    for (const cells of lines.slice(1)) expect(cells).toHaveLength(lines[0]!.length);
    await evidence(page, testInfo, 'table-selected-clipboard');
  });

  test('선택 행 Excel 내보내기는 지연 청크를 불러 파일을 내려받는다 (#2037)', async ({ page }, testInfo) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const row = page.locator('[role="row"][data-row-id]').first();
    await expect(row).toBeVisible();
    await row.getByRole('checkbox').check();
    await page.getByRole('button', { name: '내보내기', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /^선택 1행을 Excel\(\.xlsx\)로 내보내기$/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^equipment-master-\d{8}-\d{4}(?:-provisional)?\.xlsx$/);
    expect(await file.failure()).toBeNull();
    const path = await file.path();
    expect(path).not.toBeNull();
    await testInfo.attach('table-selected-xlsx', { path: path!, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await evidence(page, testInfo, 'table-selected-xlsx');
  });

  test('컬럼 팝오버에서 열을 아래로 옮기면 머리 순서가 바뀌고 새로고침 뒤에도 남으며 기본값으로 되돌린다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const headers = page.locator('[role="columnheader"][data-column]:not([data-column^="_"])');
    await expect(headers.first()).toBeVisible();
    const declared = await headers.evaluateAll(els => els.map(el => el.getAttribute('data-column')));
    expect(declared.length).toBeGreaterThan(2);
    // Equipment ID is pinned by default and cannot cross the pin boundary, so move the first unpinned column.
    const moved = [declared[0], declared[2], declared[1], ...declared.slice(3)];
    const open = async () => {
      await page.getByRole('button', { name: '컬럼', exact: true }).click();
      return page.getByRole('dialog');
    };
    let popover = await open();
    await popover.locator('[data-column-pref-row]').nth(1).getByRole('button', { name: /아래로$/ }).click();
    await expect.poll(() => headers.evaluateAll(els => els.map(el => el.getAttribute('data-column')))).toEqual(moved);
    await evidence(page, testInfo, 'column-order-moved');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(headers.first()).toBeVisible();
    await expect.poll(() => headers.evaluateAll(els => els.map(el => el.getAttribute('data-column')))).toEqual(moved);
    popover = await open();
    await popover.getByRole('button', { name: '기본값으로' }).click();
    await expect.poll(() => headers.evaluateAll(els => els.map(el => el.getAttribute('data-column')))).toEqual(declared);
  });

  // #2310: a titled table with quick search is one band when it fits (1600) and keeps its two bands when it does not (1280).
  test('제목·검색이 있는 표는 넓으면 툴바 한 줄, 좁으면 결과 줄이 아래로 내려간다', async ({ page }, testInfo) => {
    const separateResultLine = () => page.locator('section:has([data-table-lead]) > [data-table-status-line]');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const toolbar = page.locator('[data-table-toolbar]').first();
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
    await expect(toolbar.locator('[data-table-status-line]')).toContainText(/\d+건/);
    await expect(separateResultLine()).toHaveCount(0);
    await expect(toolbar.getByRole('heading', { name: '설비 목록' })).toBeVisible();
    await expect(toolbar.locator('[data-filter-line]')).toBeVisible();
    await evidence(page, testInfo, 'toolbar-one-band-1600');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(separateResultLine()).toHaveCount(1);
    await expect(separateResultLine()).toContainText(/\d+건/);
    await evidence(page, testInfo, 'toolbar-two-bands-1280');
  });

  // #556b (ADR-0104): a header column filter narrows the server result; the chip shows it and removing it restores the total.
  test('라인 열 필터를 적용하면 건수가 줄고 칩이 보이며, 칩을 지우면 되돌아온다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const status = page.locator('[data-table-status-line]').first();
    const total = async () => Number(/([\d,]+)건/.exec((await status.textContent()) ?? '')?.[1].replace(/,/g, ''));
    await expect.poll(total).toBeGreaterThan(0);
    const before = await total();
    await page.getByRole('button', { name: '라인 필터' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: 'L2' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    const chip = page.locator('[data-column-filter-chip="line"]');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('L2');
    await expect.poll(total).toBeLessThan(before);
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
    await evidence(page, testInfo, 'column-filter-line');
    await chip.getByRole('button', { name: '라인 필터 지우기' }).click();
    await expect(chip).toHaveCount(0);
    await expect.poll(total).toBe(before);
  });

  // #556c (ADR-0104): the page selection widens to the whole filtered result without an id list; an exclusion shows as 「K행 제외」; a column filter resets it.
  test('현재 쪽을 선택한 뒤 필터 결과 전체를 고르고 한 행을 빼면 제외 건수가 보이며, 열 필터를 바꾸면 선택이 풀린다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const status = page.locator('[data-table-status-line]').first();
    const total = async () => Number(/([\d,]+)건/.exec((await status.textContent()) ?? '')?.[1].replace(/,/g, ''));
    await expect.poll(total).toBeGreaterThan(25);
    const all = await total();
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
    await page.getByRole('checkbox', { name: '현재 페이지 전체 선택' }).click();
    const bar = page.getByTestId('select-all-bar');
    await expect(bar).toContainText('이 쪽의');
    await bar.getByRole('button', { name: `필터 결과 전체 ${all.toLocaleString('ko-KR')}행 선택` }).click();
    await expect(bar).toContainText(`필터 결과 전체 ${all.toLocaleString('ko-KR')}행을 선택했습니다`);
    await expect(page.getByTestId('selected-count')).toHaveText(`전체 ${all.toLocaleString('ko-KR')}행 선택`);
    await page.getByRole('checkbox', { name: /^선택 / }).first().click();
    await expect(page.getByTestId('selected-count')).toHaveText(`전체 ${all.toLocaleString('ko-KR')}행 중 1행 제외`);
    await evidence(page, testInfo, 'select-all-results');
    await page.getByRole('button', { name: '라인 필터' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: 'L2' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="line"]')).toBeVisible();
    await expect(page.getByTestId('selected-count')).toHaveCount(0);
    await expect(page.getByTestId('select-all-bar')).toHaveCount(0);
  });

  // #556d (ADR-0104): the server answers rows ordered by group plus whole-result counts; a header collapses its rows; 「그룹 없음」 is flat again.
  test('라인으로 묶으면 그룹 머리 행이 건수와 함께 보이고, 하나를 접으면 그 행이 숨으며, 그룹 없음이면 다시 평평하다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
    const headers = page.locator('[data-group-row]');
    await expect(headers).toHaveCount(0);
    await page.getByRole('button', { name: /^그룹: / }).click();
    await page.getByRole('menuitemradio', { name: '라인' }).click();
    await expect(headers.first()).toBeVisible();
    await expect(headers.first()).toContainText(/\d+행 \(전체 결과\)/);
    await expect(page.getByRole('table', { name: /.+/ })).toHaveAttribute('aria-rowcount', '-1');
    await evidence(page, testInfo, 'row-groups');
    const first = headers.first();
    const dataRows = page.locator('[role="row"][data-row-id]');
    await expect(dataRows.first()).toBeVisible();
    const before = await dataRows.count();
    const toggle = first.getByRole('button', { name: /그룹 접기$/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(first.getByRole('button', { name: /그룹 펼치기$/ })).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => dataRows.count()).toBeLessThan(before);
    await page.getByRole('button', { name: /^그룹: / }).click();
    await page.getByRole('menuitemradio', { name: '그룹 없음' }).click();
    await expect(headers).toHaveCount(0);
    await expect(page.locator('[role="row"][data-row-id]').first()).toBeVisible();
  });
});

// #1217 (ADR-0105): 상태·Maker are pinned fields, every column filter is a field, and all conditions are one hidden repeated `filter` key.
test.describe('표 필터 모델 (#1217)', () => {
  const total = async (page: Page) => Number(/([\d,]+)건/.exec((await page.locator('[data-table-status-line]').first().textContent()) ?? '')?.[1].replace(/,/g, ''));
  const rowIds = (page: Page) => page.locator('[role="row"][data-row-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-row-id')));

  test('고정 상태 버튼과 열 조건이 주소에 보이지 않고, 새로고침이 복원하며, 현재 조건 공유 링크에 실린다', async ({ page }, testInfo) => {
    // A refused clipboard write makes the share control show the exact generated link in its read-only field (no clipboard read).
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')), readText: () => Promise.resolve('') } });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect.poll(() => total(page)).toBeGreaterThan(0);
    const all = await total(page);
    // No rail: ManagementLayout has no filter slot.
    await expect(page.getByRole('region', { name: '필터', exact: true })).toHaveCount(0);

    await page.locator('[data-filter-body="status"]').click();
    await page.getByRole('dialog').getByRole('checkbox', { name: '사용중', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="status"]')).toContainText('사용중');
    await page.getByRole('button', { name: '라인 필터' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: 'L2', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: '적용' }).click();
    await expect(page.locator('[data-column-filter-chip="line"]')).toContainText('L2');
    await expect.poll(() => total(page)).toBeLessThan(all);
    const filtered = await total(page);
    // Hidden page state: neither condition is in the address.
    expect(query(page).has('filter')).toBe(false);
    expect(query(page).has('status')).toBe(false);
    await evidence(page, testInfo, 'equipment-filter-line');

    await page.reload();
    await expect(page.locator('[data-column-filter-chip="status"]')).toContainText('사용중');
    await expect(page.locator('[data-column-filter-chip="line"]')).toContainText('L2');
    await expect.poll(() => total(page)).toBe(filtered);
    expect(query(page).has('filter')).toBe(false);

    await (await liveContextActions(page)).getByRole('button', { name: '현재 조건 공유', exact: true }).click();
    const link = new URL(await page.getByRole('textbox', { name: '복사할 링크' }).inputValue());
    expect(link.searchParams.getAll('filter').sort()).toEqual(['line:in:L2', 'status:in:active']);
    expect(link.searchParams.has('status')).toBe(false);
    await evidence(page, testInfo, 'equipment-filter-share-link');
  });

});

// ADR-0160 replaces the inline disclosure with a transient editor and a pin.
test.describe('페이지 머리 접기 (#680)', () => {
  const CYCLE = `/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`;
  const FIRST_CHART_TOP_MAX = 270;
  const line = (page: Page) => page.locator('[data-workspace-query-row]');
  const chart = (page: Page) => page.getByRole('region', { name: '사이클타임 추세', exact: true }).getByRole('img', { name: /^사이클타임 추세/ });
  const editor = (page: Page) => page.getByRole('dialog', { name: '페이지 조건', exact: true });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('fill 페이지는 두 편집기가 닫힌 채 시작하고 작업 영역은 위쪽 한계 안에서 시작한다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    const chip = pageConditions(page);
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('page-filter-bar')).toBeHidden();
    await expect(contextBar(page).getByRole('button', { name: '조회 조건 펼치기' })).toHaveAttribute('aria-expanded', 'false');
    await expect(line(page)).toBeVisible();
    await expect(workspaceLayout(page)).toBeVisible();
    await expect(page.getByRole('region', { name: '적용된 조회 조건' })).toHaveCount(0);
    await expect(page.locator('[data-page-head]')).toHaveCount(0);
    await expect(page.locator('[data-panel-workspace]').getByRole('toolbar', { name: '배치' })).toHaveCount(0);
    await expect(chart(page)).toBeVisible();
    await expect.poll(async () => (await chart(page).boundingBox())!.y).toBeLessThanOrEqual(FIRST_CHART_TOP_MAX);
    await chip.click();
    await expect(editor(page).getByRole('button', { name: '주', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(chip).toBeFocused();
    const notices = line(page).getByRole('button', { name: '안내 2', exact: true });
    await notices.click();
    const dialog = page.getByRole('dialog', { name: '안내 2', exact: true });
    await expect(dialog.getByText(/^요약 조회 완료/)).toBeVisible();
    await expect(dialog.locator('[data-page-notes]')).toBeVisible();
    await page.keyboard.press('Escape');
    await evidence(page, testInfo, 'page-head-collapsed-1440x900');
  });

  test('페이지 조건 편집기는 키보드로 열고 닫을 수 있고 고정 상태는 새로고침에 남지 않는다', async ({ page }) => {
    await page.goto(CYCLE);
    const chip = pageConditions(page);
    await chip.press('Enter');
    await expect(editor(page).getByTestId('page-filter-bar')).toBeVisible();
    await editor(page).getByRole('button', { name: '편집기 고정', exact: true }).click();
    const pinned = page.getByRole('region', { name: '페이지 조건', exact: true });
    await expect(pinned.getByRole('button', { name: '편집기 고정 해제', exact: true })).toBeFocused();
    await expect(pinned.getByTestId('page-filter-bar')).toBeVisible();
    await page.reload();
    // ADR-0160 makes the pinned state transient.
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('page-filter-bar')).toBeHidden();
    await chip.press('Enter');
    await expect(editor(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(chip).toBeFocused();
    await page.reload();
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('page-filter-bar')).toBeHidden();
  });

  test('서버 오류 응답은 얇은 띠로 뜨고 #platform-main이 스크롤되지 않는다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await expect(page.locator('[data-panel-workspace]')).toBeVisible();
    await fitWorkspace(page);
    await setScenario(page, '서버 오류 (error)');
    const strip = page.getByRole('main').locator('[data-outcome-banner]');
    await expect(strip).toHaveCount(1);
    await expect(strip).toHaveAttribute('data-outcome-compact', 'true');
    await expect(strip).toContainText('서버 오류 ·');
    await expect(strip.getByRole('button', { name: '자세히' })).toBeVisible();
    await expect(strip.getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(await page.locator('#platform-main').evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(false);
    await evidence(page, testInfo, 'page-head-thin-strip-1440x900');
  });

  test('접힌 줄에 적용된 버킷 칩이 보이고, 초안 페이지 조건은 미적용 표식으로 남는다', async ({ page }) => {
    await page.goto(`${CYCLE}&bucket=2026-09-25T09:00:00`);
    await expectAppliedChip(page, '버킷 2026-09-25 09:00 → 10:00');
    const chip = pageConditions(page);
    await expect(chip).not.toHaveAccessibleName(/미적용 변경 있음/);
    await chip.click();
    await editor(page).getByRole('button', { name: '주', exact: true }).click();
    await chip.click();
    await expect(chip).toHaveAccessibleName(/미적용 변경 있음/);
    await expectAppliedChip(page, '버킷 2026-09-25 09:00 → 10:00');
  });

  test('틀린 페이지 키(granularity)면 조건 줄의 페이지 조건 손잡이가 확인 필요를 보이고 그 편집기에 페이지 조건 기본값이 있다', async ({ page }) => {
    await page.goto(`${CYCLE}&granularity=zzz`);
    await expect(page.getByRole('alert')).toBeVisible();
    const handle = page.getByRole('button', { name: /페이지 조건.*확인 필요 1/ });
    await expect(handle).toBeVisible();
    await handle.click();
    await expect(page.getByRole('dialog', { name: '페이지 조건' }).getByRole('button', { name: '페이지 조건 기본값' })).toBeVisible();
  });
});


test.describe('로그 지식 허브 카탈로그 관리 (#1194)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog');
  });

  test('관리자가 모델을 열어 이름을 저장하면 표에 바뀐 이름이 보인다', async ({ page }, testInfo) => {
    await expect(page.getByRole('tab', { name: /모델/ })).toHaveAttribute('aria-selected', 'true');
    const table = page.getByRole('main');
    await expect(table.getByText('A-100', { exact: true })).toBeVisible();
    await expect(table.getByText('Alpha 100', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'A-100 수정' }).click();
    // #2536: the drawer header is one line — mono ID, then the record title as the heading.
    const drawerHeading = page.getByRole('heading', { name: 'Alpha 100' });
    await expect(drawerHeading).toBeVisible();
    await expect(drawerHeading.locator('..')).toContainText('A-100');
    await expect.poll(() => query(page).get('focus')).not.toBeNull();
    const name = page.getByRole('textbox', { name: /^이름/ });
    await name.fill('Alpha 100 Rev2');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(table.getByText('Alpha 100 Rev2', { exact: true })).toBeVisible();
    await expect.poll(async () => name.inputValue()).toBe('Alpha 100 Rev2');
    await evidence(page, testInfo, 'catalog-model-saved');
  });

  test('이미 있는 코드로 저장하면 그 칸 아래에 오류가 보이고 입력은 남는다', async ({ page }) => {
    await page.getByRole('button', { name: 'A-200 수정' }).click();
    const code = page.getByRole('textbox', { name: /^코드/ });
    await code.fill('a-100');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByText('같은 코드가 이미 있습니다')).toBeVisible();
    await expect(code).toHaveValue('a-100');
    await expect(code).toHaveAttribute('aria-invalid', 'true');
  });

  test('나란히 놓인 두 필드 중 한쪽에만 도움말이나 오류가 있어도 입력 칸의 윗선이 같다', async ({ page }, testInfo) => {
    // Hint on one side: 모델 등록 drawer has a hint under 코드 (선택) and none under 이름.
    await page.getByRole('button', { name: '모델 등록', exact: true }).click();
    const code = page.getByRole('textbox', { name: /^코드/ });
    const name = page.getByRole('textbox', { name: /^이름/ });
    await expect(page.getByText('비우면 이름으로 정해집니다')).toBeVisible();
    const hintCodeBox = await settledBox(code);
    const hintNameBox = await name.boundingBox();
    expect(hintCodeBox).not.toBeNull();
    expect(hintNameBox).not.toBeNull();
    expect(Math.abs(hintCodeBox!.y - hintNameBox!.y)).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'formfield-align-hint-one-side');

    // Error on one side: A-200 수정 has no hints on either side; clearing 코드 shows an error only on 코드.
    await page.getByRole('button', { name: '취소', exact: true }).click();
    await page.getByRole('button', { name: 'A-200 수정' }).click();
    await code.fill('');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('필수 항목입니다')).toBeVisible();
    const errorCodeBox = await code.boundingBox();
    const errorNameBox = await name.boundingBox();
    expect(errorCodeBox).not.toBeNull();
    expect(errorNameBox).not.toBeNull();
    expect(Math.abs(errorCodeBox!.y - errorNameBox!.y)).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'formfield-align-error-one-side');
  });
});

const INTERSECTION_TOLERANCE_PX = 1;
const SELF_OVERFLOW_TOLERANCE_PX = 1;
const REASON_MIN_READABLE_REM = 15;
const WIDE_BUTTON_REM = 16;
const REASON_MAX_LINES = 2;
const LAYOUT_TOLERANCE_PX = 1;
const LONG_IMPORT_REASON = '이전 작업을 이어서 하거나 새로 시작하면 검사할 수 있습니다.';

async function measureReasonLayout(reason: Locator, scope: Locator) {
  const scopeHandle = await scope.elementHandle();
  try {
    return await reason.evaluate(async (el, { container, tolerance }) => {
      await document.fonts.ready;
      const rect = el.getBoundingClientRect();
      const intersects = (box: DOMRect) =>
        box.left < rect.right - tolerance && box.right > rect.left + tolerance
        && box.top < rect.bottom - tolerance && box.bottom > rect.top + tolerance;
      const visible = (element: Element) =>
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const range = document.createRange();
      range.selectNodeContents(el);
      const renderedLineRects = Array.from(range.getClientRects()).filter(box => box.width > 0);
      const lineTops = new Set(renderedLineRects.map(box => Math.round(box.top)));
      const textLinesByTop = new Map<number, { top: number; bottom: number; left: number; right: number }>();
      for (const box of renderedLineRects) {
        const top = Math.round(box.top);
        const line = textLinesByTop.get(top);
        if (line) {
          line.top = Math.min(line.top, box.top);
          line.bottom = Math.max(line.bottom, box.bottom);
          line.left = Math.min(line.left, box.left);
          line.right = Math.max(line.right, box.right);
        } else {
          textLinesByTop.set(top, { top: box.top, bottom: box.bottom, left: box.left, right: box.right });
        }
      }

      const overlaps: string[] = [];
      for (const control of container.querySelectorAll('button, a, input, select, textarea, [role="button"]')) {
        if (!el.contains(control) && visible(control) && intersects(control.getBoundingClientRect())) {
          overlaps.push(control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName);
        }
      }
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || el.contains(node) || !node.parentElement || !visible(node.parentElement)) continue;
        range.selectNodeContents(node);
        if (Array.from(range.getClientRects()).some(intersects)) overlaps.push(node.textContent.trim());
      }

      return {
        rect: rect.toJSON() as Pick<DOMRect, 'x' | 'y' | 'right' | 'bottom' | 'width' | 'height'>,
        remPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
        lineCount: lineTops.size,
        textLines: [...textLinesByTop.entries()]
          .sort(([topA], [topB]) => topA - topB)
          .map(([, line]) => line),
        overlaps,
      };
    }, { container: scopeHandle, tolerance: LAYOUT_TOLERANCE_PX });
  } finally {
    await scopeHandle.dispose();
  }
}

async function expectReadableReason(reason: Locator, scope: Locator) {
  const layout = await measureReasonLayout(reason, scope);
  expect(layout.rect.width, 'reason should have about 15rem of readable width')
    .toBeGreaterThanOrEqual(layout.remPx * REASON_MIN_READABLE_REM - LAYOUT_TOLERANCE_PX);
  expect(layout.lineCount, 'reason should fit in at most two lines').toBeLessThanOrEqual(REASON_MAX_LINES);
  expect(layout.overlaps, 'reason should clear other controls and text').toEqual([]);
  return layout;
}

function expectReasonTextAligned(layout: Awaited<ReturnType<typeof measureReasonLayout>>, alignment: 'start' | 'end') {
  expect(layout.textLines.length, 'reason text should wrap across multiple rendered lines').toBeGreaterThan(1);
  const expectedEdge = alignment === 'end' ? layout.rect.right : layout.rect.x;
  expectReasonLinesAligned(layout.textLines, alignment, expectedEdge);
}

function expectReasonLinesAligned(textLines: Awaited<ReturnType<typeof measureReasonLayout>>['textLines'], alignment: 'start' | 'end', expectedEdge: number) {
  for (const [index, line] of textLines.entries()) {
    const textEdge = alignment === 'end' ? line.right : line.left;
    expect(
      Math.abs(textEdge - expectedEdge),
      `reason line ${index + 1} should align to its ${alignment} edge within ${LAYOUT_TOLERANCE_PX}px`,
    ).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
  }
}

/** Asserts that a rendered reason element is unclipped by itself, the viewport, and every clipping ancestor. */
async function expectReasonUnclipped(reason: Locator) {
  await expect(reason).toBeVisible();
  const metrics = await reason.evaluate(async el => {
    const html = document.documentElement;
    const body = document.body;
    const scrollingEl = document.scrollingElement ?? html;
    const htmlStyle = getComputedStyle(html);
    const bodyStyle = body ? getComputedStyle(body) : null;
    const bodyPropagates = htmlStyle.overflowX === 'visible' && htmlStyle.overflowY === 'visible';
    const userScrollable: Record<string, true> = { auto: true, scroll: true };
    const viewportScrollable: Record<string, true> = { visible: true, auto: true, scroll: true };

    // Record scroll offsets of ancestors a user cannot scroll so scrollIntoView cannot reveal clipped content.
    const locked: Array<{ node: Element; lockX: boolean; lockY: boolean; left: number; top: number }> = [];
    for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor === scrollingEl) {
        const vpStyle = bodyPropagates && bodyStyle ? bodyStyle : htmlStyle;
        const lockX = viewportScrollable[vpStyle.overflowX] !== true;
        const lockY = viewportScrollable[vpStyle.overflowY] !== true;
        if (lockX || lockY) locked.push({ node: ancestor, lockX, lockY, left: ancestor.scrollLeft, top: ancestor.scrollTop });
      } else if (!(ancestor === body && bodyPropagates)) {
        const aStyle = getComputedStyle(ancestor);
        const lockX = userScrollable[aStyle.overflowX] !== true;
        const lockY = userScrollable[aStyle.overflowY] !== true;
        if (lockX || lockY) locked.push({ node: ancestor, lockX, lockY, left: ancestor.scrollLeft, top: ancestor.scrollTop });
      }
    }

    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    for (const saved of locked) {
      const nextLeft = saved.lockX ? saved.left : saved.node.scrollLeft;
      const nextTop = saved.lockY ? saved.top : saved.node.scrollTop;
      if (nextLeft !== saved.node.scrollLeft || nextTop !== saved.node.scrollTop) {
        saved.node.scrollTo({ left: nextLeft, top: nextTop, behavior: 'instant' });
      }
    }

    const entry = await new Promise<IntersectionObserverEntry>(resolve => {
      const observer = new IntersectionObserver(entries => {
        const latest = entries[entries.length - 1];
        if (!latest) return;
        observer.disconnect();
        resolve(latest);
      });
      observer.observe(el);
    });

    const { boundingClientRect: b, intersectionRect: i } = entry;
    const style = getComputedStyle(el);
    return {
      bounding: { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height },
      intersection: { left: i.left, top: i.top, right: i.right, bottom: i.bottom, width: i.width, height: i.height },
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      textOverflow: style.textOverflow,
    };
  });

  const fmtRect = (r: { left: number; top: number; right: number; bottom: number; width: number; height: number }) =>
    `[${r.left.toFixed(1)}, ${r.top.toFixed(1)}, ${r.right.toFixed(1)}, ${r.bottom.toFixed(1)}] (${r.width.toFixed(1)}×${r.height.toFixed(1)})`;

  expect(metrics.bounding.width, `reason has zero width: bounding=${fmtRect(metrics.bounding)}`).toBeGreaterThan(0);
  expect(metrics.bounding.height, `reason has zero height: bounding=${fmtRect(metrics.bounding)}`).toBeGreaterThan(0);
  expect(
    metrics.scrollWidth,
    `reason text overflows horizontally: scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`,
  ).toBeLessThanOrEqual(metrics.clientWidth + SELF_OVERFLOW_TOLERANCE_PX);
  expect(
    metrics.scrollHeight,
    `reason text overflows vertically: scrollHeight=${metrics.scrollHeight}, clientHeight=${metrics.clientHeight}`,
  ).toBeLessThanOrEqual(metrics.clientHeight + SELF_OVERFLOW_TOLERANCE_PX);
  expect(metrics.textOverflow, `reason text truncated with text-overflow=${metrics.textOverflow}`).not.toBe('ellipsis');
  expect(
    metrics.intersection.width > 0 && metrics.intersection.height > 0,
    `reason does not intersect the viewport or clipping ancestors: bounding=${fmtRect(metrics.bounding)}, intersection=${fmtRect(metrics.intersection)}`,
  ).toBe(true);
  expect(
    metrics.intersection.width,
    `reason clipped horizontally: visible width=${metrics.intersection.width.toFixed(1)}px, bounding width=${metrics.bounding.width.toFixed(1)}px (more than ${INTERSECTION_TOLERANCE_PX}px missing); bounding=${fmtRect(metrics.bounding)}, intersection=${fmtRect(metrics.intersection)}`,
  ).toBeGreaterThanOrEqual(metrics.bounding.width - INTERSECTION_TOLERANCE_PX);
  expect(
    metrics.intersection.height,
    `reason clipped vertically: visible height=${metrics.intersection.height.toFixed(1)}px, bounding height=${metrics.bounding.height.toFixed(1)}px (more than ${INTERSECTION_TOLERANCE_PX}px missing); bounding=${fmtRect(metrics.bounding)}, intersection=${fmtRect(metrics.intersection)}`,
  ).toBeGreaterThanOrEqual(metrics.bounding.height - INTERSECTION_TOLERANCE_PX);
}

test.describe('비활성·저장 사유가 버튼의 가로 위치를 바꾸지 않는다', () => {
  test('오른쪽 정렬 줄의 Button disabledReason이 생기고 사라져도 버튼 위치가 같고 사유가 잘리지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog?tab=model');
    await page.getByRole('button', { name: '가져오기' }).click();
    const maker = page.getByRole('table', { name: '붙여넣을 목록' }).getByRole('textbox', { name: '1 · 설비사명' });
    await maker.focus();
    await maker.evaluate((input, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, '설비사명\t공정명\t모델명\nAlpha Semicap\tEtch\tAlignProbe 1');
    await page.getByRole('button', { name: '검사', exact: true }).click();
    await expect(page.getByRole('heading', { name: '4. 적용 결과' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: '주 메뉴' });
    await nav.getByRole('link', { name: '모델 탐색', exact: true }).click();
    await expect(page.getByRole('heading', { name: '모델 탐색', level: 1 })).toBeVisible();
    await nav.getByRole('link', { name: '카탈로그 관리', exact: true }).click();
    await expect(page.getByRole('heading', { name: '카탈로그 관리', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: '가져오기' }).click();

    const checkBtn = page.getByRole('button', { name: '검사', exact: true });
    await expect(checkBtn).toBeDisabled();
    const reasonId = await checkBtn.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    const reason = page.locator(`[id="${reasonId}"]`);
    await expect(reason).toContainText(LONG_IMPORT_REASON);
    await expectReasonUnclipped(reason);

    const withReasonBox = await checkBtn.boundingBox();
    expect(withReasonBox).not.toBeNull();
    const footer = page.locator('footer').filter({ has: checkBtn });
    const footerWithReason = (await footer.boundingBox())!;
    const layout = await expectReadableReason(reason, footer);
    const { rect } = layout;
    expectReasonTextAligned(layout, 'end');
    expect(Math.abs(rect.right - (withReasonBox!.x + withReasonBox!.width))).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(rect.x).toBeLessThan(withReasonBox!.x - LAYOUT_TOLERANCE_PX);
    expect(rect.bottom).toBeLessThanOrEqual(footerWithReason.y + footerWithReason.height + LAYOUT_TOLERANCE_PX);
    await evidence(page, testInfo, 'button-reason-right-aligned-with-reason');

    await test.step('920px에서 사이드바와 VOC 등록 드로어를 열어도 검사 사유가 잘리지 않는다', async () => {
      await page.setViewportSize({ width: 920, height: 900 });
      const rail = page.getByRole('navigation', { name: '시스템 레일' });
      const section = rail.locator('button[aria-current="true"][aria-expanded]');
      if (await section.getAttribute('aria-expanded') === 'false') await section.click();
      await expect(page.getByRole('button', { name: '사이드바 접기' })).toBeVisible();
      await rail.getByRole('button', { name: 'VOC 등록', exact: true }).click();
      const drawer = page.getByRole('complementary', { name: 'VOC 등록' });
      await expect(drawer).toBeVisible();

      await reason.scrollIntoViewIfNeeded();
      const { textLines } = await measureReasonLayout(reason, footer);
      const button = (await checkBtn.boundingBox())!;
      const visibleMain = await page.getByRole('main').evaluate(el => {
        const box = el.getBoundingClientRect();
        const left = box.left + el.clientLeft;
        const top = box.top + el.clientTop;
        return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight };
      });
      expect(textLines.length).toBeGreaterThan(0);
      for (const [index, line] of textLines.entries()) {
        expect(line.left, `reason line ${index + 1} starts inside main`).toBeGreaterThanOrEqual(visibleMain.left - LAYOUT_TOLERANCE_PX);
        expect(line.right, `reason line ${index + 1} ends inside main`).toBeLessThanOrEqual(visibleMain.right + LAYOUT_TOLERANCE_PX);
        expect(line.top, `reason line ${index + 1} starts below the top of main`).toBeGreaterThanOrEqual(visibleMain.top - LAYOUT_TOLERANCE_PX);
        expect(line.bottom, `reason line ${index + 1} ends above the bottom of main`).toBeLessThanOrEqual(visibleMain.bottom + LAYOUT_TOLERANCE_PX);
      }
      expectReasonLinesAligned(textLines, 'end', button.x + button.width);

      await drawer.getByRole('button', { name: '닫기', exact: true }).click();
      await expect(drawer).toBeHidden();
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await page.getByRole('button', { name: '새로 시작', exact: true }).click();
    await expect(checkBtn).toBeEnabled();
    await expect(reason).toHaveCount(0);
    const withoutReasonBox = await checkBtn.boundingBox();
    expect(withoutReasonBox).not.toBeNull();

    expect(Math.abs(withReasonBox!.x - withoutReasonBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(withReasonBox!.width - withoutReasonBox!.width)).toBeLessThanOrEqual(1);
    const footerWithoutReason = (await footer.boundingBox())!;
    expect(footerWithReason.height).toBeGreaterThan(footerWithoutReason.height + LAYOUT_TOLERANCE_PX);
    await evidence(page, testInfo, 'button-reason-right-aligned-without-reason');
  });

  test('왼쪽 정렬 줄의 FormSurfaceSubmit disabledReason이 생기고 사라져도 버튼과 옆 버튼 위치가 같다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-model-round/14470000-0000-4000-8000-000000000101/14470000-0000-4000-8000-000000000201?issue=14470000-0000-4000-8000-000001808501');
    const drawer = page.getByRole('dialog', { name: /VI-1/ });
    const properties = drawer.getByRole('region', { name: '속성' });
    await properties.getByRole('button', { name: '상태 변경' }).click();
    await properties.getByRole('radio', { name: '기각' }).click();

    const form = properties.locator('form');
    // The basis comments load after the form opens and are taller than their loading line, so they move the submit row.
    await expect(form.getByRole('radio', { name: /합성 댓글/ })).toBeVisible();
    const submitBtn = form.getByRole('button', { name: '기각' });
    const cancelBtn = form.getByRole('button', { name: '취소', exact: true });
    await expect(submitBtn).toHaveAttribute('aria-disabled', 'true');
    const reasonId = await submitBtn.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    const reason = page.locator(`[id="${reasonId}"]`);
    await expect(reason).toContainText('결정 사유를 입력해 주세요.');

    // Every mock FormSurfaceSubmit string is narrower than the button with its shortcut chip; expand the rendered
    // reason text wider than the button so reverting the width rule measurably pushes the sibling button right.
    const wideReason = '이전 승인 검토와 상태 변경 기록을 모두 확인한 뒤 결정 사유를 입력해 주세요.';
    await reason.evaluate((el, text) => { el.textContent = text; }, wideReason);
    await expect(reason).toHaveText(wideReason);
    await expectReasonUnclipped(reason);

    await waitForFiniteAnimations(drawer);
    const submitWith = await submitBtn.boundingBox();
    const cancelWith = await cancelBtn.boundingBox();
    expect(submitWith).not.toBeNull();
    expect(cancelWith).not.toBeNull();
    await evidence(page, testInfo, 'form-surface-submit-left-aligned-with-reason');

    const assignee = properties.getByRole('term').filter({ hasText: /^담당$/ });
    const assigneeWithReason = (await assignee.boundingBox())!;
    const layout = await expectReadableReason(reason, properties);
    const { rect } = layout;
    expectReasonTextAligned(layout, 'start');
    expect(Math.abs(rect.x - submitWith!.x)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(rect.right).toBeGreaterThan(submitWith!.x + submitWith!.width + LAYOUT_TOLERANCE_PX);
    expect(rect.y).toBeGreaterThanOrEqual(cancelWith!.y + cancelWith!.height - LAYOUT_TOLERANCE_PX);
    expect(assigneeWithReason.y).toBeGreaterThanOrEqual(rect.bottom - LAYOUT_TOLERANCE_PX);

    await properties.getByRole('textbox', { name: '결정 사유 (한 줄)' }).fill('위치 확인 사유');
    await expect(submitBtn).not.toHaveAttribute('aria-disabled', 'true');
    await expect(reason).toHaveCount(0);

    const submitWithout = await submitBtn.boundingBox();
    const cancelWithout = await cancelBtn.boundingBox();
    expect(submitWithout).not.toBeNull();
    expect(cancelWithout).not.toBeNull();

    expect(Math.abs(submitWith!.x - submitWithout!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(submitWith!.width - submitWithout!.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(cancelWith!.x - cancelWithout!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(cancelWith!.width - cancelWithout!.width)).toBeLessThanOrEqual(1);
    const assigneeWithoutReason = (await assignee.boundingBox())!;
    expect(assigneeWithReason.y).toBeGreaterThan(assigneeWithoutReason.y + LAYOUT_TOLERANCE_PX);
  });

  test('오른쪽 정렬 줄의 FormSurfaceSubmit 저장 중 스피너가 단축키 칸을 대신해 버튼과 옆 버튼이 움직이지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto(`/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
    await expandQueryBar(page);
    await queryEditor(page).getByRole('button', { name: '저장', exact: true }).click();
    await page.getByRole('menuitem', { name: /새 뷰로 저장|내 복사본으로 저장/ }).click();

    const dialog = page.getByRole('dialog', { name: '뷰 저장' });
    await expect(dialog).toBeVisible();
    const submitBtn = dialog.getByRole('button', { name: '저장', exact: true });
    const cancelBtn = dialog.getByRole('button', { name: '취소', exact: true });
    await expect(submitBtn).toHaveAttribute('aria-disabled', 'true');
    await waitForFiniteAnimations(dialog);
    const blockedReasonId = await submitBtn.getAttribute('aria-describedby');
    expect(blockedReasonId).toBeTruthy();
    const blockedReason = dialog.locator(`[id="${blockedReasonId}"]`);
    await expect(blockedReason).toHaveText('이름을 입력하세요.');
    // This screen's own disabled reason fits the button. Use the import sentence to exercise the shared layout.
    await blockedReason.evaluate((el, text) => { el.textContent = text; }, LONG_IMPORT_REASON);
    await expectReasonUnclipped(blockedReason);
    const submitBlocked = (await submitBtn.boundingBox())!;
    const cancelBlocked = (await cancelBtn.boundingBox())!;
    const { rect, textLines } = await expectReadableReason(blockedReason, dialog);
    expectReasonLinesAligned(textLines, 'end', submitBlocked.x + submitBlocked.width);
    expect(Math.abs(rect.right - (submitBlocked.x + submitBlocked.width))).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(rect.x).toBeLessThan(submitBlocked.x - LAYOUT_TOLERANCE_PX);
    await evidence(page, testInfo, 'form-surface-submit-readable-end-aligned');

    await submitBtn.evaluate((el, rem) => { el.style.minWidth = `${rem}rem`; }, WIDE_BUTTON_REM);
    const wideButton = (await submitBtn.boundingBox())!;
    const wideReason = (await blockedReason.boundingBox())!;
    expect(Math.abs(wideReason.width - wideButton.width)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(Math.abs(wideReason.x - wideButton.x)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    await submitBtn.evaluate(el => { el.style.removeProperty('min-width'); });

    await dialog.getByLabel('뷰 이름').fill('저장 중 위치 확인');
    await expect(submitBtn).not.toHaveAttribute('aria-disabled', 'true');

    const readLabelAndChip = () => submitBtn.evaluate(btn => {
      const textNode = [...btn.childNodes].find(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0);
      const range = document.createRange();
      if (textNode) range.selectNodeContents(textNode);
      const labelRect = textNode ? range.getBoundingClientRect() : null;
      const chip = btn.querySelector('span[aria-hidden] > span');
      const chipRect = chip?.getBoundingClientRect() ?? null;
      const spinner = btn.querySelector('svg.animate-spin');
      const spinnerRect = spinner?.getBoundingClientRect() ?? null;
      return {
        labelX: labelRect?.x ?? null,
        chipVisibility: chip ? getComputedStyle(chip).visibility : null,
        chipCenterX: chipRect ? chipRect.x + chipRect.width / 2 : null,
        chipCenterY: chipRect ? chipRect.y + chipRect.height / 2 : null,
        spinnerVisibility: spinner ? getComputedStyle(spinner).visibility : null,
        spinnerCenterX: spinnerRect ? spinnerRect.x + spinnerRect.width / 2 : null,
        spinnerCenterY: spinnerRect ? spinnerRect.y + spinnerRect.height / 2 : null,
      };
    });

    const submitIdle = await submitBtn.boundingBox();
    const cancelIdle = await cancelBtn.boundingBox();
    const idleInner = await readLabelAndChip();
    expect(submitIdle).not.toBeNull();
    expect(cancelIdle).not.toBeNull();
    expect(Math.abs(submitBlocked.x - submitIdle!.x)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(Math.abs(cancelBlocked.x - cancelIdle!.x)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
    expect(idleInner.labelX).not.toBeNull();
    expect(idleInner.chipVisibility).toBe('visible');
    expect(idleInner.spinnerVisibility).toBeNull();

    // Hold the mock saved-view store transaction lock so the write stays genuinely pending.
    const lockHandle = await page.evaluateHandle(() => new Promise<{ release: () => void }>(resolve => {
      void navigator.locks.request('platform:saved-views:v1', () => new Promise<void>(release => {
        resolve({ release });
      }));
    }));

    try {
      await submitBtn.click();
      await expect(submitBtn).toHaveAttribute('aria-busy', 'true');
      await expect(submitBtn).toHaveAttribute('aria-disabled', 'true');
      const reasonId = await submitBtn.getAttribute('aria-describedby');
      expect(reasonId).toBeTruthy();
      const statusReason = dialog.locator(`[id="${reasonId}"]`);
      await expect(statusReason).toHaveText('저장 중');
      await expectReasonUnclipped(statusReason);

      const submitPending = await submitBtn.boundingBox();
      const cancelPending = await cancelBtn.boundingBox();
      const pendingInner = await readLabelAndChip();
      expect(submitPending).not.toBeNull();
      expect(cancelPending).not.toBeNull();
      const shortReason = await measureReasonLayout(statusReason, dialog);
      expect(shortReason.lineCount).toBe(1);
      expectReasonLinesAligned(shortReason.textLines, 'end', submitPending!.x + submitPending!.width);
      expect(Math.abs(shortReason.rect.width - submitPending!.width)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
      expect(Math.abs(shortReason.rect.x - submitPending!.x)).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
      expect(shortReason.overlaps).toEqual([]);

      expect(Math.abs(submitPending!.x - submitIdle!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(submitPending!.width - submitIdle!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(cancelPending!.x - cancelIdle!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(cancelPending!.width - cancelIdle!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(pendingInner.labelX! - idleInner.labelX!)).toBeLessThanOrEqual(1);
      expect(pendingInner.chipVisibility).toBe('hidden');
      expect(pendingInner.spinnerVisibility).toBe('visible');
      expect(Math.abs(pendingInner.spinnerCenterX! - pendingInner.chipCenterX!)).toBeLessThanOrEqual(1);
      expect(Math.abs(pendingInner.spinnerCenterY! - pendingInner.chipCenterY!)).toBeLessThanOrEqual(1);
      await evidence(page, testInfo, 'form-surface-submit-pending-right-aligned');
    } finally {
      await lockHandle.evaluate(lock => lock.release());
      await lockHandle.dispose();
    }

    await expect(dialog).toHaveCount(0);
  });
});
