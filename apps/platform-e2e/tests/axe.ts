import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { expect } from './origin-guard';

/**
 * Runs one rule on the page. The rows of a timeline are left out: its section takes the arrow keys and scrolls them,
 * which the rule cannot see.
 */
export async function expectNoAxeViolations(page: Page, rule: string) {
  if (!(await page.evaluate(() => 'axe' in window))) {
    const path = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
    await page.addScriptTag({ path });
  }
  const violations = await page.evaluate(async ruleId => {
    const { axe } = window as unknown as {
      axe: {
        run(context: Document | { exclude: string[][] }, options: { runOnly: string[] }): Promise<{
          violations: Array<{ id: string; nodes: Array<{ target: unknown; failureSummary?: string }> }>;
        }>;
      };
    };
    const context = ruleId === 'scrollable-region-focusable' ? { exclude: [['[data-timeline-rows]']] } : document;
    const result = await axe.run(context, { runOnly: [ruleId] });
    return result.violations.flatMap(({ id, nodes }) => nodes.map(({ target, failureSummary }) => ({ id, target, failureSummary })));
  }, rule);
  expect(violations, `axe ${rule} on ${page.url()}`).toEqual([]);
}
