import { vi } from 'vitest';
import { runAbilities } from './runAbilities';
import { sharedResource } from './subjects';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

runAbilities(sharedResource, {
  'ask-first': 'works',
  'apply-conditions': 'works',
  'include-exclude': 'works',
  'bad-address-value': 'works',
  'bad-address-notice': 'missing',
  'pick-narrows': 'works',
  'pick-by-keyboard': 'works',
  'range-narrows': 'works',
  'range-average': 'missing',
  'split-and-return': 'works',
  'split-by-other-basis': 'works',
  'split-by-double-click': 'missing',
  'source-rows': 'works',
  'compare-peers': 'missing',
  'hold-selection': 'missing',
  'row-detail': 'missing',
  'sort-table': 'works',
  'export-csv': 'works',
  'chart-as-table': 'works',
  'add-panel': 'missing',
  'make-chart': { missing: 'add-panel' },
  'stack-parts': { missing: 'add-panel' },
  'panel-options': 'missing',
  'explain-panel': 'missing',
  'arrange-panels': 'works',
  'share-link': 'works',
  'saved-view': 'works',
  'saved-view-selection': 'works',
  'data-trust': 'works',
  'why-no-result': 'works',
  'no-permission': 'works',
}, canvas);
