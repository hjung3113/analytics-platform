// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createFakeSavedViewStore, memoryStorage, testSavedView, useSavedViews } from '@ap/kernel/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderOverview, settle } from '../test-support';

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const view = (id: string) => testSavedView({
  id, name: id, kind: 'menu-view', menuId: 'hw-time', menuSchemaVersion: 1, savedScopeId: 'MEM',
  context: { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' },
  page: [...new URLSearchParams(step.slice(1))], chartOptions: {}, layout: null, panels: null,
});

function Views() {
  const { status, selected, select, saveAs } = useSavedViews();
  return <>
    <output data-testid="saved-view">{`${status}:${selected?.view.id}`}</output>
    <button onClick={() => void select('A')}>Open A</button>
    <button onClick={() => void select('B')}>Open B</button>
    <button onClick={() => void saveAs({ name: 'Copy', kind: 'menu-view' })}>Save as</button>
  </>;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const current = () => screen.getByTestId('saved-view').textContent;
const runs = () => screen.queryByRole('region', { name: '회차 원본' });
async function open(id: 'A' | 'B') {
  fireEvent.click(screen.getByRole('button', { name: `Open ${id}` }));
  await waitFor(() => expect(current()).toBe(`ready:${id}`));
  await settle();
}
async function openRunsInA() {
  await renderOverview(step, undefined, { savedViews: createFakeSavedViewStore([view('A'), view('B')]), children: <Views /> });
  await waitFor(() => expect(current()).toContain('ready'));
  await open('A');
  expect(runs()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '회차 원본 보기' }));
  expect(await screen.findByRole('region', { name: '회차 원본' })).toBeTruthy();
}

it('does not carry the Runs table into another saved view', async () => {
  await openRunsInA();
  await open('B');
  expect(runs()).toBeNull();
  expect(screen.queryByRole('region', { name: 'panel run-source' })).toBeNull();
});

it('keeps the Runs table open when the current view is saved', async () => {
  await openRunsInA();
  fireEvent.click(screen.getByRole('button', { name: 'Save as' }));
  await waitFor(() => expect(current()).not.toBe('ready:A'));
  await settle();
  expect(runs()).not.toBeNull();
});

it('closes the Runs table when the same saved view is opened again', async () => {
  await openRunsInA();
  await open('A');
  expect(runs()).toBeNull();
});

// A step change resets the panel configuration without opening a view.
it('keeps the Runs choice through a step up and back', async () => {
  await openRunsInA();
  fireEvent.click(screen.getByRole('button', { name: 'Motion: Chuck' }));
  await settle();
  fireEvent.click(within(screen.getByRole('tree')).getByText('PM1', { exact: true }));
  await settle();
  expect(runs()).not.toBeNull();
});
