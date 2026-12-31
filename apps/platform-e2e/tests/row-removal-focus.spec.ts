import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, nextFrames, signInAs } from './support';

const FEATURE_API = '/_mock/wp8-grants';
const PATH = '/flow/clusters';
const AT = '2026-07-20T09:00:00.000Z';
const EMPTY_PAGE = { items: [], page: { has_more: false } };
const ADMIN = {
  id: 'd5095000-0000-4000-8000-000000000002',
  display_name: 'Sample Admin',
  email: 'sample.admin@example.test',
  external_id: 'sample-admin',
  role_level: 'admin',
  actor_type: 'internal_member',
};
const SYSTEM = 'd5095000-0000-4000-8000-000000000003';
const WORKSPACE = 'd5095000-0000-4000-8000-000000000004';
const CLUSTER = 'd5095000-0000-4000-8000-000000000001';
const MEMBERS = ['VOC-5101', 'VOC-5102', 'VOC-5103'].map((display_id, index) => ({
  voc_id: `d5095000-0000-4000-8000-00000000001${index + 1}`,
  added_by: ADMIN.id,
  added_at: AT,
  display_id,
  severity: null,
}));
const SECOND = MEMBERS[1];
const THIRD = MEMBERS[2];
const REMOVE_NAME = 'VOC 제거';
const DELETE_PATH = `/voc-clusters/${CLUSTER}/vocs/${SECOND.voc_id}`;

/** Two pages of VOCs that can be added: twenty, then five. */
const CANDIDATES = Array.from({ length: 25 }, (_, index) => ({
  voc_id: `d5131000-0000-4000-8000-0000000000${String(index + 10)}`,
  display_id: `VOC-${5201 + index}`,
  title: `샘플 후보 ${index + 1}`,
  severity: null,
  reporter_facing_status: 'received',
}));

function cluster(members: typeof MEMBERS) {
  return {
    id: CLUSTER,
    workspace_id: WORKSPACE,
    display_id: 'CLU-5100',
    title: '샘플 반복 VOC',
    summary: '샘플 요약',
    severity: 'high',
    confidence: 'high',
    rationale: null,
    owner_user_id: null,
    status: 'draft',
    primary_managed_system_id: SYSTEM,
    created_by: ADMIN.id,
    confirmed_by: null,
    confirmed_at: null,
    created_at: AT,
    updated_at: AT,
    member_count: members.length,
    members,
    linked_findings: [],
  };
}

const removeButtons = (drawer: Locator) => drawer.getByRole('button', { name: REMOVE_NAME, exact: true });

/** The remove button of the member whose link reads `displayId`: its row is the nearest ancestor of the link that holds a remove button. */
const removeButtonOf = (drawer: Locator, displayId: string) =>
  drawer.getByRole('link', { name: displayId, exact: true })
    .locator(`xpath=ancestor::*[.//*[@aria-label="${REMOVE_NAME}"]][1]`)
    .getByRole('button', { name: REMOVE_NAME, exact: true });

/**
 * Opens the detail of a cluster with three members. The test answers the Feature API itself (`page.route`, as the VOC case of drawer-focus.spec.ts does) and holds
 * every DELETE until `answer()`: after it the detail reads without its second member, as a server that committed the removal answers.
 */
async function openClusterDetail(page: Page) {
  await signInAs(page, 'admin');
  await page.addInitScript(featureApiPath => { Object.assign(window, { __apE2E: { featureApiPath } }); }, PATH);
  /** Each held DELETE waits for its release; the handler answers it only then (a handler that returns without answering lets the request through). */
  const held: Array<() => void> = [];
  const deletes: string[] = [];
  const added: string[] = [];
  let committed = false;
  const defaults: Record<string, unknown> = {
    '/me': { actor: ADMIN, workspace_id: WORKSPACE },
    '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
    '/me/permissions/scope': { scope: { kind: 'all' } },
    '/actors': { actors: [ADMIN] },
    '/managed-systems': { items: [{ id: SYSTEM, name: 'Sample System' }], total: 1 },
    '/nav/counts': { counts: {} },
    '/notifications': { ...EMPTY_PAGE, unread_count: 0 },
    '/voc-clusters': { items: [] },
  };
  await page.route(`**${FEATURE_API}/**`, async route => {
    const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
    if (route.request().method() === 'DELETE') {
      deletes.push(endpoint);
      await new Promise<void>(release => { held.push(release); });
      await route.fulfill({ status: 204 });
    } else if (endpoint === `/voc-clusters/${CLUSTER}/vocs`) {
      added.push((route.request().postDataJSON() as { voc_id: string }).voc_id);
      await route.fulfill({ status: 204 });
    } else if (endpoint === `/voc-clusters/${CLUSTER}/candidate-peers`) {
      const last = new URL(route.request().url()).searchParams.has('cursor');
      await route.fulfill({ json: {
        candidate_basis: 'same_managed_system_active_voc',
        candidates: last ? CANDIDATES.slice(20) : CANDIDATES.slice(0, 20),
        page: last ? { has_more: false } : { has_more: true, cursor: 'second' },
      } });
    } else if (endpoint === `/voc-clusters/${CLUSTER}`) {
      await route.fulfill({ json: cluster(committed ? MEMBERS.filter(member => member.voc_id !== SECOND.voc_id) : MEMBERS) });
    } else {
      await route.fulfill({ json: defaults[endpoint] ?? EMPTY_PAGE });
    }
  });

  await page.goto(`${PATH}?focus=${CLUSTER}`);
  const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
  await expect(removeButtons(drawer)).toHaveCount(3);
  return {
    drawer,
    /** Every DELETE that reached the route, held or answered. */
    deletes,
    /** The VOC of every add that reached the route. */
    added,
    async answer() {
      await expect.poll(() => held.length).toBe(1);
      committed = true;
      held[0]();
      await expect(drawer.getByRole('link', { name: SECOND.display_id, exact: true })).toHaveCount(0);
      await expect(removeButtons(drawer)).toHaveCount(2);
      await nextFrames(page);
    },
  };
}

/**
 * Focus after a removal whose control waits (#5095, §26): the remove button of a cluster member is disabled, with `pointer-events: none`, while its DELETE is out.
 * A second click falls through to what lies under the button and a second Enter finds no control to press: neither sends a second DELETE, and the hand-over after
 * the answer still goes to the next member. A press elsewhere in the drawer ends the hand-over. This needs a browser: jsdom neither passes a hit through
 * `pointer-events: none` nor takes the focus from a disabled control.
 */
test.describe('줄을 지우는 동안 기다리는 제거 버튼과 그 뒤의 초점 (#5095, §26)', () => {
  test('제거 버튼을 두 번 클릭해도 DELETE는 한 번만 가고, 답이 오면 초점은 다음 멤버의 제거 버튼에 있다', async ({ page }, testInfo) => {
    const { drawer, answer, deletes } = await openClusterDetail(page);
    const second = removeButtonOf(drawer, SECOND.display_id);
    const third = removeButtonOf(drawer, THIRD.display_id);
    const box = (await second.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.click(x, y);
    await expect(second).toBeDisabled();
    // The second press of a double click, at a person's speed: the button waits by then.
    await page.mouse.click(x, y, { clickCount: 2 });
    await answer();
    await expect(third).toBeFocused();
    await evidence(page, testInfo, 'row-removal-focus-double-click');
    expect(deletes).toEqual([DELETE_PATH]);
  });

  test('제거 버튼에서 Enter를 두 번 눌러도 DELETE는 한 번만 가고, 답이 오면 초점은 다음 멤버의 제거 버튼에 있다', async ({ page }) => {
    const { drawer, answer, deletes } = await openClusterDetail(page);
    const second = removeButtonOf(drawer, SECOND.display_id);
    const third = removeButtonOf(drawer, THIRD.display_id);
    await second.focus();
    await expect(second).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(second).toBeDisabled();
    await page.keyboard.press('Enter');
    await answer();
    await expect(third).toBeFocused();
    expect(deletes).toEqual([DELETE_PATH]);
  });

  test('답을 기다리는 동안 새로 누른 Enter를 계속 누르고 있어도 DELETE는 한 번만 간다', async ({ page }) => {
    const { drawer, answer, deletes } = await openClusterDetail(page);
    const second = removeButtonOf(drawer, SECOND.display_id);
    const third = removeButtonOf(drawer, THIRD.display_id);
    await second.focus();
    await expect(second).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(second).toBeDisabled();
    await page.keyboard.down('Enter');
    await answer();
    await expect(third).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await nextFrames(page);
    expect(deletes).toEqual([DELETE_PATH]);
  });

  test('답이 오기 전부터 Space를 길게 눌러도 DELETE는 한 번만 간다', async ({ page }, testInfo) => {
    const { drawer, answer, deletes } = await openClusterDetail(page);
    const second = removeButtonOf(drawer, SECOND.display_id);
    const third = removeButtonOf(drawer, THIRD.display_id);
    await second.focus();
    await page.keyboard.press('Enter');
    await expect(second).toBeDisabled();
    await page.keyboard.down('Space');
    await answer();
    await expect(third).toBeFocused();
    await page.keyboard.down('Space');
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await nextFrames(page);
    await evidence(page, testInfo, 'row-removal-focus-held-space');
    expect(deletes).toEqual([DELETE_PATH]);
  });

  test('제거 버튼을 누른 뒤 서랍의 빈 곳을 누르면, 답이 와도 초점은 어느 제거 버튼에도 있지 않다', async ({ page }) => {
    const { drawer, answer, deletes } = await openClusterDetail(page);
    const second = removeButtonOf(drawer, SECOND.display_id);
    await second.click();
    await expect(second).toBeDisabled();
    // A paragraph of the drawer: a place that is no control.
    await drawer.getByText('샘플 요약', { exact: true }).click();
    await answer();
    await expect(removeButtons(drawer).and(page.locator(':focus'))).toHaveCount(0);
    expect(deletes).toEqual([DELETE_PATH]);
  });
});

/**
 * The paging button of a list after its last page (#5131): it keeps focus, and the press that takes focus away must still land. A press takes focus at pointer
 * down; if the footer closed then, the centred dialog would move the pressed button away before pointer up and no click would come. This needs a browser: jsdom
 * has no layout.
 */
test('마지막 쪽까지 불러온 뒤 처음 누른 «추가»가 헛눌리지 않는다', async ({ page }, testInfo) => {
  const { drawer, added } = await openClusterDetail(page);
  await drawer.getByRole('button', { name: 'VOC 추가', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'VOC 추가' });
  const more = dialog.getByRole('button', { name: '더 불러오기' });
  const button = (await more.elementHandle())!;
  await more.click();
  await expect(dialog.getByText('샘플 후보 25', { exact: false })).toHaveCount(1);
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute('aria-disabled', 'true');
  await nextFrames(page);

  const add = dialog.getByRole('button', { name: 'VOC-5203 추가', exact: true });
  const box = (await add.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await nextFrames(page);
  await page.mouse.up();

  await expect.poll(() => added).toEqual([CANDIDATES[2].voc_id]);
  expect(await button.evaluate(node => node.isConnected)).toBe(false);
  await evidence(page, testInfo, 'load-more-first-press');
});
