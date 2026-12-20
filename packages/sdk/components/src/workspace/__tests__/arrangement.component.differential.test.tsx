import { act, fireEvent, render, screen, within } from '@testing-library/react';
import fc from 'fast-check';
import { I18nProvider } from '@ap/kernel';
import { expect, it, vi } from 'vitest';
import { PanelWorkspace } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { restoreWorkspace } from '../state/read';
import { standaloneWorkspaceKeys, WORKSPACE_WRITE_DELAY_MS, type PanelWorkspaceStorage } from '../state/storage';
import {
  holdWorkspacePreference,
  readWorkspacePreference,
  writeWorkspacePreference,
} from '../state/__tests__/oracle/storage';
import type { Ctx, WorkspaceState } from '../state/types';
import { allPanels, presets } from './test-support';
import { sizeScopedPanes } from './scope-concurrent/test-support';

const KEY = standaloneWorkspaceKeys('component-diff');
const CTX: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a', 'b'],
    primaryId: 'a',
    initialMode: 'fit',
    initialPreset: 'base',
    presets,
  },
};
const BASE = restoreWorkspace(null, CTX).state;
const EDITED = applyCommand(BASE, { type: 'preset', id: 'edited' }, CTX);

type Disk = {
  map: Map<string, string>;
  attempts: number;
  refuseWrite: boolean;
  refuseRead: boolean;
  storage: PanelWorkspaceStorage;
};

function makeDisk(): Disk {
  const disk: Disk = {
    map: new Map(),
    attempts: 0,
    refuseWrite: false,
    refuseRead: false,
    storage: {
      getItem: key => {
        if (disk.refuseRead) throw new Error('read denied');
        return disk.map.get(key) ?? null;
      },
      setItem: (key, value) => {
        disk.attempts++;
        if (disk.refuseWrite) throw new Error('quota');
        disk.map.set(key, value);
      },
    },
  };
  return disk;
}

function readDomShown(container: HTMLElement) {
  const groups = [...container.querySelectorAll('[role=tablist]')].map(list => {
    const tabs = [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')];
    const panels = tabs.map(t => t.dataset.tabPanelId!);
    const active = tabs.find(t => t.getAttribute('aria-selected') === 'true')?.dataset.tabPanelId;
    return { panels, active };
  });
  const hiddenText = within(container).getByRole('button', { name: /숨긴 패널/ }).textContent ?? '';
  const hiddenCount = Number(hiddenText.match(/\d+/)?.[0] ?? '0');
  const preset = within(container).getByRole('radio', { name: 'Edited' }).getAttribute('aria-checked') === 'true'
    ? 'edited'
    : 'base';
  return { groups, hiddenCount, preset };
}

function expectedDomFromState(state: WorkspaceState) {
  const root = state.layout.mode === 'fit' ? state.layout.root : state.layout.rows[0]!.node;
  const groups = root.type === 'group' ? [{ panels: root.panels, active: root.active }] : [];
  const hiddenCount = Object.values(state.panels ?? {}).filter(p => p.place.at !== 'free').length;
  return { groups, hiddenCount, preset: state.preset };
}

type Step =
  | { kind: 'mount'; body: number; diskIdx: number }
  | { kind: 'unmount'; body: number }
  | { kind: 'edit'; body: number; preset: 'base' | 'edited' }
  | { kind: 'editAndUnmount'; body: number; preset: 'base' | 'edited' }
  | { kind: 'swap'; body: number; diskIdx: number }
  | { kind: 'advance'; ms: 1 | 299 | 300 | 301 }
  | { kind: 'pagehide' }
  | { kind: 'otherTab'; diskIdx: number; value: 'base' | 'edited' | 'remove' | 'malformed' }
  | { kind: 'refuseWrite'; diskIdx: number; on: boolean }
  | { kind: 'refuseRead'; diskIdx: number; on: boolean };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant('mount' as const), body: fc.constantFrom(0, 1), diskIdx: fc.constantFrom(0, 1) }),
  fc.record({ kind: fc.constant('unmount' as const), body: fc.constantFrom(0, 1) }),
  fc.record({ kind: fc.constant('edit' as const), body: fc.constantFrom(0, 1), preset: fc.constantFrom('base' as const, 'edited' as const) }),
  fc.record({ kind: fc.constant('editAndUnmount' as const), body: fc.constantFrom(0, 1), preset: fc.constantFrom('base' as const, 'edited' as const) }),
  fc.record({ kind: fc.constant('swap' as const), body: fc.constantFrom(0, 1), diskIdx: fc.constantFrom(0, 1) }),
  fc.record({ kind: fc.constant('advance' as const), ms: fc.constantFrom(1 as const, 299 as const, 300 as const, 301 as const) }),
  fc.record({ kind: fc.constant('pagehide' as const) }),
  fc.record({ kind: fc.constant('otherTab' as const), diskIdx: fc.constantFrom(0, 1), value: fc.constantFrom('base' as const, 'edited' as const, 'remove' as const, 'malformed' as const) }),
  fc.record({ kind: fc.constant('refuseWrite' as const), diskIdx: fc.constantFrom(0, 1), on: fc.boolean() }),
  fc.record({ kind: fc.constant('refuseRead' as const), diskIdx: fc.constantFrom(0, 1), on: fc.boolean() }),
);

it('matches origin/main oracle bytes and DOM arrangement for real PanelWorkspace components', async () => {
  const restoreSize = sizeScopedPanes();
  const warmDisk = makeDisk();
  const warm = render(
    <I18nProvider>
      <PanelWorkspace
        panels={allPanels.slice(0, 2)}
        presets={presets}
        initialPreset="base"
        initialMode="fit"
        label={{ ko: 'Warm', en: 'Warm' }}
        persistKey="component-diff"
        persistence={{ key: 'component-diff', storage: warmDisk.storage }}
      />
    </I18nProvider>,
  );
  await screen.findByRole('tab', { name: 'a' });
  warm.unmount();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fc.assert(fc.property(fc.array(stepArb, { minLength: 1, maxLength: 15 }), steps => {
      const subDisks = [makeDisk(), makeDisk()];
      const oraDisks = [makeDisk(), makeDisk()];
      let now = 0;

      const mountedBodies = new Map<number, { diskIdx: number }>();
      const oraBodies = new Map<number, { diskIdx: number; release: () => void; state: WorkspaceState; edit: { consumed: boolean } | null }>();
      const oraPending = new Map<number, { state: WorkspaceState; deadline: number; token: { consumed: boolean } }>();

      const tree = () => (
        <I18nProvider>
          {[...mountedBodies.entries()].sort(([a], [b]) => a - b).map(([id, b]) => (
            <section key={id} aria-label={`Body-${id}`}>
              <PanelWorkspace
                panels={allPanels.slice(0, 2)}
                presets={presets}
                initialPreset="base"
                initialMode="fit"
                label={{ ko: `Body ${id}`, en: `Body ${id}` }}
                persistKey="component-diff"
                persistence={{ key: 'component-diff', storage: subDisks[b.diskIdx]!.storage }}
              />
            </section>
          ))}
        </I18nProvider>
      );

      const view = render(tree());
      const flushOra = (diskIdx: number) => {
        const p = oraPending.get(diskIdx);
        if (!p) return;
        oraPending.delete(diskIdx);
        p.token.consumed = true;
        writeWorkspacePreference(KEY, p.state, oraDisks[diskIdx]!.storage);
      };
      const oraBodiesOn = (diskIdx: number) => [...oraBodies.values()].filter(b => b.diskIdx === diskIdx);

      const compare = () => {
        for (let d = 0; d < 2; d++) {
          expect([...subDisks[d]!.map.entries()].sort()).toEqual([...oraDisks[d]!.map.entries()].sort());
          expect(subDisks[d]!.attempts).toBe(oraDisks[d]!.attempts);
        }
        for (const [id] of mountedBodies) {
          const region = screen.getByRole('region', { name: `Body-${id}` });
          expect(readDomShown(region)).toEqual(expectedDomFromState(oraBodies.get(id)!.state));
        }
      };

      let cleanedUp = false;
      const cleanupAll = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        view.unmount();
        for (const [id, ob] of [...oraBodies.entries()]) {
          oraBodies.delete(id);
          if (oraBodiesOn(ob.diskIdx).length === 0) flushOra(ob.diskIdx);
          ob.release();
        }
      };

      try {
        for (const step of steps) {
          if (step.kind === 'mount') {
            if (mountedBodies.has(step.body)) continue;
            mountedBodies.set(step.body, { diskIdx: step.diskIdx });
            const p = oraPending.get(step.diskIdx);
            const after = p ? { scope: undefined, state: p.state } : null;
            const opened = restoreWorkspace(readWorkspacePreference(KEY, oraDisks[step.diskIdx]!.storage, after), CTX).state;
            const release = holdWorkspacePreference(KEY, oraDisks[step.diskIdx]!.storage);
            oraBodies.set(step.body, { diskIdx: step.diskIdx, release, state: opened, edit: null });
            view.rerender(tree());
          } else if (step.kind === 'unmount') {
            if (!mountedBodies.has(step.body)) continue;
            mountedBodies.delete(step.body);
            const ob = oraBodies.get(step.body)!;
            oraBodies.delete(step.body);
            if (oraBodiesOn(ob.diskIdx).length === 0) flushOra(ob.diskIdx);
            ob.release();
            view.rerender(tree());
          } else if (step.kind === 'edit' || step.kind === 'editAndUnmount') {
            if (!mountedBodies.has(step.body)) continue;
            const ob = oraBodies.get(step.body)!;
            const region = screen.getByRole('region', { name: `Body-${step.body}` });
            const radioName = step.preset === 'edited' ? 'Edited' : 'Base';
            // Radix RadioGroup does not fire onValueChange when clicking the already-selected item.
            const nextState = step.preset !== ob.state.preset
              ? applyCommand(ob.state, { type: 'preset', id: step.preset }, CTX)
              : ob.state;
            if (nextState !== ob.state) {
              const token = { consumed: false };
              ob.state = nextState;
              ob.edit = token;
              const prev = oraPending.get(ob.diskIdx);
              if (prev) prev.token.consumed = true;
              oraPending.set(ob.diskIdx, { state: nextState, deadline: now + WORKSPACE_WRITE_DELAY_MS, token });
              for (const other of oraBodiesOn(ob.diskIdx)) {
                if (other !== ob) { other.state = nextState; other.edit = null; }
              }
            }
            if (step.kind === 'editAndUnmount') {
              mountedBodies.delete(step.body);
              oraBodies.delete(step.body);
              if (oraBodiesOn(ob.diskIdx).length === 0) flushOra(ob.diskIdx);
              ob.release();
              act(() => {
                fireEvent.click(within(region).getByRole('radio', { name: radioName }));
                view.rerender(tree());
              });
            } else {
              fireEvent.click(within(region).getByRole('radio', { name: radioName }));
            }
          } else if (step.kind === 'swap') {
            const mb = mountedBodies.get(step.body);
            if (!mb || mb.diskIdx === step.diskIdx) continue;
            const ob = oraBodies.get(step.body)!;
            const oldDisk = ob.diskIdx;
            const oldPending = oraPending.get(oldDisk);
            const moving = ob.edit && !ob.edit.consumed && oldPending?.token === ob.edit;
            if (moving) oraPending.delete(oldDisk);
            ob.release();
            mb.diskIdx = step.diskIdx;
            ob.diskIdx = step.diskIdx;
            ob.release = holdWorkspacePreference(KEY, oraDisks[ob.diskIdx]!.storage);
            if (moving) {
              const existing = oraPending.get(ob.diskIdx);
              if (existing) existing.token.consumed = true;
              oraPending.set(ob.diskIdx, { ...oldPending!, deadline: now + WORKSPACE_WRITE_DELAY_MS });
            } else if (oraBodiesOn(oldDisk).length === 0) {
              flushOra(oldDisk);
            }
            view.rerender(tree());
          } else if (step.kind === 'advance') {
            act(() => vi.advanceTimersByTime(step.ms));
            now += step.ms;
            for (const [d, p] of [...oraPending.entries()]) {
              if (p.deadline <= now) flushOra(d);
            }
          } else if (step.kind === 'pagehide') {
            fireEvent(window, new Event('pagehide'));
            for (const d of [...oraPending.keys()]) flushOra(d);
          } else if (step.kind === 'otherTab') {
            const apply = (map: Map<string, string>) => {
              if (step.value === 'remove') map.delete(KEY.current);
              else if (step.value === 'malformed') map.set(KEY.current, '{');
              else map.set(KEY.current, JSON.stringify(step.value === 'edited' ? EDITED : BASE));
            };
            apply(subDisks[step.diskIdx]!.map);
            apply(oraDisks[step.diskIdx]!.map);
          } else if (step.kind === 'refuseWrite') {
            subDisks[step.diskIdx]!.refuseWrite = step.on;
            oraDisks[step.diskIdx]!.refuseWrite = step.on;
          } else if (step.kind === 'refuseRead') {
            subDisks[step.diskIdx]!.refuseRead = step.on;
            oraDisks[step.diskIdx]!.refuseRead = step.on;
          }
          compare();
        }
        cleanupAll();
        for (let d = 0; d < 2; d++) {
          expect([...subDisks[d]!.map.entries()].sort()).toEqual([...oraDisks[d]!.map.entries()].sort());
          expect(subDisks[d]!.attempts).toBe(oraDisks[d]!.attempts);
        }
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        cleanupAll();
      }
    }), { seed: 4443, numRuns: 20 });
  } finally {
    vi.useRealTimers();
    restoreSize();
  }
});
