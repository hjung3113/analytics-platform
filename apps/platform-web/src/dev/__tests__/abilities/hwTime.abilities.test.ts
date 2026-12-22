import { vi } from 'vitest';
import { runAbilities } from './runAbilities';
import { hwTime } from './subjects';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

runAbilities(hwTime, {
  'ask-first': 'works',
  'apply-conditions': 'works',
  'include-exclude': 'works',
  'bad-address-value': 'works',
  'bad-address-notice': 'works',
  'pick-narrows': 'works',
  'pick-by-keyboard': 'works',
  'range-narrows': 'works',
  'range-average': 'works',
  'split-and-return': 'works',
  'split-by-other-basis': 'works',
  'split-by-double-click': 'works',
  'source-rows': 'works',
  'compare-peers': 'works',
  'hold-selection': 'works',
  'row-detail': 'works',
  'sort-table': 'works',
  'export-csv': 'works',
  'chart-as-table': 'works',
  'add-panel': 'works',
  'make-chart': 'works',
  'stack-parts': 'off',
  'panel-options': 'works',
  'explain-panel': 'works',
  'arrange-panels': 'works',
  'share-link': 'works',
  'saved-view': 'works',
  // Its declaration lists the keys a view keeps (S14), and the selected equipment is not among them.
  'saved-view-selection': 'missing',
  'data-trust': 'works',
  'why-no-result': 'works',
  'no-permission': 'works',
}, canvas);
