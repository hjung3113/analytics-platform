import { parseQuery, type GlobalContext } from '@ap/contracts';
import { UNDO_WINDOW_MS, type Lang, type Registry, type Text } from '@ap/kernel';
import {
  applyConditions, paneHref, restoreConditions,
  type ConditionsSource, type HostPlatform, type MainTabAction, type PaneScreen, type Place, type WrittenCondition,
} from '@ap/kernel/host';
import { liveScopeAllowsCopy, matchesCopySource, type CopySource } from '../board/boardCopySource';
import { canMountPaneScreen, hasAddress } from '../board/boardMenus';
import { boardVersionFor, type Board, type Sheet } from '../board/boardModel';
import { changedConditionNames, paneActionOff, paneGlobal, planPaneAction, type PaneAction, type ReadPaneCopySource } from '../board/paneActions';
import { boardText } from '../board/text';
import { MAIN_PANE } from '../frame/sideSplit';
import type { ShownTab } from './liveTabs';
import { tabsText, type TabsText } from './text';

export type TabConditionsEnv = {
  registry: Registry;
  canOpen: (menuId: string) => boolean;
  isCurrentGeneration: HostPlatform['isCurrentGeneration'];
  /** The address of the first screen as it stands: it can be written another way than the one made from its menu, as with a slash at its end. */
  mainUrl: string;
  getCopySource: (paneId: string) => CopySource | undefined;
  lang: Lang;
  tx: (text: Text) => string;
};

export type TabConditionsPlan =
  | { kind: 'off'; reason: string }
  | { kind: 'same'; skippedNames: readonly string[] }
  | {
      kind: 'apply';
      from: ConditionsSource;
      to: readonly Place[];
      global: Partial<GlobalContext>;
      admit: (policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) => boolean;
      sourceName: string;
      targetNames: readonly string[];
      skippedNames: readonly string[];
    };

function menuLabel(registry: Registry, canOpen: (menuId: string) => boolean, tx: (text: Text) => string, text: TabsText, menuId: string): string {
  if (!registry.has(menuId)) return text.unknown;
  if (!canOpen(menuId)) return text.denied;
  return tx(registry.menuById(menuId).label);
}

/**
 * Decides whether the conditions of `fromPaneId` in the shown tab can be applied to the other panes, or what to write.
 * Builds the sheet (only panes with a screen, `panes[0]` first) and `before` from one `shown` value and delegates to
 * `planPaneAction({ kind: 'apply' })` and `paneActionOff`. The first screen participates with `hasAddress` + `canOpen`.
 */
export function planTabConditions(shown: ShownTab, fromPaneId: string, env: TabConditionsEnv, options?: { live?: boolean }): TabConditionsPlan {
  const { registry, canOpen, isCurrentGeneration, mainUrl, getCopySource, lang, tx } = env;
  const text = tabsText(lang);
  const paneIds = shown.screens.map((_, i) => (i === 0 ? MAIN_PANE : shown.sideIds?.[i - 1] ?? `side-${i}`));
  const panes = shown.screens.map((screen, i) => ({ id: paneIds[i], screen, previous: null }));
  const sheet: Sheet = {
    id: shown.tab,
    name: '',
    panes,
    selectedPaneId: panes[0]?.id ?? MAIN_PANE,
    tree: { type: 'group', panes: paneIds, active: panes[0]?.id ?? MAIN_PANE },
  };
  const board: Board = { v: boardVersionFor([sheet]), activeSheetId: sheet.id, sheets: [sheet] };
  const fromIndex = paneIds.indexOf(fromPaneId);
  const before = fromIndex >= 0 ? shown.screens[fromIndex] : null;
  const action: PaneAction = {
    kind: 'apply',
    sheetId: sheet.id,
    slotId: fromPaneId,
    number: fromIndex + 1,
    before,
  };

  let admitSource: ((policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) => boolean) | null = null;
  const readSource: ReadPaneCopySource = (_sheet, slot) => {
    if (!slot.screen) return { ok: false, why: 'empty' };
    const mountable = slot.id === MAIN_PANE
      ? hasAddress(registry, slot.screen) && canOpen(slot.screen.menuId)
      : canMountPaneScreen(registry, canOpen, slot.screen);
    if (!mountable) return { ok: false, why: 'unavailable' };
    const global = paneGlobal(registry, slot.screen);
    if (global === null) return { ok: false, why: 'unreadable' };
    const url = slot.id === MAIN_PANE ? mainUrl : paneHref(registry, slot.screen);
    const source = getCopySource(slot.id);
    const liveCheck = (policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) =>
      liveScopeAllowsCopy(source, { url, isCurrentGeneration, canOpen: policy.canOpen, scopeId: global.scopeId });
    admitSource = liveCheck;
    const verified = options?.live ? liveCheck({ registry, canOpen }) : matchesCopySource(source, { url, isCurrentGeneration });
    if (!verified) return { ok: false, why: 'unverified' };
    return { ok: true, global };
  };

  const outcome = planPaneAction(
    board,
    action,
    {
      registry,
      canOpen,
      canReceive: (screen, index) => (index === 0 ? hasAddress(registry, screen) && canOpen(screen.menuId) : canMountPaneScreen(registry, canOpen, screen)),
    },
    readSource,
  );
  const off = paneActionOff(action, outcome, boardText(lang));
  if (off !== null) return { kind: 'off', reason: off };

  const labelOf = (screen: PaneScreen) => menuLabel(registry, canOpen, tx, text, screen.menuId);
  if (outcome.kind === 'nothing') {
    const skippedNames = outcome.skipped.map(i => labelOf(shown.screens[i]));
    if (outcome.membershipConflicts?.length && outcome.skipped.length >= shown.screens.length - 1) {
      const conflicts = new Set(outcome.membershipConflicts);
      const clashNames = outcome.membershipConflicts.map(i => labelOf(shown.screens[i]));
      const otherSkippedNames = outcome.skipped.filter(i => !conflicts.has(i)).map(i => labelOf(shown.screens[i]));
      return { kind: 'off', reason: joinWithSkipped(text.conditions.clash(clashNames.join(', ')), otherSkippedNames, text) };
    }
    return { kind: 'same', skippedNames };
  }
  if (outcome.kind !== 'done' || !outcome.patch || !admitSource) {
    return { kind: 'off', reason: boardText(lang).boardChanged };
  }
  return {
    kind: 'apply',
    from: fromIndex === 0 ? { place: 'main', url: mainUrl, first: shown.first } : { place: `side:${fromPaneId}`, screen: shown.screens[fromIndex] },
    to: outcome.edits.flatMap<Place>(edit => (edit.index === 0 ? ['main'] : edit.paneId ? [`side:${edit.paneId}`] : [])),
    global: outcome.patch,
    admit: admitSource,
    sourceName: labelOf(shown.screens[fromIndex]),
    targetNames: outcome.edits.map(edit => labelOf(shown.screens[edit.index])),
    skippedNames: outcome.skipped.map(i => labelOf(shown.screens[i])),
  };
}

function joinWithSkipped(base: string, skippedNames: readonly string[], text: TabsText): string {
  return skippedNames.length > 0 ? `${base.replace(/\.$/, '')}. ${text.conditions.skipped(skippedNames.join(', '))}` : base;
}

/** Runs `applyConditions` for `fromPaneId`, raising the menu-named toast with Undo (`restoreConditions`). */
export function runTabConditions(
  shown: ShownTab,
  fromPaneId: string,
  env: TabConditionsEnv & {
    act: (action: MainTabAction) => boolean;
    toast: HostPlatform['toast'];
    forPerson: <A extends unknown[]>(fn: (...args: A) => void) => (...args: A) => void;
  },
): boolean {
  const plan = planTabConditions(shown, fromPaneId, env, { live: true });
  const text = tabsText(env.lang);
  if (plan.kind === 'off') {
    env.toast(plan.reason, { tone: 'warning' });
    return false;
  }
  if (plan.kind !== 'apply') {
    env.toast(joinWithSkipped(text.conditions.same, plan.skippedNames, text));
    return false;
  }
  const undo = env.forPerson((written: readonly WrittenCondition[]) => {
    env.act(restoreConditions(written, {
      onRefused: env.forPerson(reason => { env.toast(reason === 'stale' ? text.conditions.undoStale : text.conditions.undoRefused, { tone: 'warning' }); }),
    }));
  });
  let liveSkipped: string[] = [];
  return env.act(applyConditions({ from: plan.from, to: plan.to, global: plan.global }, {
    admit: plan.admit,
    onMembershipConflicts: conflicts => {
      liveSkipped = conflicts.map(({ menuId }) => menuLabel(env.registry, env.canOpen, env.tx, text, menuId));
    },
    onRefused: env.forPerson(() => {
      const skipped = liveSkipped.length ? [...plan.skippedNames, ...liveSkipped] : [];
      env.toast(joinWithSkipped(text.conditions.refused, skipped, text), { tone: 'warning' });
    }),
    onWritten: written => {
      if (written.length === 0) return;
      const targets: string[] = [];
      const changes = [];
      for (const item of written) {
        const menu = item.place === 'main'
          ? env.registry.matchRoute(item.after.pathname)?.menu
          : env.registry.menuById(item.after.menuId);
        targets.push(menu ? menuLabel(env.registry, env.canOpen, env.tx, text, menu.id) : text.unknown);
        if (!menu) continue;
        const read = (query: string) => parseQuery(query, menu.pageKeys, { repeated: menu.repeatedPageKeys }).global;
        changes.push({ before: read(item.before.query), after: read(item.after.query) });
      }
      // A name tells one pane from the source, unless it shows the same menu; several can show the same one too.
      const target = targets.length === 1 && targets[0] !== plan.sourceName ? targets[0] : text.conditions.others(targets.length);
      const keys = changedConditionNames(changes, boardText(env.lang));
      const message = joinWithSkipped(text.conditions.applied(plan.sourceName, target, keys), [...plan.skippedNames, ...liveSkipped], text);
      env.toast(message, { action: { label: text.undo, onAction: () => { undo(written); } }, durationMs: UNDO_WINDOW_MS });
    },
  }));
}
