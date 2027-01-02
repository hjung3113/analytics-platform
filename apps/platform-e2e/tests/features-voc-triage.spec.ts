import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

/**
 * 분류 as «read and decide» (#5170): what only a browser can tell, because it follows from real boxes. The confirm button stays in view
 * whatever is scrolled, the focus lands on the right row, and a row that leaves above does not move what the person reads.
 */
const FEATURE_API = '/_mock/wp8-grants';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: 'Sample Reviewer' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const START = Date.parse('2026-07-20T09:00:00.000Z');
const id = (group: string, n: number) => `d1000000-0000-4000-8000-${group}${String(n).padStart(8, '0')}`;

const voc = (n: number) => ({
  id: id('0002', n), display_id: `VOC-${1200 + n}`, title: `Sample VOC ${n}`,
  primary_managed_system_id: SYSTEM, analytics_area_id: null, reporter_id: ACTOR.id,
  owner_user_id: null as string | null, owner_team_id: null, severity: 'medium' as string | null,
  reporter_facing_status: 'received', triage_state: 'untriaged', review_postponed_at: null as string | null, source_context: 'direct_use',
  created_at: new Date(START - n * 60_000).toISOString(), updated_at: new Date(START).toISOString(), similar_count: 0, attachment_count: 0,
});
type Voc = ReturnType<typeof voc>;

/** One server for a test: a command changes the rows, and the next read answers them. */
async function openTriage(page: Page, { rows, paragraphs = 1, owners = 2 }: { rows: Voc[]; paragraphs?: number; owners?: number }) {
  let writes = 0;
  const server = { rows };
  const detail = (row: Voc) => ({
    ...row, workspace_id: 'd1000000-0000-4000-8000-000000000001', similar: { items: [] },
    description_rich_content: { type: 'doc', content: Array.from({ length: paragraphs }, (_, n) => ({
      type: 'paragraph', content: [{ type: 'text', text: `${row.title} body ${n + 1}` }],
    })) },
    next_actions: [], next_reporter_states: { allowed: [], forbidden: {} }, linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [], conversation_page: { has_more: false }, permission_decisions: {}, attachments: [],
  });
  const queue = () => server.rows.filter(row => row.triage_state === 'untriaged');
  await signInAs(page, 'admin');
  await page.addInitScript(featureApiPath => { Object.assign(window, { __apE2E: { featureApiPath } }); }, '/flow/triage');
  await page.route(`**${FEATURE_API}/**`, route => {
    const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
    const [, collection, vocId, part] = endpoint.split('/');
    const row = collection === 'vocs' && vocId ? server.rows.find(item => item.id === vocId) : undefined;
    if (row && part === 'owner-candidates') {
      const people = Array.from({ length: owners }, (_, n) => ({ id: id('0005', n + 1), display_name: `Sample Owner ${n + 1}`, eligible: true }));
      return route.fulfill({ json: { actors: people } });
    }
    if (row && part === undefined) {
      if (route.request().method() === 'PATCH') {
        const { postpone_review: postpone, restore_review_postponed_at: restored, ...fields } = route.request().postDataJSON() as Partial<Voc> & {
          postpone_review?: boolean; restore_review_postponed_at?: string | null;
        };
        writes += 1;
        const at = new Date(START + writes * 1_000).toISOString();
        Object.assign(row, fields, { updated_at: at });
        if (postpone !== undefined) row.review_postponed_at = postpone ? at : null;
        if (restored !== undefined) row.review_postponed_at = restored;
      }
      return route.fulfill({ json: detail(row) });
    }
    const answers: Record<string, unknown> = {
      '/me': { actor: { ...ACTOR, external_id: 'sample-reviewer', email: 'reviewer@example.test', role_level: 'admin' }, workspace_id: 'd1000000-0000-4000-8000-000000000001' },
      '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
      '/me/permissions/scope': { scope: { kind: 'scoped', managed_system_ids: [SYSTEM] } },
      '/managed-systems': { items: [{ id: SYSTEM, name: 'Sample System', slug: 'sample', archived_at: null }], total: 1 },
      '/nav/counts': { counts: { 'voc.triage': queue().length, 'voc.tab.unassigned': queue().length } },
      '/notifications': { items: [], page: { has_more: false }, unread_count: 0 },
      '/vocs': { items: queue(), page: { has_more: false } },
    };
    return route.fulfill({ json: answers[endpoint] ?? { items: [], page: { has_more: false }, actors: [], requests: [], total: 0 } });
  });
  await page.goto('/flow/triage');
  return server;
}

const queueOf = (page: Page) => page.getByRole('table', { name: '분류 대기열' });
const rowOf = (page: Page, n: number) => queueOf(page).getByRole('row', { name: new RegExp(`^Sample VOC ${n} `) });
const confirmOf = (page: Page) => page.getByRole('button', { name: /^분류 확정/ });
const left = async (target: Locator) => (await target.boundingBox())!.x;
const top = async (target: Locator) => (await target.boundingBox())!.y;
const scrollToEnd = async (page: Page, over: Locator) => {
  await over.hover();
  await page.mouse.wheel(0, 20_000);
};

for (const [size, beside] of [[{ width: 1440, height: 900 }, true], [{ width: 1100, height: 760 }, false]] as const) {
  for (const owners of [5, 30]) {
    test(`본문이 길고 담당자가 ${owners}명이어도 확정 단추가 보인다 (${size.width}×${size.height})`, async ({ page }, testInfo) => {
      await page.setViewportSize(size);
      await openTriage(page, { rows: [1, 2, 3].map(voc), paragraphs: 80, owners });
      const text = page.getByRole('region', { name: 'VOC 내용' });
      const decision = page.getByRole('region', { name: '분류 결정' });
      await expect(text.getByText('Sample VOC 1 body 1', { exact: true })).toBeInViewport();
      await expect(confirmOf(page)).toBeInViewport({ ratio: 1 });
      // Beside the text where both fit, under it where they do not.
      if (beside) expect(await left(decision)).toBeGreaterThan(await left(text) + 300);
      else expect(await left(decision)).toBe(await left(text));
      if (beside) await expect(decision.getByRole('heading', { name: '심각도 결정' })).toBeInViewport();
      await evidence(page, testInfo, `triage-${size.width}-${owners}-start`);

      await scrollToEnd(page, text);
      await expect(beside ? text.getByText('Sample VOC 1 body 80', { exact: true }) : decision.getByText(/확정해도 공개 상태는/)).toBeInViewport();
      await expect(confirmOf(page)).toBeInViewport({ ratio: 1 });
      if (beside) {
        await scrollToEnd(page, decision);
        await expect(decision.getByText(/확정해도 공개 상태는/)).toBeInViewport();
        await expect(confirmOf(page)).toBeInViewport({ ratio: 1 });
      }
      await evidence(page, testInfo, `triage-${size.width}-${owners}-end`);

      // Full screen keeps the reading column: the decision is under the text at any width.
      await page.getByTestId('triage-panel-column').getByRole('button', { name: '크게 보기' }).click();
      await expect(queueOf(page)).toBeHidden();
      expect(await left(decision)).toBe(await left(text));
      await expect(confirmOf(page)).toBeInViewport({ ratio: 1 });
      await evidence(page, testInfo, `triage-${size.width}-${owners}-full`);
    });
  }
}

test('확정과 보류 뒤에는 다음 행이 초점을 갖고, 실행 취소 뒤에는 보던 VOC가 그대로 있다', async ({ page }, testInfo) => {
  // Confirming a «접수됨» VOC opens the reply editor, which takes the focus first.
  await openTriage(page, { rows: [1, 2, 3, 4].map(n => ({ ...voc(n), reporter_facing_status: 'reviewing' })) });
  const opener = (n: number) => rowOf(page, n).getByRole('button');
  await expect(rowOf(page, 1)).toHaveAttribute('aria-selected', 'true');

  await confirmOf(page).click();
  await expect(rowOf(page, 1)).toHaveCount(0);
  await expect(rowOf(page, 2)).toHaveAttribute('aria-selected', 'true');
  await expect(opener(2)).toBeFocused();

  // Undo gives the row back and leaves the person on the VOC they went on to (owner decision, VocTriageScreen). The pressed button leaves
  // with its toast, so the page area takes the focus.
  await page.getByRole('button', { name: '실행 취소' }).first().click();
  await expect(rowOf(page, 1)).toHaveAttribute('aria-selected', 'false');
  await expect(rowOf(page, 2)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('main')).toBeFocused();

  await page.getByRole('button', { name: '보류', exact: true }).click();
  await expect(rowOf(page, 3)).toHaveAttribute('aria-selected', 'true');
  await expect(opener(3)).toBeFocused();
  await expect(rowOf(page, 2).getByText('보류')).toBeVisible();
  await evidence(page, testInfo, 'triage-focus');
});

test('마지막 행이 빠지면 빈 표 대신 빈 안내만 읽히고, 실행 취소하면 행이 돌아온다', async ({ page }, testInfo) => {
  await openTriage(page, { rows: [{ ...voc(1), reporter_facing_status: 'reviewing' }] });
  const empty = page.getByText('이 탭에 해당하는 VOC가 없습니다').or(page.getByText('큐가 비었습니다'));
  await expect(rowOf(page, 1)).toHaveAttribute('aria-selected', 'true');
  await confirmOf(page).click();
  await expect(empty).toBeVisible();
  await expect(queueOf(page)).toHaveCount(0);
  await expect(page.locator('[data-list-row]')).toHaveCount(0);
  await evidence(page, testInfo, 'triage-empty');

  await page.getByRole('button', { name: '실행 취소' }).first().click();
  await expect(rowOf(page, 1)).toBeVisible();
  await expect(empty).toHaveCount(0);
});

test('위의 행이 빠지거나 돌아와도 읽던 행이 제자리에 있다', async ({ page }, testInfo) => {
  const rows = Array.from({ length: 40 }, (_, n) => voc(n + 1));
  await page.clock.install();
  const server = await openTriage(page, { rows });
  await rowOf(page, 20).getByRole('button').focus();
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 20)).toHaveAttribute('aria-selected', 'true');
  const before = await top(rowOf(page, 20));
  const readAgain = async () => {
    // A tab return after the answers are 30 seconds old reads the queue again.
    await page.clock.fastForward(31_000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  };
  server.rows = rows.slice(3);
  await readAgain();
  await expect(rowOf(page, 1)).toHaveCount(0);
  await expect.poll(async () => Math.abs(await top(rowOf(page, 20)) - before)).toBeLessThan(2);
  server.rows = rows;
  await readAgain();
  await expect(rowOf(page, 1)).toHaveCount(1);
  await expect.poll(async () => Math.abs(await top(rowOf(page, 20)) - before)).toBeLessThan(2);
  await evidence(page, testInfo, 'triage-reading-position');
});
