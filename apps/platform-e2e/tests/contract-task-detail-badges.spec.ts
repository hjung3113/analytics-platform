import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const FEATURE_API = '/_mock/wp8-grants';
const GRANTS_OPT_IN = /import\.meta\.env\.VITE_AP_WP8_MOCK === ['"]1['"]\s*&&\s*window\.location\.pathname\.endsWith\(['"]\/operations\/permission-grants['"]\)/;
const PX_TOLERANCE = 1;
const WORKSPACE = 'd1000000-0000-4000-8000-000000000001';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: '정민수' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const AT = '2026-07-20T09:00:00.000Z';
const EMPTY_PAGE = { items: [], page: { has_more: false } };

const task = {
  id: 'd1000000-0000-4000-8000-000000000006',
  workspace_id: WORKSPACE,
  primary_managed_system_id: SYSTEM,
  display_id: 'TASK-3301',
  title: 'OAuth 리프레시 토큰 재발급 로직 수정',
  status: 'doing',
  priority: 'high',
  assignee_actor_id: ACTOR.id,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  source: null,
  created_by: ACTOR.id,
  created_at: AT,
  updated_at: AT,
};

const request = {
  id: 'd1000000-0000-4000-8000-000000000008',
  workspace_id: WORKSPACE,
  primary_managed_system_id: SYSTEM,
  display_id: 'TREQ-1204',
  source_type: 'finding',
  source_id: 'd1000000-0000-4000-8000-000000000004',
  evidence_summary: '인증 세션 확인',
  requested_outcome: '재발급 실패 원인을 조사하고 리프레시 토큰 로직을 수정해주세요.',
  requester_actor_id: ACTOR.id,
  status: 'approved',
  assigned_reviewer_actor_id: ACTOR.id,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: ACTOR.id,
  decision_reason: '리프레시 토큰 검증 흐름 개선이 필요합니다.',
  decided_at: AT,
  created_at: AT,
  updated_at: AT,
};

async function mockTaskReads(page: Page, path: string) {
  // Opt this page into the dev Feature API seam used by the grants preview.
  // The normal mock assembly still shows its real-server-required state.
  await page.route('**/src/dev/mock-assembly.tsx*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    expect(GRANTS_OPT_IN.test(source), 'dev Feature API opt-in exists').toBe(true);
    const optIn = source.replace(GRANTS_OPT_IN, `window.location.pathname === ${JSON.stringify(path)}`);
    await route.fulfill({ response, body: optIn });
  });

  const responses: Record<string, unknown> = {
    '/me': { actor: { ...ACTOR, role_level: 'admin' }, workspace_id: WORKSPACE },
    '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
    '/me/permissions/scope': { scope: { kind: 'all' } },
    '/actors/resolve': { actors: [ACTOR], teams: [] },
    '/managed-systems': { items: [{ id: SYSTEM, name: 'Identity Core' }], total: 1 },
    '/analytics-areas': EMPTY_PAGE,
    '/nav/counts': { counts: {} },
    '/notifications': { ...EMPTY_PAGE, unread_count: 0 },
    '/tasks': { ...EMPTY_PAGE, items: [task] },
    [`/tasks/${task.id}`]: task,
    [`/tasks/${task.id}/comments`]: EMPTY_PAGE,
    '/task-requests': { ...EMPTY_PAGE, items: [request] },
    [`/task-requests/${request.id}`]: request,
    [`/findings/${request.source_id}`]: { summary: request.evidence_summary },
  };
  await page.route(`**${FEATURE_API}/**`, route => {
    const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
    return route.fulfill({ json: responses[endpoint] ?? EMPTY_PAGE });
  });
}

for (const { name, path, search, recordId, taskRequest } of [
  { name: 'task-requests', path: '/flow/task-requests', search: '?tab=approved', recordId: request.display_id, taskRequest: true },
  { name: 'task-board', path: '/flow/tasks', search: '', recordId: task.display_id, taskRequest: false },
  { name: 'task-list', path: '/flow/task-list', search: '', recordId: task.display_id, taskRequest: false },
]) {
  for (const mode of ['docked', 'expanded']) {
    test(`${name} ${mode} overview spaces and centers the status row (#4085)`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await mockTaskReads(page, path);
      await page.goto(path + search);
      await page.getByText(recordId, { exact: true }).first().click();
      const panel = page.getByRole('dialog');
      if (mode === 'expanded') await panel.getByRole('button', { name: '크게 보기' }).click();

      const overview = panel.locator('[data-anchor="overview"]');
      const badge = overview.getByText(taskRequest ? '승인됨' : '진행 중', { exact: true });
      const companion = taskRequest
        ? overview.getByText(/^· 요청자/)
        : overview.getByLabel('우선순위 높음');
      const referenceHeading = panel.getByRole('heading', { name: '속성', exact: true });
      await expect(badge).toBeVisible();
      await expect(companion).toBeVisible();
      await expect(referenceHeading).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const geometry = await badge.evaluate((element, taskRequest) => {
        const overview = element.closest<HTMLElement>('[data-anchor="overview"]')!;
        const scrollBody = overview.parentElement!;
        const reference = scrollBody.querySelector('[data-anchor="properties"] h3')!;
        const badge = element.getBoundingClientRect();
        const center = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
        const neighbors = Array.from(element.parentElement!.children).slice(1).map(node => {
          if (!taskRequest) return node.getBoundingClientRect();
          // The flex item is stretched on the old layout, so measure the actual text line.
          const line = document.createRange();
          line.selectNodeContents(node);
          return line.getBoundingClientRect();
        });
        const overviewStart = taskRequest
          ? scrollBody.getBoundingClientRect().top
          : overview.querySelector('h3')!.getBoundingClientRect().bottom;
        const referenceGap = taskRequest
          ? reference.getBoundingClientRect().top - reference.parentElement!.getBoundingClientRect().top
            - parseFloat(getComputedStyle(reference.parentElement!).borderTopWidth)
          : reference.nextElementSibling!.getBoundingClientRect().top - reference.getBoundingClientRect().bottom;
        return {
          scrollTop: scrollBody.scrollTop,
          navGap: badge.top - scrollBody.previousElementSibling!.getBoundingClientRect().bottom,
          gap: badge.top - overviewStart,
          referenceGap,
          centers: [badge, ...neighbors].map(center),
          centerDelta: Math.max(...neighbors.map(rect => Math.abs(center(rect) - center(badge)))),
        };
      }, taskRequest);

      console.log(`${name} ${mode} ${JSON.stringify(geometry)}`);
      expect(geometry.scrollTop, 'measure at the top of the panel').toBe(0);
      expect.soft(Math.abs(geometry.gap - geometry.referenceGap), 'overview and sibling section content gaps').toBeLessThanOrEqual(PX_TOLERANCE);
      expect.soft(geometry.centerDelta, 'status badge and companion vertical centers').toBeLessThanOrEqual(PX_TOLERANCE);
      await evidence(page, testInfo, `${name}-${mode}-overview`);
    });
  }
}
