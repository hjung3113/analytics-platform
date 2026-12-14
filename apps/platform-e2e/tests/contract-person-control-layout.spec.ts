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
  { kind: 'long Korean', names: ['김', '정', '박', '강', '윤', '이'].map(prefix => prefix + '나래다솜하늘가람한울보람한결다온') },
  { kind: 'long unbroken Latin', names: ['A', 'B', 'C', 'D', 'E', 'F'].map(prefix => prefix + 'SampleMember'.repeat(7)) },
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

test('keeps names and choices whose text becomes equal inside both people dialogs', async ({ page }, testInfo) => {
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
  await expectPersonChoicesFit(sharing, '사람 검색', '선택한 사람', 'share', testInfo);

  await sharing.getByRole('radio', { name: '그룹', exact: true }).click();
  await sharing.getByRole('button', { name: '새 그룹 만들기' }).click();
  const group = page.getByRole('dialog', { name: '새 그룹 만들기' });
  await expectPersonChoicesFit(group, '멤버 검색', '선택한 멤버', 'group', testInfo);
});

async function expectPersonChoicesFit(
  dialog: Locator,
  searchName: string,
  selectedName: string,
  panel: 'share' | 'group',
  testInfo: TestInfo,
) {
  const page = dialog.page();
  const search = dialog.getByLabel(searchName);
  const results = dialog.getByRole('list', { name: '검색 결과' });
  const selected = dialog.getByRole('list', { name: selectedName });

  for (const width of PERSON_DIALOG_WIDTHS) {
    await page.setViewportSize({ width: width.viewport, height: 900 });
    const panelWidth = width[panel];
    await expect.poll(() => dialog.evaluate(element => Math.round(element.getBoundingClientRect().width))).toBe(panelWidth);
    for (const person of PERSON_CASES) {
      const { caseName, displayName, choices } = person;
      const description = `${searchName} / ${width.kind} (${panelWidth}px) / ${caseName}`;
      await test.step(description, async () => {
        await search.fill(displayName);
        const labels = choices.map(({ affiliation, userId }) => {
          const base = affiliation ? `${displayName} ${affiliation}` : displayName;
          const suffix = choices.length > 1 ? ` · ${userId}` : '';
          return { text: base + suffix, suffix };
        });
        for (const { text, suffix } of labels) {
          const row = results.getByRole('checkbox', { name: text, exact: true });
          await expectPersonNotation(row, displayName, text, suffix, `${description} / search row`);
          await row.press('Space');
          const remove = selected.getByRole('button', { name: `${text} 제거`, exact: true });
          await expectPersonNotation(remove, displayName, text, suffix, `${description} / selected chip`);
        }
        if (width.kind === 'normal' && person === PERSON_CASES.at(-1)) {
          await evidence(page, testInfo, `${panel}-wrapped-people`);
        }
        for (const { text } of labels) {
          await selected.getByRole('button', { name: `${text} 제거`, exact: true }).press('Enter');
        }
      });
    }
  }
  await page.setViewportSize({ width: PERSON_DIALOG_WIDTHS[0].viewport, height: 900 });
}

async function expectPersonNotation(
  control: Locator,
  name: string,
  text: string,
  suffix: string,
  description: string,
) {
  const geometry = await control.evaluate((button, { name, text, suffix, tolerance }) => {
    const line = button.parentElement!;
    const item = line.closest('li')!;
    const list = item.parentElement!;
    const lineBounds = line.getBoundingClientRect();
    const itemBounds = item.getBoundingClientRect();
    const listBounds = list.getBoundingClientRect();
    const dialogBounds = list.closest('[role=dialog]')!.getBoundingClientRect();
    const buttonBounds = button.getBoundingClientRect();
    const buttonFirst = button === line.firstElementChild;
    const gap = parseFloat(getComputedStyle(line).columnGap);
    const textLeft = buttonFirst ? buttonBounds.right + gap : lineBounds.left;
    const textRight = buttonFirst ? lineBounds.right : buttonBounds.left - gap;
    const inside = (inner: DOMRect, outer: DOMRect) =>
      inner.left >= outer.left - tolerance && inner.right <= outer.right + tolerance &&
      inner.top >= outer.top - tolerance && inner.bottom <= outer.bottom + tolerance;

    const fragments: { node: Text; start: number; end: number }[] = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let value = '';
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (button.contains(node) || !node.length) continue;
      const start = value.length;
      value += node.data;
      fragments.push({ node, start, end: value.length });
    }

    const nameStyle = getComputedStyle(fragments[0]!.node.parentElement!);
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute; visibility:hidden; white-space:nowrap';
    probe.style.font = nameStyle.font;
    probe.style.letterSpacing = nameStyle.letterSpacing;
    probe.textContent = name;
    line.append(probe);
    const available = list.clientWidth - (itemBounds.width - lineBounds.width) - buttonBounds.width - gap;
    const fitsByItself = probe.getBoundingClientRect().width <= available + tolerance;
    probe.remove();

    const slice = (from: number, to: number) => fragments.flatMap(({ node, start, end }) => {
      if (from >= end || to <= start) return [];
      const range = document.createRange();
      range.setStart(node, Math.max(0, from - start));
      range.setEnd(node, Math.min(end, to) - start);
      return [...range.getClientRects()].filter(rect => rect.width > 0).map(rect => ({ rect, node }));
    });

    const fitsTextBox = ({ rect, node }: ReturnType<typeof slice>[number]) => {
      for (let parent = node.parentElement!; parent !== line; parent = parent.parentElement!) {
        if (getComputedStyle(parent).overflowX !== 'visible' && !inside(rect, parent.getBoundingClientRect())) return false;
      }
      return rect.left >= textLeft - tolerance && rect.right <= textRight + tolerance &&
        rect.top >= lineBounds.top - tolerance && rect.bottom <= lineBounds.bottom + tolerance;
    };

    const nameRects = slice(0, name.length);
    const distinguishingRects = slice(text.length - suffix.length, text.length);
    return {
      text: value,
      fitsByItself,
      nameLines: new Set(nameRects.map(({ rect }) => rect.top)).size,
      nameVisible: nameRects.length > 0 && nameRects.every(fitsTextBox),
      suffixVisible: !suffix || (distinguishingRects.length > 0 && distinguishingRects.every(fitsTextBox)),
      restContained: slice(name.length, text.length).every(fitsTextBox),
      contained: inside(buttonBounds, lineBounds) && inside(lineBounds, itemBounds) &&
        itemBounds.left >= listBounds.left - tolerance && itemBounds.right <= listBounds.right + tolerance &&
        listBounds.left >= dialogBounds.left - tolerance && listBounds.right <= dialogBounds.right + tolerance &&
        line.scrollWidth <= line.clientWidth + tolerance &&
        list.scrollWidth <= list.clientWidth + tolerance,
    };
  }, { name, text, suffix, tolerance: PX_TOLERANCE });

  expect.soft(geometry.text, `${description}: uses the complete notation`).toBe(text);
  if (geometry.fitsByItself) {
    expect.soft(geometry.nameLines, `${description}: name fits by itself and stays on one line`).toBe(1);
    expect.soft(geometry.nameVisible, `${description}: name fits by itself and is fully visible`).toBe(true);
  }
  expect.soft(geometry.suffixVisible, `${description}: distinguishing text stays visible`).toBe(true);
  expect.soft(geometry.restContained && geometry.contained, `${description}: stays inside its box`).toBe(true);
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
