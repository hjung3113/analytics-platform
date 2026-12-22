import { vi } from 'vitest';
import { runAbilities } from './runAbilities';
import { sharedResource } from './subjects';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

runAbilities(sharedResource, {
  'bad-address-notice': 'missing',
  'range-average': 'missing',
  'split-by-double-click': 'missing',
  'compare-peers': 'missing',
  'hold-selection': 'missing',
  'row-detail': 'missing',
  'add-panel': 'missing',
  'make-chart': { missing: 'add-panel' },
  'stack-parts': { missing: 'add-panel' },
  'panel-options': 'missing',
  'explain-panel': 'missing',
}, canvas);
