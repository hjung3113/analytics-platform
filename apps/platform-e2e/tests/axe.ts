import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { expect } from './origin-guard';

/**
 * Runs one rule on the page. Two boxes that scroll take their keys from another element, which the rule cannot see: the rows of a timeline
 * (its section) and a long help tip (its button). Only these elements themselves are let off, not what stands in them.
 */
export async function expectNoAxeViolations(page: Page, rule: string) {
  if (!(await page.evaluate(() => 'axe' in window))) {
    const path = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
    await page.addScriptTag({ path });
  }
  const violations = await page.evaluate(async ruleId => {
    const { axe } = window as unknown as {
      axe: {
        run(context: Document, options: { runOnly: string[]; elementRef: true }): Promise<{
          violations: Array<{ id: string; nodes: Array<{ element: Element; target: unknown; failureSummary?: string }> }>;
        }>;
      };
    };
    const result = await axe.run(document, { runOnly: [ruleId], elementRef: true });
    const keyedElsewhere = (element: Element) => ruleId === 'scrollable-region-focusable' && element.matches('[data-timeline-rows], [data-scrolled-by-button]');
    return result.violations.flatMap(({ id, nodes }) => nodes.filter(({ element }) => !keyedElsewhere(element)).map(({ target, failureSummary }) => ({ id, target, failureSummary })));
  }, rule);
  expect(violations, `axe ${rule} on ${page.url()}`).toEqual([]);
}
