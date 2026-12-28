import { DATA_FILE_MIME_TYPES, UPLOAD_FILE_MAX_BYTES, sha256Hex } from '@ap/contracts';
import type { ActionResponse, ApiResponse, CreateNoticeInput, Notice, PreferencesSnapshot, UploadedFile } from '@ap/contracts';
import type { ConformanceCheck, PortMethod, ServerConformanceHarness } from '../../types';
import { CONSOLE_ACCESS, assessmentProblem, describeAction, describeResponse, missingEnvelopeKey, sameJson } from '../../helpers';

/** Each preference check reads back what it wrote, so every one declares the three preference methods. */
const PREFERENCES: readonly PortMethod[] = ['readPreferences', 'patchPreferences', 'importPreferences'];
const NOTICES: readonly PortMethod[] = ['listNotices', 'saveNotice', 'deleteNotice'];
/**
 * `restoreNotice` is an optional capability (#3764). An adapter that resolves its members from the active actor cannot
 * be probed at plan time, so each restore check looks for the member where it runs, inside the actor: absent is a skip
 * that says so, never a failure.
 */
const NO_RESTORE = { skipped: 'the adapter provides no restoreNotice inside the actor context (an optional capability): nothing to judge' };
const UPLOAD: readonly PortMethod[] = ['uploadFile'];
const MEMBER_KEYS = ['affiliation', 'displayName', 'userId'];
/** A key in the preference grammar that no earlier run wrote (columns:<preferenceKey>, ADR-0098). */
const freshKey = () => `columns:conformance-${crypto.randomUUID()}`;
const text = { ko: '적합성', en: 'Conformance' };
const draft = (): Omit<CreateNoticeInput, 'idempotencyKey'> => ({ title: text, content: text, scopeId: null, until: '2099-01-01T00:00:00' });

/**
 * Preferences, people lookup and notices (ADR-0098). Server-owned per-user state: the granted actor and a second user
 * must not see each other's keys, an import never overwrites a server value, and a notice write needs `console:access`,
 * the version and a replay-safe key. Methods a server has not built yet are listed out of `implemented` and show as skipped.
 */
export function planServiceChecks(harness: ServerConformanceHarness): ConformanceCheck[] {
  const { adapter } = harness;
  const checks: ConformanceCheck[] = [];
  const snapshotProblem = (r: ApiResponse<PreferencesSnapshot>, name: string): string | null => {
    if (r.outcome !== 'ok') return `${name}: expected ok, got ${describeResponse(r)}`;
    const missing = missingEnvelopeKey(r, 'assessments') ?? missingEnvelopeKey(r, 'trust');
    if (missing) return `${name}: ${missing}`;
    if (r.trust !== null || r.assessments.length > 0) return `${name}: preferences are not mart data — trust null, assessments []`;
    if (r.data === null || typeof r.data.values !== 'object' || r.data.values === null || Array.isArray(r.data.values)) return `${name}: data.values is an object`;
    if (r.data.importedAt !== null && typeof r.data.importedAt !== 'string') return `${name}: data.importedAt is a string or null`;
    return assessmentProblem(r.assessments, r.outcome);
  };

  checks.push({
    id: 'port · patchPreferences stores, merges and removes keys; null is a value',
    uses: PREFERENCES,
    mode: 'granted',
    run: async () => {
      const [a, b] = [freshKey(), freshKey()];
      const first = await adapter.patchPreferences({ set: { [a]: { n: [1, 'x', null] }, [b]: null } });
      const bad = snapshotProblem(first, 'patchPreferences');
      if (bad) return bad;
      const theme = { version: 1, from: 'violet', chart: { set: 'sample' } };
      const chartKeys = { v: 1, set: 'letters', own: { 'view.back': 'Shift+KeyB', 'future.action': 'Alt+KeyQ', 'future.off': null } };
      const merged = await adapter.patchPreferences({ remove: [b], set: { lang: 'ko', motion: 'reduce', theme, chartKeys } });
      const mergedBad = snapshotProblem(merged, 'patchPreferences (merge)');
      if (mergedBad) return mergedBad;
      const read = await adapter.readPreferences();
      const readBad = snapshotProblem(read, 'readPreferences');
      if (readBad) return readBad;
      const values = read.data!.values;
      if (JSON.stringify(values[a]) !== JSON.stringify({ n: [1, 'x', null] })) return 'a later patch overwrote a key it did not name — writes patch keys, never the whole account';
      if (Object.hasOwn(values, b)) return 'remove did not delete the key';
      if (values['lang'] !== 'ko') return 'set did not store the language preference';
      if (values['motion'] !== 'reduce') return 'readPreferences did not return the motion choice written by patchPreferences';
      if (!sameJson(values['theme'], theme)) return 'readPreferences did not return the theme written by patchPreferences, unread parts included';
      if (!sameJson(values['chartKeys'], chartKeys)) return 'readPreferences did not return the chartKeys written by patchPreferences, unknown action ids included';
      const stored = await adapter.patchPreferences({ set: { [b]: null } });
      if (stored.outcome !== 'ok' || stored.data?.values[b] !== null) return 'null must be stored as null, not treated as remove';
      return null;
    },
  });
  checks.push({
    id: 'port · patchPreferences rejects overlapping set/remove, bad keys and a forged identity, and writes nothing',
    uses: PREFERENCES,
    mode: 'granted',
    run: async () => {
      const key = freshKey();
      const attempts: [string, unknown][] = [
        ['a key in both set and remove', { set: { [key]: 1 }, remove: [key] }],
        ['a key outside the grammar', { set: { 'favorites:someone-else': 1 } }],
        ['a client identity field', { userId: 'someone-else', set: { [key]: 1 } }],
      ];
      for (const [name, patch] of attempts) {
        const r = await adapter.patchPreferences(patch as never);
        if (r.outcome === 'ok') return `${name}: expected a rejection, got ok`;
        if (r.data !== null) return `${name}: a rejection carries no data`;
      }
      const read = await adapter.readPreferences();
      if (read.outcome === 'ok' && Object.hasOwn(read.data!.values, key)) return 'a rejected patch still wrote a key';
      return null;
    },
  });
  checks.push({
    id: 'port · importPreferences keeps server values, saves missing keys once, and is a no-op afterwards',
    uses: PREFERENCES,
    mode: 'granted',
    run: async () => {
      const before = await adapter.readPreferences();
      const beforeBad = snapshotProblem(before, 'readPreferences');
      if (beforeBad) return beforeBad;
      const [held, missing] = [freshKey(), freshKey()];
      const seeded = await adapter.patchPreferences({ set: { [held]: 'server' } });
      if (seeded.outcome !== 'ok') return `patchPreferences: expected ok, got ${describeResponse(seeded)}`;
      const done = await adapter.importPreferences({ values: { [held]: 'browser', [missing]: 'browser' } });
      const doneBad = snapshotProblem(done, 'importPreferences');
      if (doneBad) return doneBad;
      if (done.data!.importedAt === null) return 'the acknowledgement is importedAt !== null after the commit';
      if (done.data!.values[held] !== 'server') return 'import overwrote a key the server already holds — the server value wins';
      const added = Object.hasOwn(done.data!.values, missing);
      if (before.data!.importedAt === null && !added) return 'the first import dropped a missing key';
      if (before.data!.importedAt !== null && added) return 'an import after completion changed data — it is a permanent no-op';
      const late = freshKey();
      const again = await adapter.importPreferences({ values: { [late]: 'browser' } });
      if (again.outcome !== 'ok') return `a repeated import: expected ok, got ${describeResponse(again)}`;
      if (Object.hasOwn(again.data!.values, late)) return 'a second import saved a key — after completion it must not resurrect or add keys';
      if (again.data!.importedAt !== done.data!.importedAt) return 'the completion instant must not move on a repeated import';
      const bad = await adapter.importPreferences({ values: { [late]: 1 }, userId: 'someone-else' } as never);
      if (bad.outcome === 'ok') return 'an import carrying an identity field must be rejected';
      return null;
    },
  });
  checks.push({
    id: 'port · preferences are per session user: a second user neither reads nor is changed by them',
    uses: PREFERENCES,
    mode: 'sequential',
    run: async () => {
      const key = freshKey();
      const written = await harness.asGranted(() => adapter.patchPreferences({ set: { [key]: 'granted' } }));
      if (written.outcome !== 'ok') return `patchPreferences: expected ok, got ${describeResponse(written)}`;
      const other = await harness.asOtherAnnotator(() => adapter.readPreferences());
      if (other.outcome !== 'ok') return `the second user's readPreferences: expected ok, got ${describeResponse(other)}`;
      if (Object.hasOwn(other.data!.values, key)) return "the second user reads the granted user's key — preferences are per authenticated user";
      await harness.asOtherAnnotator(() => adapter.patchPreferences({ set: { [key]: 'other' } }));
      const back = await harness.asGranted(() => adapter.readPreferences());
      if (back.outcome !== 'ok' || back.data!.values[key] !== 'granted') return "the second user's write changed the granted user's value";
      return null;
    },
  });

  checks.push({
    id: 'port · lookupPeople answers exact ids with GroupMember fields only; unknown ids are absent',
    uses: ['session', 'lookupPeople'],
    mode: 'granted',
    nonEnvelope: true,
    run: async () => {
      const own = adapter.session().user.id;
      const found = await adapter.lookupPeople([own, '__conformance_unknown_person']);
      if (!Array.isArray(found)) return `lookupPeople answers an array, got ${typeof found}`;
      if (found.some(p => p.userId === '__conformance_unknown_person')) return 'an unknown id must be absent, not echoed as a placeholder';
      for (const person of found) {
        if (JSON.stringify(Object.keys(person).sort()) !== JSON.stringify(MEMBER_KEYS)) return `a person carries ${Object.keys(person).join(', ')} — exactly userId, displayName, affiliation (no role or grant data)`;
        if (![person.userId, person.displayName, person.affiliation].every(v => typeof v === 'string')) return 'every GroupMember field is a string';
        if (person.userId !== own) return `asked for ${own} only, got ${person.userId} — an exact lookup is not a search`;
      }
      if ((await adapter.lookupPeople([])).length !== 0) return 'an empty id list answers an empty list';
      // The shape checks above also pass for a port that always answers []: only a person the session can really see proves a lookup.
      const visible = harness.ports.visiblePersonId;
      if (visible === undefined) return { skipped: 'ports.visiblePersonId is not provided: no known visible person to look up, so an always-empty lookupPeople cannot be told apart from a working one' };
      const asked = await adapter.lookupPeople([visible, '__conformance_unknown_person']);
      if (!Array.isArray(asked)) return `lookupPeople answers an array, got ${typeof asked}`;
      const row = asked.find(p => p.userId === visible);
      if (!row) return `asked for the visible person ${visible}, got ${asked.length === 0 ? 'no rows' : asked.map(p => p.userId).join(', ')} — a visible id must be returned`;
      if (JSON.stringify(Object.keys(row).sort()) !== JSON.stringify(MEMBER_KEYS) || ![row.displayName, row.affiliation].every(v => typeof v === 'string')) return `the visible person carries ${Object.keys(row).join(', ')} — exactly userId, displayName, affiliation, all strings`;
      if (asked.length !== 1) return `asked for ${visible} and an unknown id, got ${asked.length} rows — only the visible person is returned`;
      return null;
    },
  });

  for (const [what, over] of [
    ['a non-UUID key', { idempotencyKey: 'not-a-uuid' }],
    ['an impossible date', { until: '2026-02-30T00:00:00' }],
  ] as const) {
    checks.push({
      id: `port · saveNotice rejects ${what}`,
      uses: ['saveNotice'], mode: 'console',
      run: async () => {
        const input = { ...draft(), idempotencyKey: crypto.randomUUID() };
        const result = await adapter.saveNotice({ ...input, ...over });
        return result.outcome === 'invalid' ? null : `${what}: expected invalid, got ${describeAction(result)}`;
      },
    });
  }
  checks.push({
    id: 'port · saveNotice replays a UUID key regardless of letter case',
    uses: ['saveNotice', 'deleteNotice'], mode: 'console',
    run: async () => {
      const input = { ...draft(), idempotencyKey: `abcdefab${crypto.randomUUID().slice(8)}` };
      const first = await adapter.saveNotice(input);
      if (first.outcome !== 'ok' || first.data === null) return `first save: expected ok, got ${describeAction(first)}`;
      const retry = await adapter.saveNotice({ ...input, idempotencyKey: input.idempotencyKey.toUpperCase() });
      await adapter.deleteNotice({ id: first.data.id, expectedVersion: first.data.version, idempotencyKey: crypto.randomUUID() });
      return retry.outcome === 'ok' && retry.replayed === true && retry.data?.id === first.data.id ? null : 'UUID key letter case must replay the same notice';
    },
  });

  const noticeProblem = (r: ActionResponse<Notice>, name: string): string | null => {
    if (r.outcome !== 'ok') return `${name}: expected ok, got ${describeAction(r)}`;
    const n = r.data;
    if (n === null || typeof n.id !== 'string' || typeof n.version !== 'string' || n.id === '') return `${name}: the ok answer carries the stored notice with a server id and version`;
    if (r.version !== n.version) return `${name}: the answer's version is the notice's version after the write`;
    return null;
  };
  checks.push({
    id: 'port · notices: create, update under the version, stale update conflicts, delete, delete again not_found',
    uses: NOTICES,
    mode: 'console',
    run: async () => {
      const created = await adapter.saveNotice({ ...draft(), idempotencyKey: crypto.randomUUID() });
      const createdBad = noticeProblem(created, 'saveNotice (create)');
      if (createdBad) return createdBad;
      const notice = created.data!;
      const listed = await adapter.listNotices();
      const listMissing = missingEnvelopeKey(listed, 'assessments') ?? missingEnvelopeKey(listed, 'trust');
      if (listMissing) return `listNotices: ${listMissing}`;
      if (listed.outcome !== 'ok' || !listed.data?.items.some(item => item.id === notice.id)) return 'listNotices does not return the notice just created';
      if (listed.trust !== null || listed.assessments.length > 0) return 'listNotices is not mart data — trust null, assessments []';
      const updated = await adapter.saveNotice({ ...draft(), title: { ko: '수정', en: 'Edited' }, id: notice.id, expectedVersion: notice.version, idempotencyKey: crypto.randomUUID() });
      const updatedBad = noticeProblem(updated, 'saveNotice (update)');
      if (updatedBad) return updatedBad;
      if (updated.data!.version === notice.version) return 'an update must advance the version';
      const stale = await adapter.saveNotice({ ...draft(), id: notice.id, expectedVersion: notice.version, idempotencyKey: crypto.randomUUID() });
      if (stale.outcome !== 'conflict') return `an update under a stale version: expected conflict, got ${describeAction(stale)}`;
      if (stale.version !== updated.data!.version) return 'a conflict answers the current version';
      const gone = await adapter.deleteNotice({ id: notice.id, expectedVersion: updated.data!.version, idempotencyKey: crypto.randomUUID() });
      if (gone.outcome !== 'ok' || gone.data?.id !== notice.id) return `deleteNotice: expected ok with the id, got ${describeAction(gone)}`;
      const again = await adapter.deleteNotice({ id: notice.id, expectedVersion: updated.data!.version, idempotencyKey: crypto.randomUUID() });
      if (again.outcome !== 'not_found') return `deleting a deleted notice: expected not_found, got ${describeAction(again)}`;
      return null;
    },
  });
  checks.push({
    id: 'port · restoreNotice undoes a delete under the version; the notice is listed again',
    uses: ['listNotices', 'saveNotice', 'deleteNotice', 'restoreNotice'],
    mode: 'console',
    run: async () => {
      // The known fixture when it is live, at the version its last successful write left; null while the notice is not known to be live.
      // Every write to it, a wrongly accepted stale one included, is tracked before its outcome is judged, so the
      // `finally` below deletes at the version the fixture holds now.
      const fixture: { live: { id: string; version: string } | null } = { live: null };
      const judge = async (): Promise<string | null> => {
        /** Any successful write to the fixture advances it: the `finally` below must delete at the version it holds now. */
        const written = (answer: { outcome: string; version: string | null }) => {
          if (answer.outcome === 'ok' && typeof answer.version === 'string') fixture.live = { id: notice.id, version: answer.version };
        };
        const created = await adapter.saveNotice({ ...draft(), idempotencyKey: crypto.randomUUID() });
        const stored = created.data;
        if (created.outcome === 'ok' && typeof stored?.id === 'string' && stored.id !== '' && typeof stored.version === 'string') {
          fixture.live = { id: stored.id, version: stored.version };
        }
        const createdBad = noticeProblem(created, 'saveNotice (create)');
        if (createdBad) return createdBad;
        const notice = created.data!;
        const gone = await adapter.deleteNotice({ id: notice.id, expectedVersion: notice.version, idempotencyKey: crypto.randomUUID() });
        if (gone.outcome !== 'ok' || gone.data?.id !== notice.id) return `deleteNotice: expected ok with the notice id, got ${describeAction(gone)}`;
        fixture.live = null;
        if (gone.version === null || gone.version === notice.version) return 'deleteNotice: the ok answer carries a version the delete advanced';
        const listed = await adapter.listNotices();
        const listMissing = missingEnvelopeKey(listed, 'assessments') ?? missingEnvelopeKey(listed, 'trust');
        if (listMissing) return `listNotices after the delete: ${listMissing}`;
        // Only a successful `ok` / `empty` list proves the notice is absent; a failed read proves nothing.
        if (listed.outcome !== 'ok' && listed.outcome !== 'empty') return `listNotices after the delete: expected ok or empty, got ${describeResponse(listed)}`;
        if (listed.data?.items.some(item => item.id === notice.id)) return 'a deleted notice is still listed';
        const restored = await adapter.restoreNotice!({ id: notice.id, expectedVersion: gone.version, idempotencyKey: crypto.randomUUID() });
        // Captured before anything else is judged: from here the notice is live, and the `finally` below deletes it
        // whatever the following reads answer or throw.
        written(restored);
        // The success data is the id and nothing else: the receipt rule keeps the notice body out of a restore answer.
        if (restored.outcome !== 'ok' || restored.data?.id !== notice.id || restored.version === null) return `restoreNotice: expected ok with the notice id, got ${describeAction(restored)}`;
        if (Object.keys(restored.data).length !== 1) return `restoreNotice: expected ok with the notice id only (data is { id }, no notice body), got ${describeAction(restored)}`;
        // Three distinct versions: once restored, the version the notice had before the delete names no state it is in, so
        // a write held from before the delete must conflict and never land.
        if (new Set([notice.version, gone.version, restored.version]).size !== 3) return 'the versions before the delete, after it and after the restore are not three distinct versions — a pre-delete version would be valid again';
        const again = await adapter.listNotices();
        if (again.outcome !== 'ok' || !again.data?.items.some(item => item.id === notice.id)) return 'listNotices does not return the restored notice';
        if (again.data.items.filter(item => item.id === notice.id && item.version === restored.version).length !== 1) return 'the listed restored notice carries the version restore answered';
        const stale = await adapter.saveNotice({ ...draft(), id: notice.id, expectedVersion: notice.version, idempotencyKey: crypto.randomUUID() });
        // A defective host may have accepted it: the fixture then holds the version that write answered. Tracked
        // before the outcome is judged; the failure below is kept over the cleanup's.
        written(stale);
        if (stale.outcome !== 'conflict') return `an update under the pre-delete version after the restore: expected conflict, got ${describeAction(stale)}`;
        if (stale.version !== restored.version) return 'a conflict answers the current version';
        const resting = await adapter.restoreNotice!({ id: notice.id, expectedVersion: restored.version, idempotencyKey: crypto.randomUUID() });
        written(resting);
        if (resting.outcome !== 'not_found') return `restoring a notice that is not deleted: expected not_found, got ${describeAction(resting)}`;
        return null;
      };
      if (typeof adapter.restoreNotice !== 'function') return NO_RESTORE;
      let problem: string | null = null;
      try {
        problem = await judge();
      } finally {
        // Same test ownership as the replay check below: the fixture does not outlive the check, passed, failed or
        // thrown, so a run against a persistent test server leaves no live global notice behind. A cleanup that fails
        // is reported only when the judge found nothing, and a thrown judge keeps its own error.
        const live = fixture.live;
        if (live !== null) {
          let cleanupProblem: string | null = null;
          try {
            const cleanup = await adapter.deleteNotice({ id: live.id, expectedVersion: live.version, idempotencyKey: crypto.randomUUID() });
            if (cleanup.outcome !== 'ok') cleanupProblem = `the notice fixture could not be deleted: ${describeAction(cleanup)}`;
          } catch (error) {
            cleanupProblem = `the notice fixture could not be deleted: ${String(error)}`;
          }
          if (problem === null) problem = cleanupProblem;
        }
      }
      return problem;
    },
  });
  checks.push({
    id: 'port · saveNotice with the same idempotency key replays without a second write',
    uses: NOTICES,
    mode: 'console',
    run: async () => {
      const input = { ...draft(), idempotencyKey: crypto.randomUUID() };
      const first = await adapter.saveNotice(input);
      const firstBad = noticeProblem(first, 'saveNotice');
      if (firstBad) return firstBad;
      const retry = await adapter.saveNotice(input);
      if (retry.outcome !== 'ok' || retry.replayed !== true) return `a retry with the same key: expected ok with replayed true, got ${describeAction(retry)}`;
      if (retry.data?.id !== first.data!.id) return 'a replay answers the first notice, not a second one';
      const listed = await adapter.listNotices();
      if (listed.data?.items.filter(item => item.id === first.data!.id).length !== 1) return 'a replay created a second row';
      await adapter.deleteNotice({ id: first.data!.id, expectedVersion: first.data!.version, idempotencyKey: crypto.randomUUID() });
      return null;
    },
  });
  checks.push({
    id: 'port · saveNotice rejects a supplied author, id on create and unknown keys',
    uses: NOTICES,
    mode: 'console',
    run: async () => {
      for (const extra of [{ author: 'someone-else' }, { createdAt: '2026-10-28T00:00:00Z' }, { version: 'v9' }]) {
        const r = await adapter.saveNotice({ ...draft(), idempotencyKey: crypto.randomUUID(), ...extra } as never);
        if (r.outcome === 'ok') return `a create carrying ${Object.keys(extra)[0]} must be rejected (the server stamps identity and times)`;
        if (r.data !== null) return 'a rejected write carries no data';
      }
      return null;
    },
  });
  for (const [method, send] of [
    ['saveNotice', () => adapter.saveNotice({ ...draft(), idempotencyKey: crypto.randomUUID() })],
    ['deleteNotice', () => adapter.deleteNotice({ id: 'conformance-none', expectedVersion: 'v1', idempotencyKey: crypto.randomUUID() })],
    ['restoreNotice', () => adapter.restoreNotice!({ id: 'conformance-none', expectedVersion: 'v1', idempotencyKey: crypto.randomUUID() })],
  ] as const) {
    checks.push({
      id: `port · ${method} without console:access → forbidden`,
      uses: [method],
      mode: 'permission',
      run: () => harness.withoutPermission(CONSOLE_ACCESS, async () => {
        if (method === 'restoreNotice' && typeof adapter.restoreNotice !== 'function') return NO_RESTORE;
        const r = await send();
        return r.outcome === 'forbidden' ? null : `${method} requires ${CONSOLE_ACCESS}: expected forbidden, got ${describeAction(r)}`;
      }),
    });
  }

  // Generic file upload (#1741): optional port. An adapter without it, or a server not serving it, shows as skipped — never a pass.
  const NO_UPLOAD = { skipped: 'the adapter has no uploadFile (an optional port): nothing to judge' };
  const json = (text: string, type = 'application/json') => new Blob([text], { type });
  const uploadedProblem = (r: ActionResponse<UploadedFile>, name: string, sent: Blob): string | null => {
    if (r.outcome !== 'ok') return `${name}: expected ok, got ${describeAction(r)}`;
    const f = r.data;
    if (f === null || typeof f.id !== 'string' || f.id === '' || typeof f.name !== 'string' || f.name === '' || typeof f.mimeType !== 'string' || typeof f.size !== 'number') return `${name}: the ok answer carries the stored file — a server id, name, size and mimeType`;
    if (f.size !== sent.size) return `${name}: size is the number of bytes sent (${sent.size}), got ${f.size}`;
    if (f.mimeType !== sent.type) return `${name}: mimeType is the declared type ${sent.type}, got ${f.mimeType}`;
    return null;
  };
  checks.push({
    id: 'port · uploadFile stores one file and answers its id with the size and type recorded',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const file = json(JSON.stringify({ conformance: crypto.randomUUID() }));
      const r = await adapter.uploadFile({ file, name: 'conformance.batch.json', idempotencyKey: crypto.randomUUID() });
      const bad = uploadedProblem(r, 'uploadFile', file);
      if (bad) return bad;
      if (r.replayed !== false) return 'a first upload is not replayed';
      if (r.fieldErrors.length > 0) return 'an ok answer carries no field errors';
      return null;
    },
  });
  checks.push({
    id: 'port · uploadFile with the same idempotency key replays without a second object; the same key with another file conflicts',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const body = JSON.stringify({ conformance: crypto.randomUUID() });
      const input = { file: json(body), name: 'conformance.batch.json', idempotencyKey: crypto.randomUUID() };
      const first = await adapter.uploadFile(input);
      const firstBad = uploadedProblem(first, 'uploadFile', input.file);
      if (firstBad) return firstBad;
      const retry = await adapter.uploadFile(input);
      if (retry.outcome !== 'ok' || retry.replayed !== true) return `a retry with the same key and file: expected ok with replayed true, got ${describeAction(retry)}`;
      if (retry.data?.id !== first.data!.id) return 'a replay answers the first file, not a second one';
      const other = await adapter.uploadFile({ ...input, file: json(JSON.stringify({ conformance: crypto.randomUUID(), other: true })) });
      if (other.outcome !== 'conflict') return `the same key with another file: expected conflict, got ${describeAction(other)}`;
      if (other.data !== null) return 'a conflict carries no data';
      // Same name, type and length, other bytes: still another file, never the first one's id.
      const flipped = `[${body.slice(1)}`;
      const sameShape = await adapter.uploadFile({ ...input, file: json(flipped) });
      if (sameShape.outcome !== 'conflict') return `the same key with other bytes of the same name, type and size: expected conflict, got ${describeAction(sameShape)}`;
      return null;
    },
  });
  checks.push({
    id: 'port · uploadFile refuses a file over the size limit as invalid, and stores nothing',
    uses: UPLOAD,
    mode: 'granted',
    // Serializing and sending 32 MiB + 1 is slower than any other check: its own deadline, not the suite's.
    timeoutMs: 60_000,
    run: async (deadlineAdapter = adapter) => {
      if (typeof deadlineAdapter.uploadFile !== 'function') return NO_UPLOAD;
      const r = await deadlineAdapter.uploadFile({ file: new Blob([new Uint8Array(UPLOAD_FILE_MAX_BYTES + 1)], { type: 'application/json' }), name: 'conformance-too-large.json', idempotencyKey: crypto.randomUUID() });
      if (r.outcome !== 'invalid') return `a file of ${UPLOAD_FILE_MAX_BYTES + 1} bytes: expected invalid, got ${describeAction(r)}`;
      if (r.data !== null) return 'a refused upload carries no data';
      return null;
    },
  });
  checks.push({
    id: 'port · uploadFile refuses an unsupported or empty type and an unusable name as invalid',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const attempts: [string, Blob, string][] = [
        ['a type outside the allowed set', json('x', 'application/x-msdownload'), 'conformance.bin'],
        ['an empty declared type', new Blob(['x']), 'conformance.json'],
        ['a name that is empty once separators are removed', json('{}'), '//\\\\'],
      ];
      for (const [name, file, fileName] of attempts) {
        const r = await adapter.uploadFile({ file, name: fileName, idempotencyKey: crypto.randomUUID() });
        if (r.outcome !== 'invalid') return `${name}: expected invalid, got ${describeAction(r)}`;
        if (r.data !== null) return `${name}: a refused upload carries no data`;
      }
      return null;
    },
  });
  // The data-file profile (#3807): typed by extension plus content, answered with the SHA-256 of the stored bytes.
  checks.push({
    id: 'port · uploadFile data-file accepts a .tsv with no declared type and answers the SHA-256 of its bytes',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const bytes = new TextEncoder().encode(`a\tb\n1\t${crypto.randomUUID()}\n`);
      const r = await adapter.uploadFile({ file: new Blob([bytes]), name: 'conformance.tsv', idempotencyKey: crypto.randomUUID(), profile: 'data-file' });
      if (r.outcome !== 'ok' || r.data === null) return `a .tsv with no declared type: expected ok, got ${describeAction(r)}`;
      if (r.data.size !== bytes.byteLength) return `size is the number of bytes sent (${bytes.byteLength}), got ${r.data.size}`;
      if (r.data.mimeType !== DATA_FILE_MIME_TYPES['.tsv']) return `mimeType is the one of the extension (${DATA_FILE_MIME_TYPES['.tsv']}), got ${r.data.mimeType}`;
      if (r.data.sha256 !== sha256Hex(bytes)) return `sha256 is the lowercase hex SHA-256 of the bytes sent, got ${String(r.data.sha256)}`;
      return null;
    },
  });
  checks.push({
    id: 'port · uploadFile data-file refuses an .xls and a text file with a NUL byte as invalid',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const attempts: [string, Blob, string, string][] = [
        ['an .xls workbook', new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])]), 'conformance.xls', 'unsupported_type'],
        ['a .txt with a NUL byte', new Blob([new Uint8Array([0x61, 0x00, 0x62])], { type: 'text/plain' }), 'conformance.txt', 'type_mismatch'],
      ];
      for (const [name, file, fileName, code] of attempts) {
        const r = await adapter.uploadFile({ file, name: fileName, idempotencyKey: crypto.randomUUID(), profile: 'data-file' });
        if (r.outcome !== 'invalid') return `${name}: expected invalid, got ${describeAction(r)}`;
        if (r.data !== null) return `${name}: a refused upload carries no data`;
        if (!r.fieldErrors.some(error => error.code === code)) return `${name}: expected the field error ${code}`;
      }
      return null;
    },
  });
  checks.push({
    id: 'port · uploadFile data-file refuses an .xlsx that is not a zip as type_mismatch',
    uses: UPLOAD,
    mode: 'granted',
    run: async () => {
      if (typeof adapter.uploadFile !== 'function') return NO_UPLOAD;
      const r = await adapter.uploadFile({ file: new Blob([new TextEncoder().encode('a,b\n1,2\n')]), name: 'conformance.xlsx', idempotencyKey: crypto.randomUUID(), profile: 'data-file' });
      if (r.outcome !== 'invalid') return `an .xlsx without the zip signature: expected invalid, got ${describeAction(r)}`;
      if (r.data !== null) return 'a refused upload carries no data';
      if (!r.fieldErrors.some(error => error.code === 'type_mismatch')) return 'expected the field error type_mismatch';
      return null;
    },
  });
  // A server may bound concurrent uploads and answer the next one busy (the platform API holds a few slots), so the upload
  // checks of this concurrent batch run one after another: the suite's own concurrency must not fail a conforming server.
  let uploadTurn: Promise<unknown> = Promise.resolve();
  const oneUploadAtATime = (check: ConformanceCheck): ConformanceCheck => ({
    ...check,
    run: deadlineAdapter => {
      const turn = uploadTurn.then(() => check.run(deadlineAdapter));
      uploadTurn = turn.catch(() => undefined);
      return turn;
    },
  });
  return checks.map(check => (check.uses?.includes('uploadFile') ? oneUploadAtATime(check) : check));
}
