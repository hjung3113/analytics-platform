import {
  CHART_ACTIONS,
  chartActionById,
  isChartActionId,
  type ChartActionId,
  type ChartKeySet,
} from './chartActions';
import { formatBinding, isHeldLetterCode, normalizeKeyCode, parseBinding, refusal } from './chartBinding';

export type ChartKeys = {
  readonly v: 1;
  readonly set: ChartKeySet;
  /** Overrides differing from the set; `null` disables an action. Unknown action ids are preserved for write-back. */
  readonly own?: Readonly<Record<string, string | null>>;
};

export type ChartKeymap = {
  readonly bindings: ReadonlyMap<ChartActionId, string | null>;
  /** Actions disabled by a conflict, mapped to the winning action id. */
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

/**
 * Resolves effective bindings and conflict losers.
 * A person's own choice wins over a set default; between two own choices, the earlier action in `CHART_ACTIONS` wins.
 */
export function chartKeymap(keys: ChartKeys): ChartKeymap {
  const claimed = new Map<string, ChartActionId>();
  const resolved = new Map<ChartActionId, string | null>();
  const lost = new Map<ChartActionId, ChartActionId>();

  const ownBinding = (id: ChartActionId): { has: boolean; value: string | null } => {
    if (keys.own === undefined || !Object.hasOwn(keys.own, id)) return { has: false, value: null };
    const raw = keys.own[id];
    if (raw === null) return { has: true, value: null };
    if (typeof raw === 'string' && refusal(raw, chartActionById(id).takes) === null) {
      return { has: true, value: raw };
    }
    return { has: false, value: null };
  };

  // Pass 1: own choices in CHART_ACTIONS order
  for (const action of CHART_ACTIONS) {
    const choice = ownBinding(action.id);
    if (!choice.has) continue;
    if (choice.value === null) {
      resolved.set(action.id, null);
      continue;
    }
    const winner = claimed.get(choice.value);
    if (winner !== undefined) {
      resolved.set(action.id, null);
      lost.set(action.id, winner);
    } else {
      claimed.set(choice.value, action.id);
      resolved.set(action.id, choice.value);
    }
  }

  // Pass 2: set defaults for actions without a valid own choice
  for (const action of CHART_ACTIONS) {
    if (resolved.has(action.id)) continue;
    const binding = action.defaults[keys.set];
    if (binding === null) {
      resolved.set(action.id, null);
      continue;
    }
    const winner = claimed.get(binding);
    if (winner !== undefined) {
      resolved.set(action.id, null);
      lost.set(action.id, winner);
    } else {
      claimed.set(binding, action.id);
      resolved.set(action.id, binding);
    }
  }

  const bindings = new Map<ChartActionId, string | null>();
  for (const action of CHART_ACTIONS) {
    bindings.set(action.id, resolved.get(action.id) ?? null);
  }

  return { bindings, lost };
}

/** Returns the other actions that currently hold `binding`. */
export function conflictsOf(
  keys: ChartKeys,
  actionId: ChartActionId,
  binding: string | null,
): ChartActionId[] {
  if (binding === null || parseBinding(binding) === null) return [];
  const { bindings } = chartKeymap(keys);
  const matches: ChartActionId[] = [];
  for (const action of CHART_ACTIONS) {
    if (action.id !== actionId && bindings.get(action.id) === binding) {
      matches.push(action.id);
    }
  }
  return matches;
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
