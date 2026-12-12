import { randomUUID } from 'node:crypto';
import { mergeTests } from '@playwright/test';
import { expect, test as originGuard } from '../tests/origin-guard';
import { evidence, expectSuccessfulFoReads, test as realTest, waitForFoRead } from './support';

const test = mergeTests(realTest, originGuard);
const title = '합성 설비 정기 점검 결과와 후속 조치 검증을 위한 설문';
const systemName = '합성 설비 정기 점검 검증 시스템';
const desktopWidths = [1440, 1280];

test('설문 상세 머리에 제목과 상태·유형·시스템 배지, 담당자가 들어간다 (#4074)', async ({ page }, testInfo) => {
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
  const survey = await surveyResponse.json() as { id: string };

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
      const operator = header.getByText(/^담당자 · /);
      const buttons = ['링크 복사', '크게 보기', '상세 닫기'].map(name => header.getByRole('button', { name, exact: true }));
      const body = drawer.getByRole('region', { name: title, exact: true });

      await expect(systemBadge).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const drawerBox = (await drawer.boundingBox())!;
      const headerBox = (await header.boundingBox())!;
      const titleBox = (await heading.boundingBox())!;
      const bodyBox = (await body.boundingBox())!;
      const buttonBoxes = await Promise.all(buttons.map(button => button.boundingBox()));
      const controlsStart = Math.min(...buttonBoxes.map(box => box!.x));

      // Playwright's visibility alone accepts boxes clipped by an ancestor.
      expect(headerBox.y).toBeGreaterThanOrEqual(drawerBox.y);
      for (const item of [heading, ...badges, operator, ...buttons]) {
        await expect(item).toBeVisible();
        const box = (await item.boundingBox())!;
        expect(box.y, item.toString()).toBeGreaterThanOrEqual(headerBox.y);
        expect(box.y + box.height, item.toString()).toBeLessThanOrEqual(headerBox.y + headerBox.height);
      }

      const lineHeight = await heading.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
      expect(titleBox.height).toBeGreaterThan(lineHeight);
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(controlsStart);
      const operatorBox = (await operator.boundingBox())!;
      for (const badge of badges) {
        const box = (await badge.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
        expect(box.y + box.height).toBeLessThanOrEqual(operatorBox.y);
        expect(box.x + box.width).toBeLessThanOrEqual(controlsStart);
      }
      expect(bodyBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
      await evidence(page, testInfo, `survey-drawer-head-${width}`);
    });
  }
});
