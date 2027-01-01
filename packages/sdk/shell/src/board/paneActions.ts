import { buildQuery, type EquipmentAxisDescriptor, ContractError, emptyGlobal, formatMetricVersion, formatExactPeriod, parseQuery, type GlobalContext, type PlatformAdapter } from '@ap/contracts';
import { labelledCondition, type MenuEntry, type Registry, type ReturnContextKey } from '@ap/kernel';
import { applyConditionsPatch, conditionsPatch, contextKeyValue, hasDotSegment, withPaneContext, type PaneScreen } from '@ap/kernel/host';
import { scopeAllowsCopy } from './boardCopySource';
import { admitPaneScreen, canMountPaneScreen } from './boardMenus';
import { indexOfPane, samePane, type Board, type PaneEdit, type Sheet } from './boardModel';
import { MAX_TABS } from './boardTypes';
import type { BoardText } from './text';

type CanOpen = (menuId: string) => boolean;
type SourceFailure = 'unavailable' | 'unreadable' | 'unverified';
export type PaneSource = { ok: true; global: GlobalContext } | { ok: false; why: 'empty' | SourceFailure };
export type ReadPaneCopySource = (sheet: Sheet, slot: Sheet['panes'][number]) => PaneSource;

type SlotAction = { sheetId: string; slotId: string; number: number };
export type PaneAction =
  | (SlotAction & { kind: 'apply'; before: PaneScreen | null })
  | { kind: 'copy'; sheetId: string; targetId: string; targetName: string }
  | (SlotAction & { kind: 'duplicate'; before: PaneScreen | null; canGrow: boolean; hadEmptySlot?: boolean })
  | (SlotAction & { kind: 'replace'; menu: MenuEntry; before: PaneScreen })
  | (SlotAction & { kind: 'insert'; menu: MenuEntry; source: 'default' | 'current'; remembered: readonly string[] });
type ActionOf<K extends PaneAction['kind']> = Extract<PaneAction, { kind: K }>;
type Access = {
  registry: Registry;
  canOpen: CanOpen;
  /** Optional recipient check per pane index; defaults to `canMountPaneScreen`. */
  canReceive?: (pane: PaneScreen, index: number) => boolean;
};
type Refusal = 'changed' | SourceFailure | 'full' | 'denied';
type Omissions = { skipped: number[]; unavailableSources?: number[]; unreadableSources?: number[]; skippedRecipients?: number[]; membershipConflicts?: number[] };
type ContextChange = { before: GlobalContext; after: GlobalContext };
type Applied = { contexts?: ContextChange[]; patch?: Partial<GlobalContext>; kind: 'done'; edits: PaneEdit[]; grown?: true; carried: boolean } & Omissions;
type Unchanged = { kind: 'nothing'; why: 'same' | 'noPair' } & Omissions;
export type PaneActionOutcome =
  | Applied
  | Unchanged
  | { kind: 'refused'; why: Refusal }
  | { kind: 'needsDefault' };
export type PaneActionAttempt = { kind: 'initial' } | { kind: 'default'; query: string };

const refused = (why: Refusal): PaneActionOutcome => ({ kind: 'refused', why });
const sourceRefusal = (why: Extract<PaneSource, { ok: false }>['why']) => refused(why === 'empty' ? 'changed' : why);
const done = (edits: PaneEdit[], carried: boolean, skipped: number[] = []): Applied => ({ kind: 'done', edits, skipped, carried });
const findSheet = (board: Board, id: string) => board.sheets.find(sheet => sheet.id === id);
const unreachable = (value: never): never => { throw new Error(`Unexpected pane action: ${String(value)}`); };

/** The analysis-Context keys in the order a pane header and its popover list them (Scope counts as a key, docs/16 §4). */
const KEY_ORDER: readonly ReturnContextKey[] = ['scope', 'time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'ppid', 'recipe', 'metric'];

/** `value` is what the header shows, null for a key the pane does not set; `raw` is the key's canonical value, which comparison uses (display drops seconds and a Condition's axis). */
export type ContextEntry = { key: ReturnContextKey; value: string | null; raw: string | null };
export type ContextRow = ContextEntry & { differs: boolean };

/** Describe the actual changes across all recipients in display order. */
export function changedConditionNames(changes: readonly ContextChange[], text: BoardText): string {
  return KEY_ORDER.flatMap(key => {
    const values = changes.map(({ before, after }) => [contextKeyValue(before, key), contextKeyValue(after, key)] as const)
      .filter(([before, after]) => before !== after);
    return values.length ? [text.conditionName(key, values.some(([, after]) => after === null))] : [];
  }).join(', ');
}

/** The keys a Context sets: the value the header shows (whole days as everywhere; any other period with its hours but without its length, which the condition line above has room for) and the canonical one two panes are compared by. `none` names an explicitly empty set in the display. */
export function contextValues(global: GlobalContext, none: string, axes: readonly EquipmentAxisDescriptor[] = [], lang: 'ko' | 'en' = 'ko', asOf = ''): ContextEntry[] {
  const set = (ids: readonly string[] | null) => (ids === null ? null : ids.length === 0 ? none : ids.join(', '));
  const values: Record<ReturnContextKey, string | null> = {
    scope: global.scopeId,
    time: global.from !== null && global.to !== null ? formatExactPeriod(global.from, global.to, lang) : null,
    roomNames: set(global.roomNames),
    line: set(global.lineNames),
    prcGroup: global.prcGroups === null ? null : set(global.prcGroups) + (global.membershipBasis === 'asOf' ? ` · ${asOf}` : ''),
    condition: global.condition ? labelledCondition(global.condition, axes, lang) + (global.membershipBasis === 'asOf' ? ` · ${asOf}` : '') : null,
    selection: set(global.selection),
    lot: set(global.lotIds),
    ppid: global.ppid,
    recipe: set(global.recipeIds),
    metric: global.metricId === null ? null : global.metricVersion === null ? global.metricId : `${global.metricId} ${formatMetricVersion(global.metricVersion)}`,
  };
  return KEY_ORDER.map(key => ({ key, value: values[key], raw: contextKeyValue(global, key) }));
}

const menuOf = (registry: Registry, screen: PaneScreen): MenuEntry | null => registry.menus.find(m => m.id === screen.menuId) ?? null;

/** Parse an address's Context; only a ContractError means the address is unreadable. */
function globalOfUrl(registry: Registry, menuId: string, url: string): GlobalContext | null {
  try {
    const menu = registry.menus.find(m => m.id === menuId);
    return parseQuery(url, menu?.pageKeys ?? [], { repeated: menu?.repeatedPageKeys }).global;
  } catch (error) {
    if (error instanceof ContractError) return null;
    throw error;
  }
}

/** A pane's analysis Context, or null when its menu is unknown or its saved address does not parse for that menu. */
export function paneGlobal(registry: Registry, screen: PaneScreen): GlobalContext | null {
  return menuOf(registry, screen) === null ? null : globalOfUrl(registry, screen.menuId, screen.query);
}

/** Use the newest currently readable visit, or leave the destination Context empty (docs/16 §5). */
export async function defaultQuery(registry: Registry, recent: readonly { menuId: string; url: string }[],
  { canOpen, validateScope, signal }: { canOpen: CanOpen; validateScope: PlatformAdapter['validateScope']; signal: AbortSignal }): Promise<string> {
  type Verdict = Awaited<ReturnType<PlatformAdapter['validateScope']>>['status'];
  const verdicts = new Map<string, Verdict | 'error'>();
  for (const { menuId, url } of recent) {
    if (signal.aborted) break;
    if (!canOpen(menuId)) continue;
    const at = url.indexOf('?');
    const path = at === -1 ? url : url.slice(0, at);
    if (hasDotSegment(path)) continue;
    const global = globalOfUrl(registry, menuId, at === -1 ? '' : url.slice(at));
    const route = registry.matchRoute(path);
    if (global === null || route?.menu.id !== menuId) continue;
    const { scopeId } = global;
    let status = scopeId === null ? 'none' as const : verdicts.get(scopeId);
    if (scopeId !== null && status === undefined) {
      // A rejected check cannot authorize any visit on this Scope in this lookup.
      try {
        status = (await validateScope(scopeId, signal)).status;
      } catch {
        status = 'error';
      }
      verdicts.set(scopeId, status);
    }
    if (!signal.aborted && status !== undefined && scopeAllowsCopy(route.menu.requiresScope, status)) return at === -1 ? '' : buildQuery(global);
  }
  return '';
}

/** The panes that take part in comparison and in Context actions: content the user's role would actually mount, with a readable address. */
function participants(registry: Registry, canOpen: CanOpen, panes: readonly (PaneScreen | null)[]): (GlobalContext | null)[] {
  return panes.map(screen => (screen !== null && canMountPaneScreen(registry, canOpen, screen) ? paneGlobal(registry, screen) : null));
}

/** What a pane header shows about its Context against the other panes of the sheet. `compared` is false while it is the only content pane. */
export type PaneSignal = { rows: ContextRow[]; differing: ContextRow[]; same: ContextRow[]; compared: boolean };

export function paneSignals(registry: Registry, canOpen: CanOpen, panes: readonly (PaneScreen | null)[], none: string, axes: readonly EquipmentAxisDescriptor[] = [], lang: 'ko' | 'en' = 'ko', asOf = ''): (PaneSignal | null)[] {
  const globals = participants(registry, canOpen, panes);
  const values = globals.map(g => (g === null ? null : contextValues(g, none, axes, lang, asOf)));
  return values.map((own, index) => {
    if (own === null) return null;
    const others = values.filter((v, i): v is ContextEntry[] => i !== index && v !== null);
    const rows = own.map((entry, k) => ({ ...entry, differs: others.some(other => other[k].raw !== entry.raw) }))
      .filter(row => row.value !== null || row.differs);
    return { rows, differing: rows.filter(r => r.differs), same: rows.filter(r => !r.differs), compared: others.length > 0 };
  });
}

/** `1, 3` for a list, `1–3` for a run of consecutive numbers (1-based). */
export function paneNumbers(indices: readonly number[]): string {
  const numbers = [...indices].sort((a, b) => a - b).map(i => i + 1);
  const parts: string[] = [];
  for (let i = 0; i < numbers.length;) {
    let end = i;
    while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++;
    parts.push(end > i ? `${numbers[i]}–${numbers[end]}` : `${numbers[i]}`);
    i = end + 1;
  }
  return parts.join(', ');
}

/** The target's address with `global` as its Context: its page keys stay except the menu's reset keys (the kernel's own rule). Null if it does not parse. */
function withContext(menu: MenuEntry, query: string, global: GlobalContext): string | null {
  try { return withPaneContext(menu, query, global); } catch (error) {
    if (error instanceof ContractError) return null;
    throw error;
  }
}

/** A recipient must be mountable and have an address the Kernel can update. */
function recipient(access: Access, pane: PaneScreen, index: number) {
  const allowed = access.canReceive ? access.canReceive(pane, index) : canMountPaneScreen(access.registry, access.canOpen, pane);
  if (!allowed) return null;
  const menu = menuOf(access.registry, pane);
  if (!menu) return null;
  try {
    return { menu, parsed: parseQuery(pane.query, menu.pageKeys, { repeated: menu.repeatedPageKeys }) };
  } catch (error) {
    if (error instanceof ContractError) return null;
    throw error;
  }
}

function contextEdits(pairs: { index: number; paneId: string; pane: PaneScreen; to: NonNullable<ReturnType<typeof recipient>>; patch: Partial<GlobalContext> }[], skipped: number[]): Applied | Unchanged {
  const edits: PaneEdit[] = [];
  const contexts: ContextChange[] = [];
  const membershipConflicts: number[] = [];
  for (const { index, paneId, pane, to, patch } of pairs) {
    const applied = applyConditionsPatch(to.parsed, patch, to.menu.contextResetKeys);
    if (!applied) { membershipConflicts.push(index); continue; }
    if (!applied.changed) continue;
    edits.push({ index, paneId, before: pane, after: { ...pane, query: applied.query } });
    contexts.push({ before: to.parsed.global, after: applied.global });
  }
  const omissions = membershipConflicts.length
    ? { skipped: [...skipped, ...membershipConflicts].sort((a, b) => a - b), membershipConflicts }
    : { skipped };
  if (edits.length) return { ...done(edits, true, omissions.skipped), ...omissions, contexts };
  return { kind: 'nothing', why: pairs.length ? 'same' : 'noPair', ...omissions };
}

function planApply(sheet: Sheet, action: ActionOf<'apply'>, access: Access, readSource: ReadPaneCopySource): PaneActionOutcome {
  const slot = sheet.panes[indexOfPane(sheet, action.slotId)];
  if (!slot?.screen || !samePane(slot.screen, action.before)) return refused('changed');
  const source = readSource(sheet, slot);
  if (!source.ok) return sourceRefusal(source.why);

  const menu = menuOf(access.registry, slot.screen);
  if (!menu) return refused('unavailable');
  const patch = conditionsPatch(menu, source.global);

  const skipped: number[] = [];
  const pairs = sheet.panes.flatMap(({ id, screen }, index) => {
    if (id === slot.id || screen === null) return [];
    const to = recipient(access, screen, index);
    if (!to) { skipped.push(index); return []; }
    return [{ index, paneId: id, pane: screen, to, patch }];
  });
  const outcome = contextEdits(pairs, skipped);
  return outcome.kind === 'done' ? { ...outcome, patch } : outcome;
}

function planCopy(board: Board, from: Sheet, action: ActionOf<'copy'>, access: Access, readSource: ReadPaneCopySource): PaneActionOutcome {
  const target = findSheet(board, action.targetId);
  if (!target) return refused('changed');

  const skipped: number[] = [];
  const unavailableSources: number[] = [];
  const unreadableSources: number[] = [];
  const skippedRecipients: number[] = [];
  const pairs = target.panes.flatMap(({ id, screen }, index) => {
    const slot = from.panes[index];
    if (!slot?.screen || screen === null) return [];
    const to = recipient(access, screen, index);
    if (!to) {
      skipped.push(index);
      skippedRecipients.push(index);
      return [];
    }
    const source = readSource(from, slot);
    if (!source.ok) {
      skipped.push(index);
      if (source.why === 'unavailable') unavailableSources.push(index);
      if (source.why === 'unreadable') unreadableSources.push(index);
      return [];
    }
    const menu = menuOf(access.registry, slot.screen);
    if (!menu) {
      skipped.push(index);
      unavailableSources.push(index);
      return [];
    }
    return [{ index, paneId: id, pane: screen, to, patch: conditionsPatch(menu, source.global) }];
  });
  const outcome = contextEdits(pairs, skipped);
  return {
    ...outcome,
    ...(unavailableSources.length ? { unavailableSources } : {}),
    ...(unreadableSources.length ? { unreadableSources } : {}),
    ...(skippedRecipients.length ? { skippedRecipients } : {}),
  };
}

export const firstEmptyPane = (sheet: Sheet): number => sheet.panes.findIndex(p => p.screen === null);

function planDuplicate(sheet: Sheet, action: ActionOf<'duplicate'>, readSource: ReadPaneCopySource): PaneActionOutcome {
  const slot = sheet.panes[indexOfPane(sheet, action.slotId)];
  if (!slot?.screen || !samePane(slot.screen, action.before)) return refused('changed');
  const to = firstEmptyPane(sheet);
  const canGrow = action.canGrow && sheet.panes.length < MAX_TABS;
  if (action.hadEmptySlot && to < 0 && !canGrow) return refused('changed');
  const source = readSource(sheet, slot);
  if (!source.ok) return sourceRefusal(source.why);
  const after = { ...slot.screen, params: { ...slot.screen.params } };
  if (to >= 0) return done([{ index: to, paneId: sheet.panes[to].id, before: null, after, fresh: true }], true);
  if (!canGrow) return refused('full');
  // The runner allocates the slot ID only when committing the edit.
  return { kind: 'done', edits: [{ index: sheet.panes.length, before: null, after, fresh: true }], grown: true, skipped: [], carried: true };
}

function destination(access: Access, menu: MenuEntry): PaneScreen | Extract<PaneActionOutcome, { kind: 'refused' }> {
  const screen = { menuId: menu.id, params: {}, query: '' };
  if (!admitPaneScreen(access.registry, screen)) return { kind: 'refused', why: 'unavailable' };
  if (!access.canOpen(menu.id)) return { kind: 'refused', why: 'denied' };
  return screen;
}

function planReplace(sheet: Sheet, action: ActionOf<'replace'>, access: Access, readSource: ReadPaneCopySource, attempt: PaneActionAttempt): PaneActionOutcome {
  const index = indexOfPane(sheet, action.slotId);
  const slot = sheet.panes[index];
  if (!slot || !samePane(slot.screen, action.before)) return refused('changed');
  const screen = destination(access, action.menu);
  if ('kind' in screen) return screen;
  const source = readSource(sheet, slot);
  const carriedQuery = source.ok ? withContext(action.menu, '', source.global) : null;
  if (carriedQuery === null && attempt.kind === 'initial') return { kind: 'needsDefault' };
  const query = carriedQuery ?? (attempt.kind === 'default' ? attempt.query : '');
  return done([{ index, paneId: slot.id, before: action.before, after: { ...screen, query }, fresh: true }], carriedQuery !== null);
}

function planInsert(sheet: Sheet, action: ActionOf<'insert'>, access: Access, readSource: ReadPaneCopySource, attempt: PaneActionAttempt): PaneActionOutcome {
  const index = indexOfPane(sheet, action.slotId);
  const slot = sheet.panes[index];
  if (!slot || slot.screen !== null) return refused('changed');
  const screen = destination(access, action.menu);
  if ('kind' in screen) return screen;

  const skipped: number[] = [];
  if (action.source === 'current') {
    const candidates = new Set([...action.remembered, ...sheet.panes.map(pane => pane.id)]);
    for (const id of candidates) {
      const at = indexOfPane(sheet, id);
      const candidate = sheet.panes[at];
      if (!candidate?.screen) continue;
      const source = readSource(sheet, candidate);
      if (source.ok) {
        const after = { ...screen, query: buildQuery(source.global) };
        return done([{ index, paneId: slot.id, before: null, after, fresh: true }], true);
      }
      skipped.push(at);
    }
  }
  if (attempt.kind === 'initial') return { kind: 'needsDefault' };
  return done([{ index, paneId: slot.id, before: null, after: { ...screen, query: attempt.query }, fresh: true }], false, skipped);
}

export function planPaneAction(board: Board, action: PaneAction, access: Access, readSource: ReadPaneCopySource, attempt: PaneActionAttempt = { kind: 'initial' }): PaneActionOutcome {
  const sheet = findSheet(board, action.sheetId);
  if (!sheet) return refused('changed');
  switch (action.kind) {
    case 'apply': return planApply(sheet, action, access, readSource);
    case 'copy': return planCopy(board, sheet, action, access, readSource);
    case 'duplicate': return planDuplicate(sheet, action, readSource);
    case 'replace': return planReplace(sheet, action, access, readSource, attempt);
    case 'insert': return planInsert(sheet, action, access, readSource, attempt);
    default: return unreachable(action);
  }
}

function refusalNotice(action: PaneAction, why: Refusal, text: BoardText): string {
  switch (why) {
    case 'changed': return text.boardChanged;
    case 'unavailable': return action.kind === 'insert' || action.kind === 'replace' ? text.groupAddUnavailable : text.paneUnavailable;
    case 'unreadable': return text.paneAddressUnreadable;
    case 'unverified': return text.paneNotReady;
    case 'full': return text.noEmptyPane;
    case 'denied': return text.groupAddUnavailable;
    default: return unreachable(why);
  }
}

function copyNotice(action: ActionOf<'copy'>, outcome: Applied | Unchanged, text: BoardText): string {
  const unavailable = outcome.unavailableSources ?? [];
  const unreadable = outcome.unreadableSources ?? [];
  const recipients = outcome.skippedRecipients ?? [];
  const conflicts = outcome.membershipConflicts ?? [];
  const otherSkips = new Set([...unavailable, ...unreadable, ...recipients, ...conflicts]);
  const unverified = outcome.skipped.filter(index => !otherSkips.has(index));
  const messages: string[] = [];
  if (outcome.kind === 'done') {
    messages.push(text.copied(paneNumbers(outcome.edits.map(edit => edit.index)), action.targetName, changedConditionNames(outcome.contexts ?? [], text)));
    if (unverified.length) messages.push(text.copySkipped(paneNumbers(unverified)));
  } else if (unverified.length) {
    messages.push(text.copiedNone(action.targetName, paneNumbers(unverified)));
  } else if (otherSkips.size) {
    messages.push(text.copyNoEdits(action.targetName));
  } else {
    messages.push(text.copiedNothing(action.targetName));
  }
  if (unavailable.length) messages.push(text.copyUnavailable(paneNumbers(unavailable)));
  if (unreadable.length) messages.push(text.copyUnreadable(paneNumbers(unreadable)));
  if (recipients.length) messages.push(text.copyRecipientsSkipped(paneNumbers(recipients)));
  if (conflicts.length) messages.push(text.applySkipped(paneNumbers(conflicts)));
  return messages.join('. ');
}

function applyNotice(message: string, skipped: number[], text: BoardText): string {
  return skipped.length ? `${message}. ${text.applySkipped(paneNumbers(skipped))}` : message;
}

function nothingNotice(action: PaneAction, outcome: Unchanged, text: BoardText): string {
  if (action.kind === 'copy') {
    return copyNotice(action, outcome, text);
  }
  if (outcome.membershipConflicts?.length) return text.applySkipped(paneNumbers(outcome.skipped));
  const why = outcome.why;
  switch (why) {
    case 'same': return applyNotice(text.appliedNothing, outcome.skipped, text);
    case 'noPair': return applyNotice(text.boardChanged, outcome.skipped, text);
    default: return unreachable(why);
  }
}

function doneNotice(action: PaneAction, outcome: Applied, text: BoardText): string | null {
  switch (action.kind) {
    case 'apply': {
      const applied = text.applied(action.number, paneNumbers(outcome.edits.map(edit => edit.index)), changedConditionNames(outcome.contexts ?? [], text));
      return applyNotice(applied, outcome.skipped, text);
    }
    case 'copy': return copyNotice(action, outcome, text);
    case 'duplicate': return text.duplicated(action.number, outcome.edits[0].index + 1);
    case 'replace': {
      const replaced = text.replaced(action.number);
      return outcome.carried ? replaced : `${replaced}. ${text.conditionsNotCarried}`;
    }
    case 'insert': return action.source === 'current' && !outcome.carried ? `${text.inserted(action.number)}. ${text.conditionsNotCarried}` : null;
    default: return unreachable(action);
  }
}

export function outcomeNotice(action: PaneAction, outcome: PaneActionOutcome, text: BoardText): string | null {
  switch (outcome.kind) {
    case 'done': return doneNotice(action, outcome, text);
    case 'nothing': return nothingNotice(action, outcome, text);
    case 'refused': return refusalNotice(action, outcome.why, text);
    case 'needsDefault': return null;
    default: return unreachable(outcome);
  }
}

export function paneActionOff(action: PaneAction, outcome: PaneActionOutcome, text: BoardText): string | null {
  if (outcome.kind === 'refused') return outcomeNotice(action, outcome, text);
  return action.kind === 'apply' && outcome.kind === 'nothing' && outcome.why === 'noPair' ? text.applyToAllNone : null;
}
