import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

/**
 * Where focus goes on a menu or feature screen when the control that holds it leaves (#4819, docs §26), one screen per cause.
 * A browser check, because jsdom gives focus back from a portaled list and on removal in another order.
 */
const FEATURE_API = '/_mock/wp8-grants';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: 'Sample Reviewer' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const EMPTY_PAGE = { items: [], page: { has_more: false } };

for (const by of ['keyboard', 'mouse'] as const) {
  test(`새로 읽는 동안 사라지는 선택 상자의 초점을 목록이 받는다 (${by === 'keyboard' ? '키보드' : '마우스'})`, async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto('/log-dev/log-defects');
    const select = page.getByRole('combobox', { name: '정렬' });
    if (by === 'keyboard') {
      await select.press('Enter');
      // The list moves its focus on a timer, so each key waits for the option it acts on.
      const options = page.getByRole('option');
      await expect(options.first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(options.nth(1)).toBeFocused();
      await page.keyboard.press('Enter');
    } else {
      await select.click();
      await page.getByRole('option', { name: '확인 시각 오래된 순' }).click();
    }
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(select).toHaveText('확인 시각 오래된 순');
    const frame = page.getByTestId('vf-defects-frame');
    await expect(frame).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(frame.locator(':focus')).toHaveCount(1);
    await evidence(page, testInfo, `screen-focus-select-${by}`);
  });
}

for (const by of ['keyboard', 'mouse'] as const) {
  test(`누르면 새로 읽는 동안 사라지는 «다음»의 초점을 이슈 목록이 받는다 (${by === 'keyboard' ? '키보드' : '마우스'})`, async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    // The sample round has one issue, so its answer is served again as a second page.
    await page.addInitScript(() => {
      type Endpoint = { spec: { id: string }; handle(input: { params?: { cursor?: string } }): object };
      Object.assign(window, { __apE2E: { endpoints(endpoints: Endpoint[]) {
        const issues = endpoints.find(row => row.spec.id === 'logLifecycle.validationIssues')!;
        const read = issues.handle;
        issues.handle = input => input.params?.cursor === 'second'
          ? read({ ...input, params: { ...input.params, cursor: undefined } })
          : { ...read(input), nextCursor: 'second' };
      } } });
    });
    await page.goto('/log-dev/log-model-project/14470000-0000-4000-8000-000000000101'
      + '?round=14470000-0000-4000-8000-000000000201&stage=validate&view=verify');
    const issues = page.getByRole('region', { name: '사람 등록 항목' }).first();
    const next = issues.getByRole('button', { name: '다음', exact: true });
    await expect(issues.getByText('1페이지')).toBeVisible();
    if (by === 'keyboard') await next.press('Enter');
    else await next.click();
    await expect(issues.getByText('2페이지')).toBeVisible();
    await expect(issues).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(issues.locator(':focus')).toHaveCount(1);
    await evidence(page, testInfo, `screen-focus-next-${by}`);
  });
}

test('분류 패널이 다음 VOC로 바뀌면 본문 링크의 초점을 패널이 받는다', async ({ page }, testInfo) => {
  const at = '2026-07-20T09:00:00.000Z';
  const voc = (n: number) => ({
    id: `d1000000-0000-4000-8000-00000000002${n}`, display_id: `VOC-120${n}`, title: `Sample VOC ${n}`,
    primary_managed_system_id: SYSTEM, analytics_area_id: null, reporter_id: ACTOR.id, owner_user_id: null, owner_team_id: null, severity: 'medium',
    reporter_facing_status: 'received', triage_state: 'untriaged', review_postponed_at: null, source_context: 'direct_use',
    created_at: at, updated_at: at, similar_count: 0, attachment_count: 0,
  });
  const [first, second] = [voc(1), voc(2)];
  const detail = (row: typeof first) => ({
    ...row, similar: { items: [] },
    description_rich_content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${row.title} body` }] }, { type: 'paragraph', content: [
      { type: 'text', text: `${row.title} link`, marks: [{ type: 'link', attrs: { href: 'https://example.test/' } }] },
    ] }] },
    next_actions: [], next_reporter_states: { allowed: [], forbidden: {} }, linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [], conversation_page: EMPTY_PAGE.page, permission_decisions: {}, attachments: [],
  });
  let gone = false;
  await signInAs(page, 'admin');
  await page.addInitScript(featureApiPath => { Object.assign(window, { __apE2E: { featureApiPath } }); }, '/flow/triage');
  await page.route(`**${FEATURE_API}/**`, route => {
    const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
    if (endpoint === `/vocs/${first.id}` && gone) return route.fulfill({ status: 404, json: { code: 'not_found.record', message: 'gone' } });
    const answers: Record<string, unknown> = {
      '/me': { actor: { ...ACTOR, external_id: 'sample-reviewer', email: 'reviewer@example.test', role_level: 'admin' }, workspace_id: 'd1000000-0000-4000-8000-000000000001' },
      '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
      '/me/permissions/scope': { scope: { kind: 'scoped', managed_system_ids: [SYSTEM] } },
      '/managed-systems': { items: [{ id: SYSTEM, name: 'Sample System', slug: 'sample', archived_at: null }], total: 1 },
      '/nav/counts': { counts: { 'voc.triage': 2 } },
      '/notifications': { ...EMPTY_PAGE, unread_count: 0 },
      '/vocs': { ...EMPTY_PAGE, items: gone ? [second] : [first, second] },
      [`/vocs/${first.id}`]: detail(first),
      [`/vocs/${second.id}`]: detail(second),
    };
    return route.fulfill({ json: answers[endpoint] ?? { ...EMPTY_PAGE, actors: [], requests: [], total: 0 } });
  });
  await page.clock.install();
  await page.goto('/flow/triage');
  const panel = page.getByTestId('triage-panel-column');
  await expect(panel.getByText(`${first.title} body`)).toBeVisible();
  const link = panel.getByRole('link', { name: `${first.title} link` });
  await link.focus();
  await expect(link).toBeFocused();
  gone = true;
  // A tab return after the answers are 30 seconds old reads the list and the detail again.
  await page.clock.fastForward(31_000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await expect(panel.getByText(`${second.title} body`)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.contains(document.querySelector('[data-testid="triage-panel-column"]')) === true
    && document.activeElement !== document.body)).toBe(true);
  await evidence(page, testInfo, 'screen-focus-triage-panel');
});

// #4971: a button that starts a new read, or clears a list, sits inside the part it replaces.
const PROJECT = '/log-dev/log-model-project/14470000-0000-4000-8000-000000000101';
const ROUND = 'round=14470000-0000-4000-8000-000000000201';

for (const [name, role, endpoint, url, list, holder] of [
  ['결함 목록', 'engineer', 'vfDefects', '/log-dev/log-defects', 'vf-defects-table', 'vf-defects-frame'],
  ['로그 검증 항목', 'admin', 'vfReviewItems',
    `${PROJECT}?${ROUND}&stage=review&view=vf-review&request=14470000-0000-4000-8000-000000000301&attempt=14470000-0000-4000-8000-000000000401`,
    'vf-review-items', 'vf-review-items'],
] as const) {
  test(`${name}의 «다음»과 «이전»을 키보드로 누르면 목록이 초점을 받는다`, async ({ page }, testInfo) => {
    await signInAs(page, role);
    // One row a page, so the sample answers have a second page.
    await page.addInitScript(id => {
      type Endpoint = { spec: { id: string }; handle(input: { params: object }): unknown };
      Object.assign(window, { __apE2E: { endpoints(endpoints: Endpoint[]) {
        const row = endpoints.find(entry => entry.spec.id === `logLifecycle.${id}`)!;
        const read = row.handle;
        row.handle = input => read({ ...input, params: { ...input.params, limit: 1 } });
      } } });
    }, endpoint);
    await page.goto(url);
    const button = (label: string) => page.getByTestId(list).getByRole('button', { name: label, exact: true });
    await button('다음').press('Enter');
    await expect(button('이전')).toBeEnabled();
    await expect(page.getByTestId(holder)).toBeFocused();
    await button('이전').press('Enter');
    await expect(button('이전')).toBeDisabled();
    await expect(page.getByTestId(holder)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId(holder).locator(':focus')).toHaveCount(1);
    await evidence(page, testInfo, `screen-focus-pages-${endpoint}`);
  });
}

test('로그 검증 항목의 서랍을 닫으면 목록이 아니라 누른 행이 초점을 받는다', async ({ page }) => {
  await signInAs(page, 'admin');
  await page.goto(`${PROJECT}?${ROUND}&stage=review&view=vf-review&request=14470000-0000-4000-8000-000000000301&attempt=14470000-0000-4000-8000-000000000401`);
  const row = page.getByTestId('vf-review-items').getByRole('table').getByRole('button').first();
  await row.press('Enter');
  const drawer = page.getByRole('dialog');
  await expect(drawer.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();
});

test('댓글의 «더 보기»를 누르면 댓글 목록이 초점을 받는다', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.addInitScript(() => {
    type Endpoint = { spec: { id: string }; handle(input: { params: { cursor?: string } }): unknown };
    Object.assign(window, { __apE2E: { endpoints(endpoints: Endpoint[]) {
      const comment = (id: string) => ({ id, body: `Sample comment ${id}`, authorActorId: 'sample-author', createdAt: '2026-07-20T09:00:00.000Z', correctsCommentId: null });
      endpoints.find(entry => entry.spec.id === 'logLifecycle.roundDiscussion')!.handle = input => input.params.cursor
        ? { rows: [comment('3')], nextCursor: null } : { rows: [comment('1'), comment('2')], nextCursor: 'second' };
    } } });
  });
  await page.goto(`${PROJECT}?${ROUND}&stage=review&view=discussion`);
  await page.getByRole('button', { name: '더 보기', exact: true }).press('Enter');
  await expect(page.getByText('Sample comment 3')).toBeVisible();
  await expect(page.getByRole('list', { name: '차수 전체 댓글' })).toBeFocused();
  await evidence(page, testInfo, 'screen-focus-more');
});

test('설비 자료 첨부가 실패한 뒤 «다시 선택»을 누르면 올리기 구역이 초점을 받는다', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.addInitScript(() => {
    type Action = { spec: { id: string }; handle(): unknown };
    Object.assign(window, { __apE2E: { endpoints(_endpoints: unknown, actions: Action[]) {
      actions.find(entry => entry.spec.id === 'logLifecycle.projectMaterialAttach')!.handle = () => { throw new Error('Sample failure'); };
    } } });
  });
  await page.goto(PROJECT);
  await page.getByRole('button', { name: /^설비 자료/ }).press('Enter');
  const upload = page.getByTestId('material-upload');
  const chooser = page.waitForEvent('filechooser');
  await upload.getByRole('button', { name: '파일 선택' }).press('Enter');
  await (await chooser).setFiles({ name: 'sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
  await upload.getByRole('button', { name: '다시 선택' }).press('Enter');
  await expect(upload.getByRole('button', { name: '다시 선택' })).toHaveCount(0);
  await expect(upload).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(upload.getByRole('button', { name: '파일 선택' })).toBeFocused();
  await evidence(page, testInfo, 'screen-focus-clear');
});

test('탭 메뉴가 열려 있을 때 바깥 입력을 누르면 입력이 초점을 유지하고, Escape는 탭으로, Tab은 메뉴를 열어 둔다 (#5024)', async ({ page }, testInfo) => {
  await page.goto('/mars/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=pareto');
  await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '메뉴 검색…', exact: true }).click();
  await page.getByRole('combobox', { name: '메뉴 검색', exact: true }).fill('설비 마스터');
  await page.getByRole('option', { name: /설비 마스터/ }).first().click();
  const strip = page.getByRole('tablist', { name: '열린 탭', exact: true });
  const tab = strip.getByRole('tab', { name: /^설비 마스터/ });
  const search = page.getByRole('searchbox', { name: '설비 ID 검색' });
  await expect(tab).toBeVisible();
  await expect(search).toBeVisible();

  await tab.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(menu).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(tab).toBeFocused();

  await tab.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await search.click();
  await expect(menu).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.keyboard.type('PHOTO');
  await expect(search).toHaveValue('PHOTO');
  await expect(search).toBeFocused();
  await evidence(page, testInfo, 'screen-focus-tab-menu');
});

test('목록에서 빠져 스스로 닫히는 서랍이 바깥 검색 입력의 초점을 빼앗지 않는다 (#4971)', async ({ page }, testInfo) => {
  await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
  const rows = page.getByLabel('스크롤 가능한 행 영역', { exact: true });
  await rows.getByRole('button', { name: /보기$/ }).first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('button', { name: '상세 닫기', exact: true })).toBeVisible();

  const search = page.getByRole('searchbox', { name: '설비 ID 검색' });
  await search.click();
  await expect(search).toBeFocused();
  await page.keyboard.type('NOMATCH');
  await page.keyboard.press('Enter');

  await expect(drawer).toHaveCount(0);
  await expect(page.getByText('열린 항목이 목록에서 빠져 닫았습니다').first()).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type('XYZ');
  await expect(search).toHaveValue('NOMATCHXYZ');
  await expect(search).toBeFocused();
  await evidence(page, testInfo, 'screen-focus-drawer-list-leave');
});
