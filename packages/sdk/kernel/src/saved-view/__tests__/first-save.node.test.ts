import { describe, expect, it } from 'vitest';
import { isUuid, type Result, type SavedViewDraft, type SavedViewEntry, type SavedViewStore } from '@ap/contracts';
import { createFakeSavedViewStore } from '../fake-store';
import { createFirstSave } from '../first-save';

const conditionDraft = (name = 'Photo set'): SavedViewDraft => ({
  schemaVersion: 1,
  kind: 'condition-set',
  name,
  context: { roomNames: ['PHOTO'] },
  savedScopeId: 'MEM',
});

const menuDraft = (over: { name?: string; myMenu?: true } = {}): SavedViewDraft => ({
  schemaVersion: 1,
  kind: 'menu-view',
  name: over.name ?? 'Photo set',
  menuId: 'home',
  menuSchemaVersion: 1,
  context: { roomNames: ['PHOTO'] },
  savedScopeId: 'MEM',
  page: [],
  chartOptions: {},
  layout: null,
  panels: null,
  ...(over.myMenu ? { myMenu: true } : {}),
});

const groupDraft = (name = 'Photo group'): SavedViewDraft => ({
  schemaVersion: 1,
  kind: 'custom-group',
  name,
  savedScopeId: 'MEM',
  target: { fixed: ['E1'] },
});

function spyStore(base: Pick<SavedViewStore, 'save'>) {
  const sent: { draft: SavedViewDraft; key: string | undefined }[] = [];
  const store: Pick<SavedViewStore, 'save'> = {
    save(input, opts) {
      sent.push({ draft: structuredClone(input), key: opts?.idempotencyKey });
      return base.save(input, opts);
    },
  };
  return { store, sent };
}

describe('createFirstSave', () => {
  it('sends the first press of a draft with a new UUIDv4 key and repeated=false', async () => {
    const fake = createFakeSavedViewStore();
    const { store, sent } = spyStore(fake);
    const firstSave = createFirstSave();

    const out = await firstSave.send(store, conditionDraft());

    expect(out.result.ok).toBe(true);
    expect(out.unknown).toBe(false);
    expect(out.repeated).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.key).toBeDefined();
    expect(isUuid(sent[0]?.key ?? '')).toBe(true);
  });

  it.each(['unavailable', 'throw'] as const)(
    'reuses the same key and exact draft bytes on repeat (with trimmed-name match) after %s',
    async mode => {
      const fake = createFakeSavedViewStore();
      if (mode === 'unavailable') fake.loseSave = true;
      let throwNext = mode === 'throw';
      const { store, sent } = spyStore({
        async save(input, opts) {
          const res = await fake.save(input, opts);
          if (throwNext) {
            throwNext = false;
            throw new Error('network lost');
          }
          return res;
        },
      });
      const firstSave = createFirstSave();

      const first = await firstSave.send(store, { ...conditionDraft('  Photo set  ') });
      expect(first).toEqual({ result: { ok: false, reason: 'unavailable' }, unknown: true, repeated: false });
      expect(fake.rows.size).toBe(1);

      fake.loseSave = false;
      const second = await firstSave.send(store, {
        savedScopeId: 'MEM',
        context: { roomNames: ['PHOTO'] },
        name: 'Photo set',
        kind: 'condition-set',
        schemaVersion: 1,
      });
      expect(second.result.ok).toBe(true);
      expect(second.unknown).toBe(false);
      expect(second.repeated).toBe(true);
      expect(fake.rows.size).toBe(1);
      expect(sent).toHaveLength(2);
      expect(sent[1]?.key).toBe(sent[0]?.key);
      expect(JSON.stringify(sent[1]?.draft)).toBe(JSON.stringify(sent[0]?.draft));
    },
  );

  it.each([
    ['changed name', menuDraft({ name: 'Other name' })],
    ['changed unit (kind)', conditionDraft('Photo set')],
    ['changed My Menus flag', menuDraft({ name: 'Photo set', myMenu: true })],
  ] as const)('gives a new key for %s while keeping the earlier unknown draft remembered', async (_label, otherDraft) => {
    const fake = createFakeSavedViewStore();
    fake.loseSave = true;
    const { store, sent } = spyStore(fake);
    const firstSave = createFirstSave();

    const initial = menuDraft({ name: 'Photo set' });
    const first = await firstSave.send(store, initial);
    expect(first.unknown).toBe(true);
    expect(first.repeated).toBe(false);

    fake.loseSave = false;
    const second = await firstSave.send(store, otherDraft);
    expect(second.result.ok).toBe(true);
    expect(second.unknown).toBe(false);
    expect(second.repeated).toBe(false);
    expect(sent[1]?.key).not.toBe(sent[0]?.key);

    const retryInitial = await firstSave.send(store, initial);
    expect(retryInitial.result.ok).toBe(true);
    expect(retryInitial.unknown).toBe(false);
    expect(retryInitial.repeated).toBe(true);
    expect(sent[2]?.key).toBe(sent[0]?.key);
    expect(fake.rows.size).toBe(2);
  });

  it.each<Result<SavedViewEntry>>([
    { ok: true, value: {} as SavedViewEntry },
    { ok: false, reason: 'invalid', detail: 'bad' },
    { ok: false, reason: 'forbidden' },
    { ok: false, reason: 'conflict' },
  ])('forgets the draft after a known outcome ($reason / ok=$ok) so the next press gets a new key', async known => {
    const keys: (string | undefined)[] = [];
    const store: Pick<SavedViewStore, 'save'> = {
      async save(_input, opts) {
        keys.push(opts?.idempotencyKey);
        return known;
      },
    };
    const firstSave = createFirstSave();
    const draft = conditionDraft();

    const first = await firstSave.send(store, draft);
    expect(first.unknown).toBe(false);
    expect(first.repeated).toBe(false);
    expect(first.result).toEqual(known);

    const second = await firstSave.send(store, draft);
    expect(second.unknown).toBe(false);
    expect(second.repeated).toBe(false);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('uses fresh keys on a new instance (dialog closed and opened again)', async () => {
    const fake = createFakeSavedViewStore();
    fake.loseSave = true;
    const { store, sent } = spyStore(fake);

    const firstInstance = createFirstSave();
    await firstInstance.send(store, conditionDraft());

    fake.loseSave = false;
    const secondInstance = createFirstSave();
    const out = await secondInstance.send(store, conditionDraft());

    expect(out.repeated).toBe(false);
    expect(sent[1]?.key).not.toBe(sent[0]?.key);
  });

  it('shares the key across two concurrent sends of the same draft and forgets when one succeeds', async () => {
    const resolvers: ((value: Result<SavedViewEntry>) => void)[] = [];
    const keys: (string | undefined)[] = [];
    const store: Pick<SavedViewStore, 'save'> = {
      save(_input, opts) {
        keys.push(opts?.idempotencyKey);
        return new Promise(resolve => { resolvers.push(resolve); });
      },
    };
    const firstSave = createFirstSave();
    const draft = conditionDraft();

    const p1 = firstSave.send(store, draft);
    const p2 = firstSave.send(store, draft);

    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);

    resolvers[1]?.({ ok: true, value: {} as SavedViewEntry });
    resolvers[0]?.({ ok: false, reason: 'unavailable' });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toMatchObject({ unknown: true, repeated: false });
    expect(r2).toMatchObject({ unknown: false, repeated: true });

    // Already forgotten by r2's known outcome, so a third send starts fresh.
    const p3 = firstSave.send(store, draft);
    resolvers[2]?.({ ok: true, value: {} as SavedViewEntry });
    const r3 = await p3;
    expect(r3.repeated).toBe(false);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('holds its own copy of the draft, unaffected by caller or store mutations', async () => {
    const sent: SavedViewDraft[] = [];
    const keys: (string | undefined)[] = [];
    let attempt = 0;
    const store: Pick<SavedViewStore, 'save'> = {
      async save(input, opts) {
        sent.push(structuredClone(input));
        keys.push(opts?.idempotencyKey);
        if (input.kind === 'custom-group' && 'fixed' in input.target) {
          (input.target.fixed as string[]).push('MUTATED_BY_STORE');
        }
        attempt += 1;
        return attempt === 1 ? { ok: false, reason: 'unavailable' } : { ok: true, value: {} as SavedViewEntry };
      },
    };
    const firstSave = createFirstSave();
    const callerDraft = groupDraft();

    await firstSave.send(store, callerDraft);
    // Caller mutates the original object after sending.
    if (callerDraft.kind === 'custom-group' && 'fixed' in callerDraft.target) {
      (callerDraft.target.fixed as string[]).push('MUTATED_BY_CALLER');
    }

    // Sending the mutated object is a different draft -> new key.
    const different = await firstSave.send(store, callerDraft);
    expect(different.repeated).toBe(false);
    expect(keys[1]).not.toBe(keys[0]);

    // Sending a fresh copy of the original draft matches the remembered copy and resends clean bytes.
    const repeat = await firstSave.send(store, groupDraft());
    expect(repeat.repeated).toBe(true);
    expect(keys[2]).toBe(keys[0]);
    expect(sent[2]).toEqual(groupDraft());
  });
});
