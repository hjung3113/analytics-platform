// #4481: which address each stored `/saved-views` VOC filter opens today, through the real slot, key table and manifests.
// A later move of these rows to the Core store must open the same addresses.
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { operatorHostLinks } from '@ap/feature-bridge';
import { jsonResponse, mountAuthedVocs, savedView } from '../retained-voc/test-support';

const MS_ID = '44810000-0000-4000-8000-000000000001';
const TABS = ['all', 'mine', 'untriaged', 'high', 'unassigned', 'similar', 'no-link', 'no-task', 'high-no-link', 'waiting'];
const INBOX_ONLY = ['all', 'mine'];
const START = '/flow/inbox?managedSystem=carried&q=carried';

afterEach(() => vi.unstubAllGlobals());

/** Opens each stored filter from the same starting address and returns the address it lands on, keys sorted. */
async function opened(filters: Record<string, unknown>[]) {
  const landed: string[] = [];
  for (const [index, filter] of filters.entries()) {
    mountAuthedVocs({
      initialPath: '/vocs?view=inbox&q=carried&managedSystem=carried',
      handle: ({ url }) => url === '/saved-views?surface=voc' ? jsonResponse(200, { items: [savedView(`view-${index}`, 'Stored', filter)] }) : undefined,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Stored' }));
    const search = new URLSearchParams(window.location.search);
    search.delete('v'); // the address format version, not part of the view
    search.sort();
    landed.push(`${window.location.pathname}${search.size > 0 ? `?${search}` : ''}`);
    cleanup();
  }
  return landed;
}

describe('#4481 the address a stored VOC view opens', () => {
  it('opens every tab on the inbox, and no tab as the plain inbox', async () => {
    expect(await opened([{ view: 'inbox' }, ...TABS.map(tab => ({ view: 'inbox', tab }))]))
      .toEqual(['/flow/inbox', ...TABS.map(tab => `/flow/inbox?tab=${tab}`)]);
  });

  it('opens every tab but the inbox-only ones on triage, and leaves the address alone for those', async () => {
    expect(await opened([{ view: 'triage' }, ...TABS.map(tab => ({ view: 'triage', tab }))]))
      .toEqual(['/flow/triage', ...TABS.map(tab => INBOX_ONLY.includes(tab) ? START : `/flow/triage?tab=${tab}`)]);
  });

  it('keeps the search, sort, system and comma lists on the inbox', async () => {
    expect(await opened([{
      view: 'inbox', q: '한글 / 100%', sort: 'severity:desc', managed_system_id: MS_ID,
      'filter.severity': 'high,critical', 'filter.reporter_facing_status': 'received', 'filter.owner': 'assigned,unassigned',
    }])).toEqual([`/flow/inbox?${new URLSearchParams([
      ['managedSystem', MS_ID], ['owner', 'assigned,unassigned'], ['q', '한글 / 100%'], ['reporterStatus', 'received'],
      ['severity', 'high,critical'], ['sort', 'severity:desc'],
    ])}`]);
  });

  it('opens a missing view as the inbox and `all` systems as no system', async () => {
    expect(await opened([{ q: 'text' }, { view: 'inbox', managed_system_id: 'all' }, { view: 'triage', managed_system_id: MS_ID }]))
      .toEqual(['/flow/inbox?q=text', '/flow/inbox', `/flow/triage?managedSystem=${MS_ID}`]);
  });

  it('counts an empty value as an absent key, also one only the inbox has', async () => {
    expect(await opened([
      { view: 'triage', q: '', 'filter.severity': '' }, { view: 'triage', tab: 'high', 'filter.owner': '' }, { view: 'inbox', q: '', tab: 'high' },
    ])).toEqual(['/flow/triage', '/flow/triage?tab=high', '/flow/inbox?tab=high']);
  });

  // The opened list does not apply these keys, whether the list API would use them or not: a move must report such a row.
  it.each(['filter.trace_id', 'pin_voc_id', 'cursor', 'limit', 'filter.not_a_key'])('drops the stored %s', async key => {
    expect(await opened([{ view: 'inbox', tab: 'high', [key]: MS_ID }])).toEqual(['/flow/inbox?tab=high']);
  });

  it('opens a stored area on both views, and adds no tab to one stored without it', async () => {
    expect(await opened([
      { view: 'inbox', tab: 'high', 'filter.analytics_area': MS_ID }, { view: 'inbox', 'filter.analytics_area': MS_ID }, { view: 'triage', 'filter.analytics_area': 'unset' },
    ])).toEqual([`/flow/inbox?area=${MS_ID}&tab=high`, `/flow/inbox?area=${MS_ID}`, '/flow/triage?area=unset']);
  });

  it('stays where it is for a triage view with a key only the inbox has', async () => {
    expect(await opened([{ q: 'text' }, { sort: 'severity:desc' }, { 'filter.severity': 'high' }].map(extra => ({ view: 'triage', ...extra }))))
      .toEqual([START, START, START]);
  });

  it('maps `my` to the personal VOC menu only without another key', () => {
    expect(operatorHostLinks.targetOf('/vocs?view=my')).toMatchObject({ menuId: 'voc' });
    expect(operatorHostLinks.targetOf('/vocs?view=my&tab=high')).toBeNull();
  });
});
