import type { Locator, Page, TestInfo } from '@playwright/test';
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

const PERSON_NAME_CASES = [
  { kind: 'short Korean', names: ['김민수', '정미나', '박하늘', '강민서', '윤도현', '이수현'] },
  { kind: 'long unbroken Korean', names: ['김', '정', '박', '강', '윤', '이'].map(prefix => prefix + '나래다솜하늘가람한울보람한결다온') },
  { kind: 'long unbroken Latin', names: ['A', 'B', 'C', 'D', 'E', 'F'].map(prefix => prefix + 'SampleMember'.repeat(7)) },
  { kind: 'long multi-word Korean', names: ['김', '정', '박', '강', '윤', '이'].map(prefix => `${prefix}하늘 가람나래 다솜한울 보람한결 다온라온 서우윤슬 슬기여울 노을별하 아라바다`) },
  { kind: 'long multi-word Latin', names: ['A', 'B', 'C', 'D', 'E', 'F'].map(initial => `${initial}lexander Christopher Montgomery Sebastian Livingston Wellington Theodore`) },
];
const PERSON_AFFILIATIONS = [
  { kind: 'none', text: '' },
  { kind: 'short', text: 'Independent Team' },
  { kind: 'long', text: 'Research and Development Studio '.repeat(4).trim() },
];
const CHOICE_TEXTS = ['distinct', 'equal'] as const;
const PERSON_CASES = PERSON_NAME_CASES.flatMap(({ kind, names }, nameIndex) =>
  PERSON_AFFILIATIONS.flatMap((affiliation, index) => CHOICE_TEXTS.map((textMatch, choice) => {
    const displayName = names[index * CHOICE_TEXTS.length + choice]!;
    const id = `sample-${nameIndex}-${index}-${choice}` + (kind === 'long unbroken Latin' ? '-' + 'identifier'.repeat(7) : '');
    const caseName = `${kind} / ${affiliation.kind} affiliation / ${textMatch} choice text`;
    const ids = textMatch === 'equal' ? [id + '-a', id + '-b'] : [id];
    const choices = ids.map(userId => ({ userId, displayName, affiliation: affiliation.text }));
    return { caseName, displayName, choices };
  })),
);
const PERSON_DIALOG_WIDTHS = [
  { kind: 'normal', viewport: 1440, share: 512, group: 448 },
  // DialogContent uses w-full up to max-w-lg / max-w-md, with no CSS minimum.
  { kind: 'viewport-limited', viewport: 320, share: 320, group: 320 },
] as const;

async function openPersonSharing(page: Page) {
  const directory = PERSON_CASES.flatMap(({ choices }) => choices);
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
  await page.evaluate(async () => { await document.fonts.ready; });
  return sharing;
}

for (const width of PERSON_DIALOG_WIDTHS) {
  test(`keeps names and choices whose text becomes equal in Share at ${width.viewport}px`, async ({ page }, testInfo) => {
    const sharing = await openPersonSharing(page);
    await expectPersonChoicesFit(sharing, '사람 검색', '선택한 사람', 'share', width, testInfo);
  });

  test(`keeps names and choices whose text becomes equal in Group at ${width.viewport}px`, async ({ page }, testInfo) => {
    const sharing = await openPersonSharing(page);
    await sharing.getByRole('radio', { name: '그룹', exact: true }).click();
    await sharing.getByRole('button', { name: '새 그룹 만들기' }).click();
    const group = page.getByRole('dialog', { name: '새 그룹 만들기' });
    await expectPersonChoicesFit(group, '멤버 검색', '선택한 멤버', 'group', width, testInfo);
  });
}

test('reaches the last selected person and dialog actions using only the keyboard', async ({ page }, testInfo) => {
  const query = 'Sample Member';
  const directory = Array.from({ length: 18 }, (_, index) => ({
    userId: `sample-member-${index + 1}`,
    displayName: `${query} ${index + 1}`,
    affiliation: 'Research and Development Studio for Applied Manufacturing '.repeat(3).trim(),
  }));
  const lockedGroup = {
    group: { id: 'sample-locked', kind: 'custom', name: 'Sample Locked Group', memberCount: directory.length },
    members: directory,
    capabilities: { canView: true, canEditMembers: false, canRename: true, canDelete: false },
  };
  await signInAs(page, 'engineer');
  await page.route('**/src/dev/mock-assembly.tsx*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const directoryDeclaration = /const MOCK_DIRECTORY = \[[\s\S]*?\];/;
    const savedViewsProperty = /^\s*savedViews,$/m;
    expect(source).toMatch(directoryDeclaration);
    expect(source).toMatch(savedViewsProperty);
    await route.fulfill({
      response,
      body: source.replace(directoryDeclaration, `const MOCK_DIRECTORY = ${JSON.stringify(directory)};`)
        // The SDK supports rename-only capability even though the default mock couples the two permissions.
        .replace(savedViewsProperty, `    savedViews: { ...savedViews, listGroups: async () => [${JSON.stringify(lockedGroup)}] },`),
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
  const search = sharing.getByRole('textbox', { name: '사람 검색' });
  expect(await tabTo(search)).toBe(true);
  await page.keyboard.insertText(query);
  const results = sharing.getByRole('list', { name: '검색 결과' }).getByRole('checkbox');
  await expect(results).toHaveCount(directory.length);
  await page.evaluate(async () => { await document.fonts.ready; });
  for (const result of await results.all()) {
    await page.keyboard.press('Tab');
    await expect(result).toBeFocused();
    await page.keyboard.press('Space');
  }

  const last = directory.at(-1)!;
  const lastRemoveName = `${last.displayName} ${last.affiliation} 제거`;
  const selectedPeople = sharing.getByRole('list', { name: '선택한 사람' });
  await expect(selectedPeople.getByRole('listitem')).toHaveCount(directory.length);
  await expectLastChipAndConfirm(selectedPeople, lastRemoveName, sharing.getByRole('button', { name: '공유 대상 저장' }));
  await evidence(page, testInfo, 'share-many-people');

  expect(await tabTo(sharing.getByRole('button', { name: '사람 목록을 그룹으로 저장' }))).toBe(true);
  await page.keyboard.press('Enter');
  const group = page.getByRole('dialog', { name: '새 그룹 만들기' });
  await expect(group.getByRole('textbox', { name: '그룹 이름' })).toBeFocused();
  await page.keyboard.insertText('Sample New Group');
  const selectedMembers = group.getByRole('list', { name: '선택한 멤버' });
  await expect(selectedMembers.getByRole('listitem')).toHaveCount(directory.length);
  await expectLastChipAndConfirm(selectedMembers, lastRemoveName, group.getByRole('button', { name: '그룹 만들기', exact: true }));
  await evidence(page, testInfo, 'group-many-people');
  await page.keyboard.press('Escape');

  expect(await tabTo(sharing.getByRole('radio', { name: '사람 지정' }))).toBe(true);
  await page.keyboard.press('ArrowRight');
  await sharing.getByRole('button', { name: 'Sample Locked Group 편집' }).click();
  const lockedGroupDialog = page.getByRole('dialog', { name: '그룹 편집' });
  const locked = lockedGroupDialog.getByRole('list', { name: '선택한 멤버' });
  await expect(lockedGroupDialog.getByRole('textbox', { name: '그룹 이름' })).toBeFocused();
  await expect(locked.getByRole('listitem')).toHaveCount(directory.length);
  await expect(locked.getByRole('button')).toHaveCount(0);
  await page.keyboard.press('Tab');
  const listFocused = await locked.evaluate(element => element === document.activeElement);
  expect.soft(listFocused, 'read-only members accept Tab focus').toBe(true);
  if (listFocused) {
    await page.keyboard.press('End');
    await expect.poll(() => onscreenGeometry(locked.getByRole('listitem').last())).toEqual({
      insideViewport: true, insideList: true, uncovered: true,
    });
  }
});

async function tabTo(target: Locator) {
  const page = target.page();
  const tabBudget = 300;
  for (let step = 0; step < tabBudget; step += 1) {
    if (await target.evaluate(element => element === document.activeElement)) return true;
    await page.keyboard.press('Tab');
  }
  return false;
}

async function expectLastChipAndConfirm(selected: Locator, removeName: string, confirm: Locator) {
  const lastRemove = selected.getByRole('button', { name: removeName, exact: true });
  expect.soft(await onscreenGeometry(selected.getByRole('listitem').first()), 'first chip at rest').toEqual({
    insideViewport: true, insideList: true, uncovered: true,
  });
  expect(await tabTo(lastRemove), `${removeName} is reachable by Tab`).toBe(true);
  expect.soft(await onscreenGeometry(lastRemove), 'focused remove button and ring').toEqual({
    insideViewport: true, insideList: true, uncovered: true,
  });
  expect.soft(await onscreenGeometry(selected.getByRole('listitem').last()), 'last selected chip').toEqual({
    insideViewport: true, insideList: true, uncovered: true,
  });
  expect(await tabTo(confirm), 'confirmation is reachable by Tab after the last remove button').toBe(true);
  expect.soft(await onscreenGeometry(confirm), 'focused confirmation').toEqual({
    insideViewport: true, insideList: true, uncovered: true,
  });
}

function onscreenGeometry(target: Locator) {
  return target.evaluate(element => {
    const rect = element.getBoundingClientRect();
    // SDK buttons paint a 2px ring with a 2px offset when focused.
    const ring = element.matches('button:focus-visible') ? 4 : 0;
    const list = element.closest('ul');
    const clip = list?.getBoundingClientRect();
    const insideViewport = rect.top >= ring && rect.left >= ring &&
      rect.bottom + ring <= window.innerHeight && rect.right + ring <= window.innerWidth;
    const insideList = !list || !clip || (rect.top >= clip.top + ring && rect.left >= clip.left + ring &&
      rect.bottom + ring <= clip.top + list.clientHeight && rect.right + ring <= clip.left + list.clientWidth);
    const uncovered = [rect.top + rect.height / 2, rect.top + 5, rect.bottom - 5].every(y =>
      [rect.left + rect.width / 2, rect.left + 5, rect.right - 5].every(x =>
        element.contains(document.elementFromPoint(x, y))));
    return { insideViewport, insideList, uncovered };
  });
}

async function expectPersonChoicesFit(
  dialog: Locator,
  searchName: string,
  selectedName: string,
  panel: 'share' | 'group',
  width: (typeof PERSON_DIALOG_WIDTHS)[number],
  testInfo: TestInfo,
) {
  const page = dialog.page();
  const search = dialog.getByLabel(searchName);
  const results = dialog.getByRole('list', { name: '검색 결과' });
  const selected = dialog.getByRole('list', { name: selectedName });

  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: width.viewport, height: 900 });
  const panelWidth = width[panel];
  await expect.poll(() => dialog.evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(panelWidth);
  if (width.kind === 'viewport-limited') {
    await expect.poll(() => dialog.evaluate(element => {
      const { left, right } = element.getBoundingClientRect();
      return left >= 0 && right <= window.innerWidth;
    }), { message: 'dialog fits horizontally inside the viewport' }).toBe(true);
  }

  for (const { caseName, displayName, choices } of PERSON_CASES) {
    const description = `${searchName} / ${width.kind} (${panelWidth}px) / ${caseName}`;
    await test.step(description, async () => {
      await search.fill(displayName);
      const labels = choices.map(({ affiliation, userId }) => {
        const base = affiliation ? `${displayName} ${affiliation}` : displayName;
        const suffix = choices.length > 1 ? ` · ${userId}` : '';
        return base + suffix;
      });
      for (const text of labels) {
        const row = results.getByRole('checkbox', { name: text, exact: true });
        await expectPersonNotation(row, displayName, text, `${description} / search row`);
        await row.press('Space');
        const remove = selected.getByRole('button', { name: `${text} 제거`, exact: true });
        await expectPersonNotation(remove, displayName, text, `${description} / selected chip`);
      }
      if (width.kind === 'normal' && caseName === 'long multi-word Latin / none affiliation / distinct choice text') {
        await evidence(page, testInfo, `${panel}-wrapped-people`);
      }
      for (const text of labels) {
        await selected.getByRole('button', { name: `${text} 제거`, exact: true }).press('Enter');
      }
    });
  }
}

async function expectPersonNotation(control: Locator, name: string, text: string, description: string) {
  const geometry = await control.evaluate((button, { name, text, tolerance }) => {
    const line = button.parentElement!;
    line.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const notation = [...line.children].find(child => child !== button)!;
    const list = line.closest('li')!.parentElement!;
    const scrolls = ['auto', 'scroll'].includes(getComputedStyle(list).overflowY);
    const listTop = list.getBoundingClientRect().top + list.clientTop;
    const listBottom = listTop + list.clientHeight;
    const lineBounds = line.getBoundingClientRect();
    const notationBounds = notation.getBoundingClientRect();
    const buttonBounds = button.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(line).columnGap);
    const buttonFirst = button === line.firstElementChild;
    const left = Math.max(notationBounds.left, buttonFirst ? buttonBounds.right + gap : lineBounds.left);
    const right = Math.min(notationBounds.right, buttonFirst ? lineBounds.right : buttonBounds.left - gap);
    const inside = (rect: DOMRect, bounds: { left: number; right: number; top: number; bottom: number }) =>
      rect.left >= bounds.left - tolerance && rect.right <= bounds.right + tolerance &&
      rect.top >= bounds.top - tolerance && rect.bottom <= bounds.bottom + tolerance;

    const initialScrollTop = list.scrollTop;
    const rowExceedsScrollport = scrolls && lineBounds.height > list.clientHeight;
    const nameStyle = getComputedStyle(notation.firstElementChild!);
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute; visibility:hidden; white-space:nowrap';
    probe.style.font = nameStyle.font;
    probe.style.letterSpacing = nameStyle.letterSpacing;
    probe.textContent = name;
    line.append(probe);
    const available = lineBounds.width - buttonBounds.width - gap;
    const fitsByItself = probe.getBoundingClientRect().width <= available + tolerance;
    probe.remove();

    const walker = document.createTreeWalker(notation, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const nameLines = new Set<number>();
    const hidden: string[] = [];
    const segmenter = new Intl.Segmenter();
    let offset = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const owner = node.parentElement!;
      const clips: { element: HTMLElement; x: boolean; y: boolean }[] = [];
      let visible = getComputedStyle(owner).visibility === 'visible';
      for (let parent: HTMLElement | null = owner; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        visible &&= style.opacity !== '0';
        const x = style.overflowX !== 'visible';
        const y = style.overflowY !== 'visible';
        if (x || y) clips.push({ element: parent, x, y });
      }

      for (const { segment, index } of segmenter.segment(node.data)) {
        // Collapsible spaces have no glyph at the start or end of a wrapped line.
        if (!segment.trim()) continue;
        range.setStart(node, index);
        range.setEnd(node, index + segment.length);
        if (rowExceedsScrollport) {
          const glyph = range.getBoundingClientRect();
          if (glyph.top < listTop - tolerance || glyph.bottom > listBottom + tolerance) {
            list.scrollTop += glyph.top - listTop;
          }
        }
        const scrollOffset = list.scrollTop - initialScrollTop;
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
        if (offset + index < name.length) {
          rects.forEach(rect => nameLines.add(rect.top + scrollOffset));
        }
        const painted = visible && rects.length > 0 && rects.every(rect => {
          const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
          if (!owner.contains(hit) || !inside(rect, { left, right, top: lineBounds.top - scrollOffset, bottom: lineBounds.bottom - scrollOffset })) return false;
          return clips.every(({ element, x, y }) => {
            const bounds = element.getBoundingClientRect();
            const clipLeft = bounds.left + element.clientLeft;
            const clipTop = bounds.top + element.clientTop;
            return inside(rect, {
              left: x ? clipLeft : -Infinity,
              right: x ? clipLeft + element.clientWidth : Infinity,
              top: y ? clipTop : -Infinity,
              bottom: y ? clipTop + element.clientHeight : Infinity,
            });
          });
        });
        if (!painted) hidden.push(segment);
      }
      offset += node.length;
    }

    if (notation.textContent !== text) hidden.push(`expected "${text}", found "${notation.textContent}"`);
    return { fitsByItself, nameLines: nameLines.size, hidden: hidden.join('') };
  }, { name, text, tolerance: PX_TOLERANCE });

  expect.soft(geometry.hidden, `${description}: every notation character is visible`).toBe('');
  if (geometry.fitsByItself) {
    expect.soft(geometry.nameLines, `${description}: name fits and stays on one line`).toBe(1);
  }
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
