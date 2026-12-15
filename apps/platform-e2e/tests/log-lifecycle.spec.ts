import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, forceEndpointOutcome, settledBox, signInAs } from './support';

const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const REQUEST = '14470000-0000-4000-8000-000000000301';
const ATTEMPT = '14470000-0000-4000-8000-000000000401';
const SOURCE_REQUEST = '14470000-0000-4000-8000-000001778301';
const SOURCE_ATTEMPT = '14470000-0000-4000-8000-000001778401';
const SOURCE_FOCUS = '1:184';
const SOURCE_LOCATION = 's3://synthetic/sample-01.log:184';
const SOURCE_LINE = '184 Module 1 End Job-2';
const openRuleSource = { name: /s3:\/\/synthetic\/sample-01\.log:184 원본에서 보기$/ };
const DIAGNOSTIC = 'synthetic-validator:synthetic-long';
const modelNode = 'v/14470000-0000-4000-8000-000000000011/p/14470000-0000-4000-8000-000000000021/m/14470000-0000-4000-8000-000000000001';
const roundPath = `/log-dev/log-model-round/${PROJECT}/${ROUND}`;
const projectPath = `/log-dev/log-model-project/${PROJECT}`;
const projectResults = `${projectPath}?v=1&round=${ROUND}&stage=validate&view=verify`;

async function openRule(page: Page, rule: string) {
  const results = page.getByRole('table', { name: '규칙 결과', exact: true });
  await results.getByRole('button', { name: new RegExp(`^${rule} · .+ 상세 열기$`) }).click();
  return page.getByRole('dialog', { name: '규칙 상세', exact: true });
}

const originalLine = (page: Page) => page.getByRole('dialog', { name: '레코드 상세', exact: true })
  .getByRole('heading', { name: '원문 줄', exact: true }).locator('xpath=..');

type RoundFixture = {
  id: string;
  projectId: string;
  sampleSet: { files: { fileRef: string; order: number; sha256: string }[] };
};
type PendingRoundReads = {
  arm(): void;
  armGate(): void;
  waiting(name: string): boolean;
  release(name: string): void;
};

async function installRoundScrollFixture(page: Page) {
  await page.route('**/src/dev/mock-assembly.tsx*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    // Use the app's normal mock endpoints. Gate delivery independently of the real Close action.
    await route.fulfill({ response, body: source + '\nwindow.installRoundScrollFixture(MOCK_ENDPOINTS, MOCK_ACTIONS);' });
  });
  await page.addInitScript(({ roundId, projectId, requestId }) => {
    type Input = { params: Record<string, unknown>; signal?: AbortSignal };
    type Endpoint = { spec: { id: string }; handle(input: Input): unknown };
    type Action = {
      spec: { id: string; invalidates: Endpoint['spec'][] };
      handle(input: unknown): unknown;
      handleAsync?: (input: unknown) => Promise<unknown>;
    };
    const browser = window as unknown as {
      installRoundScrollFixture(endpoints: Endpoint[], actions: Action[]): void;
      roundReads: PendingRoundReads;
    };
    browser.installRoundScrollFixture = (endpoints, actions) => {
      const gates = new Map<string, Set<() => void>>();
      async function wait(name: string, signal?: AbortSignal) {
        const pending = gates.get(name);
        if (!pending) return;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) { reject(signal.reason); return; }
          const release = () => { signal?.removeEventListener('abort', abort); resolve(); };
          const abort = () => { pending.delete(release); reject(signal?.reason); };
          pending.add(release);
          signal?.addEventListener('abort', abort, { once: true });
        });
      }
      const refresh = [
        ['roundWorkspace', 'projectId', projectId],
        ['roundDetail', 'roundId', roundId],
        ['requests', 'roundId', roundId],
        ['requestDetail', 'requestId', requestId],
      ] as const;
      const relatedSpecs = refresh.map(([name, key, target]) => {
        const endpoint = endpoints.find(row => row.spec.id === `logLifecycle.${name}`)!;
        const original = endpoint.handle;
        endpoint.handle = async input => {
          const data = await original(input);
          if (input.params[key] !== target) return data;
          await wait(name, input.signal);
          if (name !== 'roundDetail') return data;
          const round = data as RoundFixture;
          if (round?.id !== roundId || round.projectId !== projectId) return data;
          const files = [...round.sampleSet.files];
          const template = files[0]!;
          for (let index = 1; index <= 20; index++) {
            files.push({ ...template, order: files.length + 1, fileRef: `synthetic-round-sample-${index}.log` });
          }
          return { ...round, sampleSet: { ...round.sampleSet, files } };
        };
        return endpoint.spec;
      });
      browser.roundReads = {
        arm() {
          // Include an independent Request refresh in the same cycle, once the app is mounted.
          const close = actions.find(action => action.spec.id === 'logLifecycle.roundClose')!;
          close.spec.invalidates = [...close.spec.invalidates, ...relatedSpecs.filter(spec =>
            spec.id === 'logLifecycle.requests' || spec.id === 'logLifecycle.requestDetail')];
          for (const [name] of refresh) gates.set(name, new Set());
        },
        armGate() {
          const gate = actions.find(action => action.spec.id === 'logLifecycle.gateDecide')!;
          // Simulate the linked request refreshing during the same cycle as the Round.
          const exactRequest = relatedSpecs.find(spec => spec.id === 'logLifecycle.requestDetail')!;
          gate.spec.invalidates = [...gate.spec.invalidates, exactRequest];
          const original = gate.handleAsync ?? gate.handle;
          gate.handleAsync = async input => {
            await wait('gateDecide');
            return original(input);
          };
          gates.set('gateDecide', new Set());
          gates.set('requestDetail', new Set());
        },
        waiting: name => (gates.get(name)?.size ?? 0) > 0,
        release(name) {
          const pending = gates.get(name);
          gates.delete(name);
          pending?.forEach(release => release());
        },
      };
    };
  }, { roundId: ROUND, projectId: PROJECT, requestId: REQUEST });
}

test.describe('log-lifecycle screens (06 §6·§12·§17·§22)', () => {
  test('opens legacy Round links in the project and preserves address state', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    const selection = `request=${REQUEST}&attempt=${ATTEMPT}&view=history&node=${encodeURIComponent(modelNode)}`;
    for (const path of [roundPath, `/log/models/${PROJECT}/rounds/${ROUND}`]) {
      await page.goto('/log-dev/log-models?v=1');
      await expect(page.getByRole('table', { name: '모델 목록' })).toBeVisible();
      const before = page.url();
      await page.goto(`${path}?v=1&${selection}`);
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND && url.searchParams.get('attempt') === ATTEMPT);
      await expect(page.getByRole('table', { name: '차수 검증 실행 요청' })).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(before);
    }
    await page.goto(`${projectPath}?v=1&round=${ROUND}&stage=validate&${selection}`);
    await expect(page.getByRole('tab', { name: '설정·이력' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('table', { name: '차수 검증 실행 요청' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('table', { name: '차수 검증 실행 요청' })).toBeVisible();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
      url.searchParams.get('attempt') === ATTEMPT && url.searchParams.get('node') === modelNode);
    await evidence(page, testInfo, 'project-round-history-after-reload');
  });

  test('restores the original record drawer at the linked file and line', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto(`${projectResults}&request=${SOURCE_REQUEST}&attempt=${SOURCE_ATTEMPT}`);
    const rule = await openRule(page, 'RULE-001');
    await rule.getByRole('button', openRuleSource).first().click();
    const selected = (url: URL) => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
      url.searchParams.get('request') === SOURCE_REQUEST && url.searchParams.get('attempt') === SOURCE_ATTEMPT &&
      url.searchParams.get('view') === 'source' && url.searchParams.get('sourceFocus') === SOURCE_FOCUS &&
      url.searchParams.get('sourceDrawer') === 'record';
    await expect(page).toHaveURL(selected);
    const record = page.getByRole('dialog', { name: '레코드 상세', exact: true });
    await expect(record.getByRole('region', { name: '레코드 상세' }).getByText(SOURCE_LOCATION, { exact: true })).toBeVisible();
    await expect(originalLine(page)).toContainText(SOURCE_LINE);
    await page.reload();
    await expect(page).toHaveURL(selected);
    await expect(originalLine(page)).toContainText(SOURCE_LINE);
    const sequence = page.getByRole('tablist', { name: '로그 보기' }).getByRole('tab', { name: '시퀀스', exact: true });
    await sequence.click();
    await expect(sequence).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(url => selected(url) && url.searchParams.get('sourceTab') === 'sequence');
    await expect(record.getByRole('region', { name: '레코드 상세' }).getByText(SOURCE_LOCATION, { exact: true })).toBeVisible();
    await expect(originalLine(page)).toContainText(SOURCE_LINE);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await evidence(page, testInfo, 'project-round-source-record-after-reload');
    await record.getByRole('button', { name: '상세 닫기' }).click();
    await expect(page).toHaveURL(url => !url.searchParams.has('sourceFocus') && !url.searchParams.has('sourceDrawer'));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(url => selected(url) && url.searchParams.get('sourceTab') === 'sequence');
    await expect(originalLine(page)).toContainText(SOURCE_LINE);
    await expect(page.getByRole('dialog')).toHaveCount(1);
  });

  test('drills a rule to its diagnosis and exact Source line without stacking drawers', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${projectResults}&request=${SOURCE_REQUEST}&attempt=${SOURCE_ATTEMPT}`);
    const rule = await openRule(page, 'RULE-001');
    const ruleId = new URL(page.url()).searchParams.get('rule');
    expect(ruleId).toBeTruthy();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await rule.getByRole('button', { name: '이 규칙의 진단 보기', exact: true }).click();

    const diagnosis = page.getByRole('region', { name: '진단', exact: true });
    const detail = diagnosis.getByTestId('diagnostic-detail-frame');
    const assertDiagnosis = async () => {
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
        url.searchParams.get('request') === SOURCE_REQUEST && url.searchParams.get('attempt') === SOURCE_ATTEMPT &&
        url.searchParams.get('view') === 'diagnostics' && url.searchParams.get('diagnosticRule') === ruleId && !url.searchParams.has('rule'));
      await expect(detail.getByRole('heading', { name: '이벤트 간격 차이', exact: true })).toBeVisible();
      await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toBeVisible();
      await expect(page.getByRole('table', { name: '사람 등록 항목', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(diagnosis).toBeFocused();
    };
    await assertDiagnosis();
    await evidence(page, testInfo, 'project-stacked-rule-diagnosis');
    await detail.getByRole('button', { name: '원본에서 보기', exact: true }).click();
    const assertSource = async () => {
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('attempt') === SOURCE_ATTEMPT &&
        url.searchParams.get('view') === 'source' && url.searchParams.get('sourceFocus') === SOURCE_FOCUS &&
        url.searchParams.get('sourceDrawer') === 'record');
      await expect(originalLine(page)).toContainText(SOURCE_LINE);
      await expect(page.getByRole('dialog')).toHaveCount(1);
    };
    await assertSource();
    await page.reload();
    await assertSource();
    await page.goBack();
    await assertDiagnosis();
    await page.goBack();
    await expect(rule.getByRole('button', { name: '이 규칙의 진단 보기' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
  });

  test('mismatched Source evidence stays on the earlier attempt on both Round addresses', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    for (const path of [`${roundPath}?v=1&view=verify`, projectResults]) {
      await page.goto(`${path}&request=${REQUEST}&attempt=${ATTEMPT}`);
      const drawer = await openRule(page, 'SEQ-002');
      await expect(drawer.getByText('원본 해시 불일치', { exact: true })).toBeVisible();
      await expect(drawer.getByText('s3://synthetic/sample-01.log:185', { exact: true })).toBeVisible();
      await expect(drawer.getByRole('button', { name: /원본에서 보기$/ })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '원문 줄', exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(url => url.searchParams.get('request') === REQUEST &&
        url.searchParams.get('attempt') === ATTEMPT && !url.searchParams.has('sourceFocus') && !url.searchParams.has('sourceDrawer'));
    }
    await evidence(page, testInfo, 'project-round-earlier-attempt-source-mismatch');
  });

  for (const outcome of ['empty', 'forbidden'] as const) {
    test(`project Source keeps the requested record unavailable when the exact read is ${outcome}`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.goto(`${projectResults}&request=${SOURCE_REQUEST}&attempt=${SOURCE_ATTEMPT}`);
      const rule = await openRule(page, 'RULE-001');
      await forceEndpointOutcome(page, 'logExplorer.window', outcome);
      await rule.getByRole('button', openRuleSource).first().click();
      const record = page.getByRole('dialog', { name: '레코드 상세', exact: true });
      const message = outcome === 'empty' ? '조건에 맞는 결과가 없습니다' : '권한 철회 · 원문을 열 수 없습니다.';
      await expect(record.getByText(message, { exact: true })).toBeVisible();
      await expect(record.locator('[aria-busy="true"]')).toHaveCount(0);
      await expect(record.getByRole('heading', { name: '원문 줄', exact: true })).toHaveCount(0);
      await expect(record.getByRole('region', { name: '레코드 상세' }).getByText(SOURCE_LOCATION, { exact: true })).toBeVisible();
      await expect(page).toHaveURL(url => url.searchParams.get('round') === ROUND &&
        url.searchParams.get('request') === SOURCE_REQUEST && url.searchParams.get('attempt') === SOURCE_ATTEMPT &&
        url.searchParams.get('sourceFocus') === SOURCE_FOCUS && url.searchParams.get('sourceDrawer') === 'record');
      await evidence(page, testInfo, `project-round-source-${outcome}`);
    });
  }

  test('restores the same exact diagnostic on both Round addresses after reload and Source Back', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    for (const path of [`${roundPath}?v=1`, `${projectPath}?v=1&round=${ROUND}&stage=validate`]) {
      await page.goto(`${path}&view=diagnostics&request=${REQUEST}&attempt=${ATTEMPT}&diagnostic=${encodeURIComponent(DIAGNOSTIC)}`);
      const detail = page.getByTestId('diagnostic-detail-frame');
      const assertDiagnostic = async () => {
        await expect(detail.getByRole('heading', { name: '시도 전체 분석 · 긴 설명', exact: true })).toBeVisible();
        await expect(detail.getByRole('table', { name: '합성 16열 표', exact: true })).toBeVisible();
        await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
          url.searchParams.get('request') === REQUEST && url.searchParams.get('attempt') === ATTEMPT &&
          url.searchParams.get('diagnostic') === DIAGNOSTIC && url.searchParams.get('view') === 'diagnostics');
      };
      await assertDiagnostic();
      await page.reload();
      await assertDiagnostic();
      await detail.getByRole('button', { name: '원본에서 보기', exact: true }).click();
      await expect(originalLine(page)).toContainText(SOURCE_LINE);
      await expect(page).toHaveURL(url => url.searchParams.get('view') === 'source' && url.searchParams.get('sourceFocus') === SOURCE_FOCUS);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await page.goBack();
      await assertDiagnostic();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await evidence(page, testInfo, 'project-round-exact-diagnostic-after-source-back');
  });

  for (const { label, pathname, role, name, item, returns } of [
    { label: 'Development work', pathname: '/log-dev/log-start-board', role: 'admin', name: /VF-002 · 결함 후보 · 검사/, item: 'VF-002', returns: true },
    { label: 'VF queue', pathname: '/log-dev/log-my-queue', role: 'engineer', name: '로그 검증 항목 VF-002 열기', item: 'VF-002', returns: true },
    { label: 'Defects', pathname: '/log-dev/log-defects', role: 'engineer', name: '로그 검증 항목 VF-001 열기', item: 'VF-001', returns: false },
  ] as const) {
    test(`opens the canonical Project Round address from every producer (${label})`, async ({ page }, testInfo) => {
      await signInAs(page, role);
      await page.goto(pathname);
      const link = page.getByRole('link', { name }).first();
      await expect(link).toBeVisible();
      const produced = new URL((await link.getAttribute('href'))!, page.url());
      expect(produced.pathname).toBe(projectPath);
      expect(Object.fromEntries(produced.searchParams)).toMatchObject({
        round: ROUND, stage: 'review', view: 'vf-review', request: REQUEST, attempt: ATTEMPT, vfItem: item,
      });
      await link.click();
      const drawer = page.getByRole('dialog', { name: item, exact: true });
      await drawer.getByRole('link', { name: item, exact: true }).click();
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
        url.searchParams.get('request') === REQUEST && url.searchParams.get('attempt') === ATTEMPT);
      const returnTo = new URL(page.url()).searchParams.get('returnTo');
      if (returns) expect(returnTo).toContain(pathname);
      else expect(returnTo).toBeNull();
      if (returns) await expect(page.locator('[data-return-row]').getByRole('link')).not.toHaveText('← 이전 화면으로 돌아가기');
      const destination = page.url();
      await page.reload();
      await expect(page).toHaveURL(destination);
      await expect(drawer.getByRole('region', { name: '로그 검증 근거' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      const back = page.locator('[data-return-row]').getByRole('link');
      if (returnTo) await expect(back).toHaveAttribute('href', returnTo);
      else await expect(back).toHaveCount(0);
      await evidence(page, testInfo, `project-round-item-from-${pathname.split('/').at(-1)}`);
      await drawer.getByRole('button', { name: '상세 닫기', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
        url.searchParams.get('stage') === 'review' && url.searchParams.get('view') === 'vf-review' &&
        url.searchParams.get('request') === REQUEST && url.searchParams.get('attempt') === ATTEMPT &&
        !url.searchParams.has('vfItem') && url.searchParams.get('returnTo') === returnTo);
      const content = page.getByRole('main').locator('[data-platform-page-content]');
      await expect(content).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(content.locator(':focus')).toHaveCount(1);
      if (returnTo) {
        await back.press('Enter');
        const expected = new URL(returnTo, produced.origin);
        await expect(page).toHaveURL(url => url.pathname === expected.pathname &&
          [...expected.searchParams].every(([key, value]) => url.searchParams.get(key) === value));
      } else await expect(back).toHaveCount(0);
    });
  }

  test('model navigation and validation request links restore the Round on the project address', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-models');
    await page.getByRole('button', { name: 'ETCH-300', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath);
    await page.getByRole('button', { name: '로그', exact: true }).click();
    await page.getByRole('button', { name: '차수 상세', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND && url.searchParams.get('view') === 'verify');
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toBeVisible();

    await page.goto(`/log-dev/log-validation-requests?request=${REQUEST}`);
    await page.getByRole('button', { name: '차수 결과 열기' }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND && url.searchParams.get('request') === REQUEST);
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toBeVisible();
    await expect(page).toHaveURL(url => url.searchParams.get('request') === REQUEST && url.searchParams.get('attempt') === ATTEMPT);
    await evidence(page, testInfo, 'project-round-from-validation-request');
  });

  test('standalone Round keeps its Main scroll range during a protected re-read', async ({ page }, testInfo) => {
    await installRoundScrollFixture(page);
    await signInAs(page, 'admin');
    // Keep the old inbound address and all frame checks while testing the new scroll owner.
    await page.goto(`${roundPath}?request=${REQUEST}&attempt=${ATTEMPT}&view=history`);
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND);
    const main = page.getByRole('main');
    const workbench = main.getByTestId('result-first-workbench');
    const history = main.getByRole('tab', { name: '설정·이력' });
    const requestTable = main.getByRole('table', { name: '차수 검증 실행 요청' });
    await expect(history).toHaveAttribute('aria-selected', 'true');
    await expect(requestTable).toBeVisible();
    await expect(main.getByText(/synthetic-round-sample-\d+\.log/)).toHaveCount(20);

    await main.getByRole('button', { name: '차수 종료', exact: true }).click();
    const close = page.getByRole('dialog', { name: '차수 종료' });
    const submit = close.getByRole('button', { name: '차수 종료', exact: true });
    await expect(submit).toBeEnabled();
    const port = await main.elementHandle();
    const answer = await workbench.elementHandle();
    const metrics = () => port.evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight }));
    await port.evaluate(el => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2); });
    const before = await metrics();
    expect(before.top).toBeGreaterThan(0);
    expect(before.height - before.client).toBeGreaterThan(0);

    const frames = await port.evaluateHandle((el, original) => {
      let phase = 'outer pending';
      const samples: { phase: string; top: number; range: number; client: number; samePort: boolean; sameAnswer: boolean; accessibleTabs: number }[] = [];
      const sample = () => samples.push({
        phase, top: el.scrollTop, range: el.scrollHeight - el.clientHeight, client: el.clientHeight,
        samePort: el.isConnected && el.ownerDocument.querySelector('main') === el,
        sameAnswer: original.isConnected && el.querySelector('[data-testid="result-first-workbench"]') === original,
        accessibleTabs: [...original.querySelectorAll('[role="tab"]')].filter(tab =>
          tab.getClientRects().length && !tab.closest('[hidden],[inert],[aria-hidden="true"]')).length,
      });
      const observer = new ResizeObserver(sample);
      observer.observe(el);
      let animation: number;
      const frame = () => { sample(); animation = requestAnimationFrame(frame); };
      animation = requestAnimationFrame(frame);
      return {
        mark(next: string) { phase = next; },
        stop() { cancelAnimationFrame(animation); observer.disconnect(); return samples; },
      };
    }, answer);
    const release = (name: string) => page.evaluate(id =>
      (window as unknown as { roundReads: PendingRoundReads }).roundReads.release(id), name);
    const waitForRead = (name: string) => page.waitForFunction(id =>
      (window as unknown as { roundReads: PendingRoundReads }).roundReads.waiting(id), name, { timeout: 10_000 });
    const observeFrames = () => page.evaluate(() =>
      new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    const accessible = [];
    let held: Awaited<ReturnType<typeof metrics>>;
    let heldAnswer: { mounted: boolean; hidden: boolean };
    let sampled: Awaited<ReturnType<typeof stopSamples>>;
    function stopSamples() { return frames.evaluate(recording => recording.stop()); }
    try {
      await page.evaluate(() => (window as unknown as { roundReads: PendingRoundReads }).roundReads.arm());
      await submit.click();
      await Promise.all(['roundWorkspace', 'roundDetail', 'requests', 'requestDetail'].map(waitForRead));
      await frames.evaluate(recording => recording.mark('outer held'));
      await observeFrames();
      held = await metrics();
      heldAnswer = await answer.evaluate(el => ({ mounted: el.isConnected, hidden: !!el.closest('[hidden][inert]') }));
      accessible.push(await history.count());
      await evidence(page, testInfo, 'round-main-held');

      await frames.evaluate(recording => recording.mark('Round and Request pending'));
      await release('roundWorkspace');
      await observeFrames();
      accessible.push(await history.count());

      await frames.evaluate(recording => recording.mark('both children pending'));
      await release('roundDetail');
      await observeFrames();
      await evidence(page, testInfo, 'round-main-children-held');
      accessible.push(await history.count());

      await frames.evaluate(recording => recording.mark('exact Request pending'));
      await release('requests');
      await observeFrames();
      await evidence(page, testInfo, 'round-main-exact-request-held');
      accessible.push(await history.count());

      await frames.evaluate(recording => recording.mark('reveal'));
      await release('requestDetail');
      await expect(history).toBeVisible();
      await expect(requestTable).toBeVisible();
      await expect(main.getByRole('combobox', { name: '차수 목록', exact: true })).toContainText('3차 종료');
      await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND
        && url.searchParams.get('request') === REQUEST && url.searchParams.get('attempt') === ATTEMPT);
      await expect(main.getByRole('button', { name: '차수 종료', exact: true })).toHaveCount(0);
      await evidence(page, testInfo, 'round-main-revealed');
    } finally {
      sampled = await stopSamples();
      await testInfo.attach('round-main-frames', { body: JSON.stringify({ before, sampled }, null, 2), contentType: 'application/json' });
    }
    for (const phase of ['outer held', 'Round and Request pending', 'both children pending', 'exact Request pending', 'reveal']) {
      expect(sampled.some(frame => frame.phase === phase), phase).toBe(true);
    }
    expect.soft(sampled.filter(frame => frame.range <= 0), 'collapsed frames').toEqual([]);
    // After the fresh closed answer is visible it has fewer actions and can lay out at its own height.
    // Until then, including any concealed frames after the last release, Main keeps its original range.
    expect.soft(sampled.filter(frame => !(frame.phase === 'reveal' && frame.accessibleTabs > 0)
      && Math.abs(frame.range - (before.height - before.client)) > 1), 'changed scroll range before reveal').toEqual([]);
    expect.soft(sampled.filter(frame => Math.abs(frame.top - before.top) > 1 || frame.client !== before.client
      || !frame.samePort || !frame.sameAnswer), 'changed scroll offset or identity').toEqual([]);
    expect.soft(sampled.filter(frame => !['outer pending', 'reveal'].includes(frame.phase) && frame.accessibleTabs > 0),
      'accessible old tabs during held reads').toEqual([]);
    expect.soft(heldAnswer).toEqual({ mounted: true, hidden: true });
    expect.soft(accessible).toEqual([0, 0, 0, 0]);
    expect(Math.abs(held.height - before.height)).toBeLessThanOrEqual(1);
    expect(held.client).toBe(before.client);
    expect(Math.abs(held.top - before.top)).toBeLessThanOrEqual(1);
    await expect.poll(async () => Math.abs((await metrics()).top - before.top), { timeout: 3_000 }).toBeLessThanOrEqual(1);
    expect(await main.evaluate((el, previous) => el === previous, port)).toBe(true);
    expect(await workbench.evaluate((el, previous) => el === previous, answer)).toBe(true);
  });

  test('sidebar hierarchy expands vendor, process and model and opens its registered project target', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-models');
    const hierarchy = page.getByRole('group', { name: '모델 계층' });
    await hierarchy.getByRole('button', { name: '한빛설비 펼치기' }).click();
    await hierarchy.getByRole('button', { name: '식각 펼치기', exact: true }).click();
    await hierarchy.getByRole('button', { name: '식각 모델 펼치기' }).click();
    await expect(hierarchy.getByRole('link', { name: '3.2.1', exact: true })).toBeVisible();
    await hierarchy.getByRole('link', { name: '식각 모델', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/log-dev/log-model-project/${PROJECT}`));
    await expect(hierarchy.getByRole('treeitem', { name: '식각 모델', exact: true })).toHaveAttribute('aria-current', 'location');
    expect(new URL(page.url()).searchParams.get('node')).toBe(modelNode);
    await page.reload();
    await expect(hierarchy.getByRole('treeitem', { name: '식각 모델', exact: true })).toHaveAttribute('aria-current', 'location');
    await page.getByRole('button', { name: '로그', exact: true }).click();
    await page.getByRole('button', { name: '차수 상세', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND);
    expect(new URL(page.url()).searchParams.get('node')).toBe(modelNode);
    await expect(hierarchy.getByRole('treeitem', { name: '식각 모델', exact: true })).toHaveAttribute('aria-current', 'location');
    await evidence(page, testInfo, 'model-hierarchy-project');
  });

  test('tab return keeps the hierarchy and favorites position before the reply', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.clock.install();
    await page.goto('/log-dev/log-models');
    const sidebar = page.getByRole('complementary').filter({ has: page.getByRole('group', { name: '모델 계층' }) });
    const hierarchy = sidebar.getByRole('group', { name: '모델 계층' });
    const rows = hierarchy.getByRole('tree');
    const vendor = hierarchy.getByRole('link', { name: '한빛설비', exact: true });
    const process = hierarchy.getByRole('link', { name: '식각', exact: true });
    await hierarchy.getByRole('button', { name: '한빛설비 펼치기' }).click();
    await expect(process).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: '화면을 즐겨찾기에 추가', exact: true }).click();
    const favorites = sidebar.getByRole('region', { name: '즐겨찾기', exact: true }).getByRole('link');
    const recent = sidebar.getByRole('region', { name: '최근 방문', exact: true }).getByRole('link').first();
    await Promise.all([vendor, process, favorites, recent].map(row => expect(row).toBeVisible()));
    const before = await Promise.all([vendor, process, favorites, recent].map(settledBox));
    const names = () => hierarchy.getByRole('treeitem').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')));
    const beforeNames = await names();
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 100);
    await page.clock.setSystemTime(now + 31_000);
    await page.evaluate(() => {
      for (const state of ['hidden', 'visible']) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      window.dispatchEvent(new Event('focus'));
    });
    // Let React commit the return while the mock reply timer is still held.
    await page.clock.runFor(32);
    await expect(rows).toHaveAttribute('aria-busy', 'true');
    expect(await names()).toEqual(beforeNames);
    expect(await Promise.all([vendor, process, favorites, recent].map(row => row.boundingBox()))).toEqual(before);
    await evidence(page, testInfo, 'hierarchy-retained-pending');
    await page.clock.resume();
    await expect(rows).not.toHaveAttribute('aria-busy', 'true');

    // The mock control publishes a server revision. Change the scenario after the return position check.
    await forceEndpointOutcome(page, 'logLifecycle.hierarchy', 'forbidden');
    await expect(hierarchy.getByText('이 Scope에 접근 권한이 없습니다')).toBeVisible();
    await expect(hierarchy.getByRole('treeitem')).toHaveCount(0);
    await evidence(page, testInfo, 'hierarchy-refusal-settled');
  });

  test('fresh filter deep link restores the current process and vendor ancestor', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-models?vendorId=14470000-0000-4000-8000-000000000011&processId=14470000-0000-4000-8000-000000000021');
    const hierarchy = page.getByRole('group', { name: '모델 계층' });
    await expect(hierarchy.getByRole('treeitem', { name: '식각', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(hierarchy.getByRole('treeitem', { name: '한빛설비', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await evidence(page, testInfo, 'model-hierarchy-filter-restored');
  });

  test('fresh project SW deep link restores the exact selected node', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    const node = `${modelNode}/s/14470000-0000-4000-8000-000000000031`;
    await page.goto(`/log-dev/log-model-project/${PROJECT}?node=${encodeURIComponent(node)}`);
    const hierarchy = page.getByRole('group', { name: '모델 계층' });
    await expect(hierarchy.getByRole('treeitem', { name: '3.2.1', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(hierarchy.getByRole('treeitem', { name: '식각 모델', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('log-model-project').getByText('SW 3.2.1', { exact: true })).toBeVisible();
    await evidence(page, testInfo, 'model-hierarchy-sw-restored');
  });

  test('model table opens its stable development project and Round; the Gate form opens in the right detail slot at both desktop widths', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-models');
    await expect(page.getByRole('table', { name: '모델 목록' })).toBeVisible();
    await page.getByRole('button', { name: 'ETCH-300', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/log-dev/log-model-project/${PROJECT}`));
    await page.getByRole('button', { name: '로그', exact: true }).click();
    await page.getByRole('button', { name: '차수 상세', exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND);
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Gate 결정', exact: true }).click();
    const gate = page.getByRole('dialog', { name: 'Gate 결정' });
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const gateBox = await settledBox(gate);
      const rulesBox = await page.getByRole('table', { name: '규칙 결과', exact: true }).boundingBox();
      expect(rulesBox).not.toBeNull(); expect(gateBox).not.toBeNull();
      expect(gateBox!.x).toBeGreaterThan(rulesBox!.x);
      expect(gateBox!.x + gateBox!.width).toBeLessThanOrEqual(width);
      await evidence(page, testInfo, `round-gate-${width}`);
    }
  });

  test('linked Project Gate keeps its drawer and keyboard focus during exact request reproof', async ({ page }) => {
    await installRoundScrollFixture(page);
    await signInAs(page, 'admin');
    const address = `${projectPath}?v=1&round=${ROUND}&stage=review&view=gate&request=${REQUEST}&attempt=${ATTEMPT}`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(address);
    const gate = page.getByRole('dialog', { name: 'Gate 결정', exact: true });
    const close = gate.getByRole('button', { name: '상세 닫기' });
    const reason = gate.getByRole('textbox', { name: /사유/ });
    await gate.locator('[role="radio"][value="rejected"]').click();
    await reason.fill('Synthetic Gate reproof');
    const admittedUrl = page.url();
    const drawerNode = await gate.elementHandle();
    const reasonNode = await reason.elementHandle();
    const waitForRead = (name: string) => expect.poll(() => page.evaluate(id =>
      (window as unknown as { roundReads: PendingRoundReads }).roundReads.waiting(id), name), { timeout: 10_000 }).toBe(true);
    const release = (name: string) => page.evaluate(id =>
      (window as unknown as { roundReads: PendingRoundReads }).roundReads.release(id), name);
    try {
      await page.evaluate(() => (window as unknown as { roundReads: PendingRoundReads }).roundReads.armGate());
      await gate.getByRole('button', { name: 'Gate 결정 기록', exact: true }).click();
      const confirmation = page.getByRole('alertdialog', { name: 'Gate 결정 기록' });
      await confirmation.getByRole('button', { name: '기록', exact: true }).click();
      await waitForRead('gateDecide');
      await close.focus();
      await expect(close).toBeFocused();
      await release('gateDecide');
      await waitForRead('requestDetail');
      await expect.poll(() => reasonNode.evaluate(el => el.isConnected && !!el.closest('[hidden][inert]'))).toBe(true);
      await expect(close).toBeFocused();
      expect(await gate.evaluate((el, previous) => el === previous, drawerNode)).toBe(true);
      await release('requestDetail');
      await expect(reason).toBeVisible();
      await expect(gate.getByText('Gate 결정을 기록했습니다.', { exact: true })).toBeVisible();
      await expect(close).toBeFocused();
      expect(await reason.evaluate((el, previous) => el === previous, reasonNode)).toBe(true);
      await expect(page).toHaveURL(admittedUrl);
    } finally {
      await release('gateDecide');
      await release('requestDetail');
    }
  });

  test('Round item renders a persisted bold activity comment', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(roundPath);
    const issues = page.getByRole('region', { name: '사람 등록 항목' });
    await issues.getByRole('button', { name: '종료 이벤트 순서 확인 필요' }).click();
    const drawer = page.getByRole('dialog', { name: /VI-\d+.*종료 이벤트 순서 확인 필요/ });
    await expect(drawer.getByRole('heading', { name: '속성' })).toBeVisible();
    const activity = drawer.getByRole('region', { name: '대화', exact: true });
    await expect(activity.getByRole('radiogroup').getByRole('radio')).toHaveText(['전체', '댓글', '이력', '첨부']);
    const editor = activity.getByRole('textbox', { name: '댓글 작성' });
    const message = `Synthetic bold comment ${Date.now()}`;
    await editor.click();
    await editor.press('ControlOrMeta+b');
    await page.keyboard.insertText(message);
    await activity.getByRole('button', { name: '댓글 남기기' }).click();
    await expect(editor).toHaveText('');
    await expect(editor).toBeFocused();
    await expect(page.getByText('댓글을 남겼습니다.', { exact: true })).toBeVisible();
    await expect(activity.getByRole('listitem').last().locator('strong')).toHaveText(message);
    await evidence(page, testInfo, 'round-item-rich-comment');
  });

  test('Round «원본/시퀀스» tab (#1475): same body as 로그 탐색, read-only, opened from a rule result line', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(roundPath);
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Gate 결정', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /상세 열기$/ }).first().click();
    await page.getByRole('button', { name: '원본에서 보기' }).first().click();
    await expect(page).toHaveURL(/view=source/);
    await expect(page).toHaveURL(/sourceFocus=1%3A18\d\b/);
    await expect(page.getByRole('table', { name: '원본 이벤트 목록' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '레코드 상세', exact: true })).toBeVisible();
    // The selected line's own text comes from the Source read for this Round's file (not only the drawer frame).
    const line = new URL(page.url()).searchParams.get('sourceFocus')!.split(':')[1]!;
    await expect(page.getByRole('heading', { name: '원문 줄', exact: true }).locator('xpath=..')).toContainText(new RegExp(`${line} Module \\d (Start|End) Job-\\d`));
    await expect(page.getByRole('button', { name: /근거 위치 바구니|조건 저장|근거 위치 담기/ })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '샘플 목록', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('round-source-slot').getByRole('button', { name: '이 차수에서 조사 시작', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Gate 결정' })).toHaveCount(0);
    await expect(page.getByTestId('round-source-slot').getByLabel('스크롤 가능한 행 영역', { exact: true })).toBeVisible();
    // Rows scroll inside the table, bounded by the remaining pane; the page itself does not scroll.
    const rows = page.getByTestId('round-source-slot').getByLabel('스크롤 가능한 행 영역', { exact: true });
    await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await expect.poll(() => page.getByRole('main').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const conditions = page.getByTestId('round-source-slot').getByRole('button', { name: /^조회 조건/ });
    await expect(conditions).toHaveAttribute('aria-expanded', 'false');
    await conditions.click();
    await expect(page.getByLabel('로그 타입', { exact: true })).toBeFocused();
    await page.getByLabel('Module', { exact: true }).fill('module-a');
    await page.getByRole('button', { name: '적용', exact: true }).click();
    await expect(page).toHaveURL(/sourceModule=module-a/);
    await expect(conditions).toContainText('Module module-a');
    await expect(page.getByTestId('round-source-slot').getByRole('button', { name: '이 차수에서 조사 시작', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /근거 위치 바구니|조건 저장|근거 위치 담기/ })).toHaveCount(0);
    await evidence(page, testInfo, 'round-source-tab-1440');
    await page.getByRole('tab', { name: '시퀀스', exact: true }).click();
    await expect(page).toHaveURL(/sourceTab=sequence/);
    await page.getByRole('tab', { name: '결과·결함' }).click();
    await expect(page.getByRole('button', { name: 'Gate 결정', exact: true })).toBeVisible();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND &&
      url.searchParams.get('view') === 'verify');
  });

  test('request drawer restores from URL and opens its Round result', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto(`/log-dev/log-validation-requests?request=${REQUEST}`);
    await expect(page.getByRole('heading', { name: '검증 실행 요청 상세' })).toBeVisible();
    await expect(page.getByRole('region', { name: '시도 이력', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '차수 결과 열기' }).click();
    await expect(page).toHaveURL(url => url.pathname === projectPath && url.searchParams.get('round') === ROUND);
    await evidence(page, testInfo, 'request-round-route');
  });

  test('rule filters restore after reload', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    // The default population is the decisive (latest completed) attempt; pin the first attempt, whose rules carry the deleted excerpt.
    await page.goto(`${roundPath}?request=${REQUEST}&attempt=${ATTEMPT}&result=NOT_CHECKED`);
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toContainText('SEQ-002');
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).not.toContainText('TIME-001');
    await page.reload();
    await expect(page.getByRole('table', { name: '규칙 결과', exact: true })).toContainText('SEQ-002');
    await evidence(page, testInfo, 'rule-filter-restored');
  });
});

test.describe('detail drawer keeps the reader’s place through a re-read (#3809, DetailDrawerRegions.reading)', () => {
  test('a state change re-reads the 사람 등록 항목 under loading; the expanded drawer comes back at the same body scroll place', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto(`${roundPath}?issue=14470000-0000-4000-8000-000001808501`);
    const drawer = page.getByRole('dialog', { name: /VI-1/ });
    const body = drawer.locator('[data-detail-main-scroll]');
    const properties = drawer.getByRole('region', { name: '속성' });
    // Expanded: the properties column (with the state control) sits beside the body and scrolls on its own, so the control's focus leaves the body scroll alone.
    await drawer.getByRole('button', { name: '크게 보기' }).click();
    await properties.getByRole('button', { name: '상태 변경' }).click();
    await properties.getByRole('radio', { name: '기각' }).click();
    await properties.getByRole('textbox', { name: '결정 사유 (한 줄)' }).fill('합성 재현 안 됨');
    // The reader is at the end of the body and activity: the place the re-read must not lose.
    await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
    expect(await body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    // The place is the body's offset when the write starts. The click's own scroll into view (Playwright retries it when the button
    // is still moving) can shift the body before that, and the drawer then rightly keeps the shifted place.
    await body.evaluate(element => element.ownerDocument.addEventListener('submit', () => {
      (window as unknown as { __placeAtSubmit: number }).__placeAtSubmit = element.scrollTop;
    }, { capture: true, once: true }));
    await properties.locator('form').getByRole('button', { name: '기각' }).click();
    const before = await page.evaluate(() => (window as unknown as { __placeAtSubmit?: number }).__placeAtSubmit);
    expect(before).toBeGreaterThan(0);
    await expect(drawer.locator('[data-detail-region="activity"]')).toContainText('합성 재현 안 됨');
    // Back at the place, clamped to the room the new content has (without the option the loading's clamp leaves it at 0).
    // Polled: the keeper writes on the frame after the content lands, so one read right after the text can be a frame early.
    await expect.poll(() => body.evaluate((element, place) => {
      const max = element.scrollHeight - element.clientHeight;
      return element.scrollTop > 0 && Math.abs(element.scrollTop - Math.min(place, max)) <= 1;
    }, before)).toBe(true);
    await evidence(page, testInfo, 'issue-reread-keeps-place');
  });
});
