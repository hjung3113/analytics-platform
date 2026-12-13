import { randomUUID } from 'node:crypto';
import { mergeTests } from '@playwright/test';
import { expect, test as originGuard } from '../tests/origin-guard';
import { evidence, expectSuccessfulFoReads, test as realTest, waitForFoRead } from './support';

const test = mergeTests(realTest, originGuard);
const title = '합성 설비 정기 점검 결과와 후속 조치 검증을 위한 설문';
const systemName = '합성 설비 정기 점검 검증 시스템';
const desktopWidths = [1440, 1280];

test('설문 상세 머리에 제목과 상태·유형·시스템 배지, 담당자가 들어간다 (#4074)', async ({ page }, testInfo) => {
  const bootstrapResponse = await page.request.get('/api/v1/platform/bootstrap');
  expect(bootstrapResponse.status()).toBe(200);
  const bootstrap = await bootstrapResponse.json() as { session: { user: { id: string; name: string } } };
  const operatorName = bootstrap.session.user.name;
  expect(operatorName).toBeTruthy();

  const systemResponse = await page.request.post('/api/features/managed-systems', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: { slug: `survey-drawer-${randomUUID()}`, name: systemName },
  });
  expect(systemResponse.status()).toBe(201);
  const system = await systemResponse.json() as { id: string };

  const surveyResponse = await page.request.post('/api/features/surveys', {
    headers: { 'Idempotency-Key': randomUUID() },
    data: {
      title,
      type: 'validation',
      primary_managed_system_id: system.id,
      responses_identity_protected: true,
    },
  });
  expect(surveyResponse.status()).toBe(201);
  const survey = await surveyResponse.json() as { id: string; operator_actor_id: string };
  expect(survey.operator_actor_id).toBe(bootstrap.session.user.id);

  for (const width of desktopWidths) {
    await test.step(`도킹 상세 · ${width}px`, async () => {
      await page.setViewportSize({ width, height: 900 });
      const list = waitForFoRead(page, '/surveys', { managed_system_id: system.id });
      await page.goto(`/flow/survey-management?managedSystem=${system.id}`);
      await expectSuccessfulFoReads([list]);
      const detail = waitForFoRead(page, `/surveys/${survey.id}`);
      await page.getByRole('main').getByRole('button', { name: new RegExp(title) }).click();
      await expectSuccessfulFoReads([detail]);

      const drawer = page.getByRole('dialog', { name: title, exact: true });
      const header = drawer.locator('header');
      const heading = header.getByRole('heading', { name: title, exact: true });
      const systemBadge = header.getByText(systemName, { exact: true });
      const badges = [header.getByText('초안', { exact: true }), header.getByText('검증', { exact: true }), systemBadge];
      const operator = header.getByText(`담당자 · ${operatorName}`, { exact: true });
      const editAction = header.getByRole('link', { name: '질문 편집', exact: true });
      const controls = [
        editAction,
        ...['링크 복사', '크게 보기', '상세 닫기'].map(name => header.getByRole('button', { name, exact: true })),
      ];
      const body = drawer.getByRole('region', { name: title, exact: true });

      const headerItems = [heading, ...badges, operator, ...controls];
      for (const item of headerItems) {
        await expect(item).toBeVisible();
      }
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const [drawerBox, headerBox, titleBox, bodyBox, badgeBoxes, operatorBox, controlBoxes, lineHeight] = await Promise.all([
        drawer.boundingBox(),
        header.boundingBox(),
        heading.boundingBox(),
        body.boundingBox(),
        Promise.all(badges.map(badge => badge.boundingBox())),
        operator.boundingBox(),
        Promise.all(controls.map(control => control.boundingBox())),
        heading.evaluate(el => parseFloat(getComputedStyle(el).lineHeight)),
      ]);
      const controlsStart = Math.min(...controlBoxes.map(box => box!.x));
      const leftItems = [
        { locator: heading, box: titleBox! },
        ...badges.map((locator, index) => ({ locator, box: badgeBoxes[index]! })),
        { locator: operator, box: operatorBox! },
      ];
      const measuredItems = [
        ...leftItems,
        ...controls.map((locator, index) => ({ locator, box: controlBoxes[index]! })),
      ];

      // Playwright's visibility alone accepts boxes clipped by an ancestor.
      expect(headerBox!.y).toBeGreaterThanOrEqual(drawerBox!.y);
      for (const { locator, box } of measuredItems) {
        expect(box.y, locator.toString()).toBeGreaterThanOrEqual(headerBox!.y);
        expect(box.y + box.height, locator.toString()).toBeLessThanOrEqual(headerBox!.y + headerBox!.height);
      }

      expect(titleBox!.height).toBeGreaterThan(lineHeight);
      for (const { locator, box } of leftItems) {
        expect(box.x + box.width, locator.toString()).toBeLessThanOrEqual(controlsStart);
      }
      for (const [index, badge] of badges.entries()) {
        const box = badgeBoxes[index]!;
        expect(box.y, badge.toString()).toBeGreaterThanOrEqual(titleBox!.y + titleBox!.height);
        expect(box.y + box.height, badge.toString()).toBeLessThanOrEqual(operatorBox!.y);
      }
      expect(bodyBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
      await evidence(page, testInfo, `survey-drawer-head-${width}`);
    });
  }
});
