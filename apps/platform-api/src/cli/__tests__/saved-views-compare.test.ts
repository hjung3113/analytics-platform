// The exit codes of `saved-views-compare` that no stored row can produce on demand: an empty store, and a row that converts back differently.
import { afterEach, expect, it, vi } from 'vitest';

const stub = vi.hoisted(() => ({ rows: [] as object[], end: vi.fn(async () => {}), changesName: false }));
vi.mock('../pool.js', () => ({
  createCliPool: () => ({
    connect: async () => ({ query: async (sql: string) => ({ rows: sql.includes('core.saved_views') ? stub.rows : [] }), release: () => {} }),
    end: stub.end,
  }),
}));
vi.mock('../../modules/saved-views/core-view-converter.js', async (original) => {
  const actual = await original<typeof import('../../modules/saved-views/core-view-converter.js')>();
  return {
    ...actual,
    toLegacyRow: (result: Parameters<typeof actual.toLegacyRow>[0]) => ({ ...actual.toLegacyRow(result), ...(stub.changesName ? { name: 'changed' } : {}) }),
  };
});

const row = {
  id: '44810000-0000-4000-8000-000000000002', workspaceId: '44810000-0000-4000-8000-000000000003', actorId: '44810000-0000-4000-8000-000000000004',
  surface: 'voc', name: 'Synthetic view', filterPayload: { view: 'inbox' }, createdAt: '2026-01-02 03:04:05.678901+00', updatedAt: new Date(0), rounded: false,
};
const { argv, exitCode } = process;
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each([
  ['an empty store', [], false, 0, []],
  ['a row that comes back equal', [row], false, 0, [{ convertible: 1, roundTripDiffers: 0 }]],
  ['a row that comes back changed', [row], true, 1, [{ convertible: 1, roundTripDiffers: 1 }]],
])('%s', async (_case, rows, changesName, code, printed) => {
  Object.assign(stub, { rows, changesName });
  stub.end.mockClear();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubEnv('DATABASE_URL', 'postgres://unused');
  process.argv = ['node', 'src/cli/saved-views-compare.ts'];
  process.exitCode = undefined;
  vi.resetModules();
  await import('../saved-views-compare.js');
  await vi.waitFor(() => expect(stub.end).toHaveBeenCalled());
  expect(process.exitCode).toBe(code);
  expect(JSON.parse(String(info.mock.calls[0]?.[0]))).toMatchObject(printed);
});
