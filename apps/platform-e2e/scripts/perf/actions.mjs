// The action list of the timing harness (#4443): every row is one user action with the address it starts from, the role it
// runs as, its setup, its input and the observable that means "done". Derived from the registered menus
// (`menus/*/*/src/index.ts`, `platform/*/src/index.ts`) and from what the specs in `tests/` drive. Synthetic data and ids only.
//
// An action: `{ id, area, role, start, setup?, input, done, first?, effect?, endsEmpty?, fresh?, nav?, anywhere?, kind?, note? }`.
// - `start` is loaded and settled outside the measured window; `nav: true` makes the document load itself the input.
// - `input` is the one user gesture that starts the clock (its first trusted event).
// - `done` is an observable (`probe.mjs`) or `'settle'` (last painted change before 300 ms of quiet); `null` for a continuous gesture.
// - `effect` is what the input must bring about when `done` alone would also come from an input that does nothing (`'settle'`,
//   a gesture, a fixed window, a menu that closed): `{ expected, shows }` with an observable that is absent before the input,
//   or `{ expected, changes }` with a `page => value` that must differ afterwards. Read outside the trace; it ends nothing.
//   It names positive content: it must not hold while its write or read is pending, or ended refused, empty or in an error.
// - `endsEmpty: true` declares that the screen is to end with an empty data region; without it one fails the attempt (`record.mjs`).
// - `fresh: true` runs in a new browser context (empty cache; the `--net` line).

const PERIOD = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const mars = (path, more = '') => `/mars/${path}?v=1&scopeId=MEM&${PERIOD}${more}`;
export const EQUIPMENT = mars('equipment-master', '&roomNames=PHOTO');
const CYCLE = mars('cycle-time', '&roomNames=PHOTO');
const OVERVIEW = mars('productivity-overview', '&roomNames=PHOTO');
const HW = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=distribution&pins=table';
const CLAS = `/clas/operation-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`;
const AUDIT = '/operations/admin-audit?v=1';

const CATALOG = '/log-dev/log-knowledge-catalog';
const STUDIO = '/tools/eqv-studio';
const TOPVIEW = '/tools/eqv-topview?equipment=eqsynth01&from=2026-01-01T10:00:00&to=2026-01-01T10:30:00';

/** The screen's own heading: the first painted answer of a navigation and the anchor of its final state. */
const H = name => ({ role: 'heading', level: 1, name });
// An observable crosses the protocol as JSON, so a pattern becomes the "/pattern/flags" string the probe understands.
const dialog = name => ({ role: 'dialog', name: name instanceof RegExp ? `/${name.source}/${name.flags}` : name });
const paletteInput = page => page.getByRole('button', { name: '메뉴 검색…', exact: true });
const paletteBox = page => page.getByRole('dialog').getByRole('combobox', { name: '메뉴 검색' });
const userMenu = async page => { await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '사용자 메뉴' }).click(); await page.getByRole('menu').waitFor(); };
const click = locator => async page => { await locator(page).click(); };
/** Drags through `parts` of a box with small pauses, `down` px lower by the end, then ends the gesture window. */
async function drag(page, box, parts, { wheel = 0, down = 0 } = {}) {
  const x = part => box.x + part * box.width, y = box.y + box.height / 2;
  await page.mouse.move(x(parts[0]), y);
  if (wheel) { await page.mouse.wheel(0, wheel); await page.mouse.wheel(0, wheel); await page.mouse.wheel(0, wheel); }
  else {
    await page.mouse.down();
    for (const [i, part] of parts.slice(1).entries()) { await page.mouse.move(x(part), y + down * (i + 1) / (parts.length - 1), { steps: 3 }); await page.waitForTimeout(24); }
    await page.mouse.up();
  }
  await page.evaluate(() => window.__perfProbe.endContinuous());
}
async function hoverSweep(page, locator, steps = 14) {
  const box = await locator(page).boundingBox();
  await page.mouse.move(box.x + box.width * .05, box.y + box.height / 2);
  for (let i = 1; i <= steps; i++) { await page.mouse.move(box.x + box.width * (.05 + .9 * i / steps), box.y + box.height * (.35 + .3 * (i % 2))); await page.waitForTimeout(40); }
  await page.evaluate(() => window.__perfProbe.endContinuous());
}

/** Every registered route: `[id, address, heading, palette label | null]`. The label is the command-palette entry (null: hidden from navigation). */
const ROUTES = [
  ['home', '/home', '플랫폼 홈', '플랫폼 홈'],
  ['notifications', '/notifications', '알림', '알림'],
  ['my-tasks', '/my-tasks', '내 Task', '내 Task'],
  ['permission-requests', '/permission-requests', '권한 요청', '권한 요청'],
  ['api-tokens', '/tokens', 'API 토큰', 'API 토큰'],
  ['equipment-master', EQUIPMENT, '설비 마스터', '설비 마스터'],
  ['equipment-detail', mars('equipment-detail/PHOTO0103'), 'PHOTO0103', null],
  ['master-process', mars('master-process'), '공정 마스터', '공정 마스터'],
  ['master-recipe', mars('master-recipe'), '레시피 마스터', '레시피 마스터'],
  ['chart-catalog', mars('chart-catalog', '&roomNames=PHOTO'), '차트 카탈로그', '차트 카탈로그'],
  ['productivity-overview', OVERVIEW, '생산성 개요', '생산성 개요'],
  ['cycle-time', CYCLE, '사이클타임 상세', '사이클타임 상세'],
  ['execution-detail', mars('execution-detail/PHOTO0103', '&entityType=job&anchor=2456001'), '실행', null],
  ['wafer-journey', mars('wafer-journey'), 'Wafer Journey', 'Wafer Journey'],
  ['metric-catalog', '/bravo/metric-catalog?v=1', '지표 카탈로그', '지표 카탈로그'],
  ['metric-detail', '/bravo/metric-detail/cycle_time?v=1', '사이클타임', null],
  ['notices', '/notices', '공지', '공지'],
  ['faq', '/faq', 'FAQ', 'FAQ'],
  ['voc', '/voc', 'VOC', 'VOC'],
  ['voc-detail', '/voc/99999999-9999-4999-8999-999999999999', 'VOC 상세', null],
  ['surveys', '/survey', '설문', '설문'],
  ['survey-respond', '/survey/99999999-9999-4999-8999-999999999999/respond', '설문 응답', null],
  ['admin-roles', '/operations/admin-roles?v=1', '권한/역할 관리', '권한/역할 관리'],
  ['admin-audit', AUDIT, '변경 감사', '변경 감사'],
  ['admin-usage', '/operations/admin-usage?v=1', '메뉴 활용률', '메뉴 활용률'],
  ['admin-registry', '/operations/admin-registry?v=1', '메뉴 레지스트리', '메뉴 레지스트리'],
  ['log-start-board', '/log-dev/log-start-board', '개발 작업', '개발 작업'],
  ['log-models', '/log-dev/log-models', '모델 목록', '모델 목록'],
  ['log-model-project', '/log-dev/log-model-project/14470000-0000-4000-8000-000000000101', null, null],
  ['log-model-round', '/log-dev/log-model-round/14470000-0000-4000-8000-000000000101/14470000-0000-4000-8000-000000000201', null, null],
  ['log-my-queue', '/log-dev/log-my-queue', '검수 대기', null],
  ['log-validation-requests', '/log-dev/log-validation-requests', '검증 요청', '검증 요청'],
  ['log-recent-models', '/log-dev/log-recent-models', '최근 모델', null],
  ['log-defects', '/log-dev/log-defects', '결함 목록', '결함 목록'],
  ['log-partner-reviews', '/log-dev/log-partner-reviews', '협력사 검토 현황', null],
  ['log-rules', '/log-dev/log-rules', '검증 규칙', '검증 규칙'],
  // A `null` heading means "the screen's own heading, whatever its text": a record the mock does not hold shows its not-found state.
  ['log-rule', '/log-dev/log-rule/sample-rule-set/sample-rule', null, null],
  ['log-datasets', '/log-dev/log-datasets', '테스트 데이터셋', '테스트 데이터셋'],
  ['log-dataset', '/log-dev/log-dataset/14810000-0000-4000-8000-000000000001', '테스트 데이터셋 상세', null],
  ['log-dataset-run', '/log-dev/log-dataset-run/14810000-0000-4000-8000-000000000001/14810000-0000-4000-8000-000000000401', '회귀 실행 비교', null],
  ['log-knowledge-search', '/log-dev/log-knowledge-search?v=1', '통합 검색', '통합 검색'],
  ['log-knowledge-models', '/log-dev/log-knowledge-models?v=1', '모델 탐색', '모델 탐색'],
  ['log-knowledge-model', '/log-dev/log-knowledge-model/00000003-0000-4000-8000-00000000000a?v=1&scopeId=MEM', 'Beta 10', null],
  ['log-knowledge-spec', '/log-dev/log-knowledge-spec/00000003-0000-4000-8000-00000000000a/spec?v=1', null, null],
  ['log-knowledge-items', '/log-dev/log-knowledge-items?v=1', '전체 기술 Item', '전체 기술 Item'],
  ['log-knowledge-item', '/log-dev/log-knowledge-item/00000005-0000-4000-8000-00000000000b?v=1', '기술 Item', null],
  ['log-knowledge-catalog', '/log-dev/log-knowledge-catalog', '카탈로그 관리', '카탈로그 관리'],
  ['operation-time', CLAS, 'CLAS', 'CLAS'],
  ['hw-time', HW, 'HW Time', 'HW Time'],
  ['dashboard', '/flow/dashboard', '대시보드', '대시보드'],
  ['inbox', '/flow/inbox', 'VOC 처리함', 'VOC 처리함'],
  ['triage', '/flow/triage', '분류', '분류'],
  ['clusters', '/flow/clusters', '반복 VOC', '반복 VOC'],
  ['findings', '/flow/findings', '전체 Finding', '전체 Finding'],
  ['evidence', '/flow/evidence', '근거', '근거'],
  ['task-requests', '/flow/task-requests', 'Task 요청', 'Task 요청'],
  ['tasks', '/flow/tasks', 'Task 보드', 'Task 보드'],
  ['milestones', '/flow/milestones', '마일스톤', '마일스톤'],
  ['task-list', '/flow/task-list', 'Task 목록', null],
  ['integration', '/flow/integration', '연동 대시보드', '연동 대시보드'],
  ['entity-links', '/flow/entity-links', '연결 관계', '연결 관계'],
  ['coverage', '/flow/coverage', '커버리지', '커버리지'],
  ['survey-management', '/flow/survey-management', '설문 관리', '설문 관리'],
  ['survey-builder', '/flow/survey-builder/99999999-9999-4999-8999-999999999999', '설문 빌더', null],
  ['survey-results', '/flow/survey-results/99999999-9999-4999-8999-999999999999', '설문 결과', null],
  ['survey-follow-up', '/flow/survey-follow-up/99999999-9999-4999-8999-999999999999', '설문 후속 조치', null],
  ['managed-systems', '/flow/managed-systems', '시스템', '시스템'],
  ['analytics-areas', '/flow/analytics-areas', '분석 영역', '분석 영역'],
  ['settings', '/flow/settings', '흐름 정책', '흐름 정책'],
  ['rcc', '/mars/rcc?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-13T09:00:00&to=2026-09-23T09:00:00', 'RCC', 'RCC'],
  ['mcc', mars('mcc'), 'MCC', 'MCC'],
  ['wpt', mars('wpt'), 'WPT', 'WPT'],
  ['configuration', mars('configuration'), 'Configuration', 'Configuration'],
  ['permission-request-review', '/operations/permission-request-review', '권한 요청 검토', '권한 요청 검토'],
  ['permission-grants', '/operations/permission-grants', '부여 목록', '부여 목록'],
  ['permission-groups', '/operations/permission-groups', '권한 그룹', '권한 그룹'],
  ['department-rules', '/operations/department-rules', '부서 규칙', '부서 규칙'],
  ['service-tokens', '/operations/service-tokens', '서비스 토큰', '서비스 토큰'],
  ['systems', '/operations/systems', '시스템', '시스템'],
  ['improvement-items', '/improvement-items', '개선 아이템', '개선 아이템'],
  ['improvement-item', '/improvement-items/13280000-0000-4000-8000-000000000003', '개선 아이템', null],
  ['log-explorer', '/log-dev/log-explorer?v=1', '로그 탐색', '로그 탐색'],
  ['log-explorer-view', '/log-dev/log-explorer-view/14730000-0000-4000-8000-000000000001?v=1', '로그 조사', null],
  ['eqv-studio', '/tools/eqv-studio', '초안', '레이아웃'],
  ['eqv-onboarding', '/tools/eqv-onboarding', '설비 온보딩', '설비 온보딩'],
  ['eqv-topview', TOPVIEW, '설비 Top View', '설비 Top View'],
  ['eqv-focus', '/tools/eqv-focus?equipment=eqsynth01', '동기 재생', null],
  ['wafer-run-count', mars('wafer-run-count'), 'Wafer 실행 건수', 'Wafer 실행 건수'],
];

const openInApp = async (page, action) => {
  await paletteInput(page).click();
  await paletteBox(page).fill(action.palette);
  await page.getByRole('option').first().waitFor();
  // Two menus can share a word («카탈로그 관리» and «지표 카탈로그»): move the highlight to the option that is the wanted label.
  const options = await page.getByRole('option').allInnerTexts();
  const index = options.findIndex(text => text.trim().startsWith(action.palette));
  for (let step = 0; step < index; step++) await page.keyboard.press('ArrowDown');
};

const actionList = [];
const add = action => actionList.push({ role: 'admin', ...action });

// 1. Opening: every registered route, three ways.
for (const [id, start, heading, palette] of ROUTES) {
  const first = heading === null ? { role: 'heading', level: 1 } : H(heading);
  add({ id: `open.${id}.first`, area: 'opening', nav: true, fresh: true, start, first, note: 'first visit: empty cache, `--net` line' });
  add({ id: `open.${id}.repeat`, area: 'opening', nav: true, fresh: true, warm: true, start, first, note: 'repeat visit in the same browser: cache kept' });
  if (palette) add({ id: `open.${id}.inapp`, area: 'opening', start: id === 'equipment-master' ? '/home' : EQUIPMENT, palette, setup: openInApp,
    input: async page => page.keyboard.press('Enter'), done: 'settle', first, anywhere: true, note: `command palette → ${palette} → Enter` });
}

// Hidden routes that a screen links to, opened from that screen's own link.
const inAppLink = (from, link, heading) => ({ area: 'opening', start: from, setup: async page => { await link(page).waitFor(); }, input: click(link), done: 'settle', first: H(heading), anywhere: true, note: 'opened from a link on the start screen' });
add({ ...inAppLink(EQUIPMENT, page => page.getByRole('main').getByRole('button', { name: 'PHOTO0103 보기', exact: true }), 'unused'), id: 'open.equipment-detail.inapp', first: { role: 'button', name: '상세 닫기' }, note: 'row button «PHOTO0103 보기» opens the detail drawer; its close button is the first painted answer' });
add({ id: 'open.metric-detail.inapp', ...inAppLink('/bravo/metric-catalog?v=1', page => page.getByRole('main').getByRole('link', { name: /cycle_time|사이클타임/ }).first(), '사이클타임') });
add({ id: 'open.execution-detail.inapp', ...inAppLink(CYCLE, page => page.getByRole('main').locator('a[href*="execution-detail"]').first(), '실행') });

// 2. Shell.
add({ id: 'shell.sidebar.close', area: 'shell', start: EQUIPMENT, input: click(page => page.getByRole('button', { name: '사이드바 접기', exact: true })), done: { css: '[data-sidebar-toggle="true"][aria-expanded="false"]' }, anywhere: true });
// The collapsed sidebar's reopen control is the rail section button (`aria-expanded="false"`, `data-sidebar-toggle`).
add({ id: 'shell.sidebar.open', area: 'shell', start: EQUIPMENT, setup: async page => { await page.getByRole('button', { name: '사이드바 접기', exact: true }).click(); await page.locator('[data-sidebar-toggle="true"][aria-expanded="false"]').first().waitFor(); },
  input: click(page => page.locator('[data-sidebar-toggle="true"][aria-expanded="false"]').first()), done: { role: 'button', name: '사이드바 접기' }, anywhere: true });
const switcher = page => page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: /^시스템 및 플랫폼 메뉴/ });
const switcherOpen = async page => { await switcher(page).click(); await page.getByRole('dialog', { name: '시스템 및 플랫폼 메뉴' }).waitFor(); };
const switcherCard = name => click(page => page.getByRole('dialog', { name: '시스템 및 플랫폼 메뉴' }).getByRole('button', { name }));
add({ id: 'shell.space.toFlow', area: 'shell', start: EQUIPMENT, setup: switcherOpen, input: switcherCard(/^업무 흐름/), done: 'settle', first: { pathStart: '/flow/', role: 'heading', level: 1 }, anywhere: true });
add({ id: 'shell.space.toConsole', area: 'shell', start: EQUIPMENT, setup: switcherOpen, input: switcherCard(/^운영 콘솔/), done: 'settle', first: { pathStart: '/operations/', role: 'heading', level: 1 }, anywhere: true });
add({ id: 'shell.space.toBravo', area: 'shell', start: EQUIPMENT, setup: switcherOpen, input: switcherCard(/^BRAVO/), done: 'settle', first: { pathStart: '/bravo/', role: 'heading', level: 1 }, anywhere: true });
add({ id: 'shell.palette.open', area: 'shell', start: EQUIPMENT, input: click(paletteInput), done: { role: 'dialog' } });
// The palette lists every menu before typing: typing is done when a menu that does not match has left the list.
add({ id: 'shell.palette.type', area: 'shell', start: EQUIPMENT, setup: click(paletteInput), input: async page => page.keyboard.type('서비스 토큰', { delay: 15 }), done: { gone: { role: 'option', name: '지표 카탈로그' } },
  effect: { expected: 'the typed words in the search box', shows: { css: 'input[aria-label="메뉴 검색"][value="서비스 토큰"]' } } });
const settingsOpen = async page => { await userMenu(page); await page.getByRole('menuitem', { name: '개인 설정' }).click(); await page.getByRole('radiogroup', { name: '언어' }).waitFor(); };
const languageChoice = name => page => page.getByRole('radiogroup', { name: /^(언어|Language)$/ }).getByRole('radio', { name });
add({ id: 'shell.settings.toEnglish', area: 'shell', start: EQUIPMENT, setup: settingsOpen, input: click(languageChoice('English')), done: { css: 'html[lang="en"]' }, anywhere: true });
add({ id: 'shell.settings.toKorean', area: 'shell', start: EQUIPMENT, setup: async page => { await settingsOpen(page); await languageChoice('English')(page).click(); await page.locator('html[lang="en"]').waitFor(); }, // the window stays open after the switch
  input: click(languageChoice('한국어')), done: { css: 'html[lang="ko"]' }, anywhere: true });
// The input is the root attribute flip a theme switch makes, not the settings window over the screen: only the repaint of the screen is timed. Density: the assembly has no density control at all (listed in `leftOut`).
// `violet` is the one theme the stylesheets define beside the default.
const accent = page => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-primary-hover'));
add({ id: 'shell.theme.toViolet', area: 'shell', kind: 'window', windowMs: 800, start: CYCLE, note: 'scripted attribute flip (without the settings window); fixed 800 ms window: a theme flip repaints without changing the DOM',
  input: async page => { await page.evaluate(() => { window.__perfProbe.markInput('script'); document.documentElement.dataset.theme = 'violet'; }); },
  effect: { expected: 'another accent colour', changes: accent } });
add({ id: 'shell.theme.toDefault', area: 'shell', kind: 'window', windowMs: 800, start: CYCLE, setup: async page => { await page.evaluate(() => { document.documentElement.dataset.theme = 'violet'; }); }, note: 'see shell.theme.toViolet',
  input: async page => { await page.evaluate(() => { window.__perfProbe.markInput('script'); document.documentElement.removeAttribute('data-theme'); }); },
  effect: { expected: 'another accent colour', changes: accent } });

/** PHOTO0103's own StGroup in the open tab of its detail drawer: the drawer is there at once, its fields only once they are read. */
const drawerRead = { expected: 'the fields of PHOTO0103 in the drawer', shows: { css: '[role="dialog"] [role="tabpanel"][data-state="active"]', text: 'STG-PHOTO-A' } };
/** The 설비 마스터 table with its read answered: a condition is in force on the screen at once, its rows only later. */
const equipmentRead = '[aria-label="설비 마스터 목록"][aria-busy="false"]';

// Context bar on 설비 마스터 (the kernel's global conditions: Scope, period, target, and the page condition of 사이클타임 상세).
const barButton = name => page => page.getByRole('button', { name }).first();
add({ id: 'context.scope.open', area: 'shell', start: EQUIPMENT, input: click(page => page.getByRole('button', { name: /^Scope:/ }).first()), done: { role: 'menuitemradio', min: 2 } });
add({ id: 'context.scope.change', area: 'shell', start: EQUIPMENT, setup: click(page => page.getByRole('button', { name: /^Scope:/ }).first()), input: click(page => page.getByRole('menuitemradio', { name: /^FDRY/ })), done: 'settle', anywhere: true,
  effect: { expected: 'Scope FDRY with its rows read', shows: { css: `body:has(${equipmentRead}) button`, name: 'Scope: FDRY' } } });
// The period and the target are edited in the query editor (spec helper `periodPreset` / `pickTargetRoom`).
const expandEditor = async page => { await page.getByRole('button', { name: '조회 조건 펼치기', exact: true }).click(); await page.getByRole('dialog', { name: '전역 Context', exact: true }).waitFor(); };
add({ id: 'context.period.chip', area: 'shell', start: EQUIPMENT, input: click(barButton(/^기간/)), done: 'settle', anywhere: true,
  effect: { expected: 'the query editor', shows: dialog('전역 Context') } });
add({ id: 'context.period.open', area: 'shell', start: EQUIPMENT, setup: expandEditor, input: click(page => page.getByRole('dialog', { name: '전역 Context', exact: true }).getByRole('button', { name: /^기간/ }).first()), done: dialog('기간') });
add({ id: 'context.period.preset', area: 'shell', start: EQUIPMENT, setup: async page => {
  await expandEditor(page);
  await page.getByRole('dialog', { name: '전역 Context', exact: true }).getByRole('button', { name: /^기간/ }).first().click();
  await page.getByRole('dialog', { name: '기간', exact: true }).getByRole('button', { name: '최근 7일', exact: true }).click();
}, input: click(page => page.getByRole('dialog', { name: '기간', exact: true }).getByRole('button', { name: '적용', exact: true })), done: { gone: dialog('기간') },
  effect: { expected: 'a 7-day period in the Context bar with its rows read', shows: { css: `body:has(${equipmentRead}) [data-context-chip]`, name: '(7일)' } } });
add({ id: 'context.target.open', area: 'shell', start: EQUIPMENT, setup: expandEditor, input: click(page => page.getByRole('dialog', { name: '전역 Context', exact: true }).getByRole('button', { name: /^대상/ }).first()), done: dialog('대상') });
add({ id: 'context.target.change', area: 'shell', start: EQUIPMENT, setup: async page => {
  await expandEditor(page);
  await page.getByRole('dialog', { name: '전역 Context', exact: true }).getByRole('button', { name: /^대상/ }).first().click();
  // «ETCH만 선택» inside the expanded 공정 group, as `pickTargetRoom` in tests/support.ts does it.
  const target = page.getByRole('dialog', { name: '대상', exact: true });
  const process = target.locator('button[aria-expanded]').filter({ hasText: '공정' }).first();
  if ((await process.getAttribute('aria-expanded')) === 'false') await process.click();
  await target.getByRole('button', { name: 'ETCH만 선택', exact: true }).click();
}, input: click(page => page.getByRole('dialog', { name: '대상', exact: true }).getByRole('button', { name: /^조건 적용 ·/ })), done: { gone: dialog('대상') },
  effect: { expected: '공정 ETCH in the Context bar with its rows read', shows: { css: `body:has(${equipmentRead}) [data-context-chip]`, name: '공정 ETCH' } } });
add({ id: 'context.bar.expand', area: 'shell', start: EQUIPMENT, input: click(page => page.getByRole('button', { name: '조회 조건 펼치기', exact: true })), done: { role: 'button', name: '조회 조건 접기' } });
add({ id: 'context.bar.collapse', area: 'shell', start: EQUIPMENT, setup: click(page => page.getByRole('button', { name: '조회 조건 펼치기', exact: true })), input: click(page => page.getByRole('button', { name: '조회 조건 접기', exact: true })), done: { role: 'button', name: '조회 조건 펼치기' } });

// In-app tabs (#4523): coming back to a menu that was just left, by its menu entry and by its tab. Both start from the same place: the
// menu was open, another menu was opened over it, and that one has its data. The menu entry also exists in builds from before the tabs, so
// `tabs.menu.*` compares the two builds and `tabs.strip.*` the two gestures of one build. Read `seen`, when the menu's
// data is drawn: `done` also waits for the arrival tab to lose its mark (`FLASH_MS` in the strip) when that falls within the quiet time.
const railEntry = name => page => page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name, exact: true });
const sidebarEntry = name => page => page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name, exact: true });
const stripTab = name => page => page.getByRole('tablist', { name: '열린 탭', exact: true }).getByRole('tab', { name: new RegExp(`^${name}`) });
const drawn = (menu, css) => ({ pathStart: `/mars/${menu}`, css });
const HW_FIRST = mars('hw-time', '&roomNames=PHOTO');
const TAB_MENUS = {
  'equipment-master': { heading: '설비 마스터', start: EQUIPMENT, entry: railEntry('설비관리'), over: 'hw-time', shows: drawn('equipment-master', equipmentRead) },
  'cycle-time': { heading: '사이클타임 상세', start: CYCLE, entry: sidebarEntry('사이클타임 상세'), over: 'productivity-overview',
    shows: drawn('cycle-time', `main${['trend', 'summary', 'distribution'].map(id => `:has([data-dock-panel="${id}"] [aria-busy="false"])`).join('')} [aria-label="느린 실행 목록"][aria-busy="false"]`) },
  'productivity-overview': { heading: '생산성 개요', start: OVERVIEW, entry: sidebarEntry('생산성 개요'), over: 'cycle-time',
    shows: { ...drawn('productivity-overview', 'main:not(:has([aria-busy="true"])) canvas'), min: 2 } },
  'hw-time': { heading: 'HW Time', start: HW_FIRST, entry: railEntry('동작시간분석'), over: 'equipment-master', shows: drawn('hw-time', '[data-dock-panel="current"] [aria-busy="false"] canvas') },
};
const openOver = over => async page => {
  const { entry, shows } = TAB_MENUS[over];
  await entry(page).click();
  await page.waitForURL(url => url.pathname.startsWith(shows.pathStart));
  await page.locator(shows.css).nth((shows.min ?? 1) - 1).waitFor();
};
for (const [id, { heading, start, entry, over, shows }] of Object.entries(TAB_MENUS)) {
  const back = { area: 'tabs', start, setup: openOver(over), first: H(heading), done: shows, anywhere: true };
  add({ ...back, id: `tabs.menu.${id}`, input: click(entry), note: `menu entry, coming back from ${over}` });
  add({ ...back, id: `tabs.strip.${id}`, input: click(stripTab(heading)), note: `its tab, coming back from ${over}; needs a build with the tab strip` });
}
// The tab brings the drill step back too; a menu entry of a build without tabs opens the first step, so this one has no counterpart there.
add({ id: 'tabs.strip.hw-time-drilled', area: 'tabs', start: HW, setup: openOver('equipment-master'), input: click(stripTab('HW Time')), first: H('HW Time'), anywhere: true,
  done: drawn('hw-time', 'main:not(:has([aria-busy="true"])) [data-dock-panel="default-trend"] canvas'), note: 'its tab at the Module step; needs a build with the tab strip' });

// 3. Analysis screens.
const panel = (page, id) => page.locator(`[data-dock-panel="${id}"]`);
const trendCanvas = page => panel(page, 'default-trend').locator('canvas').first();
const pageCondition = async page => { await page.getByRole('button', { name: '집계 시간', exact: true }).click(); await page.getByRole('dialog', { name: '페이지 조건', exact: true }).waitFor(); };
add({ id: 'analysis.condition.granularity', area: 'analysis', start: CYCLE, setup: pageCondition, input: click(page => page.getByRole('dialog', { name: '페이지 조건', exact: true }).getByRole('button', { name: '주', exact: true })), done: 'settle',
  effect: { expected: '«주» pressed', shows: { css: '[role="dialog"] button[aria-pressed="true"]', text: '주' } } });
add({ id: 'analysis.condition.percentile.open', area: 'analysis', start: CYCLE, setup: pageCondition, input: click(page => page.getByRole('dialog', { name: '페이지 조건', exact: true }).getByRole('combobox').first()), done: { role: 'option', min: 2 } });
add({ id: 'analysis.condition.percentile', area: 'analysis', start: CYCLE, setup: async page => { await pageCondition(page); await page.getByRole('dialog', { name: '페이지 조건', exact: true }).getByRole('combobox').first().click(); await page.getByRole('option').first().waitFor(); },
  input: click(page => page.getByRole('option').nth(1)), done: { gone: { role: 'option' } },
  effect: { expected: 'an unapplied change', shows: { role: 'button', name: '미적용 변경 있음' } } });
add({ id: 'analysis.condition.openPageCondition', area: 'analysis', start: CYCLE, input: click(page => page.getByRole('button', { name: '집계 시간', exact: true })), done: dialog('페이지 조건') });
add({ id: 'analysis.condition.basis', area: 'analysis', start: CYCLE, setup: async page => { await page.getByRole('button', { name: '조건 묶음 설비 기준', exact: true }).click(); await page.getByRole('dialog', { name: '조회 조건', exact: true }).waitFor(); },
  input: click(page => page.getByRole('dialog', { name: '조회 조건', exact: true }).getByRole('radio', { name: '조직 기준', exact: true })), done: 'settle',
  effect: { expected: '조직 기준 checked', shows: { css: '[role="radio"][value="organization"][aria-checked="true"]' } } });
const cycleCanvas = page => page.locator('[data-dock-panel="trend"] canvas').first();
// A P50 point of the trend. The chart draws a point only under the pointer, so the setup hovers it first.
const cyclePoint = async page => { const box = await cycleCanvas(page).boundingBox(); return [box.x + box.width * .2905, box.y + box.height * .521]; };
add({ id: 'analysis.mark.pick', area: 'analysis', start: CYCLE, setup: async page => { await page.mouse.move(...await cyclePoint(page)); },
  input: async page => { await page.mouse.click(...await cyclePoint(page)); }, done: 'settle',
  effect: { expected: 'the picked P50 point announced', shows: { css: '[aria-live="polite"]', text: '· P50 ·' } } });
add({ id: 'analysis.nextAfterChoice', area: 'analysis', start: OVERVIEW, input: click(page => page.getByRole('button', { name: 'PHOTO 들어가기', exact: true }).first()), done: { role: 'button', name: 'STG-PHOTO-A 들어가기' } });
add({ id: 'analysis.drill.down', area: 'analysis', start: OVERVIEW, setup: async page => { await page.getByRole('button', { name: 'PHOTO 들어가기', exact: true }).first().click(); await page.getByRole('button', { name: 'STG-PHOTO-A 들어가기', exact: true }).waitFor(); },
  input: click(page => page.getByRole('button', { name: 'STG-PHOTO-A 들어가기', exact: true })), done: 'settle', anywhere: true,
  effect: { expected: 'STG-PHOTO-A as the current step with its equipment listed', shows: { css: 'main:has(button[aria-label^="PHOTO0"]) button[aria-current="step"]', text: 'STG-PHOTO-A' } } });
add({ id: 'analysis.drill.down2', area: 'analysis', start: OVERVIEW, setup: async page => { await page.getByRole('button', { name: 'PHOTO 들어가기', exact: true }).first().click(); await page.getByRole('button', { name: 'STG-PHOTO-A 들어가기', exact: true }).click(); await page.getByRole('button', { name: /PHOTO01\d\d 들어가기/ }).first().waitFor(); },
  input: click(page => page.getByRole('button', { name: /PHOTO01\d\d 들어가기/ }).first()), done: 'settle', anywhere: true,
  effect: { expected: 'an equipment as the current step', shows: { css: 'button[aria-current="step"]', text: '설비: PHOTO01' } } });
add({ id: 'analysis.drill.back', area: 'analysis', start: `${OVERVIEW}&drillRoom=PHOTO&drillStgroup=STG-PHOTO-A&drillEquipment=PHOTO0103`,
  input: async page => { await page.keyboard.press('Escape'); }, done: { gone: { css: '[data-detail-region], [data-detail-panel-close]' } } });
const rangeBox = async page => { await panel(page, 'default-trend').locator('[data-chart-direct-range]').waitFor(); return panel(page, 'default-trend').locator('[data-chart-direct-range]').boundingBox(); };
add({ id: 'analysis.range.drag', area: 'analysis', kind: 'continuous', start: HW, input: async page => drag(page, await rangeBox(page), [.19, .29, .40, .66, .81, .55]),
  effect: { expected: 'a range that can be cleared', shows: { css: '[data-dock-panel="default-trend"] button[aria-label="구간 지우기"]:not(:disabled)' } } });
// A chart zooms on Shift + wheel; a plain wheel belongs to the page. The modifier goes with each event, so no key stays held on a warm page.
add({ id: 'analysis.chart.zoomShiftWheel', area: 'analysis', kind: 'continuous', start: HW, input: async page => {
  const box = await trendCanvas(page).boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await page.mouse.move(at.x, at.y);
  for (let turn = 0; turn < 3; turn++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: -240, modifiers: 8 });
  await page.evaluate(() => window.__perfProbe.endContinuous());
  await cdp.detach();
},
  effect: { expected: 'a zoomed chart that can be zoomed out', shows: { scope: '[data-dock-panel="default-trend"]', role: 'button', name: '축소', exact: true } } });
const chartTooltip = chart => ({ css: `${chart} div[style*="z-index: 9999999"]` });
add({ id: 'analysis.chart.hover', area: 'analysis', kind: 'continuous', start: HW, input: page => hoverSweep(page, trendCanvas, 14),
  effect: { expected: 'the tooltip of the hovered chart', shows: chartTooltip('[data-dock-panel="default-trend"]') } });
add({ id: 'analysis.chart.hoverOverview', area: 'analysis', kind: 'continuous', start: OVERVIEW, setup: async page => { await page.getByRole('button', { name: 'Job 처리량 추세 더보기' }).first().waitFor(); },
  input: page => hoverSweep(page, p => p.locator('main canvas').first(), 14),
  effect: { expected: 'the tooltip of the hovered chart', shows: chartTooltip('section[aria-label="Job 처리량 추세"]') } });
const trendButton = (name, nth = 0) => page => panel(page, 'default-trend').getByRole('button', { name, exact: true }).nth(nth);
add({ id: 'analysis.chart.zoomButton', area: 'analysis', start: HW, input: click(trendButton('확대')), done: { scope: '[data-dock-panel="default-trend"]', role: 'button', name: '축소', exact: true } });
add({ id: 'analysis.chart.zoomOut', area: 'analysis', start: HW, setup: click(trendButton('확대')), input: click(trendButton('축소')), done: { gone: { scope: '[data-dock-panel="default-trend"]', role: 'button', name: '축소', exact: true } } });
add({ id: 'analysis.chart.panLeft', area: 'analysis', start: HW, setup: click(trendButton('확대')), input: click(trendButton('왼쪽으로 이동')), done: 'settle',
  // A locked range disables both directions, the left end only one.
  effect: { expected: 'the zoomed chart at its left end', shows: { css: '[data-dock-panel="default-trend"]:has(button[aria-label="오른쪽으로 이동"]:enabled) button[aria-label="왼쪽으로 이동"]:disabled' } } });
// Nothing in the page's elements says that the CLAS flow chart is zoomed, only its drawing: read the small time-axis canvas in the
// page, because a screenshot would scroll to it. The first read of a document keeps the drawing of the whole range. Reads only.
const clasAxis = page => page.evaluate(() => {
  const canvas = document.querySelector('[data-analysis-section="flow"] canvas');
  const now = { size: `${canvas.width}x${canvas.height}`, drawing: canvas.toDataURL() };
  const start = (window.__perfClasStart ??= now);
  return { whole: now.drawing === start.drawing, zoomed: now.size === start.size && now.drawing !== start.drawing };
});
const clasWhole = async page => (await clasAxis(page)).whole;
const clasZoomed = async page => (await clasAxis(page)).zoomed;
const clasZoom = click(page => page.getByRole('button', { name: '확대', exact: true }).first());
add({ id: 'analysis.clas.zoomIn', area: 'analysis', start: CLAS, input: clasZoom, done: 'settle',
  effect: { expected: 'another drawing of the flow chart at the same size', changes: clasZoomed } });
add({ id: 'analysis.clas.zoomReset.drawn', area: 'analysis', start: CLAS, setup: async page => {
  await clasAxis(page);
  await clasZoom(page);
  for (let read = 0; !await clasZoomed(page); read++) {
    if (read === 50) throw new Error('analysis.clas.zoomReset.drawn: the zoom of the setup was never drawn');
    await page.waitForTimeout(100);
  }
}, input: click(page => page.getByRole('button', { name: '확대 초기화', exact: true })), done: 'settle',
  effect: { expected: 'the flow chart drawn as before the zoom', changes: clasWhole } });
add({ id: 'panel.add.open', area: 'analysis', start: HW, input: click(page => page.getByRole('button', { name: '패널 추가', exact: true })), done: dialog('패널 추가') });
add({ id: 'panel.add', area: 'analysis', start: HW, setup: async page => { await page.getByRole('button', { name: '패널 추가', exact: true }).click(); await page.getByRole('dialog', { name: '패널 추가', exact: true }).waitFor(); },
  input: click(page => page.getByRole('dialog', { name: '패널 추가', exact: true }).getByRole('option', { name: /설비 × Module 히트맵/ })), done: { gone: dialog('패널 추가') }, anywhere: true,
  effect: { expected: 'the heatmap panel', shows: { css: '[data-tab-panel-id="heatmap"]' } } });
// «앞 단계» is the hidden tab beside «계층».
add({ id: 'panel.tab.show', area: 'analysis', start: HW, setup: async page => { await page.locator('[data-tab-panel-id="previous"]').waitFor(); }, input: click(page => page.locator('[data-tab-panel-id="previous"]')), done: 'settle',
  effect: { expected: '«앞 단계» selected', shows: { css: '[data-tab-panel-id="previous"][aria-selected="true"]' } } });
const panelMenu = async page => { await page.getByRole('button', { name: '원본 표 동작', exact: true }).click(); await page.getByRole('menuitem', { name: '숨기기', exact: true }).waitFor(); };
add({ id: 'panel.hide', area: 'analysis', start: HW, setup: panelMenu, input: click(page => page.getByRole('menuitem', { name: '숨기기', exact: true })), done: { gone: { role: 'menuitem', name: '숨기기', exact: true } }, anywhere: true,
  effect: { expected: 'one hidden panel', shows: { role: 'button', name: '숨긴 패널 1' } } });
add({ id: 'panel.move', area: 'analysis', start: HW, setup: panelMenu, input: click(page => page.getByRole('menuitem', { name: '계층 묶음으로 옮기기', exact: true })), done: { gone: { role: 'menu' } }, anywhere: true,
  effect: { expected: 'the table tab beside «계층»', shows: { css: '[role="tablist"]:has([data-tab-panel-id="tree"]) [data-tab-panel-id="table"]' } } });
add({ id: 'panel.maximize', area: 'analysis', start: HW, input: click(page => page.getByRole('button', { name: '원본 표 최대화', exact: true })), done: 'settle', anywhere: true,
  effect: { expected: 'a maximized panel', shows: { css: '[data-workspace-maximize][aria-label="원래 크기로"]' } } });
// The first separator is horizontal, so the drag goes down: the row above it ends 60 px taller.
add({ id: 'panel.resize.release', area: 'analysis', kind: 'continuous', start: HW, input: async page => { const box = await page.locator('[data-dock-separator]').first().boundingBox(); await drag(page, { ...box, height: Math.max(box.height, 30), y: box.y - 8 }, [.5, .4, .3, .45, .5], { down: 60 }); },
  effect: { expected: 'another height of the row above the separator', changes: page => page.evaluate(() => document.querySelector('[data-dock-separator]').getAttribute('aria-valuenow')) } });
const viewStore = async page => {
  // The query editor of 사이클타임 상세: its «저장» opens the save dialog, its «저장된 뷰» button the list.
  await page.getByRole('button', { name: '조건 묶음 설비 기준', exact: true }).click();
  await page.getByRole('dialog', { name: '조회 조건', exact: true }).waitFor();
};
add({ id: 'view.save.open', area: 'analysis', start: CYCLE, setup: async page => {
  // «저장» in the query editor opens a menu whose «새 뷰로 저장» opens the save dialog (contract-saved-view.spec.ts).
  await viewStore(page);
  await page.getByRole('dialog', { name: '조회 조건', exact: true }).getByRole('button', { name: '최근 7일', exact: true }).click();
}, input: click(page => page.getByRole('dialog', { name: '조회 조건', exact: true }).getByRole('button', { name: '저장', exact: true })), done: { role: 'menuitem', name: '새 뷰로 저장', exact: true } });
const viewSaveOpen = async page => {
  await viewStore(page);
  const editor = page.getByRole('dialog', { name: '조회 조건', exact: true });
  await editor.getByRole('button', { name: '최근 7일', exact: true }).click();
  await editor.getByRole('button', { name: '저장', exact: true }).click();
  await page.getByRole('menuitem', { name: '새 뷰로 저장', exact: true }).click();
  await page.getByRole('dialog', { name: '뷰 저장' }).getByRole('textbox').first().waitFor();
};
add({ id: 'view.save', area: 'analysis', start: CYCLE, setup: async page => {
  await viewSaveOpen(page);
  await page.getByRole('dialog', { name: '뷰 저장' }).getByRole('textbox').first().fill(`perf-view-${Date.now()}`);
}, input: click(page => page.getByRole('dialog', { name: '뷰 저장' }).getByRole('button', { name: '저장', exact: true })), done: { gone: dialog('뷰 저장') },
  effect: { expected: 'the saved view in the query editor', shows: { role: 'button', name: '저장된 뷰: perf-view-' } } });
const saveView = async page => {
  await viewSaveOpen(page);
  const save = page.getByRole('dialog', { name: '뷰 저장' });
  await save.getByRole('textbox').first().fill('perf-timing-view');
  await save.getByRole('button', { name: '저장', exact: true }).click();
  await page.getByRole('button', { name: /^저장된 뷰:/ }).first().waitFor();
};
add({ id: 'view.list', area: 'analysis', start: CYCLE, setup: saveView, input: click(page => page.getByRole('button', { name: /^저장된 뷰:/ }).first()), done: 'settle', anywhere: true,
  effect: { expected: 'the list of views', shows: { css: 'ul[aria-label="뷰 목록"]' } } });
// Another view is applied first: choosing the view already in force only closes the list.
add({ id: 'view.restore', area: 'analysis', start: CYCLE, setup: async page => {
  await saveView(page);
  await page.getByRole('button', { name: /^저장된 뷰:/ }).first().click();
  await page.getByText('공식 생산성 일일 점검', { exact: true }).last().click();
  await page.getByRole('button', { name: '버리고 이동', exact: true }).click();
  await page.getByRole('button', { name: '저장된 뷰: 공식 생산성 일일 점검' }).first().click();
  await page.getByText('perf-timing-view', { exact: true }).last().waitFor();
},
  input: click(page => page.getByText('perf-timing-view', { exact: true }).last()), done: 'settle', anywhere: true,
  effect: { expected: 'the saved view in force with its rows read', shows: { css: 'body:has([aria-label="느린 실행 목록"][aria-busy="false"]) button', name: '저장된 뷰: perf-timing-view' } } });
add({ id: 'view.share', area: 'analysis', start: CYCLE, setup: async page => { await page.getByRole('button', { name: '조회 조건 동작', exact: true }).click(); await page.getByRole('menuitem', { name: '현재 조건 공유', exact: true }).waitFor(); },
  input: click(page => page.getByRole('menuitem', { name: '현재 조건 공유', exact: true })), done: dialog(/현재 조건 링크/) });
add({ id: 'view.share.close', area: 'analysis', start: CYCLE, setup: async page => { await page.getByRole('button', { name: '조회 조건 동작', exact: true }).click(); await page.getByRole('menuitem', { name: '현재 조건 공유', exact: true }).click(); await page.getByRole('dialog', { name: /현재 조건 링크/ }).waitFor(); },
  input: click(page => page.getByRole('dialog', { name: /현재 조건 링크/ }).getByRole('button', { name: '닫기', exact: true })), done: { gone: dialog(/현재 조건 링크/) } });

// 4. Tables. Largest synthetic data the fixtures offer: 변경 감사 (426 rows, 18 pages); 설비 마스터 is the widest table.
const main = page => page.getByRole('main');
add({ id: 'table.sort', area: 'tables', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: '설비 ID', exact: true }).first()), done: 'settle',
  effect: { expected: 'rows sorted upwards by 설비 ID', shows: { css: `${equipmentRead} [role="columnheader"][data-column="equipmentId"][aria-sort="ascending"]` } } });
const statusFilter = async page => { await main(page).getByRole('button', { name: '상태 필터', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: '적용', exact: true }).waitFor(); };
add({ id: 'table.filter.open', area: 'tables', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: '상태 필터', exact: true })), done: { role: 'dialog' } });
add({ id: 'table.filter', area: 'tables', start: EQUIPMENT, setup: async page => { await statusFilter(page); await page.getByRole('dialog').getByRole('checkbox').first().click(); }, input: click(page => page.getByRole('dialog').getByRole('button', { name: '적용', exact: true })), done: { gone: { role: 'dialog' } },
  effect: { expected: 'rows of a status filter in force', shows: { css: `main:has(${equipmentRead}) button`, name: '상태 필터 지우기' } } });
add({ id: 'table.filterClear', area: 'tables', start: `${EQUIPMENT}&filter=status:in:active`, input: click(page => main(page).getByRole('button', { name: '필터 초기화', exact: true }).or(main(page).getByRole('button', { name: '상태 필터 지우기', exact: true })).first()), done: 'settle',
  effect: { expected: 'rows without a status filter', shows: { css: `main:not(:has(button[aria-label="상태 필터 지우기"])) ${equipmentRead}` } } });
add({ id: 'table.search', area: 'tables', start: EQUIPMENT, input: async page => { const box = main(page).getByRole('searchbox', { name: '설비 ID 검색' }); await box.fill('PHOTO0103'); await box.press('Enter'); }, done: { gone: { css: 'main [role="row"]', text: 'PHOTO0105' } },
  effect: { expected: 'one row under the header', shows: { css: '[role="table"][aria-rowcount="2"]' } } });
add({ id: 'table.page.next', area: 'tables', start: AUDIT, input: click(page => main(page).getByRole('button', { name: '다음', exact: true })), done: { text: '2/18 페이지' } });
add({ id: 'table.page.previous', area: 'tables', start: `${AUDIT}&page=3`, input: click(page => main(page).getByRole('button', { name: '이전', exact: true })), done: { text: '2/18 페이지' } });
// 변경 감사 holds 25 rows a page; the 10 rows of 설비 마스터 fit on the screen and never scroll.
add({ id: 'table.scroll.rows', area: 'tables', kind: 'continuous', start: AUDIT, input: async page => { const box = await main(page).locator('[role="row"]').nth(3).boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 500); await page.mouse.wheel(0, 500); await page.mouse.wheel(0, 500); await page.waitForTimeout(400); await page.evaluate(() => window.__perfProbe.endContinuous()); },
  effect: { expected: 'rows scrolled away', changes: page => page.evaluate(() => document.querySelector('[aria-label="스크롤 가능한 행 영역"]').scrollTop) } });
add({ id: 'table.column.pin', area: 'tables', start: EQUIPMENT, setup: click(page => main(page).getByRole('button', { name: '컬럼', exact: true })), input: click(page => page.getByRole('dialog').getByRole('button', { name: '설비 ID 왼쪽 고정', exact: true })), done: 'settle',
  effect: { expected: '설비 ID no longer pinned', shows: { css: 'button[aria-pressed="false"]', name: '설비 ID 왼쪽 고정' } } });
add({ id: 'table.column.menu', area: 'tables', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: '컬럼', exact: true })), done: { role: 'dialog' } });
add({ id: 'table.row.select', area: 'tables', start: EQUIPMENT, input: click(page => page.locator('[aria-label="현재 페이지 전체 선택"]')), done: 'settle',
  effect: { expected: 'every row of the page selected', shows: { css: '[aria-label="현재 페이지 전체 선택"][aria-checked="true"]' } } });
add({ id: 'table.row.deselect', area: 'tables', start: EQUIPMENT, setup: click(page => page.locator('[aria-label="선택 PHOTO0103"]')), input: click(page => page.locator('[aria-label="선택 PHOTO0103"]')), done: 'settle',
  effect: { expected: 'PHOTO0103 not selected', shows: { css: '[aria-label="선택 PHOTO0103"][aria-checked="false"]' } } });
add({ id: 'table.row.open', area: 'tables', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: 'PHOTO0103 보기', exact: true })), done: { css: '[role="dialog"] [data-detail-panel-close], [role="dialog"]' }, effect: drawerRead });
add({ id: 'table.export.menu', area: 'tables', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: '내보내기', exact: true })), done: { role: 'menuitem', min: 2 } });
// The file leaving the page is the observable of an export (nothing in the page names it): the harness ends the window on the download event.
add({ id: 'table.export.csv', area: 'tables', start: EQUIPMENT, download: true, setup: click(page => main(page).getByRole('button', { name: '내보내기', exact: true })), input: click(page => page.getByRole('menuitem', { name: /CSV/ })), done: null });
add({ id: 'table.export.xlsx', area: 'tables', start: EQUIPMENT, download: true, setup: click(page => main(page).getByRole('button', { name: '내보내기', exact: true })), input: click(page => page.getByRole('menuitem', { name: /xlsx/ })), done: null });

// 5. Management screens: a detail drawer, its tabs, and a form (카탈로그 관리 › 모델 등록).

add({ id: 'manage.drawer.open', area: 'management', start: EQUIPMENT, input: click(page => main(page).getByRole('button', { name: 'PHOTO0103 보기', exact: true })), done: { role: 'button', name: '상세 닫기' }, effect: drawerRead });
add({ id: 'manage.drawer.tab', area: 'management', start: EQUIPMENT, setup: async page => { await main(page).getByRole('button', { name: 'PHOTO0103 보기', exact: true }).click(); await page.getByRole('button', { name: '상세 닫기' }).waitFor(); },
  input: click(page => page.getByRole('dialog').getByRole('tab', { name: /유효구간 이력/ })), done: 'settle', anywhere: true,
  effect: { expected: 'an attribute version in the selected «유효구간 이력»', shows: { css: '[role="dialog"] [role="tabpanel"][data-state="active"] h3', text: '속성 버전' } } });
add({ id: 'manage.drawer.close', area: 'management', start: `${EQUIPMENT}&focus=PHOTO0103`, setup: async page => { await page.getByRole('button', { name: '상세 닫기' }).waitFor(); }, input: click(page => page.getByRole('button', { name: '상세 닫기', exact: true })), done: { gone: { role: 'button', name: '상세 닫기' } } });
const form = page => page.getByRole('dialog', { name: '모델 등록', exact: true });
const formOpen = async page => { await main(page).getByRole('button', { name: '모델 등록', exact: true }).click(); await form(page).waitFor(); };
add({ id: 'manage.form.open', area: 'management', start: CATALOG, input: click(page => main(page).getByRole('button', { name: '모델 등록', exact: true })), done: dialog('모델 등록') });
add({ id: 'manage.form.type', area: 'management', start: CATALOG, setup: formOpen, input: async page => form(page).getByRole('textbox').first().type('SYNTH-MODEL-01', { delay: 15 }), done: { css: 'input[value="SYNTH-MODEL-01"]' } });
add({ id: 'manage.form.validate', area: 'management', start: CATALOG, setup: formOpen, input: click(page => form(page).getByRole('button', { name: '저장', exact: true })), done: { any: [{ css: '[aria-invalid="true"]' }, { css: '[role="dialog"] [id*="error"], [role="dialog"] [id*="help"], [role="dialog"] [role="alert"]' }] } });
add({ id: 'manage.form.save', area: 'management', start: CATALOG, setup: async page => {
  await formOpen(page);
  // The vendor picker is a listbox whose options sit in a portal; code and name are both filled.
  await form(page).getByRole('combobox').first().click({ force: true });
  await page.getByRole('option').first().click();
  const inputs = form(page).locator('input');
  for (const index of [0, 1]) await inputs.nth(index).fill('SYNTH-MODEL-01');
},
  input: click(page => form(page).getByRole('button', { name: '저장', exact: true })), done: { gone: dialog('모델 등록') },
  effect: { expected: 'the new model in the list', shows: { css: 'main [role="row"]', text: 'SYNTH-MODEL-01' } } });
add({ id: 'manage.form.close', area: 'management', start: CATALOG, setup: formOpen, input: click(page => form(page).getByRole('button', { name: '취소', exact: true })), done: { gone: dialog('모델 등록') } });

// 6. Heavy tools: Top View (shapes carry `data-component-id`), the Layout studio, the log explorer.
const shape = (page, nth = 0) => page.locator('[data-component-id]').nth(nth);
add({ id: 'topview.select', area: 'heavy', start: TOPVIEW, input: click(page => shape(page, 2)), done: { css: '[data-component-id][aria-pressed="true"]' } });
add({ id: 'topview.selectOther', area: 'heavy', start: TOPVIEW, setup: click(page => shape(page, 2)), input: click(page => shape(page, 5)), done: 'settle',
  effect: { expected: 'the other shape selected', shows: { css: '[data-component-id="tm-robot"][aria-pressed="true"]' } } });
add({ id: 'topview.pan', area: 'heavy', kind: 'continuous', start: TOPVIEW, setup: async page => { await shape(page, 2).waitFor(); }, input: async page => drag(page, await shape(page, 2).boundingBox(), [.5, .55, .6, .65, .7]),
  effect: { expected: 'a view that can be fitted again', shows: { css: 'main button:enabled', text: '맞춤' } } });
add({ id: 'topview.zoom', area: 'heavy', kind: 'continuous', start: TOPVIEW, input: async page => drag(page, await shape(page, 2).boundingBox(), [.5], { wheel: -300 }),
  effect: { expected: 'a view that can be zoomed out', shows: { css: 'main button:enabled', text: '축소' } } });
add({ id: 'topview.zoomIn', area: 'heavy', start: TOPVIEW, input: click(page => main(page).getByRole('button', { name: '확대', exact: true })), done: 'settle',
  effect: { expected: 'a view that can be zoomed out', shows: { css: 'main button:enabled', text: '축소' } } });
add({ id: 'topview.fit', area: 'heavy', start: TOPVIEW, setup: click(page => main(page).getByRole('button', { name: '확대', exact: true })), input: click(page => main(page).getByRole('button', { name: '맞춤', exact: true })), done: 'settle',
  effect: { expected: 'a fitted view', shows: { css: 'main button:disabled', text: '맞춤' } } });
add({ id: 'studio.select', area: 'heavy', start: STUDIO, input: click(page => shape(page, 1)), done: { css: '[data-component-id][aria-pressed="true"], [data-component-id][aria-selected="true"]' } });
add({ id: 'studio.rotate', area: 'heavy', start: STUDIO, setup: click(page => shape(page, 1)), input: click(page => main(page).getByRole('button', { name: /회전 · \[/ })), done: 'settle',
  effect: { expected: 'the part turned by 15°', shows: { css: '[data-component-id][transform*="rotate(-15"]' } } });
add({ id: 'studio.move', area: 'heavy', kind: 'continuous', start: STUDIO, setup: click(page => shape(page, 1)), input: async page => drag(page, await shape(page, 1).boundingBox(), [.5, .55, .6, .65, .7]),
  effect: { expected: 'the part away from its place', shows: { css: '[data-component-id][aria-pressed="true"]:not([transform^="translate(0 0)"])' } } });
const studioRotate = async page => { await shape(page, 1).click(); await main(page).getByRole('button', { name: /회전 · \[/ }).click(); };
add({ id: 'studio.undo', area: 'heavy', start: STUDIO, setup: studioRotate, input: click(page => main(page).getByRole('button', { name: /^실행 취소/ })), done: 'settle',
  effect: { expected: 'the part turned back', shows: { css: 'main:not(:has([data-component-id][transform*="rotate(-15"])) [data-component-id]' } } });
add({ id: 'studio.tab', area: 'heavy', start: STUDIO, input: click(page => main(page).getByRole('tab', { name: /연결/ })), done: 'settle',
  effect: { expected: '«연결» selected', shows: { css: 'main [role="tab"][aria-selected="true"]', text: '연결' } } });
add({ id: 'studio.zoom', area: 'heavy', kind: 'continuous', start: STUDIO, input: async page => drag(page, await shape(page, 1).boundingBox(), [.5], { wheel: -300 }),
  effect: { expected: 'a view that can be zoomed out', shows: { css: 'main button:enabled', text: '축소' } } });
add({ id: 'studio.save', area: 'heavy', start: STUDIO, setup: studioRotate, input: click(page => main(page).getByRole('button', { name: '초안 저장', exact: true })), done: 'settle', anywhere: true,
  // The button is disabled while the write is pending too; only a taken save leaves the draft without a change.
  effect: { expected: 'a saved draft with no change left', shows: { css: '#save-reason', text: '저장할 변경이 없습니다.' } } });
const explorerRows = page => main(page).getByRole('row');
const investigation = '/log-dev/log-explorer-view/14730000-0000-4000-8000-000000000001?v=1';
const explorerOpen = async page => { await main(page).getByRole('button', { name: 'source-b:1 상세', exact: true }).waitFor(); };
const explorer = { area: 'heavy', role: 'engineer', start: investigation, setup: explorerOpen };
add({ ...explorer, id: 'explorer.open', input: click(page => main(page).getByRole('button', { name: 'source-b:1 상세', exact: true })), done: { role: 'heading', name: '원문 줄' } });
// Typing only edits the draft (Enter applies it). `explorer.query.module` times applying a condition up to the closed dialog and a quiet page;
// its rows are checked after the recording.
add({ ...explorer, id: 'explorer.search.draft', input: async page => main(page).getByRole('searchbox').first().type('Pump', { delay: 15 }), done: 'settle',
  effect: { expected: 'the typed draft in the search box, not applied', shows: { css: 'main input[value="Pump"]' } } });
add({ ...explorer, id: 'explorer.query.module', setup: async page => { await explorerOpen(page); await main(page).getByRole('button', { name: /^조회 조건/ }).click(); await page.getByRole('dialog', { name: '조회 조건', exact: true }).getByLabel('Module', { exact: true }).fill('Module 1'); },
  input: click(page => page.getByRole('dialog', { name: '조회 조건', exact: true }).getByRole('button', { name: '적용', exact: true })), done: { gone: dialog('조회 조건') },
  // Lines alternate between two Modules, so line 2 comes first only when the condition is applied.
  effect: { expected: 'line 2, of Module 1, as the first row', shows: { css: '[aria-label="원본 이벤트 목록"][aria-busy="false"] [data-index="0"][data-row-id="1:2"]', text: 'Module 1' } } });
add({ ...explorer, id: 'explorer.scroll', kind: 'continuous',   input: async page => { const box = await main(page).boundingBox(); await page.mouse.move(box.x + box.width / 2, Math.min(box.y + box.height / 2, 500)); await page.mouse.wheel(0, 800); await page.mouse.wheel(0, 800); await page.mouse.wheel(0, 800); await page.waitForTimeout(500); await page.evaluate(() => window.__perfProbe.endContinuous()); },
  effect: { expected: 'later rows on screen without the first', shows: { css: 'main:not(:has([data-index="0"])) [data-index]' } } });
add({ ...explorer, id: 'explorer.nextRange', input: click(page => main(page).getByRole('button', { name: '다음 범위', exact: true })), done: 'settle',
  effect: { expected: 'the first row of the next range', shows: { css: '[data-row-id="1:201"]' } } });

// 7. Browser history between two screens already visited (사이클타임 상세 ← 설비 마스터, opened through the palette).
const visitTwo = async page => { await paletteInput(page).click(); await paletteBox(page).fill('사이클타임 상세'); await page.getByRole('option').first().waitFor(); await page.keyboard.press('Enter'); await main(page).getByRole('heading', { level: 1, name: '사이클타임 상세' }).waitFor(); };
add({ id: 'history.back', area: 'history', start: EQUIPMENT, setup: visitTwo, input: async page => page.goBack(), done: 'settle', first: H('설비 마스터'), anywhere: true });
add({ id: 'history.forward', area: 'history', start: EQUIPMENT, setup: async page => { await visitTwo(page); await page.goBack(); await main(page).getByRole('heading', { level: 1, name: '설비 마스터' }).waitFor(); }, input: async page => page.goForward(), done: 'settle', first: H('사이클타임 상세'), anywhere: true });

export const actions = actionList;

/** Requested actions that are not in the list, with the reason. */
export const leftOut = [
  ['shell.density', 'the mock assembly has no density control (no density attribute, no menu item): nothing to time'],
  ['shell.theme (as a control)', 'the theme cards are in the settings window, which covers the screen; the theme flip is timed as the scripted root-attribute change a switch would make (shell.theme.toViolet/toDefault, fixed window)'],
  ['palette open, typing, choosing (as separate generic actions)', 'opening and typing are shell.palette.open/type; choosing is the input of every open.<route>.inapp action'],
  ['in-app opening of 20 hidden routes: voc-detail, survey-respond, survey-builder, survey-results, survey-follow-up, task-list, log-model-project, log-model-round, log-my-queue, log-recent-models, log-partner-reviews, log-rule, log-dataset, log-dataset-run, log-knowledge-model, log-knowledge-spec, log-knowledge-item, improvement-item, log-explorer-view, eqv-focus',
    'hidden from navigation and no screen of the mock links to them, so there is no in-app gesture to time; they are timed as first and repeat visits. equipment-detail, metric-detail and execution-detail have a screen link and are timed in-app'],
  ['panel delete', 'the panel menu of the mock offers «숨기기» and moves, no delete: panel.hide and panel.move are timed instead'],
  ['sharing a view with people (view.share.save)', 'in the mock assembly «현재 조건 공유» produces the link dialog (there is no one to share with): view.share and view.share.close are timed'],
  ['panel.resize, panel.tab.switch, analysis.chart.zoomWheel, analysis.mark.choose, table.scroll, view.open, shell.theme.toDark, shell.theme.toLight',
    'their inputs changed nothing, so their old times say nothing. panel.resize.release already covers the resize; the others are replaced under new ids (panel.tab.show, analysis.chart.zoomShiftWheel, analysis.mark.pick, table.scroll.rows, view.restore, shell.theme.toViolet/toDefault) so that no old time is compared with them'],
  ['shell.language.toEnglish, shell.language.toKorean', 'the language row left the user menu (#4648); shell.settings.toEnglish/toKorean time the choice in the settings window, over the covered screen'],
  ['explorer.query', 'its Module «module-a» is not in the fixture, so it timed 0 rows; explorer.query.module applies «Module 1», which has rows'],
  ['analysis.clas.zoomReset, explorer.search',
    'analysis.clas.zoomReset.drawn starts from a zoom that is already drawn, the old one could still be drawing it; explorer.search never searched, so its unchanged input is now called explorer.search.draft'],
  ['table.sort on 변경 감사', 'its columns carry filter chips and no sort control in the mock; sorting is timed on the 설비 마스터 header'],
  ['screens that show «실서버 필요» (notifications, my-tasks, permission-requests, api-tokens, voc, surveys, most 업무 흐름 and 운영 콘솔 access screens)',
    'opened like every route (the opening cost is real), but they hold no data or control in the mock, so there is no in-screen action to time'],
];
