import { expect, type Locator } from '@playwright/test';

/**
 * A search field's placeholder is its label for sighted users, so a truncated one («마일스톤 검…») hides what the
 * field searches (#3764). Measures the placeholder with the input's own computed font against the input's content
 * box (border and padding removed; Chromium's `clientWidth` on an input already drops the padding, so it is not used).
 */
export async function expectPlaceholderFits(input: Locator): Promise<void> {
  const fit = await input.evaluate((element: HTMLInputElement) => {
    const style = getComputedStyle(element);
    const context = document.createElement('canvas').getContext('2d');
    if (!context) throw new Error('2d canvas unavailable');
    context.font = style.font;
    const px = (value: string) => Number.parseFloat(value) || 0;
    const content = element.getBoundingClientRect().width
      - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderLeftWidth) - px(style.borderRightWidth);
    return { placeholder: element.placeholder, text: Math.ceil(context.measureText(element.placeholder).width), content: Math.floor(content) };
  });
  expect(fit.placeholder, 'the field has a placeholder to measure').not.toBe('');
  expect(fit.text, `placeholder «${fit.placeholder}» needs ${fit.text}px, the field shows ${fit.content}px`).toBeLessThanOrEqual(fit.content);
}
