import type { Locator, Page } from '@playwright/test';
import { PERIOD } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, expandQueryBar, queryEditor, signInAs } from './support';

const FEATURE_API = '/_mock/wp8-grants';
const GRANTS_OPT_IN = /import\.meta\.env\.VITE_AP_WP8_MOCK === ['"]1['"]\s*&&\s*window\.location\.pathname\.endsWith\(['"]\/operations\/permission-grants['"]\)/;
const WORKSPACE = 'd1000000-0000-4000-8000-000000000001';
const ACTOR = { id: 'd1000000-0000-4000-8000-000000000002', display_name: 'Sample Reviewer' };
const SYSTEM = 'd1000000-0000-4000-8000-000000000003';
const EMPTY_PAGE = { items: [], page: { has_more: false } };
const PX_TOLERANCE = 1;

async function mockFeatureReads(page: Page, path: string, responses: Record<string, unknown>) {
  await page.route('**/src/dev/mock-assembly.tsx*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    expect(GRANTS_OPT_IN.test(source), 'dev Feature API opt-in exists').toBe(true);
    await route.fulfill({
      response,
      body: source.replace(GRANTS_OPT_IN, `window.location.pathname === ${JSON.stringify(path)}`),
    });
  });
  const defaults: Record<string, unknown> = {
    '/me': { actor: { ...ACTOR, role_level: 'admin' }, workspace_id: WORKSPACE },
    '/me/permissions/check': { state: 'approved', decision: { allow: true, via: 'role', requestable: null } },
    '/me/permissions/scope': { scope: { kind: 'all' } },
    '/managed-systems': { items: [{ id: SYSTEM, name: 'Sample System' }], total: 1 },
    '/nav/counts': { counts: {} },
    '/notifications': { ...EMPTY_PAGE, unread_count: 0 },
  };
  await page.route(`**${FEATURE_API}/**`, route => {
    const endpoint = new URL(route.request().url()).pathname.slice(FEATURE_API.length);
    return route.fulfill({ json: responses[endpoint] ?? defaults[endpoint] ?? EMPTY_PAGE });
  });
}

function deciderGeometry(value: Locator) {
  return value.evaluate(element => {
    const valueCell = element.closest('dd')!;
    const label = valueCell.previousElementSibling!;
    const chip = valueCell.firstElementChild!;
    const avatar = Array.from(chip.children).find(child => !child.contains(element))!.getBoundingClientRect();
    const textRect = (node: Element) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const text = textRect(element);
    const center = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
    return {
      labelOffset: center(textRect(label)) - center(text),
      avatarOffset: center(avatar) - center(text),
      avatarSize: avatar.height,
    };
  });
}

test('aligns the Task Request decider label with pending, unavailable, and named values', async ({ page }, testInfo) => {
  const path = '/flow/task-requests';
  const unresolvedActor = { id: 'd1000000-0000-4000-8000-000000000005', display_name: '' };
  const at = '2026-07-20T09:00:00.000Z';
  const baseRequest = {
    workspace_id: WORKSPACE,
    primary_managed_system_id: SYSTEM,
    source_type: 'finding',
    source_id: 'd1000000-0000-4000-8000-000000000004',
    evidence_summary: 'Sample evidence',
    requested_outcome: 'Sample outcome',
    requester_actor_id: ACTOR.id,
    status: 'approved',
    assigned_reviewer_actor_id: ACTOR.id,
    assigned_reviewer_team_id: null,
    decision_reason: 'Sample decision',
    decided_at: at,
    created_at: at,
    updated_at: at,
  };
  const unavailable = {
    ...baseRequest, id: 'd1000000-0000-4000-8000-000000000008', display_id: 'TREQ-1204',
    reviewer_actor_id: unresolvedActor.id,
  };
  const named = {
    ...baseRequest, id: 'd1000000-0000-4000-8000-000000000009', display_id: 'TREQ-1205',
    reviewer_actor_id: ACTOR.id,
  };
  await signInAs(page, 'admin');
  await mockFeatureReads(page, path, {
    '/task-requests': { ...EMPTY_PAGE, items: [unavailable, named] },
    [`/task-requests/${unavailable.id}`]: unavailable,
    [`/task-requests/${named.id}`]: named,
    [`/findings/${baseRequest.source_id}`]: { summary: baseRequest.evidence_summary },
  });
  let releaseActorLookup!: () => void;
  const actorLookup = new Promise<void>(resolve => { releaseActorLookup = resolve; });
  await page.route(`**${FEATURE_API}/actors/resolve*`, async route => {
    await actorLookup;
    await route.fulfill({ json: { actors: [ACTOR, unresolvedActor], teams: [] } });
  });

  const row = page.getByRole('dialog').locator('[data-anchor="properties"] dl > div')
    .filter({ has: page.getByText('결정자', { exact: true }) });
  const pending = row.getByText('…', { exact: true });
  let pendingGeometry: Awaited<ReturnType<typeof deciderGeometry>>;
  try {
    await page.goto(`${path}?tab=approved`);
    await page.getByText(unavailable.display_id, { exact: true }).first().click();
    await expect(pending).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    pendingGeometry = await deciderGeometry(pending);
    await evidence(page, testInfo, 'pending-decider');
  } finally {
    releaseActorLookup();
  }
  const missing = row.getByText('이름 확인 불가', { exact: true });
  await expect(missing).toBeVisible();
  const unavailableGeometry = await deciderGeometry(missing);
  await evidence(page, testInfo, 'unavailable-decider');

  await page.getByText(named.display_id, { exact: true }).first().click();
  const known = row.getByText(ACTOR.display_name, { exact: true });
  await expect(known).toBeVisible();
  const namedGeometry = await deciderGeometry(known);
  for (const [state, geometry] of Object.entries({ pending: pendingGeometry, unavailable: unavailableGeometry })) {
    expect.soft(geometry.avatarSize, `${state} avatar height`).toBe(namedGeometry.avatarSize);
    expect.soft(Math.abs(geometry.avatarOffset - namedGeometry.avatarOffset), `${state} avatar and text centers`).toBeLessThanOrEqual(PX_TOLERANCE);
    expect.soft(Math.abs(geometry.labelOffset - namedGeometry.labelOffset), `${state} label and value baselines`).toBeLessThanOrEqual(PX_TOLERANCE);
  }
});

test('starts short and clamped Select values at the content left edge', async ({ page }, testInfo) => {
  const path = '/operations/permission-grants';
  const shortName = 'Sample Actor';
  const longName = 'Sample Actor With A Long Display Label For The Permission Grant Dialog';
  const recipients = [
    { name: shortName, clamped: false, capability: 'voc.read', option: 'VOC 조회 · Sample System' },
    { name: longName, clamped: true, capability: 'voc.create', option: 'VOC 등록 · Sample System' },
  ].map((recipient, index) => ({
    ...recipient,
    actor: { id: `d2000000-0000-4000-8000-00000000000${index}`, display_name: recipient.name, role_level: 'user' },
  }));
  await signInAs(page, 'admin');
  await mockFeatureReads(page, path, {
    '/actors': { actors: recipients.map(({ actor }) => ({ ...actor, email: '', actor_type: 'internal_member' })) },
    '/permissions/grants': { items: [] },
    '/permissions/denies': { items: [] },
    '/permission-groups': { items: [] },
  });
  await page.route(`**${FEATURE_API}/permissions/grant-options?*`, route => {
    const actorId = new URL(route.request().url()).searchParams.get('actor_id');
    const recipient = recipients.find(({ actor }) => actor.id === actorId);
    if (!recipient) return route.fulfill({ status: 404 });
    return route.fulfill({ json: {
      recipient: recipient.actor,
      self_policy: 'allowed',
      self_approval_required: false,
      candidates: [{
        capability: recipient.capability,
        managed_system_id: SYSTEM,
        governance_required: false,
        preflight: { state: 'available' },
      }],
    } });
  });
  await page.goto(path);
  await expect(page.getByText('표시할 항목이 없습니다.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '권한 부여', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const trigger = dialog.getByRole('combobox', { name: '대상자', exact: true });
  for (const { name, clamped, option } of recipients) {
    await trigger.click();
    await page.getByRole('option', { name, exact: true }).click();
    await expect(trigger).toHaveText(name);
    await expect(dialog.getByText(option, { exact: true })).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    const geometry = await trigger.evaluate(element => {
      const value = element.querySelector('span')!;
      const line = document.createRange();
      line.selectNodeContents(value);
      const firstLine = line.getClientRects()[0]!;
      const style = getComputedStyle(element);
      const contentLeft = element.getBoundingClientRect().left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
      return {
        offset: firstLine.left - contentLeft,
        clamped: value.scrollHeight > value.clientHeight,
      };
    });
    expect(geometry.clamped).toBe(clamped);
    expect(Math.abs(geometry.offset), `${clamped ? 'clamped' : 'short'} value start`).toBeLessThanOrEqual(PX_TOLERANCE);
  }
  await evidence(page, testInfo, 'clamped-recipient');
});

test('wraps the labels of choices whose text becomes equal inside both people dialogs', async ({ page }, testInfo) => {
  const name = 'SampleMember'.repeat(10);
  const affiliation = 'StudioTeam'.repeat(10);
  const isolated = { userId: 'sample-riley', displayName: 'Riley Chen', affiliation: 'Independent Team' };
  const id = `sample-${'identifier'.repeat(12)}`;
  const directory = ['a', 'b'].map(suffix => ({ userId: id + suffix, displayName: name, affiliation }));
  directory.push(isolated);
  await signInAs(page, 'engineer');
  await page.route('**/src/dev/mock-assembly.tsx*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const directoryDeclaration = /const MOCK_DIRECTORY = \[[\s\S]*?\];/;
    expect(source).toMatch(directoryDeclaration);
    await route.fulfill({
      response,
      body: source.replace(directoryDeclaration, `const MOCK_DIRECTORY = ${JSON.stringify(directory)};`),
    });
  });

  await page.goto(`/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
  await expandQueryBar(page);
  await queryEditor(page).getByRole('button', { name: '저장', exact: true }).click();
  await page.getByRole('menuitem', { name: /새 뷰로 저장|내 복사본으로 저장/ }).click();
  const save = page.getByRole('dialog', { name: '뷰 저장' });
  await save.getByRole('radio', { name: /^메뉴 뷰/ }).click();
  await save.getByLabel('뷰 이름').fill('Sample View');
  await save.getByRole('radio', { name: /^공유 대상 지정/ }).click();
  await save.getByRole('button', { name: '저장', exact: true }).click();

  const sharing = page.getByRole('dialog', { name: '공유 대상' });
  await sharing.getByRole('radio', { name: '사람 지정' }).click();
  const longChoices = ['a', 'b'].map(suffix => `${name} ${affiliation} · ${id}${suffix}`);
  await expectPersonChoicesFit(sharing, '사람 검색', '선택한 사람', isolated, name, longChoices);
  await evidence(page, testInfo, 'share-picker-wrapped-people');

  await sharing.getByRole('radio', { name: '그룹', exact: true }).click();
  await sharing.getByRole('button', { name: '새 그룹 만들기' }).click();
  const group = page.getByRole('dialog', { name: '새 그룹 만들기' });
  await expectPersonChoicesFit(group, '멤버 검색', '선택한 멤버', isolated, name, longChoices);
  await evidence(page, testInfo, 'group-editor-wrapped-people');
});

async function expectPersonChoicesFit(
  dialog: Locator,
  searchName: string,
  selectedName: string,
  isolated: { displayName: string; affiliation: string },
  query: string,
  longChoices: string[],
) {
  const search = dialog.getByLabel(searchName);
  await search.fill(isolated.displayName);
  const shortChoice = `${isolated.displayName} ${isolated.affiliation}`;
  await dialog.getByRole('checkbox', { name: shortChoice, exact: true }).check();
  await search.fill(query);
  for (const text of longChoices) {
    await expectWrappedLabel(dialog, text);
    await dialog.getByRole('checkbox', { name: text, exact: true }).check();
  }

  const selected = dialog.getByRole('list', { name: selectedName });
  await expect(selected.getByRole('listitem')).toHaveCount(longChoices.length + 1);
  await expect(selected.getByRole('button', { name: `${shortChoice} 제거`, exact: true })).toBeVisible();
  await expect.poll(() => selected.evaluate(list => {
    const dialogBounds = list.closest('[role=dialog]')!.getBoundingClientRect();
    const fits = (rect: DOMRect) => rect.left >= dialogBounds.left && rect.right <= dialogBounds.right &&
      rect.top >= dialogBounds.top && rect.bottom <= dialogBounds.bottom;
    return [...list.children].every(item => fits(item.firstElementChild!.getBoundingClientRect()));
  })).toBe(true);

  for (const text of longChoices) {
    const remove = selected.getByRole('button', { name: `${text} 제거`, exact: true });
    const label = remove.locator('..').getByText(text, { exact: true });
    await expect(label).toBeVisible();
    await expect.poll(() => label.evaluate(element => {
      const chip = element.closest('li')!;
      const bounds = chip.getBoundingClientRect();
      const button = chip.querySelector('button')!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()];
      return {
        wraps: new Set(lines.map(rect => rect.top)).size > 1,
        fits: lines.every(rect => rect.left >= bounds.left && rect.right <= button.left &&
          rect.top >= bounds.top && rect.bottom <= bounds.bottom),
      };
    })).toEqual({ wraps: true, fits: true });
  }
}

async function expectWrappedLabel(dialog: Locator, text: string) {
  const list = dialog.getByRole('list', { name: '검색 결과' });
  const label = list.getByText(text, { exact: true });
  await expect(label).toBeVisible();
  await expect.poll(() => label.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lineRects = [...range.getClientRects()];
    const bounds = element.closest('ul')!.getBoundingClientRect();
    return {
      wraps: new Set(lineRects.map(rect => rect.top)).size > 1,
      fits: lineRects.every(rect => rect.left >= bounds.left && rect.right <= bounds.right),
    };
  })).toEqual({ wraps: true, fits: true });
}

test('keeps the small fallback chip centered in the VOC timeline', async ({ page }, testInfo) => {
  const path = '/flow/inbox';
  const at = '2026-07-20T09:00:00.000Z';
  const author = { id: 'd1000000-0000-4000-8000-000000000010', display_name: '', email: '', role_level: 'user', actor_type: 'internal_member' };
  const voc = {
    id: 'd1000000-0000-4000-8000-000000000011',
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
  const entry = {
    id: 'd1000000-0000-4000-8000-000000000012',
    kind: 'reporter_reply',
    actor_id: author.id,
    body_rich_content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sample reply' }] }] },
    created_at: at,
    visibility: 'reporter',
    attachments: [],
  };
  await signInAs(page, 'admin');
  await mockFeatureReads(page, path, {
    '/vocs': { ...EMPTY_PAGE, items: [voc] },
    [`/vocs/${voc.id}`]: {
      ...voc,
      description_rich_content: { type: 'doc', content: [] },
      next_actions: [],
      next_reporter_states: { allowed: [], forbidden: {} },
      linked_execution: { findingRef: null, taskRef: null },
      conversation_timeline: [entry],
      conversation_page: EMPTY_PAGE.page,
      permission_decisions: {},
      attachments: [],
    },
    [`/vocs/${voc.id}/conversation`]: { ...EMPTY_PAGE, items: [entry] },
  });
  let releaseActorLookup!: () => void;
  const actorLookup = new Promise<void>(resolve => { releaseActorLookup = resolve; });
  await page.route(`**${FEATURE_API}/actors?workspace=current`, async route => {
    await actorLookup;
    await route.fulfill({ json: { actors: [author] } });
  });
  const timeline = page.getByRole('tabpanel', { name: '신고자 대화' });
  try {
    await page.goto(path);
    await page.getByText(voc.display_id, { exact: true }).first().click();
    await expectSmallTimelineChip(timeline.getByText('…', { exact: true }));
    await evidence(page, testInfo, 'voc-timeline-pending-avatar');
  } finally {
    releaseActorLookup();
  }
  await expectSmallTimelineChip(timeline.getByText('이름 확인 불가', { exact: true }));
  await evidence(page, testInfo, 'voc-timeline-empty-avatar');
});

async function expectSmallTimelineChip(name: Locator) {
  await expect(name).toBeVisible();
  const geometry = await name.evaluate(element => {
    const circle = element.previousElementSibling!.getBoundingClientRect();
    const label = element.getBoundingClientRect();
    const center = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
    return { size: circle.height, centerOffset: center(label) - center(circle), gap: label.left - circle.right };
  });
  expect(geometry.size).toBe(24);
  expect(geometry.gap).toBe(6);
  expect(Math.abs(geometry.centerOffset)).toBeLessThanOrEqual(PX_TOLERANCE);
}
