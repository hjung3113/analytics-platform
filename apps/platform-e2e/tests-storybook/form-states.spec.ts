import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence } from '../tests/support';

const FORM_STORY = '/iframe.html?id=form-states--all-states&viewMode=story';
const TAB_BUDGET = 30;
const NARROW_COLUMN_WIDTH = 240;
const EVIDENCE_DIR = process.env.FORM_STORYBOOK_EVIDENCE_DIR;
const LONG_SELECTION_TEXT = '정기 점검 장비의 교대별 운영 기록과 후속 조치 내역을 확인합니다';
const LONG_SELECTION = new RegExp(`^${LONG_SELECTION_TEXT}`);
const LONG_PERSON_STATE = 'person-picker-long-selection';
const PERSON_NAME = '김민준';
const INITIAL_PERSON_LABEL = '김민준 · minjun.kim.production-inspection-shift-coordination';
const OTHER_PERSON_LABEL = '김민준 · mjkim.qa';

async function appearance(control: Locator) {
  return control.evaluate(element => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      width: bounds.width,
      height: bounds.height,
      border: style.borderTopColor,
      borderWidth: style.borderTopWidth,
      borderRadius: style.borderTopLeftRadius,
      background: style.backgroundColor,
      opacity: style.opacity,
      outline: style.outline,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      ring: style.getPropertyValue('--tw-ring-shadow').trim(),
      ringOffset: style.getPropertyValue('--tw-ring-offset-width').trim(),
      shadow: style.boxShadow,
      focusVisible: element.matches(':focus-visible'),
    };
  });
}

type Appearance = Awaited<ReturnType<typeof appearance>>;

async function example(page: Page, id: string) {
  const card = page.locator(`[data-state-card="${id}"]`);
  const launch = card.getByRole('button', { name: '예시 열기' });
  await expect(launch, `${id}: runnable form state`).toBeVisible();
  await launch.click();
  const sample = card.locator('[data-form-example]');
  await expect(sample, `${id}: form sample`).toBeVisible();
  return sample;
}

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  if (await target.evaluate(element => element === document.activeElement)) await page.keyboard.press('Shift+Tab');
  for (let i = 0; i < TAB_BUDGET; i += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(element => element === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
}

async function focusAppearance(page: Page, target: Locator, boundary = target) {
  const before = await appearance(boundary);
  await tabTo(page, target);
  await expect.poll(async () => {
    const after = await appearance(boundary);
    const outlineChanged = before.outline !== after.outline && after.outlineStyle !== 'none'
      && !['transparent', 'rgba(0, 0, 0, 0)'].some(color => after.outline.includes(color));
    const ringChanged = before.shadow !== after.shadow && after.shadow !== 'none';
    return outlineChanged || ringChanged;
  }, { message: 'keyboard focus changes the painted outline or shadow' }).toBe(true);
  return appearance(boundary);
}

async function borderDiff(control: Locator, normal: Appearance) {
  const invalid = await appearance(control);
  expect(invalid.border).not.toBe(normal.border);
  expect(invalid.borderWidth).toBe(normal.borderWidth);
  return invalid;
}

async function clipsOneLine(label: Locator) {
  const clipping = await label.evaluate(element => {
    const style = getComputedStyle(element);
    const clips = ['hidden', 'clip'];
    return {
      ellipsis: clips.includes(style.overflowX) && style.whiteSpace === 'nowrap'
        && style.textOverflow === 'ellipsis' && element.scrollWidth > element.clientWidth,
      clamp: clips.includes(style.overflowX) && clips.includes(style.overflowY)
        && style.webkitBoxOrient === 'vertical' && style.webkitLineClamp === '1'
        && element.scrollHeight > element.clientHeight,
      height: element.getBoundingClientRect().height,
      lineHeight: parseFloat(style.lineHeight),
    };
  });
  expect(clipping.ellipsis || clipping.clamp, 'long label is painted with a one-line ellipsis or clamp').toBe(true);
  expect(clipping.height, 'painted label height fits one line').toBeLessThanOrEqual(clipping.lineHeight);
}

async function contained(content: Locator) {
  const { scrollWidth, clientWidth } = await content.evaluate(element => ({
    scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
  }));
  expect(scrollWidth, 'no horizontal scroll overflow').toBeLessThanOrEqual(clientWidth);
}

async function fitsColumn(content: Locator, column: Locator, description: string) {
  const inner = (await content.boundingBox())!;
  const outer = (await column.boundingBox())!;
  expect(inner.x, `${description} left edge fits`).toBeGreaterThanOrEqual(outer.x);
  expect(inner.x + inner.width, `${description} right edge fits`).toBeLessThanOrEqual(outer.x + outer.width);
}

type Bounds = { left: number; right: number; top: number; bottom: number };

async function contentBounds(control: Locator): Promise<Bounds> {
  return control.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: bounds.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: bounds.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      top: bounds.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
      bottom: bounds.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
    };
  });
}

async function paintedBounds(content: Locator): Promise<Bounds> {
  return content.evaluate(element => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return { left, right, top, bottom };
  });
}

function expectInside(inner: Bounds, outer: Bounds, description: string) {
  expect(inner.left, `${description} left edge fits`).toBeGreaterThanOrEqual(outer.left);
  expect(inner.right, `${description} right edge fits`).toBeLessThanOrEqual(outer.right);
  expect(inner.top, `${description} top edge fits`).toBeGreaterThanOrEqual(outer.top);
  expect(inner.bottom, `${description} bottom edge fits`).toBeLessThanOrEqual(outer.bottom);
}

async function labelFitsButton(label: Locator, button: Locator, description: string) {
  const labelBounds = await paintedBounds(label);
  const iconBounds = await paintedBounds(button.locator('svg'));
  const content = await contentBounds(button);
  expectInside(labelBounds, content, `${description} label in its button content area`);
  expectInside(iconBounds, content, `${description} icon in its button content area`);
  expect(labelBounds.right, `${description} label leaves room for the icon`).toBeLessThanOrEqual(iconBounds.left);
}

const fixtureColumn = (sample: Locator) => sample.locator(':scope > div');

test('form states show focus, validation, long values and pending controls', async ({ page }, testInfo) => {
  const measured: Record<string, Appearance> = {};
  const measure = async (id: string, control: Locator, height?: number) => {
    const style = await appearance(control);
    measured[id] = style;
    if (height !== undefined) expect(style.height, id).toBe(height);
    return style;
  };
  const focus = async (id: string, target: Locator, boundary?: Locator) => {
    measured[id] = await focusAppearance(page, target, boundary);
    return measured[id];
  };
  const capture = async (id: string) => {
    if (EVIDENCE_DIR) await page.screenshot({ path: join(EVIDENCE_DIR, `W-4132-${id}.png`), animations: 'disabled' });
  };
  const attachCapture = async (id: string, sample: Locator) => {
    await sample.scrollIntoViewIfNeeded();
    await evidence(page, testInfo, id);
    await capture(id);
  };
  const show = (id: string) => example(page, id);

  await page.goto(FORM_STORY);
  await expect(page.getByRole('heading', { name: 'Form 상태 모음' })).toBeVisible({ timeout: 15_000 });
  try {
    await test.step('checks typed text field focus and geometry', async () => {
      let sample = await show('input-keyboard-focus');
      let field = sample.getByRole('textbox', { name: '기본' });
      const input = await measure('Input default', field, 40);
      const toolbar = await measure('Input toolbar', sample.getByRole('textbox', { name: '도구 모음' }), 32);
      expect(toolbar.background).not.toBe(input.background);
      await focus('Input focus', field);

      sample = await show('input-invalid-focused');
      field = sample.getByRole('textbox');
      const invalid = await borderDiff(field, input);
      const focused = await focus('Input invalid focus', field);
      expect(focused.border).toBe(invalid.border);
      await capture('input-invalid-focus');

      sample = await show('input-long-value');
      field = sample.getByRole('textbox');
      await expect(field).toHaveValue(/^InspectionReference.{200,}$/);
      expect((await measure('Input long value', field, 40)).width).toBe(NARROW_COLUMN_WIDTH);
      await fitsColumn(field, fixtureColumn(sample), 'long Input in its fixture column');

      sample = await show('textarea-keyboard-focus');
      field = sample.getByRole('textbox');
      const textarea = await measure('Textarea default', field, 80);
      await focus('Textarea focus', field);
      sample = await show('textarea-invalid-focused');
      field = sample.getByRole('textbox');
      const danger = await borderDiff(field, textarea);
      expect((await focus('Textarea invalid focus', field)).border).toBe(danger.border);

      sample = await show('textarea-read-only');
      field = sample.getByRole('textbox');
      await tabTo(page, field);
      await expect(field).toHaveJSProperty('readOnly', true);
      await page.keyboard.type('unexpected change');
      await expect(field).toHaveValue('교대 점검을 완료했습니다.');

      sample = await show('textarea-long-value');
      field = sample.getByRole('textbox');
      const withRows = await measure('Textarea rows=5', field);
      expect(withRows.height).toBeGreaterThan(textarea.height);
      await expect(field).toHaveValue(/\nInspectionReference.{200,}\n/);
      await contained(field);
      await fitsColumn(field, fixtureColumn(sample), 'long Textarea in its fixture column');
      expect(await field.evaluate((element: HTMLTextAreaElement) => element.scrollHeight)).toBeGreaterThan(
        await field.evaluate(element => element.clientHeight),
      );

      sample = await show('date-picker-keyboard-focus');
      field = sample.getByRole('textbox', { name: '점검일' });
      let boundary = field.locator('..');
      const date = await measure('DatePicker default', boundary, 40);
      await focus('DatePicker focus', field, boundary);
      sample = await show('date-picker-external-error-focused');
      field = sample.getByRole('textbox', { name: '점검일' });
      boundary = field.locator('..');
      const dateDanger = await borderDiff(boundary, date);
      expect((await focus('DatePicker external invalid focus', field, boundary)).border).toBe(dateDanger.border);
      await expect(field).toHaveAccessibleDescription('점검 기간에 해당하는 날짜를 선택하세요.');
      await capture('date-invalid-focus');
    });

    await test.step('checks select trigger focus, error and heights', async () => {
      let sample = await show('select-keyboard-focus');
      let trigger = sample.getByRole('combobox');
      const normal = await measure('Select default', trigger, 40);
      await focus('Select focus', trigger);

      sample = await show('select-invalid');
      trigger = sample.getByRole('combobox');
      await borderDiff(trigger, normal);
      await measure('Select invalid', trigger);

      sample = await show('select-disabled');
      trigger = sample.getByRole('combobox');
      await expect(trigger).toBeDisabled();
      await expect(trigger).toHaveCSS('opacity', '0.5');
      await page.keyboard.press('Tab');
      await expect(trigger).not.toBeFocused();

      sample = await show('select-disabled-option');
      await tabTo(page, sample.getByRole('combobox'));
      await page.keyboard.press('Enter');
      const option = page.getByRole('option', { name: '세정' });
      await expect(option).toBeDisabled();
      await expect(option).toHaveCSS('opacity', '0.5');
      await page.keyboard.press('Escape');

      sample = await show('select-long-value');
      trigger = sample.getByRole('combobox');
      await expect(trigger).toHaveText(LONG_SELECTION);
      const label = trigger.getByText(LONG_SELECTION);
      await clipsOneLine(label);
      await fitsColumn(trigger, fixtureColumn(sample), 'long Select trigger in its fixture column');
      await labelFitsButton(label, trigger, 'long Select');
      await measure('Select long value', trigger, 40);

      sample = await show('select-trigger-heights');
      await measure('Select default/default', sample.getByRole('combobox', { name: '기본' }), 40);
      await measure('Select default/compact', sample.getByRole('combobox', { name: '간결' }), 32);
      await measure('Select field/default', sample.getByRole('combobox', { name: '필드' }), 36);
      const canvas = await measure('Select canvas/default', sample.getByRole('combobox', { name: '캔버스' }), 40);
      expect(canvas.background).not.toBe(normal.background);
      await capture('select-heights');
    });

    await test.step('checks form label and validation layout', async () => {
      let sample = await show('form-field-long-error');
      const error = sample.getByText(/^점검 대상과 사유를/);
      const hint = sample.getByText('예: 교대 점검');
      const errorBox = await error.boundingBox();
      const hintBox = await hint.boundingBox();
      expect(errorBox!.y).toBeGreaterThanOrEqual(hintBox!.y + hintBox!.height);
      expect(errorBox!.height).toBeGreaterThan(hintBox!.height);
      await contained(error);
      await fitsColumn(error, fixtureColumn(sample), 'field error in its fixture column');
      await expect(sample.getByRole('textbox')).toHaveAccessibleDescription(/^예: 교대 점검 점검 대상과 사유를/);

      sample = await show('field-label-help-focus');
      const help = sample.getByRole('button');
      await focus('FieldLabel help focus', help);
      await page.keyboard.press('Enter');
      await expect(page.getByText('교대 점검에 필요한 정보')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(help).toBeFocused();
    });

    await test.step('checks choice control focus, disabled state and heights', async () => {
      let sample = await show('checkbox-keyboard-focus');
      const unchecked = sample.getByRole('checkbox', { name: '음소거' });
      const checked = sample.getByRole('checkbox', { name: '알림' });
      await focus('Checkbox unchecked focus', unchecked);
      await expect(unchecked).not.toBeChecked();
      await focus('Checkbox checked focus', checked);
      await expect(checked).toBeChecked();

      sample = await show('checkbox-indeterminate-focused');
      const mixed = sample.getByRole('checkbox');
      await focus('Checkbox mixed focus', mixed);
      await expect(mixed).toHaveAttribute('aria-checked', 'mixed');

      sample = await show('radio-keyboard-focus');
      await focus('RadioGroup item focus', sample.getByRole('radio', { checked: true }));
      sample = await show('segmented-radio-keyboard-focus');
      await focus('SegmentedRadio item focus', sample.getByRole('radio', { checked: true }));
      sample = await show('toggle-keyboard-focus');
      await focus('ToggleGroup outline focus', sample.getByRole('radio', { checked: true }));

      sample = await show('toggle-disabled');
      const selected = sample.getByRole('radio', { name: '식각' });
      const disabled = sample.getByRole('radio', { name: '세정' });
      await expect(disabled).toBeDisabled();
      await expect(disabled).toHaveCSS('opacity', '0.5');
      await tabTo(page, selected);
      await page.keyboard.press('ArrowRight');
      await expect(selected).toBeFocused();
      await capture('toggle-disabled-focus');

      sample = await show('toggle-size-heights');
      for (const [size, height] of [['sm', 36], ['default', 40], ['lg', 44]] as const) {
        await measure(`ToggleGroup ${size}`, sample.locator(`[data-density="${size}"]`).getByRole('radio', { checked: true }), height);
      }

      sample = await show('grouped-selection-keyboard-focus');
      await focus('GroupedSelectionList row focus', sample.getByRole('checkbox', { name: '점검 설비' }));
      sample = await show('grouped-selection-long-label');
      await expect(sample.getByRole('checkbox', { name: LONG_SELECTION })).toBeChecked();
      await expect(sample.getByRole('button', { name: LONG_SELECTION })).toBeVisible();
      const rowLabel = sample.locator('label').filter({ hasText: LONG_SELECTION });
      const summaryChip = sample.getByRole('button', { name: LONG_SELECTION });
      await contained(rowLabel);
      await contained(summaryChip);
      await fitsColumn(rowLabel, fixtureColumn(sample), 'grouped option in its fixture column');
      await fitsColumn(summaryChip, fixtureColumn(sample), 'grouped summary chip in its fixture column');

      sample = await show('grouped-selection-density');
      const row = (density: string) => sample.locator(`[data-density="${density}"]`).getByRole('checkbox', { name: '점검 설비' }).locator('..');
      const comfortable = await measure('GroupedSelectionList comfortable row', row('comfortable'));
      const compact = await measure('GroupedSelectionList compact row', row('compact'));
      expect(compact.height).toBeLessThan(comfortable.height);
      await expect(sample.getByRole('checkbox', { name: '보전 설비' }).first()).toBeDisabled();
    });

    await test.step('checks search field focus and long values', async () => {
      let sample = await show('search-input-keyboard-focus');
      let field = sample.getByRole('searchbox').first();
      await measure('SearchInput default', field, 40);
      await measure('SearchInput toolbar', sample.getByRole('searchbox').last(), 32);
      await focus('SearchInput focus', field);

      sample = await show('search-input-disabled-reason');
      const wrapper = sample.locator('[tabindex="0"]');
      await expect(sample.locator('input')).toBeDisabled();
      await focus('SearchInput disabled wrapper focus', wrapper);
      await expect(page.getByRole('tooltip')).toHaveText('검색을 사용할 수 없습니다.');
      await capture('search-unavailable');

      sample = await show('search-input-long-value-with-clear');
      field = sample.getByRole('searchbox');
      await expect(field).toHaveValue(LONG_SELECTION);
      const clear = sample.getByRole('button', { name: '검색 지우기' });
      const room = await field.evaluate(element => parseFloat(getComputedStyle(element).paddingRight));
      expect(room).toBeGreaterThanOrEqual((await clear.boundingBox())!.width);
      await fitsColumn(field, fixtureColumn(sample), 'long SearchInput in its fixture column');
      await fitsColumn(clear, field, 'SearchInput clear button in the field');
      await clear.click();
      await expect(field).toHaveValue('');
      await expect(field).toBeFocused();

      sample = await show('combobox-long-selected-value');
      for (const [density, height] of [['default', 40], ['compact', 32]] as const) {
        const trigger = sample.locator(`[data-density="${density}"]`).getByRole('combobox');
        await expect(trigger).toHaveText(LONG_SELECTION);
        expect(await trigger.ariaSnapshot()).toContain(LONG_SELECTION_TEXT);
        const label = trigger.getByText(LONG_SELECTION);
        await clipsOneLine(label);
        await fitsColumn(trigger, fixtureColumn(sample), `${density} Combobox trigger in its fixture column`);
        await labelFitsButton(label, trigger, `${density} Combobox`);
        await measure(`Combobox ${density}`, trigger, height);
      }
      await tabTo(page, sample.getByRole('combobox').first());
      await page.keyboard.press('Enter');
      const search = page.getByPlaceholder('검색…', { exact: true });
      await expect(search).toBeFocused();
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Escape');
      await expect(sample.getByRole('combobox').first()).toHaveText('설비 선택');

      sample = await show('multi-combobox-long-selected-chip');
      const column = fixtureColumn(sample);
      const clearVariant = sample.locator('[data-with-clear]');
      const clearSelection = clearVariant.getByRole('button', { name: '선택 지우기' });
      const variants = [
        { name: 'default', variant: sample.locator('[data-density="default"]'), height: 50 },
        { name: 'compact', variant: sample.locator('[data-density="compact"]'), height: 32 },
        { name: 'compact with clear', variant: clearVariant, height: 42 },
      ];
      for (const { name, variant, height } of variants) {
        const chip = variant.getByRole('button', { name: LONG_SELECTION });
        const label = chip.getByText(LONG_SELECTION);
        await clipsOneLine(label);
        await labelFitsButton(label, chip, `${name} MultiCombobox chip`);
        const trigger = variant.getByRole('button', { name: '대상 선택' });
        const control = trigger.locator('..');
        const controlContent = await contentBounds(control);
        const chipBounds = await paintedBounds(chip);
        const triggerBounds = await paintedBounds(trigger);
        expect(chipBounds.right, `${name} chip ends before the trigger`).toBeLessThan(triggerBounds.left);
        expectInside(chipBounds, controlContent, `${name} chip in the MultiCombobox content area`);
        expectInside(triggerBounds, controlContent, `${name} trigger in the MultiCombobox content area`);
        await fitsColumn(control, column, `${name} MultiCombobox in its fixture column`);
        await fitsColumn(chip, column, `${name} chip in its fixture column`);
        await fitsColumn(trigger, column, `${name} MultiCombobox trigger in its fixture column`);
        if (variant === clearVariant) {
          const clearBounds = await paintedBounds(clearSelection);
          expectInside(clearBounds, controlContent, 'clear button in the MultiCombobox content area');
          const chipCenter = (chipBounds.top + chipBounds.bottom) / 2;
          expect((triggerBounds.top + triggerBounds.bottom) / 2, 'trigger shares the chip row').toBeCloseTo(chipCenter, 1);
          expect((clearBounds.top + clearBounds.bottom) / 2, 'clear button shares the chip row').toBeCloseTo(chipCenter, 1);
          expect(triggerBounds.right, 'trigger ends before the clear button').toBeLessThan(clearBounds.left);
        }
        await measure(`MultiCombobox ${name}`, control, height);
      }
      await attachCapture('multi-long-selection', sample);
      await fitsColumn(clearSelection, column, 'MultiCombobox clear button in its fixture column');
      await clearSelection.click();
      await expect(clearVariant.getByRole('button', { name: LONG_SELECTION })).toHaveCount(0);
      await expect(clearVariant.getByRole('button', { name: '대상 선택' })).toBeFocused();
    });

    await test.step('checks rich editor and composer states', async () => {
      let sample = await show('rich-editor-keyboard-focus');
      const editor = sample.getByRole('textbox', { name: '점검 기록' });
      const toolbar = sample.getByRole('toolbar');
      await focus('RichEditor toolbar focus', toolbar.getByRole('button').first());
      await focus('RichEditor editable focus', editor);
      measured['RichEditor wrapper with focus'] = await appearance(sample.locator('.rich-editor'));
      await capture('rich-editor-focus');
      await expect(editor).toHaveAttribute('contenteditable', 'true');

      sample = await show('rich-editor-long-document');
      const document = sample.getByRole('textbox', { name: '점검 기록' });
      await expect(document).toContainText(/InspectionReference.{200,}/);
      await expect(document.locator('p')).toHaveCount(3);
      const paragraph = document.getByText(/^InspectionReference/);
      expect((await paragraph.boundingBox())!.height).toBeGreaterThan(await paragraph.evaluate(element => parseFloat(getComputedStyle(element).lineHeight)));
      await contained(document);
      await fitsColumn(document, fixtureColumn(sample), 'long RichEditor document in its fixture column');
      await capture('rich-long-document');

      sample = await show('attach-button-keyboard-focus');
      await focus('AttachButton focus', sample.getByRole('button', { name: '첨부 파일 추가' }));

      sample = await show('comment-composer-saving');
      const comment = sample.getByRole('textbox', { name: '점검 의견' });
      const send = sample.getByRole('button', { name: '의견 보내기' });
      const spinner = send.locator('svg.animate-spin');
      await expect(comment).toHaveAttribute('contenteditable', 'true');
      await expect(spinner).toBeHidden();
      const height = (await measure('RichCommentComposer send', send)).height;
      await send.click();
      await expect(comment).toHaveAttribute('contenteditable', 'false');
      await expect(comment).toHaveText('점검 기록');
      await expect(send).toBeDisabled();
      await expect(spinner).toBeVisible();
      await measure('RichCommentComposer saving', send, height);
      await attachCapture('comment-composer-saving', sample);

      sample = await show('comment-composer-disabled-reason');
      await expect(sample.getByRole('textbox', { name: '점검 의견' })).toHaveAttribute('contenteditable', 'false');
      await expect(sample.getByText('점검 기간이 종료되어 제출할 수 없습니다.')).toBeVisible();
      await expect(sample.getByRole('button', { name: '의견 보내기' })).toBeDisabled();
    });

    await test.step('checks form layout and submit states', async () => {
      let sample = await show('form-layout-standard-long-error');
      const card = sample.getByRole('textbox').locator('xpath=ancestor::div[contains(@class, "elevation-panel")]');
      const cardBounds = (await card.boundingBox())!;
      expect((await measure('FormLayout standard card', card)).width).toBe(896);
      const error = (await sample.getByText(/^점검 대상과 사유를/).boundingBox())!;
      const action = (await sample.getByRole('button', { name: '저장' }).boundingBox())!;
      expect(action.y).toBeGreaterThan(error.y + error.height);
      expect(action.x).toBeGreaterThan(cardBounds.x + cardBounds.width / 2);

      sample = await show('form-layout-summary-long-value');
      const summary = sample.locator('[data-form-layout-summary]');
      await expect(summary).toHaveCSS('position', 'sticky');
      await expect(summary).toHaveCSS('top', '16px');
      await contained(summary);
      await fitsColumn(summary.locator('p'), summary, 'long summary text in the sticky column');
      await expect(summary.getByRole('button', { name: '저장' })).toBeVisible();
      const main = summary.locator('xpath=preceding-sibling::div[1]');
      const mainGeometry = await measure('FormLayout main column', main);
      const sideGeometry = await measure('FormLayout summary column', summary);
      expect(mainGeometry.width / sideGeometry.width).toBeCloseTo(2, 2);
      await capture('form-summary');

      sample = await show('form-submit-blocked-reason');
      let submit = sample.getByRole('button', { name: '저장' });
      await tabTo(page, submit);
      await expect(submit).toHaveAttribute('aria-disabled', 'true');
      await expect(submit).toHaveAccessibleDescription('점검 기간이 종료되어 제출할 수 없습니다.');
      await expect(sample.getByText('점검 기간이 종료되어 제출할 수 없습니다.')).toBeVisible();

      sample = await show('form-submit-saving');
      submit = sample.getByRole('button', { name: '저장' });
      const idle = await measure('FormSurfaceSubmit idle', submit);
      const shortcut = submit.getByText('Ctrl/⌘ + Enter');
      await expect(shortcut).toBeVisible();
      await tabTo(page, submit);
      await page.keyboard.press('Enter');
      await expect(submit).toHaveAttribute('aria-busy', 'true');
      await expect(submit).toBeFocused();
      await expect(shortcut).toBeHidden();
      await expect(submit.locator('svg')).toBeVisible();
      await measure('FormSurfaceSubmit saving', submit, idle.height);
      await capture('form-submit-saving');
    });

    await test.step('checks entity and person picker states', async () => {
      for (const [picker, name, error] of [
        ['person-picker', '점검 담당자', '점검 담당자를 선택하세요.'],
        ['entity-picker', '점검 대상', '점검 대상을 선택하세요.'],
      ] as const) {
        let sample = await show(`${picker}-keyboard-focus`);
        let trigger = sample.getByRole('combobox', { name });
        const normal = await focus(`${picker} focus`, trigger);

        sample = await show(`${picker}-invalid`);
        trigger = sample.getByRole('combobox', { name });
        await expect(trigger).toHaveAccessibleDescription(error);
        await borderDiff(trigger, normal);
        await measure(`${picker} invalid`, trigger);

        sample = await show(`${picker}-disabled`);
        trigger = sample.getByRole('combobox', { name });
        await expect(trigger).toBeDisabled();
        await expect(trigger).toHaveCSS('opacity', '0.5');
      }

      const sample = await show('entity-picker-long-selection');
      const trigger = sample.getByRole('combobox', { name: '점검 대상' });
      await expect(trigger).toHaveAccessibleName('점검 대상');
      const column = fixtureColumn(sample);
      expect((await measure('EntityPicker fixture column', column)).width, 'EntityPicker fixture column in CSS px').toBe(NARROW_COLUMN_WIDTH);
      await measure('EntityPicker inset long selection', trigger, 40);
      await contained(column);
      await fitsColumn(trigger, column, 'inset EntityPicker trigger in its fixture column');
      await clipsOneLine(trigger.getByText(LONG_SELECTION));
      await expect(trigger).toHaveAccessibleDescription(LONG_SELECTION);
      const clear = sample.getByRole('button', { name: LONG_SELECTION });
      await fitsColumn(clear, column, 'inset EntityPicker clear button in its fixture column');
      await fitsColumn(clear, trigger, 'inset EntityPicker clear button in the trigger');
      const triggerBox = (await trigger.boundingBox())!;
      const clearBox = (await clear.boundingBox())!;
      expect(clearBox.y, 'inset clear top edge fits in the trigger').toBeGreaterThanOrEqual(triggerBox.y);
      expect(clearBox.y + clearBox.height, 'inset clear bottom edge fits in the trigger').toBeLessThanOrEqual(triggerBox.y + triggerBox.height);
      await attachCapture('entity-long-selection', sample);
      await clear.click();
      await expect(trigger).toBeFocused();
    });

    const personSample = await test.step('shows the long selected person within the field', async () => {
      const sample = await show(LONG_PERSON_STATE);
      const trigger = sample.getByRole('combobox', { name: '점검 담당자', exact: true });
      const label = trigger.getByText(INITIAL_PERSON_LABEL, { exact: true });
      const clear = sample.getByRole('button', { name: `${INITIAL_PERSON_LABEL} 선택 해제`, exact: true });
      const column = fixtureColumn(sample);
      expect((await measure('PersonPicker fixture column', column)).width).toBe(NARROW_COLUMN_WIDTH);
      await measure('PersonPicker inset long selection', trigger);
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toHaveAccessibleDescription(INITIAL_PERSON_LABEL);
      await expect(label).toHaveCSS('text-overflow', 'ellipsis');
      await clipsOneLine(label);
      await contained(column);
      await contained(trigger);
      await fitsColumn(trigger, column, 'inset PersonPicker trigger in its fixture column');
      const clearBounds = await paintedBounds(clear);
      const labelBounds = await paintedBounds(label);
      expectInside(clearBounds, await paintedBounds(trigger), 'inset PersonPicker clear button in the trigger');
      expectInside(labelBounds, await contentBounds(trigger), 'PersonPicker label in the trigger content area');
      expect(labelBounds.right, 'PersonPicker label ends before the clear button').toBeLessThan(clearBounds.left);
      await attachCapture('person-long-selection', sample);
      return sample;
    });

    const personTrigger = personSample.getByRole('combobox', { name: '점검 담당자', exact: true });
    const personSearch = page.getByRole('textbox', { name: '점검 담당자', exact: true });
    const clearInitialPerson = personSample.getByRole('button', { name: `${INITIAL_PERSON_LABEL} 선택 해제`, exact: true });
    const results = page.getByRole('listbox', { name: '검색 결과', exact: true });
    const options = results.getByRole('option');
    const initialOption = results.getByRole('option', { name: INITIAL_PERSON_LABEL, exact: true });
    const otherOption = results.getByRole('option', { name: OTHER_PERSON_LABEL, exact: true });
    const searchNamesakes = async () => {
      await personSearch.fill(PERSON_NAME);
      await expect(personSearch).toHaveValue(PERSON_NAME);
      await expect(initialOption).toBeVisible();
      await expect(otherOption).toBeVisible();
      await expect(options).toHaveCount(2);
    };

    await test.step('searches and selects the distinct namesake', async () => {
      await clearInitialPerson.click();
      await expect(personTrigger).toBeFocused();
      await expect(personTrigger).toHaveText('사람 선택');
      await expect(personTrigger).toHaveAccessibleDescription('');
      await expect(clearInitialPerson).toHaveCount(0);

      await personTrigger.click();
      await expect(personSearch).toBeFocused();
      await searchNamesakes();
      await attachCapture('person-namesake-options', results);

      await otherOption.click();
      await expect(personTrigger).toHaveAttribute('aria-expanded', 'false');
      await expect(personTrigger).toHaveText(OTHER_PERSON_LABEL);
      await expect(personTrigger).toHaveAccessibleDescription(OTHER_PERSON_LABEL);
      await expect(personSample.getByRole('button', { name: `${OTHER_PERSON_LABEL} 선택 해제`, exact: true })).toBeVisible();
      await expect(clearInitialPerson).toHaveCount(0);
    });

    await test.step('reopens the person picker from its fixture', async () => {
      await personTrigger.click();
      await searchNamesakes();
      await expect(initialOption).toHaveAttribute('aria-selected', 'false');
      await expect(otherOption).toHaveAttribute('aria-selected', 'true');
      await show('person-picker-disabled');
      await expect(personSample).toHaveCount(0);
      await expect(personSearch).toHaveCount(0);

      await show(LONG_PERSON_STATE);
      await expect(personTrigger).toHaveText(INITIAL_PERSON_LABEL);
      await personTrigger.click();
      await expect(personSearch).toHaveValue('');
      await expect(options).toHaveCount(0);
      await personSearch.press('Escape');

      await clearInitialPerson.click();
      await expect(personTrigger).toHaveText('사람 선택');
      await personTrigger.click();
      await searchNamesakes();
      await show(LONG_PERSON_STATE);
      await expect(personTrigger).toHaveText(INITIAL_PERSON_LABEL);
      await expect(personTrigger).toHaveAccessibleDescription(INITIAL_PERSON_LABEL);
      await personTrigger.click();
      await expect(personSearch).toHaveValue('');
      await expect(options).toHaveCount(0);
      await personSearch.press('Escape');
    });

    await test.step('checks bulk and inline form states', async () => {
      for (const state of ['status-change-inline-error', 'status-change-saving']) {
        const sample = await show(state);
        await sample.getByRole('button', { name: '상태 변경' }).click();
        await sample.getByRole('radio', { name: '점검 완료' }).click();
        const reason = sample.getByRole('textbox', { name: '결정 사유 (한 줄)' });
        const submit = sample.getByRole('button', { name: '점검 완료' });
        if (state === 'status-change-saving') await reason.fill('점검을 마쳤습니다.');
        const before = await appearance(reason);
        await tabTo(page, submit);
        await page.keyboard.press('Enter');
        if (state === 'status-change-inline-error') {
          await expect(reason).toHaveAccessibleDescription('결정 사유를 입력해 주세요.');
          await expect(reason).toBeFocused();
          await borderDiff(reason, before);
          await measure('DecisionReasonField invalid focus', reason);
        } else {
          await expect(submit).toHaveAttribute('aria-busy', 'true');
          await expect(reason).toBeDisabled();
          await measure('StatusChangeControl saving', submit);
        }
      }

      let sample = await show('pasted-rows-cell-error');
      const invalid = sample.getByRole('textbox', { name: '1 · 수량' });
      await expect(invalid).toHaveAccessibleDescription('수량: 수량은 숫자로 입력하세요.');
      await borderDiff(invalid, await measure('PastedRowsInput normal cell', sample.getByRole('textbox', { name: '1 · 설비 이름' })));
      await focus('PastedRowsInput invalid cell focus', invalid);
      await capture('pasted-rows-invalid');

      sample = await show('pasted-rows-long-value');
      const field = sample.getByRole('textbox', { name: '1 · 설비 이름' });
      await expect(field).toHaveValue(LONG_SELECTION);
      await expect(field).toHaveJSProperty('type', 'text');
      const table = sample.getByRole('table');
      const column = fixtureColumn(sample);
      await contained(table);
      await fitsColumn(table, column, 'pasted table in its fixture column');
      await fitsColumn(field.locator('..'), column, 'long pasted cell in its fixture column');
      await fitsColumn(field, column, 'long pasted cell input in its fixture column');
      await attachCapture('pasted-rows-long-value', sample);
    });
  } finally {
    const evidence = JSON.stringify(measured, null, 2);
    await testInfo.attach('form-appearance.json', { contentType: 'application/json', body: evidence });
    if (EVIDENCE_DIR) await writeFile(join(EVIDENCE_DIR, 'W-4132-browser-appearance.json'), evidence);
  }
});
