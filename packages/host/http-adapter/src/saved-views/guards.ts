import { CUSTOM_GROUP_AXIS, CUSTOM_GROUP_FIXED_MAX, isForbiddenSavedViewKey, isRecord, isTableViewStates, isWellFormedText, malformedTextPath, readMenuViewPanels, SAVED_SCOPE_ID_MAX } from '@ap/contracts';
import { arrayOf, nullable, result, shape, union, type Answer, type Guard } from '../answers.js';

// Runtime guards that deeply match the wire schemas in `@ap/contract-schemas/src/saved-view-commands.ts` (ADR-0099 section 3).
// This package has no runtime Zod dependency; `src/__tests__/saved-views.test.ts` proves the equivalence against the schemas, except
// that an answer may carry keys the schemas do not declare: they are dropped (#3246). Commands and what a person saved stay `strict`.

/** Same bounds as the schema: whole serialized command body, root is depth 0. */
export const COMMAND_MAX_BYTES = 262_144;
export const COMMAND_MAX_DEPTH = 32;
export const IMPORT_ROWS_MAX = 200;
export const TOKEN_MAX = 200;

const str: Guard = (v) => typeof v === 'string';
const num: Guard = (v) => typeof v === 'number' && Number.isFinite(v);
const int: Guard = (v) => typeof v === 'number' && Number.isSafeInteger(v);
const bool: Guard = (v) => typeof v === 'boolean';
const id: Guard = (v) => typeof v === 'string' && v.length > 0;
const lit = (expected: unknown): Guard => (v) => v === expected;
const oneOf = (...allowed: string[]): Guard => (v) => typeof v === 'string' && allowed.includes(v);
const anyOf = (...guards: Guard[]): Guard => (v) => guards.some((guard) => guard(v));
const recordOf = (guard: Guard): Guard => (v) => isRecord(v) && Object.values(v).every(guard);
const strings = arrayOf(str);

/** Strict object: every required key present and valid, optional keys valid when present (`undefined` counts as absent), no other key. */
function strict(required: Record<string, Guard>, optional: Record<string, Guard> = {}): Guard {
  return (v) => {
    if (!isRecord(v)) return false;
    for (const key of Object.keys(v)) if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) return false;
    for (const [key, guard] of Object.entries(required)) if (!guard(v[key])) return false;
    for (const [key, guard] of Object.entries(optional)) if (v[key] !== undefined && !guard(v[key])) return false;
    return true;
  };
}

/** Finite JSON whose strings (values and key names) are well formed. Iterative: a hostile value cannot overflow the stack. */
const json: Guard = (root) => {
  const pending: unknown[] = [root];
  for (let node = pending.pop(); ; node = pending.pop()) {
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) return false;
    } else if (typeof node === 'string') {
      if (!isWellFormedText(node)) return false;
    } else if (Array.isArray(node)) {
      pending.push(...node);
    } else if (isRecord(node) && (Object.getPrototypeOf(node) === Object.prototype || Object.getPrototypeOf(node) === null)) {
      for (const [key, child] of Object.entries(node)) {
        if (!isWellFormedText(key)) return false;
        pending.push(child);
      }
    } else if (node !== null && typeof node !== 'boolean') return false;
    if (pending.length === 0) return true;
  }
};

function hasForbiddenKey(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  return Object.entries(value).some(([key, child]) => (!Array.isArray(value) && isForbiddenSavedViewKey(key)) || hasForbiddenKey(child));
}
const noForbiddenKeys = (guard: Guard): Guard => (v) => guard(v) && !hasForbiddenKey(v);
const text: Guard = (v) => typeof v === 'string' && isWellFormedText(v);
const textList: Guard = arrayOf(text);
/** Command target id: the schema's non-empty string, plus the server's refusal of unsafe Unicode. */
const cmdId: Guard = (v) => typeof v === 'string' && v.length > 0 && isWellFormedText(v);

const context: Guard = strict(
  {},
  {
    from: nullable(text),
    to: nullable(text),
    selection: nullable(textList),
    lineNames: nullable(textList),
    prcGroups: nullable(textList),
    roomNames: nullable(textList),
    membershipBasis: nullable(lit('asOf')),
    condition: nullable((v) => isRecord(v) && Object.entries(v).every(([k, axis]) => isWellFormedText(k) && Array.isArray(axis) && axis.length > 0 && axis.every(text))),
    relativePeriod: strict({ hours: num }),
  },
);
const pairs: Guard = (v) => Array.isArray(v) && v.every((pair) => Array.isArray(pair) && pair.length === 2 && text(pair[0]) && text(pair[1]));
const keyMap: Guard = (v) => isRecord(v) && Object.entries(v).every(([k, list]) => isWellFormedText(k) && textList(list));
const page = anyOf(pairs, keyMap);
const chartOptions = noForbiddenKeys((v) => isRecord(v) && json(v));
const layout = noForbiddenKeys(json);
/** Commands also check whether chart config strings can be persisted by the server. */
const panels: Guard = (v) => {
  const read = readMenuViewPanels(v);
  if (read.status === 'default') return v === null;
  return read.status === 'ok' && read.panels.instances.every((instance) => instance.source.kind !== 'chart' || json(instance.source.config));
};
const responsePanels: Guard = (v) => v === null || readMenuViewPanels(v).status === 'ok';
const name: Guard = (v) => typeof v === 'string' && v.trim() !== '' && isWellFormedText(v);
const savedScopeId: Guard = v => typeof v === 'string' && v.length > 0 && v.length <= SAVED_SCOPE_ID_MAX && isWellFormedText(v);
const menuId: Guard = (v) => typeof v === 'string' && v.length > 0 && isWellFormedText(v);

const nonBlank: Guard = v => typeof v === 'string' && v.trim() !== '' && isWellFormedText(v);
const target: Guard = anyOf(
  strict({ fixed: v => Array.isArray(v) && v.length >= 1 && v.length <= CUSTOM_GROUP_FIXED_MAX && v.every(nonBlank) && new Set(v).size === v.length }),
  strict({ rule: v => isRecord(v) && Object.entries(v).every(([axis, values]) => nonBlank(axis) && axis !== CUSTOM_GROUP_AXIS && Array.isArray(values) && values.length > 0 && values.every(nonBlank)) }),
);
const draftShape: Guard = anyOf(
  strict({ schemaVersion: lit(1), kind: lit('custom-group'), name, savedScopeId, target }),
  strict({ schemaVersion: lit(1), kind: lit('condition-set'), name, context }, { savedScopeId }),
  strict({ schemaVersion: lit(1), kind: lit('menu-view'), name, menuId, menuSchemaVersion: int, context, page, chartOptions, layout, panels }, { savedScopeId, tables: isTableViewStates, myMenu: lit(true) }),
);

/** The exact draft shape, and every string value and key (panels, tables included) is well-formed text: the server's row rule (#2991). */
export const isSavedViewDraft: Guard = (v) => draftShape(v) && malformedTextPath(v) === null;

const patchShape = strict({}, { target, savedScopeId: v => v === null || savedScopeId(v), name: text, menuSchemaVersion: int, context, page, chartOptions, layout, panels, tables: isTableViewStates, myMenu: bool });
const patch: Guard = (v) => patchShape(v) && malformedTextPath(v) === null;
const visibility: Guard = (v) =>
  isRecord(v) &&
  (v['kind'] === 'private' || v['kind'] === 'official'
    ? strict({ kind: lit(v['kind']) })(v)
    : v['kind'] === 'people'
      ? strict({ kind: lit('people'), userIds: textList })(v)
      : v['kind'] === 'groups'
        ? strict({ kind: lit('groups'), groupIds: textList })(v)
        : false);

/** Bytes (UTF-8) of the serialized value, the measure the server applies to a command body. */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** False at the first value deeper than the bound (root is 0, scalar leaves included). Iterative. */
export function withinDepth(value: unknown, max = COMMAND_MAX_DEPTH): boolean {
  const pending: [unknown, number][] = [[value, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, depth] = next;
    if (depth > max) return false;
    if (typeof node !== 'object' || node === null) continue;
    for (const child of Array.isArray(node) ? node : Object.values(node)) pending.push([child, depth + 1]);
  }
  return true;
}

export const withinCommandBounds = (body: unknown): boolean => withinDepth(body) && jsonBytes(body) <= COMMAND_MAX_BYTES;

// ---- commands (what this client may send) ----

/** The wire key allows an empty `menuId` (unlike a menu-view draft); only unsafe Unicode is refused. */
const keyFields = { menuId: nullable(text) };
const keyOptions = { kind: lit('custom-group') };
const key = strict(keyFields, keyOptions);
const expected = { expectedVersion: int };
const replayKey = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const cmd = (op: string, shape: Record<string, Guard>, optional: Record<string, Guard> = {}): Guard => strict({ version: lit(1), op: lit(op), ...shape }, optional);
const importRow = strict({ legacyKey: (v) => typeof v === 'string' && v.length >= 1 && v.length <= TOKEN_MAX && isWellFormedText(v), draft: isSavedViewDraft });
const importDefault = strict({ key, legacyKey: (v) => typeof v === 'string' && v.length >= 1 && v.length <= TOKEN_MAX && isWellFormedText(v) });
const importLocal: Guard = (v) => {
  if (!cmd('importLocal', { importToken: (t) => typeof t === 'string' && t.length >= 1 && t.length <= TOKEN_MAX && isWellFormedText(t), rows: (r) => Array.isArray(r) && r.length <= IMPORT_ROWS_MAX && r.every(importRow), defaults: (d) => Array.isArray(d) && d.length <= IMPORT_ROWS_MAX && d.every(importDefault) })(v)) return false;
  const rows = (v as { rows: { legacyKey: string }[] }).rows;
  const keys = new Set(rows.map((row) => row.legacyKey));
  return keys.size === rows.length && (v as { defaults: { legacyKey: string }[] }).defaults.every((d) => keys.has(d.legacyKey));
};
const commandGuards: Guard[] = [
  cmd('list', { key }),
  cmd('listMyMenus', {}),
  cmd('get', { id: cmdId }),
  cmd('save', { draft: isSavedViewDraft }, { idempotencyKey: replayKey }),
  cmd('update', { id: cmdId, patch, ...expected }),
  cmd('remove', { id: cmdId }, { ...expected, idempotencyKey: replayKey }),
  cmd('restore', { id: cmdId, ...expected, idempotencyKey: replayKey }),
  cmd('setDefault', { key, id: nullable(cmdId) }),
  cmd('getDefaultId', { key }),
  cmd('setVisibility', { id: cmdId, visibility, ...expected }),
  cmd('requestOfficial', { id: cmdId, ...expected }),
  cmd('withdraw', { id: cmdId, ...expected }),
  cmd('decide', { id: cmdId, decision: oneOf('approve', 'reject'), ...expected }, { note: text }),
  cmd('revoke', { id: cmdId, ...expected }),
  cmd('listApprovalRequests', { key }),
  cmd('listGroups', {}),
  cmd('createGroup', { name: text, memberIds: textList }),
  cmd('updateGroup', { id: cmdId, patch: strict({}, { name: text, addMembers: textList, removeMembers: textList }) }),
  cmd('searchPeople', { query: text }),
  importLocal,
];
/** The whole outgoing body: bounds first (like the server), then the exact strict command shape. */
export const isSavedViewCommand: Guard = (body) => withinCommandBounds(body) && commandGuards.some((guard) => guard(body));

// ---- responses: `shape` drops unknown keys; the fields a person saved keep the closed guards above ----

const capabilityFields = { canView: bool, canCopy: bool, canEdit: bool, canShare: bool, canApprove: bool, canRevoke: bool };
const capabilityOptions = { canWithdraw: bool, reason: str };
const capabilities = shape(capabilityFields, capabilityOptions);
const record = { id, schemaVersion: lit(1), name: str, ownerId: str, version: int, updatedAt: num, visibility, approval: oneOf('none', 'pending', 'approved', 'rejected'), context };
const approvalNote = { approvalNote: str };
const { context: _context, ...groupRecord } = record;
void _context;
const menuViewFields = { ...record, kind: lit('menu-view'), menuId: id, menuSchemaVersion: int, page, chartOptions, layout, panels: responsePanels };
const menuViewOptions = { ...approvalNote, savedScopeId, panelsUnreadable: lit(true), tables: isTableViewStates };
const menuView = shape(menuViewFields, { ...menuViewOptions, myMenu: lit(true) });
const savedView = union('kind', [
  ['custom-group', shape({ ...groupRecord, kind: lit('custom-group'), savedScopeId, target, approval: lit('none'), visibility: anyOf(strict({ kind: lit('private') }), strict({ kind: lit('groups'), groupIds: textList })) }, approvalNote)],
  ['condition-set', shape({ ...record, kind: lit('condition-set') }, { ...approvalNote, savedScopeId })],
  ['menu-view', menuView],
]);
const entryOptions = { denied: lit(false) };
const entry = shape({ view: savedView, capabilities }, entryOptions);
const myMenuEntry = shape({
  view: shape({ ...menuViewFields, myMenu: lit(true) }, menuViewOptions),
  capabilities: shape({ ...capabilityFields, canView: lit(true) }, capabilityOptions),
}, entryOptions);
const denied = shape({ id, denied: lit(true), reason: str });
/** `denied: true` alone makes the denied row, so a view's fields beside it are dropped with it. */
const listItem = union('denied', [[undefined, entry], [false, entry], [true, denied]]);
const approvalRequest = shape({ viewId: id, requestedBy: str, requestedAt: num, targetVersion: int, changes: strings }, { approverSpace: id, rejectReason: str, approvedCopy: menuView });
const member = shape({ userId: str, displayName: str, affiliation: str }, { disambiguation: str });
const groupMember = shape({ userId: str, displayName: str, affiliation: str }, { disambiguation: str, personDisplayName: str });
const groupEntry = shape({
  group: shape({ id, kind: oneOf('org-team', 'custom'), name: str, memberCount: int }, { managerIds: strings }),
  members: arrayOf(groupMember),
  capabilities: shape({ canView: bool, canEditMembers: bool, canRename: bool, canDelete: bool }),
});
const imported = shape({ legacyKey: str, status: oneOf('imported', 'already_imported'), id });
const importOutcome = shape({
  results: arrayOf(union('status', [
    ['imported', imported],
    ['already_imported', imported],
    ['rejected', shape({ legacyKey: str, status: lit('rejected'), reason: oneOf('invalid', 'forbidden', 'unavailable') }, { detail: str })],
  ])),
  defaults: arrayOf(shape({ key: shape(keyFields, keyOptions), legacyKey: str, id })),
});

export const responseGuards = {
  list: arrayOf(listItem),
  listMyMenus: arrayOf(myMenuEntry),
  get: nullable(listItem),
  save: result(entry),
  update: result(entry),
  remove: result(nullable(shape({ id, version: int }))),
  restore: result(shape({ id, version: int, notRestored: v => int(v) && Number(v) >= 0 })),
  setDefault: result(lit(null)),
  getDefaultId: nullable(str),
  setVisibility: result(entry),
  requestOfficial: result(entry),
  withdraw: result(entry),
  decide: result(entry),
  revoke: result(entry),
  listApprovalRequests: arrayOf(approvalRequest),
  listGroups: arrayOf(groupEntry),
  createGroup: result(groupEntry),
  updateGroup: result(groupEntry),
  searchPeople: arrayOf(member),
  importLocal: result(importOutcome),
} as const satisfies Record<string, Answer>;
export type SavedViewOp = keyof typeof responseGuards;
