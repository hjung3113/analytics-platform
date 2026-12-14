import { gzipSync } from 'node:zlib';
import { emptyGlobal, KERNEL_PERMISSIONS } from '@ap/contracts';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, expect, it } from 'vitest';
import { ROUND_MANAGE } from '../../endpoints';
import { ATTEMPT_ID, REQUEST_ID, events, requests, rounds, rules } from '../fixtures';
import { logLifecycleMock, logModelsActionsMock, resetLifecycle, stageLifecycleFixture } from '../index';

const previous = getRole();
afterEach(() => { resetLifecycle(); setRole(previous); });

it('inspects only staged uploads and opens each Round with its own files', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundClose'].includes(item.spec.id)), latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Menu] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const act = (action: string, input: Record<string, unknown>, expectedVersion?: string) => adapter.menuAction({
    action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const query = (name: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${name}`, params, context: {} });
  const upload = async (name: string) => {
    const answer = await adapter.uploadFile!({
      file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name,
      profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
    });
    expect(answer.outcome).toBe('ok');
    return answer.data!.id;
  };
  const open = (attachmentIds: string[]) => act('roundOpen', { projectId, logUploads: { attachmentIds } });
  const first = await upload('first.gz');
  expect(await query('roundLogInspect', { attachmentIds: [first] })).toMatchObject({
    outcome: 'ok', data: { rows: [{ attachmentId: first, entries: [{ entryName: 'first.gz', lineCount: 2 }] }] },
  });
  setRole('engineer');
  expect(await open([first])).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['logUploads', 'attachmentIds', '0'], code: 'forbidden' }] });
  setRole('admin');
  const opened = await open([first]);
  expect(opened).toMatchObject({ outcome: 'ok', data: { seq: 1 } });
  const firstRound = opened.data as { roundId: string; version: string };
  expect(await act('roundClose', { id: firstRound.roundId }, firstRound.version)).toMatchObject({ outcome: 'ok' });
  expect(await open([first])).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'not_unlinked' }] });
  const second = await upload('second.gz');
  const next = await open([second]);
  expect(next).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
  expect(await query('roundDetail', { roundId: (next.data as { roundId: string }).roundId })).toMatchObject({
    data: { sampleSet: { sourceOwner: 'platform-attachment', files: [{ fileRef: `${second}#second.gz`, order: 1 }] } },
  });
});

function archiveAdapter() {
  type Menu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  return createMockAdapter({
    endpoints: logLifecycleMock.filter(item => ['log-models', 'log-validation-requests'].includes(item.spec.menuId)),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundClose', 'logLifecycle.requestCreate'].includes(item.spec.id)),
    latency: 0,
    registry: { menus: ['log-models', 'log-validation-requests'].map(id =>
      ({ id, permission: 'platform:view', requiresScope: false }) as unknown as Menu) },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
}

it('refuses a stale numbered Round without claiming its upload and replays the original numbered receipt', async () => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  const adapter = archiveAdapter();
  const act = (action: string, input: Record<string, unknown>, expectedVersion?: string, idempotencyKey = crypto.randomUUID()) => adapter.menuAction({
    action: `logLifecycle.${action}`, input, context: {}, idempotencyKey,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const upload = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name: 'received.gz',
    profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  expect(upload.outcome).toBe('ok');
  const attachmentId = upload.data!.id;
  const query = (endpoint: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${endpoint}`, params, context: {} });
  expect(await query('roundWorkspace', { projectId })).toMatchObject({ data: { project: { nextRoundSeq: 1 } } });
  const other = await act('roundOpen', { projectId, sampleSet: {
    sourceOwner: 'other-uploader', files: [{ fileRef: 'other.log', order: 1, sha256: 'a'.repeat(64) }],
  } });
  expect(other).toMatchObject({ outcome: 'ok', data: { seq: 1 } });
  const first = other.data as { roundId: string; version: string };
  expect(await act('roundClose', { id: first.roundId }, first.version)).toMatchObject({ outcome: 'ok' });
  const input = { projectId, expectedRoundSeq: 1, logUploads: { attachmentIds: [attachmentId] } };
  expect(await act('roundOpen', input)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedRoundSeq'], code: 'round_seq_changed' }] });
  expect(await query('roundWorkspace', { projectId })).toMatchObject({ data: { project: { openRound: null, nextRoundSeq: 2 }, rounds: [{ seq: 1 }] } });
  expect(await query('roundLogInspect', { attachmentIds: [attachmentId] })).toMatchObject({ data: { rows: [{ ok: true }] } });

  const retryInput = { ...input, expectedRoundSeq: 2 };
  const key = crypto.randomUUID();
  const opened = await act('roundOpen', retryInput, undefined, key);
  expect(opened).toMatchObject({ outcome: 'ok', data: { seq: 2 } });
  const second = opened.data as { roundId: string; version: string };
  expect(await act('roundClose', { id: second.roundId }, second.version)).toMatchObject({ outcome: 'ok' });
  expect(await act('roundOpen', retryInput, undefined, key)).toMatchObject({ outcome: 'ok', data: opened.data, replayed: true });
});

it('registers uploaded logs and a legacy manifest with the same source owner', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  const adapter = archiveAdapter();
  const act = (name: string, input: Record<string, unknown>, expectedVersion?: string) => adapter.menuAction({
    action: `logLifecycle.${name}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const upload = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name: 'received.gz',
    profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  expect(upload.outcome).toBe('ok');
  const opened = await act('roundOpen', { projectId, logUploads: { attachmentIds: [upload.data!.id] } });
  expect(opened.outcome).toBe('ok');
  const { roundId, version } = opened.data as { roundId: string; version: string };
  expect((await act('requestCreate', { roundId, priority: 1 })).outcome).toBe('ok');

  expect((await act('roundClose', { id: roundId }, version)).outcome).toBe('ok');
  const legacy = await act('roundOpen', { projectId, sampleSet: {
    sourceOwner: 'platform-attachment', files: [{ fileRef: 'external.log', order: 1, sha256: 'a'.repeat(64) }],
  } });
  expect(legacy.outcome).toBe('ok');
  expect((await act('requestCreate', { roundId: (legacy.data as { roundId: string }).roundId, priority: 1 })).outcome).toBe('ok');
});

it.each(['initial', 'replayed'] as const)('keeps the %s receipt detached from inspection and Round opening', async kind => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  const adapter = archiveAdapter();
  const input = {
    file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name: 'received.gz',
    profile: 'log-archive' as const, idempotencyKey: crypto.randomUUID(),
  };
  const first = await adapter.uploadFile!(input);
  expect(first.outcome).toBe('ok');
  const receipt = kind === 'initial' ? first : await adapter.uploadFile!(input);
  const { id, sha256, archiveEntries } = receipt.data!;
  const entryHash = archiveEntries![0]!.sha256;
  receipt.data!.name = 'edited.gz';
  receipt.data!.sha256 = 'a'.repeat(64);
  archiveEntries![0]!.name = 'edited.log';
  archiveEntries![0]!.sha256 = 'b'.repeat(64);

  expect(await adapter.uploadFile!(input)).toMatchObject({
    outcome: 'ok', replayed: true, data: { id, name: 'received.gz', sha256, archiveEntries: [{ name: 'received.gz', sha256: entryHash }] },
  });
  expect(await adapter.menuQuery({ endpoint: 'logLifecycle.roundLogInspect', params: { attachmentIds: [id] }, context: {} }))
    .toMatchObject({ outcome: 'ok', data: { rows: [{ attachmentId: id, fileName: 'received.gz', archiveSha256: sha256,
      entries: [{ entryName: 'received.gz', contentSha256: entryHash }] }] } });
  const opened = await adapter.menuAction({
    action: 'logLifecycle.roundOpen', input: { projectId, logUploads: { attachmentIds: [id] } }, context: {}, idempotencyKey: crypto.randomUUID(),
  });
  expect(opened.outcome).toBe('ok');
  expect(await adapter.menuQuery({ endpoint: 'logLifecycle.roundDetail', params: { roundId: (opened.data as { roundId: string }).roundId }, context: {} }))
    .toMatchObject({ data: { sampleSet: { files: [{ fileRef: `${id}#received.gz`, sha256: entryHash }] } } });
});

it('inspects and opens a 1,000-entry batch and refuses a 1,001st entry in both paths', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  const adapter = archiveAdapter();
  const file = new Blob([new Uint8Array(gzipSync('line\n'))]);
  // Stored ZIP with two entries, a.log and b.log, each containing one line.
  const zip = new Blob([Uint8Array.from(Buffer.from(
    'UEsDBBQAAAAAAAAAIQAORdhmBQAAAAUAAAAFAAAAYS5sb2dsaW5lClBLAwQUAAAAAAAAACEADkXYZgUAAAAFAAAABQAAAGIubG9nbGluZQpQSwECFAMUAAAAAAAAACEADkXYZgUAAAAFAAAABQAAAAAAAAAAAAAAgAEAAAAAYS5sb2dQSwECFAMUAAAAAAAAACEADkXYZgUAAAAFAAAABQAAAAAAAAAAAAAAgAEoAAAAYi5sb2dQSwUGAAAAAAIAAgBmAAAAUAAAAAAA', 'base64',
  ))]);
  const upload = async (archive: Blob, name: string) => {
    const receipt = await adapter.uploadFile!({
      file: archive, name, profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
    });
    expect(receipt.outcome).toBe('ok');
    return receipt.data!.id;
  };
  const accepted = await Promise.all(Array.from({ length: 998 }, () => upload(file, 'received.gz')));
  accepted.push(await upload(zip, 'two.zip'));
  const extra = await upload(file, 'extra.gz');
  const inspect = (attachmentIds: string[]) =>
    adapter.menuQuery({ endpoint: 'logLifecycle.roundLogInspect', params: { attachmentIds }, context: {} });
  const open = (attachmentIds: string[]) => adapter.menuAction({
    action: 'logLifecycle.roundOpen', input: { projectId, logUploads: { attachmentIds } }, context: {}, idempotencyKey: crypto.randomUUID(),
  });
  expect(await inspect(accepted)).toMatchObject({ data: { rows: accepted.map(attachmentId => ({ attachmentId, ok: true })) } });
  const over = [...accepted, extra];
  expect(await inspect(over)).toMatchObject({ data: { rows: [
    ...accepted.map(attachmentId => ({ attachmentId, ok: true })),
    { attachmentId: extra, ok: false, error: { code: 'log_total_too_large' } },
  ] } });
  expect(await open(over)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ code: 'log_total_too_large' }] });
  expect(await open(accepted)).toMatchObject({ outcome: 'ok' });
}, 15_000);

it('resolves received-log citations with the same bounds and Round visibility as HTTP', async () => {
  resetLifecycle();
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, roundOwnerReaders: ['admin'] });
  const adapter = archiveAdapter();
  const upload = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('header\r\nfirst\tvalue\rsecond\tvalue\nlast'))]),
    name: 'received.gz', profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  expect(upload.outcome).toBe('ok');
  const file = upload.data!.id;
  const opened = await adapter.menuAction({
    action: 'logLifecycle.roundOpen', input: { projectId, logUploads: { attachmentIds: [file] } },
    context: {}, idempotencyKey: crypto.randomUUID(),
  });
  const { roundId } = opened.data as { roundId: string };
  const query = (fileRef: string, line: number, limit = 2) => adapter.menuQuery({
    endpoint: 'logLifecycle.roundLogEntryPreview', context: {}, params: { roundId, fileRef, line, limit },
  });
  const fileRef = `${file}#received.gz`;
  expect(await query(fileRef, 2)).toMatchObject({
    outcome: 'ok', data: { fileRef, lineCount: 4, rows: [
      { row: 2, cells: ['first', 'value'] }, { row: 3, cells: ['second', 'value'] },
    ], nextFrom: 4 },
  });
  expect(await query(`${file}#missing.log`, 1)).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
  expect(await query(fileRef, 5)).toMatchObject({ outcome: 'error', data: null, message: 'preview.line_out_of_range' });
  expect(await query(fileRef, 1, 501)).toMatchObject({ outcome: 'error', data: null });
  setRole('engineer');
  expect(await query(fileRef, 1)).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
});

it('serves the workspace with pinned files and conceals a restricted project like a missing one', async () => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, materialReaders: ['admin'] });
  const adapter = archiveAdapter();
  const upload = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('one\ntwo\n'))]), name: 'received.gz',
    profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  expect(upload.outcome).toBe('ok');
  const attachmentId = upload.data!.id;
  const open = await adapter.menuAction({
    action: 'logLifecycle.roundOpen', context: {}, input: { projectId, logUploads: { attachmentIds: [attachmentId] } },
    idempotencyKey: crypto.randomUUID(),
  });
  const { roundId } = open.data as { roundId: string };
  const read = (id: string) => adapter.menuQuery({ endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId: id } });
  expect(await read(projectId)).toMatchObject({ outcome: 'ok', data: {
    project: { id: projectId }, materials: { rows: [] }, rounds: [{
      id: roundId, latestAttempt: null, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null,
      roundLogFiles: { seq: 1, rows: [{ fileRef: `${attachmentId}#received.gz`, lineCount: 2, byteCount: 8, result: 'pending', deleted: false }] },
    }],
  } });
  const registered = await adapter.menuAction({
    action: 'logLifecycle.requestCreate', context: {}, input: { roundId, priority: 1 },
    idempotencyKey: crypto.randomUUID(),
  });
  expect(registered.outcome).toBe('ok');
  expect(await read(projectId)).toMatchObject({ outcome: 'ok', data: { rounds: [{ id: roundId, validation: 'queued' }] } });
  expect(await adapter.menuQuery({ endpoint: 'logLifecycle.rounds', context: {}, params: { projectId } }))
    .toMatchObject({ outcome: 'ok', data: { rows: [{ id: roundId, validation: 'queued' }] } });
  expect(await read('invalid')).toMatchObject({ outcome: 'error', data: null });
  setRole('engineer');
  expect(await read(projectId)).toMatchObject({ outcome: 'ok', data: null });
  expect(await read(crypto.randomUUID())).toMatchObject({ outcome: 'ok', data: null });
});

it('lists active received entries and applies Round visibility and admin deletion in the mock', async () => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, roundOwnerReaders: ['admin'] });
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundLogFileDelete'].includes(item.spec.id)),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Parameters<typeof createMockAdapter>[0]['registry']['menus'][number]] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const upload = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('line\n'))]), name: 'sample.gz',
    profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  const attachmentId = upload.data!.id;
  const act = (name: string, input: Record<string, unknown>) => adapter.menuAction({
    action: `logLifecycle.${name}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
  });
  const open = await act('roundOpen', { projectId, logUploads: { attachmentIds: [attachmentId] } });
  expect(open.outcome).toBe('ok');
  const { roundId } = open.data as { roundId: string };
  const list = (id = roundId) => adapter.menuQuery({ endpoint: 'logLifecycle.roundLogFiles', params: { roundId: id }, context: {} });
  const remove = (reason: unknown = 'Duplicate received data') => act('roundLogFileDelete', { attachmentId, reason });

  expect(await list()).toMatchObject({ outcome: 'ok', data: { roundId, seq: 1, rows: [
    { attachmentId, fileRef: `${attachmentId}#sample.gz`, entryName: 'sample.gz', order: 1, lineCount: 1, byteCount: 5, result: 'pending' },
  ] } });
  expect(await list(crypto.randomUUID())).toMatchObject({ outcome: 'ok', data: null });
  setRole('engineer');
  expect(await list()).toMatchObject({ outcome: 'ok', data: null });
  expect(await remove()).toMatchObject({ outcome: 'forbidden' });
  setRole('admin');
  expect(await remove('sample.gz')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_file_name' }] });
  expect(await remove()).toMatchObject({ outcome: 'ok', data: { attachmentId } });
  expect(await list()).toMatchObject({ data: { rows: [] } });
  expect(await adapter.menuQuery({
    endpoint: 'logLifecycle.roundLogEntryPreview', params: { roundId, fileRef: `${attachmentId}#sample.gz`, line: 1, limit: 1 }, context: {},
  })).toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
  expect(await adapter.menuQuery({
    endpoint: 'logLifecycle.roundWorkspace', params: { projectId }, context: {},
  })).toMatchObject({ outcome: 'ok', data: { rounds: [{ id: roundId, roundLogFiles: { rows: [{ attachmentId, deleted: true }] } }] } });
  expect(await remove()).toMatchObject({ outcome: 'not_found' });
});

it('rechecks Round visibility on same-key delete replay and fresh delete and pages visible history', async () => {
  setRole('admin');
  const readers = ['admin'] as ('admin' | 'engineer')[];
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, roundOwnerReaders: readers });
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundLogFileDelete'].includes(item.spec.id)),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Parameters<typeof createMockAdapter>[0]['registry']['menus'][number]] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const upload = async (name: string) => {
    const receipt = await adapter.uploadFile!({
      file: new Blob([new Uint8Array(gzipSync('line\n'))]), name,
      profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
    });
    expect(receipt.outcome).toBe('ok');
    return receipt.data!.id;
  };
  const first = await upload('first.gz');
  const second = await upload('second.gz');
  const visibleEvent = (kind: string) => ({
    id: crypto.randomUUID(), projectId, kind, actor: { id: 'admin', displayName: 'Admin' },
    at: '2026-11-07T00:30:00Z', before: null, after: null, reason: null,
  });
  const older = visibleEvent('created');
  const newer = visibleEvent('target_changed');
  events.push(older);
  const opened = await adapter.menuAction({
    action: 'logLifecycle.roundOpen', input: { projectId, logUploads: { attachmentIds: [first, second] } },
    context: {}, idempotencyKey: crypto.randomUUID(),
  });
  expect(opened).toMatchObject({ outcome: 'ok' });
  const { roundId } = opened.data as { roundId: string };
  const remove = (attachmentId: string, idempotencyKey = crypto.randomUUID()) => adapter.menuAction({
    action: 'logLifecycle.roundLogFileDelete', input: { attachmentId, reason: 'Duplicate received data' },
    context: {}, idempotencyKey,
  });
  const pageSize = 1;
  const history = (page: number) => adapter.menuQuery({
    endpoint: 'logLifecycle.projectEvents', params: { projectId, page, pageSize }, context: {},
  });
  const key = crypto.randomUUID();
  const deleted = await remove(first, key);
  expect(deleted).toMatchObject({ outcome: 'ok', data: { attachmentId: first } });
  expect(await remove(first, key)).toMatchObject({ outcome: 'ok', replayed: true, data: deleted.data });
  events.push(newer);

  readers.splice(0, 1, 'engineer');
  const query = (endpoint: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${endpoint}`, params, context: {} });
  expect(await query('roundLogFiles', { roundId })).toMatchObject({ outcome: 'ok', data: null });
  expect(await query('roundLogEntryPreview', { roundId, fileRef: `${second}#second.gz`, line: 1, limit: 1 }))
    .toMatchObject({ outcome: 'ok', data: null, message: 'preview.not_found' });
  expect(await query('roundWorkspace', { projectId })).toMatchObject({ outcome: 'ok', data: { project: { openRound: null }, rounds: [] } });
  expect(await remove(first, key)).toMatchObject({ outcome: 'not_found', replayed: false, data: null });
  expect(await remove(second)).toMatchObject({ outcome: 'not_found', data: null });
  for (const [page, event] of [[0, newer], [1, older]] as const) {
    const response = await history(page);
    expect(response).toMatchObject({ outcome: 'ok', data: { total: 2, rows: [{ id: event.id }] } });
    const { total, rows } = response.data as { total: number; rows: { seq: number }[] };
    expect(rows.map(row => row.seq)).toEqual([total - page * pageSize]);
  }

  readers.push('admin');
  expect(await history(1)).toMatchObject({ outcome: 'ok', data: { total: 4, rows: [{ kind: 'round_log_file_deleted', seq: 3 }] } });
  expect(await remove(second)).toMatchObject({ outcome: 'ok', data: { attachmentId: second } });
});

it('returns no project history when the current project is hidden', async () => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ materialReaders: ['engineer'] });
  events.push({ id: crypto.randomUUID(), projectId, kind: 'created', actor: { id: 'admin', displayName: 'Admin' },
    at: '2026-11-07T00:30:00Z', before: null, after: null, reason: null });
  const history = logLifecycleMock.find(item => item.spec.id === 'logLifecycle.projectEvents')!;
  expect(await history.handle({ params: { projectId, page: 0, pageSize: 10 }, actor: 'admin', equipment: [], context: emptyGlobal }))
    .toEqual({ rows: [], total: 0 });
});

it.each(['matching', 'stale'] as const)('agrees on file results for %s evidence and preserves the result after deletion', async hashKind => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true });
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundLogFileDelete'].includes(item.spec.id)),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Parameters<typeof createMockAdapter>[0]['registry']['menus'][number]] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const staged = await adapter.uploadFile!({
    file: new Blob([new Uint8Array(gzipSync('line\n'))]), name: 'source.gz', profile: 'log-archive', idempotencyKey: crypto.randomUUID(),
  });
  const attachmentId = staged.data!.id;
  const act = (action: string, input: Record<string, unknown>) => adapter.menuAction({
    action: `logLifecycle.${action}`, input, context: {}, idempotencyKey: crypto.randomUUID(),
  });
  const opened = await act('roundOpen', { projectId, logUploads: { attachmentIds: [attachmentId] } });
  const { roundId } = opened.data as { roundId: string };
  const pinned = rounds.find(round => round.id === roundId)!.sampleSet.files[0]!;
  const request = requests.find(row => row.id === REQUEST_ID)!;
  const attempt = request.attempts.find(row => row.id === ATTEMPT_ID)!;
  const result = hashKind === 'matching' ? 'fail' : 'unconfirmed';
  request.roundId = roundId;
  attempt.outcome = 'succeeded';
  attempt.verdict = 'fail';
  const rule = rules[0]!;
  rules.splice(0, rules.length, { ...rule, result: 'FAIL', evidence: [{
    fileRef: pinned.fileRef, fileSha256: hashKind === 'matching' ? pinned.sha256 : '0'.repeat(64), line: 1, hasExcerpt: false,
  }] });
  const read = (endpoint: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${endpoint}`, params, context: {} });
  const workspace = async (deleted: boolean) => expect(await read('roundWorkspace', { projectId })).toMatchObject({
    data: { rounds: [{ id: roundId, failureCount: 1, roundLogFiles: { rows: [{ fileRef: pinned.fileRef, result, deleted }] } }] },
  });

  expect(await read('roundLogFiles', { roundId })).toMatchObject({ data: { rows: [{ fileRef: pinned.fileRef, result }] } });
  await workspace(false);
  expect(await act('roundLogFileDelete', { attachmentId, reason: 'Duplicate received data' })).toMatchObject({ outcome: 'ok' });
  await workspace(true);
});

it('reports nextRoundSeq over all project Rounds for uploaders and null for viewers', async () => {
  setRole('admin');
  const { projectId } = stageLifecycleFixture({ noOpenRound: true, roundOwnerReaders: ['admin'] });
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.menuId === 'log-models'),
    actions: logModelsActionsMock.filter(item => ['logLifecycle.roundOpen', 'logLifecycle.roundClose'].includes(item.spec.id)),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Parameters<typeof createMockAdapter>[0]['registry']['menus'][number]] },
    permissions: [...KERNEL_PERMISSIONS, ROUND_MANAGE],
  });
  const opened = await adapter.menuAction({
    action: 'logLifecycle.roundOpen', context: {}, idempotencyKey: crypto.randomUUID(),
    input: { projectId, sampleSet: { sourceOwner: 'synthetic', files: [{ fileRef: 's3://synthetic/a.log', order: 1, sha256: 'a'.repeat(64) }] } },
  });
  expect(opened.outcome).toBe('ok');
  const { roundId } = opened.data as { roundId: string };
  expect((await adapter.menuAction({
    action: 'logLifecycle.roundClose', context: {}, idempotencyKey: crypto.randomUUID(), expectedVersion: '1', input: { id: roundId },
  })).outcome).toBe('ok');

  setRole('engineer');
  expect(await adapter.menuQuery({ endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId } })).toMatchObject({
    outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: 2 }, rounds: [] },
  });
  setRole('viewer');
  expect(await adapter.menuQuery({ endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId } })).toMatchObject({
    outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: null }, rounds: [] },
  });

  const restricted = createMockAdapter({
    endpoints: logLifecycleMock.filter(item => item.spec.id === 'logLifecycle.roundWorkspace'),
    latency: 0,
    registry: { menus: [{ id: 'log-models', permission: 'platform:view', requiresScope: false } as unknown as Parameters<typeof createMockAdapter>[0]['registry']['menus'][number]] },
    permissions: KERNEL_PERMISSIONS,
  });
  setRole('engineer');
  expect(await restricted.menuQuery({ endpoint: 'logLifecycle.roundWorkspace', context: {}, params: { projectId } })).toMatchObject({
    outcome: 'ok', data: { project: { id: projectId, nextRoundSeq: null }, rounds: [] },
  });
});
