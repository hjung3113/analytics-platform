import { describe, expect, it } from 'vitest';
import { VALID_KEY_CODES, bindingLabel, formatBinding, parseBinding, refusal } from '../chartBinding';
import type { ChartActionTakes } from '../chartActions';

describe('parseBinding and formatBinding', () => {
  it.each([
    ['Mod+Wheel', { takes: 'wheel', mod: true, shift: false, alt: false, held: null, code: null }],
    ['Mod+Shift+Wheel', { takes: 'wheel', mod: true, shift: true, alt: false, held: null, code: null }],
    ['KeyX+Wheel', { takes: 'wheel', mod: false, shift: false, alt: false, held: 'KeyX', code: null }],
    ['Shift+KeyX+Wheel', { takes: 'wheel', mod: false, shift: true, alt: false, held: 'KeyX', code: null }],
    ['Drag', { takes: 'drag', mod: false, shift: false, alt: false, held: null, code: null }],
    ['Shift+Drag', { takes: 'drag', mod: false, shift: true, alt: false, held: null, code: null }],
    ['KeyZ+Drag', { takes: 'drag', mod: false, shift: false, alt: false, held: 'KeyZ', code: null }],
    ['Plus', { takes: 'key', mod: false, shift: false, alt: false, held: null, code: 'Plus' }],
    ['Minus', { takes: 'key', mod: false, shift: false, alt: false, held: null, code: 'Minus' }],
    ['Shift+ArrowUp', { takes: 'key', mod: false, shift: true, alt: false, held: null, code: 'ArrowUp' }],
    ['Mod+Shift+Alt+KeyB', { takes: 'key', mod: true, shift: true, alt: true, held: null, code: 'KeyB' }],
    ['IntlBackslash', { takes: 'key', mod: false, shift: false, alt: false, held: null, code: 'IntlBackslash' }],
    ['IntlRo', { takes: 'key', mod: false, shift: false, alt: false, held: null, code: 'IntlRo' }],
    ['IntlYen', { takes: 'key', mod: false, shift: false, alt: false, held: null, code: 'IntlYen' }],
  ] as const)('round-trips canonical binding %s', (raw, expected) => {
    const parsed = parseBinding(raw);
    expect(parsed).toEqual(expected);
    expect(formatBinding(parsed!)).toBe(raw);
  });

  it.each([
    '',
    ' ',
    'Shift+Mod+Wheel',
    'Alt+Shift+KeyA',
    'Mod+Mod+Wheel',
    'KeyX+KeyY',
    'KeyX+Plus',
    'Wheel+Shift',
    'Ctrl+Wheel',
    'Equal',
    'NumpadAdd',
    'NumpadSubtract',
    'ShiftLeft',
    'UnknownKey',
    'Key1+Wheel',
  ])('rejects non-canonical or malformed binding %s', (raw) => {
    expect(parseBinding(raw)).toBeNull();
  });
});

describe('refusal', () => {
  it.each<[string, ChartActionTakes]>([
    ['Mod+Wheel', 'wheel'],
    ['Mod+Shift+Wheel', 'wheel'],
    ['Shift+Wheel', 'wheel'],
    ['Alt+Wheel', 'wheel'],
    ['KeyX+Wheel', 'wheel'],
    ['Drag', 'drag'],
    ['Shift+Drag', 'drag'],
    ['KeyA+Drag', 'drag'],
    ['Plus', 'key'],
    ['Minus', 'key'],
    ['Shift+ArrowUp', 'key'],
    ['Shift+ArrowDown', 'key'],
    ['Shift+KeyB', 'key'],
    ['KeyR', 'key'],
    ['Digit0', 'key'],
  ])('allows %s for %s', (binding, takes) => {
    expect(refusal(binding, takes)).toBeNull();
  });

  it.each(['Mod+KeyZ', 'Mod+KeyK', 'Mod+KeyC', 'BracketLeft'])('refuses platform shortcut %s', (binding) => {
    const reason = refusal(binding, 'key');
    expect(reason).not.toBeNull();
    expect(reason?.ko).toContain('플랫폼');
    expect(reason?.en.length).toBeGreaterThan(0);
  });

  it.each([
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
    'F1',
    'F5',
    'F10',
    'F12',
  ])('refuses browser-first shortcut %s', (binding) => {
    const reason = refusal(binding, 'key');
    expect(reason).not.toBeNull();
    expect(reason?.ko).toContain('브라우저');
  });

  it.each([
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
  ])('refuses fixed chart navigation key %s', (binding) => {
    const reason = refusal(binding, 'key');
    expect(reason).not.toBeNull();
    expect(reason?.ko).toContain('고정');
  });

  it('refuses plain Wheel because it scrolls', () => {
    const reason = refusal('Wheel', 'wheel');
    expect(reason).not.toBeNull();
    expect(reason?.ko).toContain('스크롤');
  });

  it.each<[string, ChartActionTakes]>([['Mod+KeyB+Wheel', 'wheel'], ['Mod+Shift+KeyB+Drag', 'drag']])('refuses %s, as no letter is held with Mod', (binding, takes) => {
    expect(refusal(binding, takes)?.en).toContain('held letter');
  });

  it.each<[string, ChartActionTakes]>([
    ['Mod+Wheel', 'drag'],
    ['Mod+Wheel', 'key'],
    ['Shift+Drag', 'wheel'],
    ['Shift+Drag', 'key'],
    ['Shift+KeyB', 'wheel'],
    ['Shift+KeyB', 'drag'],
    ['not-a-binding', 'key'],
    ['Shift+Plus', 'key'],
    ['Mod+Shift+Plus', 'key'],
    ['Shift+Alt+Plus', 'key'],
    ['Mod+Shift+Alt+Plus', 'key'],
  ])('refuses mismatched or malformed binding %s for %s', (binding, takes) => {
    const reason = refusal(binding, takes);
    expect(reason).not.toBeNull();
    expect(reason?.en).toBe('Not a valid binding for this action');
  });
});

describe('bindingLabel', () => {
  it.each([
    ['Mod+Wheel', 'ko', false, 'Ctrl+휠'],
    ['Mod+KeyZ', 'en', false, 'Ctrl+Z'],
    ['Mod+KeyZ', 'ko', true, '⌘Z'],
    ['Mod+Wheel', 'ko', true, '⌘+휠'],
    ['Mod+Shift+Wheel', 'ko', true, '⌘+Shift+휠'],
    ['Mod+Shift+Wheel', 'en', false, 'Ctrl+Shift+Wheel'],
    ['KeyX+Wheel', 'ko', false, 'X 누른 채 휠'],
    ['KeyX+Wheel', 'en', false, 'Hold X + Wheel'],
    ['Shift+KeyB', 'ko', false, 'Shift+B'],
    ['Shift+KeyB', 'en', true, 'Shift+B'],
    ['Shift+ArrowUp', 'ko', false, 'Shift+↑'],
    ['Shift+ArrowDown', 'en', false, 'Shift+↓'],
    ['Plus', 'ko', false, '+'],
    ['Minus', 'en', false, '−'],
    ['Drag', 'ko', false, '끌기'],
    ['Shift+Drag', 'en', false, 'Shift+Drag'],
    ['NumpadMultiply', 'ko', false, '숫자판 *'],
    ['NumpadMultiply', 'en', false, 'Num *'],
    ['NumpadDivide', 'ko', false, '숫자판 /'],
    ['NumpadDivide', 'en', false, 'Num /'],
    ['NumpadDecimal', 'ko', false, '숫자판 .'],
    ['NumpadDecimal', 'en', false, 'Num .'],
    ['NumpadEnter', 'ko', false, '숫자판 Enter'],
    ['NumpadEnter', 'en', false, 'Num Enter'],
  ] as const)('formats %s (%s, mac=%s) as %s', (binding, lang, mac, expected) => {
    expect(bindingLabel(binding, lang, mac)).toBe(expected);
  });

  it.each(['ko', 'en'] as const)('gives every distinct valid key code a unique label in %s', (lang) => {
    const seen = new Map<string, string>();
    for (const code of VALID_KEY_CODES) {
      const label = bindingLabel(code, lang, false);
      expect(seen.get(label), `${code} shares label "${label}" with ${seen.get(label)}`).toBeUndefined();
      seen.set(label, code);
    }
  });
});
