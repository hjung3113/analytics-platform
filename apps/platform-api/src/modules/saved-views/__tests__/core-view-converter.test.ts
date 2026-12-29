import { describe, expect, it } from 'vitest';

import { type LegacyRow, toCoreView, toLegacyRow } from '../core-view-converter.js';

const MS_ID = '44810000-0000-4000-8000-000000000001';
const row = (filterPayload: unknown, extra: Partial<LegacyRow> = {}): LegacyRow => ({
  id: '44810000-0000-4000-8000-000000000002',
  workspaceId: '44810000-0000-4000-8000-000000000003',
  actorId: '44810000-0000-4000-8000-000000000004',
  surface: 'voc',
  name: 'Synthetic view',
  filterPayload,
  createdAt: '2026-01-02 03:04:05.678901+00',
  updatedAt: new Date('2026-02-03T04:05:06.789Z'),
  ...extra,
});

describe('#4481 saved view → Core view → saved view', () => {
  it.each([
    ['a plain inbox', { view: 'inbox' }, 'inbox', []],
    [
      'every mapped inbox key',
      {
        view: 'inbox', managed_system_id: MS_ID, tab: 'mine', sort: 'severity:desc', q: ' 한글 / 100% ', 'filter.severity': 'high,critical',
        'filter.reporter_facing_status': 'received', 'filter.owner': 'assigned,unassigned', 'filter.analytics_area': MS_ID,
      },
      'inbox',
      [
        ['managedSystem', MS_ID], ['tab', 'mine'], ['sort', 'severity:desc'], ['q', ' 한글 / 100% '], ['severity', 'high,critical'],
        ['reporterStatus', 'received'], ['owner', 'assigned,unassigned'], ['area', MS_ID],
      ],
    ],
    ['a triage tab', { view: 'triage', tab: 'waiting', managed_system_id: MS_ID }, 'triage', [['tab', 'waiting'], ['managedSystem', MS_ID]]],
    ['a triage list without an area', { view: 'triage', 'filter.analytics_area': 'unset' }, 'triage', [['area', 'unset']]],
    ['the personal list', { view: 'my' }, 'voc', []],
  ])('converts %s and returns the same row', (_case, filter, menuId, page) => {
    const legacy = row(filter);
    const result = toCoreView(legacy);
    expect(result).toEqual({
      status: 'converted',
      view: {
        id: legacy.id, workspaceId: legacy.workspaceId, ownerId: legacy.actorId, menuId, name: legacy.name,
        content: { context: {}, menuSchemaVersion: 1, page, chartOptions: {}, layout: null, panels: null },
        createdAt: legacy.createdAt, updatedAtMs: legacy.updatedAt.getTime(),
      },
    });
    expect(toLegacyRow(result)).toEqual(legacy);
  });

  it.each([
    ['filter-invalid', row({ q: 'no view' })],
    ['filter-invalid', row({ view: 'gone' })],
    ['filter-invalid', row({ view: 'inbox', tab: 'gone' })],
    ['filter-invalid', row({ view: 'inbox', q: 7 })],
    ['filter-invalid', row([])],
    ['filter-invalid', row({ cursor: 'x' }, { surface: 'tasks' })],
    ['surface-without-screen', row({ assignee: 'me,unassigned' }, { surface: 'tasks' })],
    ['surface-without-screen', row({}, { surface: 'task_requests' })],
    ['surface-without-screen', row({ execution: 'none' }, { surface: 'findings' })],
    ['tab-not-in-view', row({ view: 'triage', tab: 'mine' })],
    ['tab-not-in-view', row({ view: 'my', tab: 'all' })],
    ['key-not-mapped', row({ view: 'inbox', 'filter.trace_id': 'client-synthetic' })],
    ['key-not-mapped', row({ view: 'triage', pin_voc_id: MS_ID })],
    ['key-not-mapped', row({ view: 'inbox', limit: 50 })],
    ['key-not-mapped', row(JSON.parse('{"view":"inbox","__proto__":"x"}'))],
    ['key-not-in-menu', row({ view: 'triage', sort: 'severity:desc' })],
    ['key-not-in-menu', row({ view: 'my', tab: 'high' })],
    ['key-not-in-menu', row({ view: 'my', managed_system_id: 'all' })],
    ['key-not-in-menu', row({ view: 'my', 'filter.analytics_area': MS_ID })],
    ['value-cleared', row({ view: 'inbox', managed_system_id: 'all' })],
    ['value-cleared', row({ view: 'triage', managed_system_id: 'all' })],
    ['value-cleared', row({ view: 'triage', q: '' })],
    ['value-cleared', row({ view: 'inbox', 'filter.severity': '' })],
    ['name-changes', row({ view: 'inbox' }, { name: ' Synthetic view ' })],
    ['core-refused', row({ view: 'inbox' }, { name: '\t' })],
  ])('keeps the exact row as %s: %j', (reason, legacy) => {
    const result = toCoreView(legacy);
    expect(result).toEqual({ status: 'not-applicable', reason, legacy });
    expect(toLegacyRow(result)).toEqual(legacy);
  });
});
