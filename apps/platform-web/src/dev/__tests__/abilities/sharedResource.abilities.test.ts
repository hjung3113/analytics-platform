import { vi } from 'vitest';
import { runAbilities } from './runAbilities';
import { sharedResource } from './subjects';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

runAbilities(sharedResource, {
  'ask-first': 'works',
  'apply-conditions': 'works',
  'include-exclude': 'works',
  'bad-address-value': { missing: 'the unusable value is named' },
  'pick-narrows': 'works',
  'pick-by-keyboard': 'works',
  'range-narrows': 'works',
  'range-average': { missing: 'the reason there is no average is shown' },
  'split-and-return': 'works',
  'split-by-other-basis': 'works',
  'split-by-double-click': { missing: 'a double click goes one step down' },
  'source-rows': 'works',
  'compare-peers': { missing: 'comparison is offered for the mark' },
  'hold-selection': { missing: 'a held panel can be opened from the selection' },
  'row-detail': { missing: 'a row opens its detail' },
  'sort-table': 'works',
  'export-csv': 'works',
  'chart-as-table': 'works',
  'add-panel': { missing: 'the page offers to add a panel' },
  'make-chart': { missing: 'the page offers to add a panel' },
  'stack-parts': { missing: 'the page offers to add a panel' },
  'panel-options': { missing: 'an order can be chosen' },
  'explain-panel': { missing: 'a panel explains itself' },
  'arrange-panels': 'works',
  'share-link': 'works',
  'saved-view': 'works',
  'data-trust': 'works',
  'why-no-result': 'works',
  'no-permission': 'works',
}, canvas);
