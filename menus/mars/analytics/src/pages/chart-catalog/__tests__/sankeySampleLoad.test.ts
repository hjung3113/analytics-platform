import { expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('../sankeySampleData', () => { loaded(); return { SANKEY_SAMPLE_IDS: [], SANKEY_SAMPLES: {} }; });
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

it('does not build the Sankey sample when another kind opens the catalog', async () => {
  await import('../ChartCatalog');
  expect(loaded).not.toHaveBeenCalled();
  await import('../SankeySample');
  expect(loaded).toHaveBeenCalledOnce();
});
