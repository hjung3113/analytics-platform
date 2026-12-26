import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import { BUILT_IN_THEMES, type OwnTheme } from '@ap/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, readBrowserTheme, readRememberedTheme, rememberTheme, setBrowserTheme, subscribeThemeChange } from '../index';

const root = document.documentElement;
const accent = { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' };
const own: OwnTheme = { version: 1, name: 'Sample', from: 'violet', accent, chart: { set: 'sample' } };
const reset = () => { for (const { name } of [...root.attributes]) root.removeAttribute(name); localStorage.clear(); };
/** The callbacks of a theme change after `run`, as `useThemeRevision` counts them. */
async function redraws(run: () => void) {
  const change = vi.fn();
  const stop = subscribeThemeChange(change);
  run();
  await Promise.resolve();
  stop();
  return change.mock.calls.length;
}
beforeEach(reset);
afterEach(reset);

describe('showing a theme on the root (#4639)', () => {
  it('touches nothing when nobody chose a theme, not even a data-theme the app set itself', () => {
    applyTheme(undefined);
    expect(root.attributes).toHaveLength(0);
    root.dataset.theme = 'violet';
    applyTheme(undefined);
    expect(root.dataset.theme).toBe('violet');
  });

  it('is one attribute for a built-in theme and none for the default', () => {
    applyTheme('green');
    expect(root.dataset.theme).toBe('green');
    expect(root.style).toHaveLength(0);
    applyTheme('blue');
    expect(root.hasAttribute('data-theme')).toBe(false);
    applyTheme('violet');
    applyTheme(undefined);
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(root.hasAttribute('data-theme-chosen')).toBe(false);
  });

  it('sets exactly the variables a built-in block sets, and takes them off again', () => {
    applyTheme(own);
    const values = Object.fromEntries(Array.from(root.style).map(name => [name, root.style.getPropertyValue(name)]));
    expect(values).toEqual({
      '--color-neon-lime': '47 111 143', '--accent-primary-hover': '37 90 117', '--accent-primary-soft': '230 240 244',
      '--accent-primary-label': expect.stringMatching(/^\d+ \d+ \d+$/), '--surface-row-selected': '220 235 241', '--border-selected': 'var(--accent-primary)',
    });
    postcss.parse(readFileSync(join(process.cwd(), 'src/styles/themes.css'), 'utf8')).walkRules(/data-theme/, rule => {
      expect(rule.nodes.flatMap(node => node.type === 'decl' ? node.prop : []).sort(), rule.selector).toEqual(Object.keys(values).sort());
    });
    applyTheme('violet');
    expect(root.dataset.theme).toBe('violet');
    expect(root.style).toHaveLength(0);
  });

  it('has a block in themes.css for every built-in theme but the default', () => {
    const css = readFileSync(join(process.cwd(), 'src/styles/themes.css'), 'utf8');
    expect([...css.matchAll(/:root\[data-theme="([\w-]+)"\] \{/g)].map(match => match[1])).toEqual(Object.keys(BUILT_IN_THEMES).filter(name => name !== 'blue'));
  });

  it('shows an own accent on the default theme too, and only the chart part changes nothing', () => {
    applyTheme({ version: 1, from: 'blue', accent });
    expect(root.dataset.theme).toBe('blue');
    applyTheme({ version: 1, from: 'blue', chart: { set: 'sample' } });
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(root.style).toHaveLength(0);
  });

  it('redraws once for an edit under the same name, with the new values already set, and never for the same theme', async () => {
    expect(await redraws(() => applyTheme(own))).toBe(1);
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(root.style.getPropertyValue('--color-neon-lime')));
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    expect(await redraws(() => applyTheme({ ...own, accent: { ...accent, base: '#1f5f7f' } }))).toBe(1);
    observer.disconnect();
    expect(seen).toEqual(['31 95 127']);
    expect(await redraws(() => applyTheme({ ...own, accent: { ...accent, base: '#1f5f7f' }, name: 'Other' }))).toBe(0);
    expect(await redraws(() => applyTheme('blue'))).toBe(1);
  });
});

describe('what this browser remembers (#4639)', () => {
  it('keeps the choice of a browser without an account whole, chart part included', () => {
    setBrowserTheme(own, 'u1');
    expect(readBrowserTheme()).toEqual(own);
    expect(root.style.getPropertyValue('--color-neon-lime')).toBe('47 111 143');
    expect(readRememberedTheme('u1')).toEqual({ version: 1, from: 'violet', accent });
  });

  it('remembers the shown theme under its own key with its user, and nothing without a choice', () => {
    rememberTheme('u1', 'violet');
    expect(Object.keys(localStorage)).toEqual(['platform:theme-last']);
    expect(readRememberedTheme()).toBe('violet');
    expect(readRememberedTheme('u1')).toBe('violet');
    expect(readRememberedTheme('u2')).toBeUndefined();
    expect(readBrowserTheme()).toBeUndefined();
    rememberTheme('u1', undefined);
    expect(localStorage).toHaveLength(0);
  });

  it.each(['{"theme":"green"}', '{"user":null,"theme":"green"}', '{"user":7,"theme":"green"}', '{"user":"","theme":"green"}', '{', 'null', '[]', '"violet"', '{"user":"u1"}', '{"user":"u1","theme":"dark-violet"}', '{"user":"u1","theme":{"version":2,"from":"violet"}}'])('reads the broken copy %s as none', copy => {
    localStorage.setItem('platform:theme-last', copy);
    expect(readRememberedTheme()).toBeUndefined();
  });

  it('reads nothing when storage refuses', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    try {
      setBrowserTheme('green', 'u1');
      expect(root.dataset.theme).toBe('green');
      expect(readRememberedTheme()).toBeUndefined();
      expect(readBrowserTheme()).toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });
});
