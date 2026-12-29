import {
  CHART_ACTIONS,
  chartActionById,
  isChartActionId,
  type ChartActionId,
  type ChartKeySet,
} from './chartActions';
import { formatBinding, isHeldLetterCode, normalizeKeyCode, parseBinding, refusal, type ParsedBinding } from './chartBinding';

export type ChartKeys = {
  readonly v: 1;
  readonly set: ChartKeySet;
  /** What the person chose, `null` being off. A choice outlives a change of the set, so it can equal the default of the one in use. Unknown action ids are preserved for write-back. */
  readonly own?: Readonly<Record<string, string | null>>;
};

export type ChartKeymap = {
  readonly bindings: ReadonlyMap<ChartActionId, string | null>;
  /** Actions disabled by a conflict, mapped to the first action they lost to. `conflictsOf` with `wantedBinding` names every one. */
  readonly lost: ReadonlyMap<ChartActionId, ChartActionId>;
};

export type ChartWheelEvent = {
  readonly kind: 'wheel';
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
};

export type ChartDragEvent = {
  readonly kind: 'drag';
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly button?: number;
};

export type ChartKeyEvent = {
  readonly kind: 'key';
  readonly code: string;
  /** Ignored: keys are matched by physical position (`code`), never by character (`key`). */
  readonly key?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
};

export type ChartInputEvent = ChartWheelEvent | ChartDragEvent | ChartKeyEvent;

const DEFAULT_CHART_KEYS: ChartKeys = { v: 1, set: 'ctrl' };

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/**
 * Total reader for the `chartKeys` preference value (section 5).
 * Any unreadable shape or unknown version falls back to defaults; invalid/refused bindings drop per action;
 * unknown action ids are kept in `own` for write-back.
 */
export function readChartKeys(value: unknown): ChartKeys {
  if (!isPlainRecord(value)) return DEFAULT_CHART_KEYS;
  if (value.v !== 1) return DEFAULT_CHART_KEYS;
  if (value.set !== 'ctrl' && value.set !== 'letters') return DEFAULT_CHART_KEYS;

  const set: ChartKeySet = value.set;
  if (value.own === undefined) return { v: 1, set };
  if (!isPlainRecord(value.own)) return DEFAULT_CHART_KEYS;

  const entries: [string, string | null][] = [];

  for (const [id, raw] of Object.entries(value.own)) {
    if (!isChartActionId(id)) {
      if (raw === null || typeof raw === 'string') {
        entries.push([id, raw]);
      }
      continue;
    }

    if (raw === null) {
      entries.push([id, null]);
      continue;
    }

    if (typeof raw === 'string' && refusal(raw, chartActionById(id).takes) === null) {
      entries.push([id, raw]);
    }
  }

  return entries.length > 0 ? { v: 1, set, own: Object.fromEntries(entries) } : { v: 1, set };
}

/** A letter held for the wheel or a drag is pressed first, and that press already runs a key action on the letter. With Mod no letter is held. */
function pressesHeldLetter(key: ParsedBinding | null, held: ParsedBinding | null): boolean {
  return key?.takes === 'key' && held !== null && held.held !== null && key.code === held.held &&
    !key.mod && !held.mod && key.shift === held.shift && key.alt === held.alt;
}

/** Whether two actions cannot both have these bindings: the same one, or a key on the letter that the other holds. */
export function overlaps(a: string, b: string): boolean {
  if (a === b) return true;
  const left = parseBinding(a), right = parseBinding(b);
  return pressesHeldLetter(left, right) || pressesHeldLetter(right, left);
}

/** The person's valid choice for an action: `null` is off, `undefined` is none. */
function ownChoice({ own }: ChartKeys, id: ChartActionId): string | null | undefined {
  if (own === undefined || !Object.hasOwn(own, id)) return undefined;
  const choice = own[id];
  return typeof choice === 'string' && refusal(choice, chartActionById(id).takes) !== null ? undefined : choice;
}

/** What an action has when no other one takes it: the person's choice, else the default of the set. */
export function wantedBinding(keys: ChartKeys, id: ChartActionId): string | null {
  const choice = ownChoice(keys, id);
  return choice === undefined ? chartActionById(id).defaults[keys.set] : choice;
}

/**
 * Resolves effective bindings and conflict losers.
 * A person's own choice wins over a set default; between two own choices, the earlier action in `CHART_ACTIONS` wins.
 */
export function chartKeymap(keys: ChartKeys): ChartKeymap {
  const claimed: [string, ChartActionId][] = [];
  const resolved = new Map<ChartActionId, string | null>();
  const lost = new Map<ChartActionId, ChartActionId>();

  const claim = (id: ChartActionId, binding: string | null) => {
    const winner = binding === null ? undefined : claimed.find(([taken]) => overlaps(taken, binding))?.[1];
    if (winner !== undefined) lost.set(id, winner);
    else if (binding !== null) claimed.push([binding, id]);
    resolved.set(id, winner === undefined ? binding : null);
  };
  for (const { id } of CHART_ACTIONS) {
    const choice = ownChoice(keys, id);
    if (choice !== undefined) claim(id, choice);
  }
  for (const { id, defaults } of CHART_ACTIONS) if (!resolved.has(id)) claim(id, defaults[keys.set]);

  const bindings = new Map<ChartActionId, string | null>();
  for (const action of CHART_ACTIONS) {
    bindings.set(action.id, resolved.get(action.id) ?? null);
  }

  return { bindings, lost };
}

/** The other actions that now hold a binding overlapping `binding`, in the order of `CHART_ACTIONS`. */
export function conflictsOf(
  keys: ChartKeys,
  actionId: ChartActionId,
  binding: string | null,
): ChartActionId[] {
  if (binding === null || parseBinding(binding) === null) return [];
  const { bindings } = chartKeymap(keys);
  const matches: ChartActionId[] = [];
  for (const action of CHART_ACTIONS) {
    const active = bindings.get(action.id) ?? null;
    if (action.id !== actionId && active !== null && overlaps(active, binding)) {
      matches.push(action.id);
    }
  }
  return matches;
}

/** The keys with other choices for some actions; `undefined` takes a choice away. Everything else stays, also ids this version does not know. */
function withChoices({ v, set, own = {} }: ChartKeys, choices: ReadonlyMap<string, string | null | undefined>): ChartKeys {
  const entries = [...Object.entries(own).filter(([id]) => !choices.has(id)), ...choices].filter(([, binding]) => binding !== undefined);
  return entries.length > 0 ? { v, set, own: Object.fromEntries(entries) as Record<string, string | null> } : { v, set };
}

/**
 * What it means that an action takes a binding, or with `null` the default of the set: the binding, the keys after it and the actions that go off.
 * Another action that chose an overlapping binding loses that choice for good, also when it only waits for it. One that has it by default is `lost`
 * without being written, and comes back by itself.
 */
export function takeChartKey(keys: ChartKeys, id: ChartActionId, asked: string | null): { binding: string | null; keys: ChartKeys; off: ChartActionId[] } {
  const standard = chartActionById(id).defaults[keys.set], binding = asked ?? standard;
  const choices = new Map<string, string | null | undefined>([[id, binding === standard ? undefined : binding]]);
  const { bindings } = chartKeymap(keys), off: ChartActionId[] = [];
  for (const { id: other } of CHART_ACTIONS) {
    const wanted = wantedBinding(keys, other);
    if (other === id || binding === null || wanted === null || !overlaps(wanted, binding)) continue;
    const chosen = ownChoice(keys, other) !== undefined;
    if (chosen) choices.set(other, null);
    if (chosen || bindings.get(other) !== null) off.push(other);
  }
  return { binding, keys: withChoices(keys, choices), off };
}

/** Off in every set. */
export function turnOffChartKey(keys: ChartKeys, id: ChartActionId): ChartKeys {
  return withChoices(keys, new Map([[id, null]]));
}

/** The set stays. */
export function resetChartKeys(keys: ChartKeys): ChartKeys {
  return withChoices(keys, new Map(CHART_ACTIONS.map(({ id }) => [id, undefined])));
}

/** Whether `resetChartKeys` has something to take away: a choice can equal the default of the set in use. */
export function hasChartKeyChoices(keys: ChartKeys): boolean {
  return CHART_ACTIONS.some(({ id }) => ownChoice(keys, id) !== undefined);
}

/** Every choice stays, also one that is the default of the new set: going back finds it. */
export function chooseChartKeySet(keys: ChartKeys, set: ChartKeySet): ChartKeys {
  return { ...keys, set };
}

/** The actions whose own choice differs from the default of the set in use. */
export function changedChartKeys(keys: ChartKeys): ChartActionId[] {
  return CHART_ACTIONS.filter(({ id, defaults }) => wantedBinding(keys, id) !== defaults[keys.set]).map(({ id }) => id);
}

function findActionByBinding(
  bindings: ReadonlyMap<ChartActionId, string | null>,
  binding: string,
): ChartActionId | null {
  for (const [id, active] of bindings) {
    if (active === binding) return id;
  }
  return null;
}

export function keyBindingOf(event: ChartKeyEvent): string | null {
  if (event.isComposing || event.keyCode === 229) return null;
  const normalized = normalizeKeyCode(event.code, Boolean(event.shiftKey));
  if (normalized === null) return null;
  return formatBinding({
    takes: 'key',
    mod: Boolean(event.ctrlKey || event.metaKey),
    shift: normalized.shift,
    alt: Boolean(event.altKey),
    held: null,
    code: normalized.code,
  });
}

/**
 * Maps a plain wheel, drag or key event plus optional held letter code to an action id, or `null`.
 * Trackpad pinch (`ctrlKey` wheel with no other modifier) answers the `Mod+Wheel` owner, else `time.zoom`,
 * even when a letter is held (unless an exact held-letter binding matches first).
 */
export function actionOf(
  keymap: ChartKeymap | ReadonlyMap<ChartActionId, string | null>,
  event: ChartInputEvent,
  held: string | null = null,
): ChartActionId | null {
  const bindings = 'bindings' in keymap ? keymap.bindings : keymap;
  const mod = Boolean(event.ctrlKey || event.metaKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);
  const validHeld = held !== null && isHeldLetterCode(held) ? held : null;

  if (event.kind === 'key') {
    const binding = keyBindingOf(event);
    return binding === null ? null : findActionByBinding(bindings, binding);
  }

  if (event.kind === 'drag') {
    if (event.button !== undefined && event.button !== 0) return null;
    const binding = formatBinding({ takes: 'drag', mod, shift, alt, held: validHeld, code: null });
    return findActionByBinding(bindings, binding);
  }

  const binding = formatBinding({ takes: 'wheel', mod, shift, alt, held: validHeld, code: null });
  const matched = findActionByBinding(bindings, binding);
  if (matched !== null) return matched;

  // Trackpad pinch emits ctrlKey wheel with no other modifiers: honor the bare Mod+Wheel owner, else time.zoom, whether or not a letter is held.
  if (event.ctrlKey && !event.metaKey && !shift && !alt) {
    return findActionByBinding(bindings, 'Mod+Wheel') ?? 'time.zoom';
  }

  return null;
}
