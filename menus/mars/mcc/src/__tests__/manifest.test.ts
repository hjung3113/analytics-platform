import { expect, it } from 'vitest';
import { MCC_CONTEXT, MCC_REQUIRED_CONTEXT } from '../permission';
import { manifests } from '../index';

it('opens MCC as a scoped, applied analysis screen with a row-basis address', () => {
  const [menu] = manifests;
  expect(menu).toMatchObject({
    path: '/mcc',
    pageType: 'analysis',
    requiresScope: true,
    context: MCC_CONTEXT,
    query: { mode: 'apply', required: { context: MCC_REQUIRED_CONTEXT } },
    pageKeys: ['basis', 'range'],
    contextResetKeys: ['range'],
    features: { savedView: false },
    chartKeys: true,
  });
  expect(menu?.component).toBeDefined();
});
