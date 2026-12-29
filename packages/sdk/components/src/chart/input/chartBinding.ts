import type { Text } from '@ap/contracts';
import { isMacPlatform } from '@ap/ui';
import type { ChartActionTakes } from './chartActions';

export type ParsedBinding = {
  readonly takes: ChartActionTakes;
  readonly mod: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly held: string | null;
  readonly code: string | null;
};

const HELD_LETTER_PATTERN = /^Key[A-Z]$/;

// Supported physical `KeyboardEvent.code` vocabulary (plus canonical `Plus`/`Minus` aliases).
// Any code outside this list cannot be chosen as a binding or dispatched.
export const VALID_KEY_CODES: ReadonlySet<string> = new Set([
  'Plus',
  'Minus',
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Enter',
  'NumpadEnter',
  'Escape',
  'Tab',
  'Space',
  'Backspace',
  'Delete',
  'Insert',
  'ContextMenu',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'IntlBackslash',
  'IntlRo',
  'IntlYen',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Slash',
  'Backquote',
  'NumpadMultiply',
  'NumpadDivide',
  'NumpadDecimal',
]);

export const VIEW_UNDO_BINDING = 'Mod+KeyZ';

const PLATFORM_BINDINGS: ReadonlySet<string> = new Set([
  VIEW_UNDO_BINDING,
  'Mod+KeyK',
  'Mod+KeyC',
  'BracketLeft',
]);

const BROWSER_BINDINGS: ReadonlySet<string> = new Set([
  'Mod+Digit0',
  'Mod+Numpad0',
  'Mod+Plus',
  'Mod+Minus',
  'Mod+KeyW',
  'Mod+KeyT',
  'Mod+KeyN',
  'Mod+KeyL',
  'Mod+KeyR',
  'Mod+KeyP',
  'Mod+KeyF',
  'Alt+ArrowLeft',
  'Alt+ArrowRight',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

const FIXED_CHART_BINDINGS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Shift+ArrowLeft',
  'Shift+ArrowRight',
  'Home',
  'End',
  'Enter',
  'NumpadEnter',
  'Escape',
  'Tab',
  'Shift+Tab',
  'ContextMenu',
  'Shift+F10',
]);

const REFUSAL_REASONS = {
  invalidForAction: { ko: '이 조작에 쓸 수 없는 입력 형식입니다', en: 'Not a valid binding for this action' },
  plainWheel: { ko: '보조 키 없는 휠은 화면 스크롤에 쓰입니다', en: 'Plain wheel is reserved for scrolling' },
  platform: { ko: '플랫폼 단축키로 이미 쓰입니다', en: 'Reserved by the platform' },
  browser: { ko: '브라우저가 먼저 쓰는 키입니다', en: 'Reserved by the browser' },
  modAndLetter: { ko: '⌘나 Ctrl과 함께 누른 글자는 세지 않습니다', en: 'A held letter does not count with ⌘ or Ctrl' },
  fixedChart: { ko: '차트 탐색에 고정된 키입니다', en: 'Fixed key for chart navigation' },
} as const satisfies Record<string, Text>;

export function isHeldLetterCode(code: string): boolean {
  return HELD_LETTER_PATTERN.test(code);
}

/**
 * Normalizes a physical `KeyboardEvent.code` and Shift state into the canonical key code:
 * `Equal` and `NumpadAdd` both become `Plus` without Shift; `Minus` and `NumpadSubtract` become `Minus`.
 */
export function normalizeKeyCode(code: string, shift: boolean): { code: string; shift: boolean } | null {
  if (code === 'Equal' || code === 'NumpadAdd') return { code: 'Plus', shift: false };
  if (code === 'Minus' || code === 'NumpadSubtract') return { code: 'Minus', shift };
  if (VALID_KEY_CODES.has(code)) return { code, shift };
  return null;
}

/** Parses a canonical binding string (`[Mod+][Shift+][Alt+][KeyA..Z+](Wheel|Drag|<code|Plus|Minus>)`). */
export function parseBinding(raw: string): ParsedBinding | null {
  if (raw.length === 0) return null;
  const parts = raw.split('+');
  if (parts.some((part) => part.length === 0)) return null;

  let index = 0;
  let mod = false;
  let shift = false;
  let alt = false;

  if (parts[index] === 'Mod') {
    mod = true;
    index += 1;
  }
  if (parts[index] === 'Shift') {
    shift = true;
    index += 1;
  }
  if (parts[index] === 'Alt') {
    alt = true;
    index += 1;
  }

  const remaining = parts.length - index;
  if (remaining === 1) {
    const target = parts[index];
    if (target === undefined) return null;
    if (target === 'Wheel') return { takes: 'wheel', mod, shift, alt, held: null, code: null };
    if (target === 'Drag') return { takes: 'drag', mod, shift, alt, held: null, code: null };
    if (VALID_KEY_CODES.has(target)) return { takes: 'key', mod, shift, alt, held: null, code: target };
    return null;
  }

  if (remaining === 2) {
    const held = parts[index];
    const target = parts[index + 1];
    if (held === undefined || target === undefined || !isHeldLetterCode(held)) return null;
    if (target === 'Wheel') return { takes: 'wheel', mod, shift, alt, held, code: null };
    if (target === 'Drag') return { takes: 'drag', mod, shift, alt, held, code: null };
    return null;
  }

  return null;
}

export function formatBinding(parsed: ParsedBinding): string {
  const parts: string[] = [];
  if (parsed.mod) parts.push('Mod');
  if (parsed.shift) parts.push('Shift');
  if (parsed.alt) parts.push('Alt');
  if (parsed.held !== null) parts.push(parsed.held);
  if (parsed.takes === 'wheel') parts.push('Wheel');
  else if (parsed.takes === 'drag') parts.push('Drag');
  else if (parsed.code !== null) parts.push(parsed.code);
  return parts.join('+');
}

/** Returns `null` when a person may choose `binding` for an action of `takes`, else the refusal reason as `Text`. */
export function refusal(binding: string, takes: ChartActionTakes): Text | null {
  const parsed = parseBinding(binding);
  if (parsed === null || parsed.takes !== takes) return REFUSAL_REASONS.invalidForAction;

  // `createHeldKeys` holds no letter while Mod is down, so this could never happen.
  if (parsed.mod && parsed.held !== null) return REFUSAL_REASONS.modAndLetter;

  if (parsed.takes === 'wheel' && !parsed.mod && !parsed.shift && !parsed.alt && parsed.held === null) {
    return REFUSAL_REASONS.plainWheel;
  }

  if (parsed.takes === 'key') {
    if (parsed.code === 'Plus' && parsed.shift) return REFUSAL_REASONS.invalidForAction;
    if (PLATFORM_BINDINGS.has(binding)) return REFUSAL_REASONS.platform;
    if (FIXED_CHART_BINDINGS.has(binding)) return REFUSAL_REASONS.fixedChart;
    if (BROWSER_BINDINGS.has(binding)) return REFUSAL_REASONS.browser;
  }

  return null;
}

const KEY_LABELS: Record<string, string> = {
  Plus: '+',
  Minus: '−',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

const NUMPAD_KEY_LABELS: Record<string, string> = {
  NumpadEnter: 'Enter',
  NumpadMultiply: '*',
  NumpadDivide: '/',
  NumpadDecimal: '.',
};

const BINDING_LABELS = {
  wheel: { ko: '휠', en: 'Wheel' },
  drag: { ko: '끌기', en: 'Drag' },
  numpadPrefix: { ko: '숫자판 ', en: 'Num ' },
  heldTemplate: { ko: '{letter} 누른 채 {target}', en: 'Hold {letter} + {target}' },
} as const satisfies Record<string, Text>;

function keyCodeLabel(code: string, lang: 'ko' | 'en'): string {
  const fixed = KEY_LABELS[code];
  if (fixed !== undefined) return fixed;
  const numpad = NUMPAD_KEY_LABELS[code];
  if (numpad !== undefined) return `${BINDING_LABELS.numpadPrefix[lang]}${numpad}`;
  if (HELD_LETTER_PATTERN.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `${BINDING_LABELS.numpadPrefix[lang]}${code.slice(6)}`;
  return code;
}

/** Formats a binding string for display, reusing `@ap/ui`'s `isMacPlatform` and `⌘`/`Ctrl` notation. */
export function bindingLabel(binding: string, lang: 'ko' | 'en', mac: boolean = isMacPlatform()): string {
  const parsed = parseBinding(binding);
  if (parsed === null) return binding;

  const mods: string[] = [];
  if (parsed.mod) mods.push(mac ? '⌘' : 'Ctrl');
  if (parsed.shift) mods.push('Shift');
  if (parsed.alt) mods.push('Alt');

  const target =
    parsed.takes === 'wheel'
      ? BINDING_LABELS.wheel[lang]
      : parsed.takes === 'drag'
        ? BINDING_LABELS.drag[lang]
        : keyCodeLabel(parsed.code ?? '', lang);

  if (parsed.held !== null) {
    const letter = parsed.held.slice(3);
    const heldPart = BINDING_LABELS.heldTemplate[lang]
      .replace('{letter}', letter)
      .replace('{target}', target);
    return mods.length > 0 ? `${mods.join('+')}+${heldPart}` : heldPart;
  }

  if (mac && binding === VIEW_UNDO_BINDING) return `⌘${target}`;
  return mods.length > 0 ? `${mods.join('+')}+${target}` : target;
}
