// A limit is not stored, so a declaration that changes nothing but limits is no edit (#3660). No sequence of the engine is known that does so. The test
// makes the engine answer with one, to hold what the component does with it.
import { I18nProvider } from '@ap/kernel';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LIMIT } from '../../dock/engine/rowLimit';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { group } from '../state/__tests__/rowHeightSession';
import { PanelWorkspace } from '../PanelWorkspace';

const answer = vi.hoisted(() => ({ limits: 0 }));
vi.mock('../state/read', async (original) => {
  const read = await original<typeof import('../state/read')>();
  const normalize: typeof read.normalizeWorkspace = (...args) => {
    const state = read.normalizeWorkspace(...args);
    if (args[2] !== 'live' || state.layout.mode !== 'stack') return state;
    answer.limits += 1;
    return { ...state, layout: { ...state.layout, rows: state.layout.rows.map(row => ({ ...row, [LIMIT]: 300 + answer.limits })) } };
  };
  return { ...read, normalizeWorkspace: normalize };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a declaration that changes only limits writes nothing after an edit', async () => {
  const observer = installResizeObserver();
  vi.stubGlobal('innerHeight', 600);
  observer.resize(1200, 600);
  const record = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [{ node: group('main', 'tab'), px: 400 }, { node: group('detail'), px: 500 }] } };
  const storage = { getItem: () => JSON.stringify(record), setItem: vi.fn() };
  const text = (value: string) => ({ ko: value, en: value });
  const view = (minWidth: number) => <I18nProvider><PanelWorkspace label={text('W')} persistKey="limits" persistence={{ key: 'limits', storage }} initialPreset="base" initialMode="stack"
    presets={[{ id: 'base', label: text('Base'), layout: { type: 'branch', dir: 'column', sizes: [1, 1], children: [group('main', 'tab'), group('detail')] } }]}
    panels={['main', 'tab', 'detail'].map(id => ({ id, primary: id === 'main', title: text(id), minWidth, render: () => null }))} /></I18nProvider>;
  const app = render(view(200));
  const tab = await screen.findByRole('tab', { name: 'tab' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  tab.focus();
  fireEvent.keyDown(tab, { key: 'Enter' });
  act(() => { vi.runAllTimers(); });
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  const before = answer.limits;
  app.rerender(view(201));
  act(() => { vi.runAllTimers(); });
  expect(answer.limits).toBeGreaterThan(before);
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  app.unmount();
  observer.restore();
});
