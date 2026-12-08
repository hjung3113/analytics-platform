import { describe, expect, it } from 'vitest';
import { datasetActionsMock, datasetsMock } from './datasets';
import { DRAFT, DS, REV, datasetRows } from './datasets-fixtures';

const read = (name: string, params: Record<string, unknown>) => datasetsMock.find(e => e.spec.id === `logDataset.${name}`)!.handle({ params } as never) as Record<string, unknown>;

describe('synthetic dataset identity', () => {
  it('keeps revision and baseline identities within their dataset', () => {
    const first = read('datasetDetail', { datasetId: DS }) as { revisions: { id: string }[] };
    const second = read('datasetDetail', { datasetId: datasetRows[1]!.id }) as { revisions: { id: string }[] };
    expect(first.revisions[0]!.id).toBe(REV);
    expect(second.revisions[0]!.id).not.toBe(REV);
    expect(read('baselines', { datasetRevisionId: second.revisions[0]!.id })).toMatchObject({ datasetId: datasetRows[1]!.id, rows: [] });
  });
});

describe('people names from the one mock people list (3763i Q38)', () => {
  it('names the baseline author and its approver as the people list does, never by the role id', () => {
    datasetActionsMock.find(a => a.spec.id === 'logDataset.baselineApprove')!.handle({ input: { id: DRAFT, reason: '확인' }, actor: 'admin', scopeId: null } as never);
    const detail = read('baselineDetail', { baselineId: DRAFT }) as { author: unknown; approvedBy: unknown };
    expect(detail.author).toEqual({ id: 'admin', displayName: '오세진' });
    expect(detail.approvedBy).toEqual({ id: 'admin', displayName: '오세진' });
  });
});
