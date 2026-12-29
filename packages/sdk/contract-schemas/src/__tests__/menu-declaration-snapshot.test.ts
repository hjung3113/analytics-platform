import { defineAction, defineEndpoint, menuPermission } from '@ap/contracts';
import { canonicalJson, collectDeclarations, menuDeclarationSnapshot, menuDeclarationSnapshotPlugin, MENU_DECLARATION_SNAPSHOT_VERSION, MenuDeclarationSnapshotError } from '@ap/contracts/build';
import { describe, expect, it } from 'vitest';
import { menuDeclarationSnapshotSchema, MENU_DECLARATION_SNAPSHOT_SCHEMA_VERSION, SCHEMA_FILES, toJsonSchema } from '../index.ts';

// The emitter lives in @ap/contracts (the one SDK package both the repo app and the out-of-repo start kit install); these
// tests pin its output to this schema (#1900).
const rows = defineEndpoint<{ q: string }, unknown>({
  id: 'syn.rows', menuId: 'syn', paramKeys: { q: true }, permission: menuPermission('syn:view'), requiresScope: true,
  context: { time: 'apply' }, kinds: ['coverage'], limits: { maxRows: 10 }, mergeTimeDomain: false,
});
const sum = defineEndpoint<Record<never, true>, unknown>({
  id: 'syn.sum', menuId: 'syn', paramKeys: {}, permission: menuPermission('syn:view'), requiresScope: true, context: {}, kinds: [], mergeTimeDomain: false,
});
const save = defineAction<{ name: string }, unknown>({
  id: 'syn.save', menuId: 'syn', inputKeys: { name: true }, permission: menuPermission('syn:edit'), requiresScope: true, concurrency: 'none', invalidates: [rows],
});
const menus = [
  { id: 'syn', space: 'mars', permission: 'syn:view', requiresScope: true, context: { time: 'apply', roomNames: 'unsupported', metric: 'reference' } as const },
  { id: 'alpha', space: '', permission: 'platform:view', requiresScope: false, context: {} },
];
const input = { sdkVersion: '0.0.0-test', menus, permissions: ['syn:view', 'syn:edit', 'syn:view'], endpoints: [sum, rows], actions: [save] };

describe('menu declaration snapshot', () => {
  it.each(['mars', null, 'unknown'])('checks declared group space %j in the build', async (space) => {
    const plugin = menuDeclarationSnapshotPlugin({
      registry: 'fixture', declarationModules: [], sdkVersion: '1',
      load: async () => ({ declarations: { spaces: [{ id: 'mars' }], groups: [{ id: 'analysis', space }], menus: [{ ...menus[0], group: 'analysis' }] } }),
    });
    const output: unknown[] = [];
    const emit = plugin.generateBundle.call({ emitFile: (file) => { output.push(JSON.parse(file.source)); return file.fileName; } });
    if (space === 'unknown') {
      await expect(emit).rejects.toThrow(/space/);
      return;
    }
    await emit;
    expect(menuDeclarationSnapshotSchema.parse(output[0]).menus).toMatchObject([{ id: 'syn', space: space ?? '' }]);
  });

  it('rejects a missing space field', () => {
    const snapshot = menuDeclarationSnapshot(input);
    const { space: _space, ...menu } = snapshot.menus[0]!;
    expect(menuDeclarationSnapshotSchema.safeParse({ ...snapshot, menus: [menu] }).success).toBe(false);
  });
  it('emits a file the schema accepts: version 2, applied Context only, key lists, invalidates as ids', () => {
    const snapshot = menuDeclarationSnapshot(input);
    expect(menuDeclarationSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(MENU_DECLARATION_SNAPSHOT_VERSION).toBe(MENU_DECLARATION_SNAPSHOT_SCHEMA_VERSION);
    expect(snapshot.menus.find((menu) => menu.id === 'syn')?.context).toEqual({ metric: 'reference', time: 'apply' });
    expect(snapshot.endpoints.find((row) => row.id === 'syn.rows')).toEqual({
      id: 'syn.rows', menuId: 'syn', paramKeys: ['q'], permission: 'syn:view', requiresScope: true, context: { time: 'apply' }, kinds: ['coverage'], limits: { maxRows: 10 }, mergeTimeDomain: false,
    });
    expect(snapshot.actions).toEqual([{ id: 'syn.save', menuId: 'syn', inputKeys: ['name'], permission: 'syn:edit', requiresScope: true, concurrency: 'none', invalidates: ['syn.rows'] }]);
  });

  it('leaves the emitted declaration and digest identical with a client refusal policy', () => {
    const configured = { ...save, invalidatesOnRefusal: { outcomes: ['not_found'] as const, codes: ['stale'] } };
    const snapshot = menuDeclarationSnapshot({ ...input, actions: [configured] });
    expect(snapshot).toEqual(menuDeclarationSnapshot(input));
    expect(menuDeclarationSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('orders rows by id and the vocabulary sorted and distinct, whatever the input order', () => {
    const snapshot = menuDeclarationSnapshot(input);
    expect(snapshot.menus.map((menu) => menu.id)).toEqual(['alpha', 'syn']);
    expect(snapshot.endpoints.map((row) => row.id)).toEqual(['syn.rows', 'syn.sum']);
    expect(snapshot.permissions).toEqual(['syn:edit', 'syn:view']);
    const reversed = menuDeclarationSnapshot({ ...input, menus: [...menus].reverse(), endpoints: [rows, sum], permissions: ['syn:edit', 'syn:view'] });
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(snapshot));
  });

  it('digest is sha256 over the canonical JSON of the rest, stable, and moves with any menu-owned field', () => {
    const snapshot = menuDeclarationSnapshot(input);
    expect(snapshot.digest).toBe(menuDeclarationSnapshot(input).digest);
    expect(canonicalJson({ b: [2, { d: 1, c: 'é' }], a: null })).toBe('{"a":null,"b":[2,{"c":"é","d":1}]}');
    // Fixed vector, computed once with node:crypto over the canonical JSON; the core server pins the same value.
    const minimal = menuDeclarationSnapshot({ sdkVersion: '1', menus: [], endpoints: [] });
    expect(minimal.digest).toBe(DIGEST_OF_MINIMAL);
    const weaker = menuDeclarationSnapshot({ ...input, endpoints: [sum, { ...rows, permission: menuPermission('platform:view') }] });
    expect(weaker.digest).not.toBe(snapshot.digest);
  });

  it('pins the digest of a populated snapshot without chunk or columns', () => {
    expect(menuDeclarationSnapshot(input).digest).toBe('sha256:a77c5de9c3be12b9d2d5697e971989562d0cb0b39bac5f8650d378fb2a8482c1');
  });

  it.each([
    { chunk: { maxMinutes: 30 } },
    { columns: { dictionary: ['state'] } },
  ])('includes %j in the digest for an otherwise identical endpoint', (field) => {
    const endpoint = defineEndpoint<{ from: string; to: string; version: string }, unknown>({
      ...rows,
      id: 'syn.bars',
      paramKeys: { from: true, to: true, version: true },
    });
    const before = menuDeclarationSnapshot({ ...input, endpoints: [sum, rows, endpoint] });
    const after = menuDeclarationSnapshot({ ...input, endpoints: [sum, rows, { ...endpoint, ...field }] });
    expect(menuDeclarationSnapshotSchema.parse(after)).toEqual(after);
    expect(after.endpoints.find((row) => row.id === 'syn.bars')).toEqual({
      ...before.endpoints.find((row) => row.id === 'syn.bars'),
      ...field,
    });
    expect(after.digest).not.toBe(before.digest);
  });

  it.each([
    ['menu', { ...input, menus: [...menus, menus[0]!] }, 'menu syn'],
    ['endpoint', { ...input, endpoints: [rows, { ...rows }] }, 'endpoint syn.rows'],
    ['action', { ...input, actions: [save, { ...save }] }, 'action syn.save'],
  ])('refuses a duplicate %s id', (_kind, duplicated, named) => {
    expect(() => menuDeclarationSnapshot(duplicated)).toThrow(MenuDeclarationSnapshotError);
    expect(() => menuDeclarationSnapshot(duplicated)).toThrow(named);
  });

  it('collects endpoints and actions from module exports, grouped objects included, one row per declaration', () => {
    const found = collectDeclarations([{ rows, grouped: { rows, sum }, save, other: 3, list: [rows] }]);
    expect(found.endpoints).toEqual([rows, sum]);
    expect(found.actions).toEqual([save]);
  });

  it('schema refuses an unknown schemaVersion, a stray field and a malformed digest', () => {
    const snapshot = menuDeclarationSnapshot(input);
    expect(menuDeclarationSnapshotSchema.safeParse({ ...snapshot, schemaVersion: 1 }).success).toBe(false);
    expect(menuDeclarationSnapshotSchema.safeParse({ ...snapshot, extra: true }).success).toBe(false);
    expect(menuDeclarationSnapshotSchema.safeParse({ ...snapshot, digest: 'md5:00' }).success).toBe(false);
    expect(Object.keys(SCHEMA_FILES)).toContain('menuDeclarationSnapshot');
    expect(toJsonSchema(menuDeclarationSnapshotSchema)).toMatchObject({ additionalProperties: false });
  });
});

const DIGEST_OF_MINIMAL = 'sha256:c32e2de4b9371b3c068c8ff95fc661b9a5f0c5068fb24bc77dc45dcdf5a06ca9';
