import { describe, expect, it } from 'vitest';
import type { ActionOutcome, Result, SavedViewDeletionReceipt } from '@ap/contracts';
import { savedViewDeleteResponse } from '../saved-view-delete-response';

describe('savedViewDeleteResponse', () => {
  it.each([
    [{ id: 'view', version: 2 }, '2'],
    [null, null],
  ] as const)('preserves a successful receipt and its version (%j)', (receipt, version) => {
    expect(savedViewDeleteResponse({ ok: true, value: receipt })).toMatchObject({
      outcome: 'ok', data: receipt, version,
    });
  });

  it.each<[Extract<Result<never>, { ok: false }>['reason'], string | undefined, ActionOutcome]>([
    ['conflict', 'view-changed', 'conflict'],
    ['forbidden', undefined, 'forbidden'],
    ['invalid', undefined, 'invalid'],
    ['invalid', 'not-found', 'not_found'],
    ['unavailable', undefined, 'unknown'],
  ])('maps %s (%s) to %s', (reason, detail, outcome) => {
    expect(savedViewDeleteResponse({ ok: false, reason, detail } satisfies Result<SavedViewDeletionReceipt | null>))
      .toMatchObject({ outcome, data: null, version: null });
  });
});
