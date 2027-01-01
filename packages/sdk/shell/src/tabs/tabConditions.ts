import { formatExactPeriod, formatPeriod, parseQuery } from '@ap/contracts';
import { UNDO_WINDOW_MS, type Lang, type Registry, type Text } from '@ap/kernel';
import {
  applyConditions, canMountPaneScreen, conditionsPatch, hasPaneAddress, paneHref, planConditionsTargets, restoreConditions,
  type ConditionTarget, type ConditionsSource, type HostPlatform, type MainTabAction, type Place, type SkippedConditionTarget, type WrittenCondition,
} from '@ap/kernel/host';
import { MAIN_PANE } from '../frame/sideSplit';
import { changedConditionNames, paneGlobal } from './conditionNames';
import { liveScopeAllowsCopy, matchesCopySource, type CopySource } from './copySource';
import type { ShownTab } from './liveTabs';
import { tabsText, type TabsText } from './text';

export type ConditionsPreview = {
  reason?: string;
  period?: { label: string; full: string };
};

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

function menuLabel(registry: Registry, canOpen: (menuId: string) => boolean, tx: (text: Text) => string, text: TabsText, menuId: string): string {
  if (!registry.has(menuId)) return text.unknown;
  if (!canOpen(menuId)) return text.denied;
  return tx(registry.menuById(menuId).label);
}

function joinWithSkipped(base: string, skippedNames: readonly string[], text: TabsText): string {
  return skippedNames.length > 0 ? `${base.replace(/\.$/, '')}. ${text.conditions.skipped(skippedNames.join(', '))}` : base;
}

const paneIdsOf = (shown: ShownTab) => shown.screens.map((_, i) => (i === 0 ? MAIN_PANE : shown.sideIds?.[i - 1] ?? `side-${i}`));

function readSource(shown: ShownTab, fromPaneId: string, env: TabConditionsEnv, live: boolean) {
  const { registry, canOpen, isCurrentGeneration, mainUrl, getCopySource, lang, tx } = env;
  const text = tabsText(lang);
  const paneIds = paneIdsOf(shown);
  const fromIndex = paneIds.indexOf(fromPaneId);
  if (fromIndex < 0) return { ok: false as const, reason: text.conditions.refused };
  const screen = shown.screens[fromIndex];
  const mountable = fromPaneId === MAIN_PANE
    ? hasPaneAddress(registry, screen) && canOpen(screen.menuId)
    : canMountPaneScreen(registry, canOpen, screen);
  if (!mountable) return { ok: false as const, reason: text.conditions.unavailable };
  const global = paneGlobal(registry, screen);
  if (global === null) return { ok: false as const, reason: text.conditions.unreadable };
  const url = fromPaneId === MAIN_PANE ? mainUrl : paneHref(registry, screen);
  const source = getCopySource(fromPaneId);
  const admit = (policy: { readonly registry: Registry; readonly canOpen: (menuId: string) => boolean }) =>
    liveScopeAllowsCopy(source, { url, isCurrentGeneration, canOpen: policy.canOpen, scopeId: global.scopeId });
  const verified = live ? admit({ registry, canOpen }) : matchesCopySource(source, { url, isCurrentGeneration });
  if (!verified) return { ok: false as const, reason: text.conditions.notReady };
  const patch = conditionsPatch(registry.menuById(screen.menuId), global);
  const from: ConditionsSource = fromIndex === 0
    ? { place: 'main', url: mainUrl, first: shown.first }
    : { place: `side:${fromPaneId}`, screen };
  return {
    ok: true as const,
    paneIds,
    fromIndex,
    from,
    patch,
    admit,
    sourceName: menuLabel(registry, canOpen, tx, text, screen.menuId),
  };
}

/**
 * Shows the period «이 조건을 모든 칸에 적용» would copy, or why the row is off.
 * Uses the Kernel's `planConditionsTargets` so the pre-check and the live write share one plan.
 */
export function previewTabConditions(shown: ShownTab, fromPaneId: string, env: TabConditionsEnv): ConditionsPreview {
  const source = readSource(shown, fromPaneId, env, false);
  if (!source.ok) return { reason: source.reason };
  const { registry, canOpen, mainUrl, lang, tx } = env;
  const text = tabsText(lang);
  const q = mainUrl.indexOf('?');
  const mainPathname = q === -1 ? mainUrl : mainUrl.slice(0, q);
  const mainQuery = q === -1 ? '' : mainUrl.slice(q);
  const targets: ConditionTarget[] = [];
  for (let i = 0; i < shown.screens.length; i += 1) {
    if (i === source.fromIndex) continue;
    targets.push(i === 0
      ? { place: 'main', pathname: mainPathname, query: mainQuery }
      : { place: `side:${source.paneIds[i]}`, screen: shown.screens[i] });
  }
  const planned = planConditionsTargets(targets, source.patch, registry, canOpen);
  const targetByPlace = new Map(targets.map(target => [target.place, target]));
  const changesPeriod = planned.some(result => {
    if (result.kind !== 'edit') return false;
    const target = targetByPlace.get(result.place);
    if (!target || !registry.has(result.menuId)) return false;
    const menu = registry.menuById(result.menuId);
    const beforeQuery = target.place === 'main' ? target.query : target.screen.query;
    const before = parseQuery(beforeQuery, menu.pageKeys, { repeated: menu.repeatedPageKeys }).global;
    return before.from !== result.applied.global.from || before.to !== result.applied.global.to;
  });
  if (changesPeriod) {
    const { from, to } = source.patch;
    if (!from || !to) return {};
    const hasSeconds = from.length >= 19 && to.length >= 19 && (from.slice(-2) !== '00' || to.slice(-2) !== '00');
    const full = hasSeconds ? formatExactPeriod(from, to, lang, { precision: 'second' }) : formatPeriod(from, to, lang);
    const short = hasSeconds ? formatExactPeriod(from, to, lang, { short: true, precision: 'second' }) : formatPeriod(from, to, lang, { short: true });
    return { period: { label: from.slice(0, 4) === to.slice(0, 4) ? short : full, full } };
  }
  const labelOf = (item: SkippedConditionTarget) =>
    item.kind === 'unreceivable' && item.denied
      ? text.denied
      : item.menuId ? menuLabel(registry, canOpen, tx, text, item.menuId) : text.unknown;
  const conflicts = planned.filter((result): result is Extract<SkippedConditionTarget, { kind: 'conflict' }> => result.kind === 'conflict');
  if (planned.some(result => result.kind === 'edit' || result.kind === 'same')) return {};
  if (conflicts.length > 0) {
    const clashNames = conflicts.map(labelOf);
    const otherSkippedNames = planned
      .filter((result): result is Extract<SkippedConditionTarget, { kind: 'unreceivable' }> => result.kind === 'unreceivable')
      .map(labelOf);
    return { reason: joinWithSkipped(text.conditions.clash(clashNames.join(', ')), otherSkippedNames, text) };
  }
  return { reason: text.conditions.none };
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
  const source = readSource(shown, fromPaneId, env, true);
  const text = tabsText(env.lang);
  if (!source.ok) {
    env.toast(source.reason, { tone: 'warning' });
    return false;
  }
  const { registry, canOpen, tx } = env;
  const labelOf = (menuId: string) => menuLabel(registry, canOpen, tx, text, menuId);
  const labelOfSkipped = (item: SkippedConditionTarget) =>
    item.kind === 'unreceivable' && item.denied
      ? text.denied
      : item.menuId ? labelOf(item.menuId) : text.unknown;
  const to: Place[] = [];
  for (let i = 0; i < shown.screens.length; i += 1) {
    if (i === source.fromIndex) continue;
    to.push(i === 0 ? 'main' : `side:${source.paneIds[i]}`);
  }
  if (to.length === 0) {
    env.toast(text.conditions.none, { tone: 'warning' });
    return false;
  }
  const undo = env.forPerson((written: readonly WrittenCondition[]) => {
    env.act(restoreConditions(written, {
      onRefused: env.forPerson(reason => { env.toast(reason === 'stale' ? text.conditions.undoStale : text.conditions.undoRefused, { tone: 'warning' }); }),
    }));
  });
  let liveSkipped: readonly SkippedConditionTarget[] = [];
  return env.act(applyConditions({ from: source.from, to, global: source.patch }, {
    admit: source.admit,
    onSkipped: skipped => {
      liveSkipped = skipped;
    },
    onRefused: env.forPerson(reason => {
      const skippedNames = liveSkipped.map(labelOfSkipped);
      if (reason === 'same') {
        env.toast(joinWithSkipped(text.conditions.same, skippedNames, text));
        return;
      }
      if (reason === 'conflict') {
        const clashNames = liveSkipped.filter(item => item.kind === 'conflict').map(labelOfSkipped);
        const otherNames = liveSkipped.filter(item => item.kind === 'unreceivable').map(labelOfSkipped);
        env.toast(joinWithSkipped(text.conditions.clash(clashNames.join(', ')), otherNames, text), { tone: 'warning' });
        return;
      }
      env.toast(joinWithSkipped(text.conditions.refused, skippedNames, text), { tone: 'warning' });
    }),
    onWritten: written => {
      if (written.length === 0) return;
      const targets: string[] = [];
      const changes = [];
      for (const item of written) {
        const menu = item.place === 'main'
          ? registry.matchRoute(item.after.pathname)?.menu
          : registry.menuById(item.after.menuId);
        targets.push(menu ? labelOf(menu.id) : text.unknown);
        if (!menu) continue;
        const read = (query: string) => parseQuery(query, menu.pageKeys, { repeated: menu.repeatedPageKeys }).global;
        changes.push({ before: read(item.before.query), after: read(item.after.query) });
      }
      // A name tells one pane from the source, unless it shows the same menu; several can show the same one too.
      const target = targets.length === 1 && targets[0] !== source.sourceName ? targets[0] : text.conditions.others(targets.length);
      const keys = changedConditionNames(changes, text.conditions.conditionName);
      const message = joinWithSkipped(text.conditions.applied(source.sourceName, target, keys), liveSkipped.map(labelOfSkipped), text);
      env.toast(message, { action: { label: text.undo, onAction: () => { undo(written); } }, durationMs: UNDO_WINDOW_MS });
    },
  }));
}
