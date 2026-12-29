import { gzipSync } from 'node:zlib';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

test('development workspace opens one Round from a complete drop and offers validation', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.goto('/log-dev/log-model-project/14470000-0000-4000-8000-000000393311');
  const rounds = page.getByRole('combobox', { name: '차수 목록' });
  await expect(rounds).toHaveText(/로그 올리기/);

  const files = ['log-2026-11-03T01.gz', 'log-2026-11-03T00.gz'];
  const compressed = Array.from(gzipSync('합성 시작\n합성 종료'));
  const drop = page.getByRole('group', { name: '받은 로그 또는 폴더 끌어 놓기' });
  const transfer = await page.evaluateHandle(({ files, compressed }) => {
    const data = new DataTransfer();
    for (const name of files) data.items.add(new File([new Uint8Array(compressed)], name, { type: 'application/gzip' }));
    return data;
  }, { files, compressed });
  await drop.dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();

  await expect(page.getByRole('button', { name: '자동 검증', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(rounds).toHaveText('1차 열림');
  await page.getByRole('button', { name: '로그', exact: true }).click();
  const table = page.getByRole('table', { name: '차수 로그 파일' });
  await expect(table.getByRole('row').nth(1)).toContainText(files[1]!);
  await expect(table.getByRole('row').nth(2)).toContainText(files[0]!);
  await expect(page.getByRole('heading', { name: '1차 로그', exact: true })).toBeVisible();
  await evidence(page, testInfo, 'workspace-received-logs');
  await page.getByRole('button', { name: '자동 검증 시작' }).click();
  await expect(page.getByRole('dialog', { name: '요청 등록' })).toBeVisible();
});

test('development workspace records the recipient and refreshes the sent result', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.goto('/log-dev/log-model-project/14470000-0000-4000-8000-000000393314');
  const stages = page.getByRole('list', { name: '작업 진행' });
  const sendStage = stages.getByRole('button', { name: '결과 정리', exact: true });
  const reviewStage = stages.getByRole('button', { name: '검수', exact: true });
  await expect(sendStage).toHaveAttribute('aria-pressed', 'true');
  await reviewStage.click();
  await expect(page).toHaveURL(/[?&]stage=review(?:&|$)/);
  await page.reload();
  await expect(reviewStage).toHaveAttribute('aria-pressed', 'true');
  await expect(sendStage).toHaveAttribute('aria-pressed', 'false');
  await sendStage.click();
  await expect(page).toHaveURL(/[?&]stage=send(?:&|$)/);
  const titleRow = page.locator('header').filter({ has: page.getByRole('heading', { name: '2차 결과 정리' }) });
  await expect(titleRow.getByRole('button')).toHaveText(['XLSX 내려받기', '메일 요약 복사', '2차 보냄 기록']);
  const openSend = titleRow.getByRole('button', { name: '2차 보냄 기록', exact: true });
  await openSend.click();
  const send = page.getByRole('dialog', { name: '2차 보냄 기록' });
  const recipient = send.getByRole('textbox', { name: '받는 사람' });
  await expect(recipient).toBeFocused();
  await recipient.fill('합성 E2E 검증팀');
  await recipient.press('Escape');
  await expect(openSend).toBeFocused();
  await openSend.click();
  await expect(recipient).toHaveValue('합성 E2E 검증팀');
  await send.getByRole('button', { name: '2차 보냄 기록', exact: true }).click();
  const receipt = (seq: number) => page.locator('dl').filter({ has: page.getByText(`${seq}차 보낸 기록`, { exact: true }) });
  await expect(receipt(2).getByText(/^.+ · 합성 E2E 검증팀$/)).toBeVisible();
  await expect(send).toBeHidden();
  await expect(titleRow.getByRole('button', { name: '2차 보냄 다시 기록', exact: true })).toBeFocused();
  await expect(stages.getByText('보냄', { exact: true })).toBeVisible();
  const rounds = page.getByRole('combobox', { name: '차수 목록' });
  await rounds.click();
  await page.getByRole('option', { name: '1차 종료', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1차 결과 정리' })).toBeVisible();
  await page.getByRole('button', { name: '1차 보냄 기록', exact: true }).click();
  const earlierSend = page.getByRole('dialog', { name: '1차 보냄 기록' });
  await earlierSend.getByRole('textbox', { name: '받는 사람' }).fill('합성 이전 차수 검증팀');
  await earlierSend.getByRole('button', { name: '1차 보냄 기록', exact: true }).click();
  await expect(receipt(1).getByText(/ · 합성 이전 차수 검증팀$/)).toBeVisible();
  await evidence(page, testInfo, 'workspace-earlier-round-result-sent');

  await stages.getByRole('button', { name: '로그', exact: true }).click();
  await page.getByRole('button', { name: '차수 상세' }).click();
  await expect(page).toHaveURL(url => url.pathname.includes('/log-model-project/') && url.searchParams.get('view') === 'verify');
  await page.goBack();
  await expect(page.getByRole('heading', { name: '1차 로그' })).toBeVisible();
  await expect(rounds).toHaveText('1차 종료');
  await page.goBack();
  await expect(sendStage).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '1차 결과 정리' })).toBeVisible();
  await rounds.click();
  await page.getByRole('option', { name: '2차 열림', exact: true }).click();
  await expect(rounds).toHaveText('2차 열림');
  await expect(sendStage).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '2차 결과 정리' })).toBeVisible();
  await expect(receipt(2).getByText(/ · 합성 E2E 검증팀$/)).toBeVisible();
});

test('development work opens a review item from the old board address and returns to the lists', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/log/start-board');
  await expect(page.getByRole('heading', { name: '개발 작업', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '기존 모델로 시작', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '새 모델 등록', exact: true })).toBeVisible();

  const projects = page.getByRole('table', { name: '진행 중인 개발 건' });
  const review = page.getByRole('table', { name: '검수 대기', exact: true });
  await expect(projects.getByRole('row').nth(1)).toBeVisible();
  const item = review.getByRole('link', { name: /VF-002 · 결함 후보 · 검사/ });
  await expect(item).toBeVisible();
  const requestId = '14470000-0000-4000-8000-000000000301';
  const attemptId = '14470000-0000-4000-8000-000000000401';
  const projectPath = '/log-dev/log-model-project/14470000-0000-4000-8000-000000000101';
  const roundId = '14470000-0000-4000-8000-000000000201';
  const href = new URL((await item.getAttribute('href'))!, page.url());
  expect(href.pathname).toBe(projectPath);
  expect(Object.fromEntries(href.searchParams)).toMatchObject({ round: roundId, stage: 'review', view: 'vf-review', request: requestId, attempt: attemptId, vfItem: 'VF-002' });
  const boardUrl = page.url();
  await evidence(page, testInfo, 'development-work-lists');

  const selected = page.getByRole('dialog', { name: 'VF-002', exact: true });
  await item.click();
  await expect(selected.getByRole('region', { name: '로그 검증 근거' }).getByText('artifact:vf-review.VF-002')).toBeVisible();
  await expect(selected.getByRole('region', { name: '속성' }).getByText('3차', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(boardUrl);
  await evidence(page, testInfo, 'development-work-review-drawer');

  await selected.getByRole('link', { name: 'VF-002', exact: true }).click();
  await expect(page).toHaveURL(url =>
    url.pathname === projectPath
    && url.searchParams.get('round') === roundId
    && url.searchParams.get('request') === requestId
    && url.searchParams.get('attempt') === attemptId
    && url.searchParams.get('vfItem') === 'VF-002');
  await expect(selected.getByRole('region', { name: '로그 검증 근거' }).getByText('artifact:vf-review.VF-002')).toBeVisible();
  await expect(selected.getByRole('region', { name: '속성' }).getByText('3차 · 시도 #1', { exact: true })).toBeVisible();
  await evidence(page, testInfo, 'development-work-round-review');

  await page.goBack();
  await expect(page).toHaveURL(boardUrl);
  await expect(item).toBeVisible();

  await item.click();
  await selected.getByRole('button', { name: '상세 닫기', exact: true }).click();
  await expect(selected).toBeHidden();
  await expect(page).toHaveURL(boardUrl);
  await expect(item).toBeVisible();
});
