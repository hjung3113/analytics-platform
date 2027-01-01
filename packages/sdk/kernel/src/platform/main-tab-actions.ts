import {
  isLiveSource, planApplyConditions, planRestoreConditions,
  type ApplyConditionsInput, type ApplyConditionsOptions, type ConditionsSource, type MainConditionState, type MembershipConflict, type RestoreConditionsOptions, type WrittenCondition,
} from './main-conditions-plan';
import { createMainTabAction, type MainTabAction, type MainTabPort } from './main-tab-action';

export type {
  ApplyConditionsInput, ApplyConditionsOptions, ConditionsSource, MainConditionState, MainTabAction, RestoreConditionsOptions, WrittenCondition,
};

/** Applies `global` to the named places of the shown tab in one history entry, computed from live screens at write time. */
export function applyConditions({ from, to, global }: ApplyConditionsInput, options?: ApplyConditionsOptions): MainTabAction {
  return createMainTabAction((port, key) => {
    const places = [...new Set(to)];
    if (places.length === 0) { options?.onRefused?.(); return false; }
    const conflicts: MembershipConflict[] = [];
    let noChanges = false;
    const reportConflicts = () => { if (conflicts.length) options?.onMembershipConflicts?.(conflicts); };
    return port.commit(port.mainAddress.get().arrival.url, 'push', {
      onRefused: () => { if (noChanges) reportConflicts(); options?.onRefused?.(); },
      amends: true, keepsScroll: true, via: null, sideOnly: !places.includes('main'),
      authority: () => port.isCurrentGeneration() && port.screenKey() === key,
      resolve: (live, policy) => {
        conflicts.length = 0;
        noChanges = false;
        if (from && !isLiveSource(live, from)) return null;
        if (options?.admit && !options.admit(policy)) return null;
        const plan = planApplyConditions(
          live, places, global, policy.registry, policy.canOpen,
          place => (place === 'main'
            ? () => {
                const screen = port.mainState.current?.().screen;
                const channels = screen?.analysisSelectionAvailability.graph()?.chartChannels;
                return screen && channels?.size ? { scopeId: screen.global.scopeId, keys: [...channels.keys()] } : undefined;
              }
            : port.sideChartKeys.current.get(`${key}\0${place.slice(5)}`)),
          options && (written => { reportConflicts(); options.onWritten?.(written); }),
          port.mainAddress.get, conflicts,
        );
        noChanges = plan === null;
        return plan;
      },
    });
  });
}

/** Restores every place in `written` to its `before` state in one new entry, only while every place still shows its `after`. */
export function restoreConditions(written: readonly WrittenCondition[], options?: RestoreConditionsOptions): MainTabAction {
  return createMainTabAction((port, key) => {
    if (written.length === 0) { options?.onRefused?.('stale'); return false; }
    let stale = false;
    return port.commit(port.mainAddress.get().arrival.url, 'push', {
      amends: true, keepsScroll: true, via: null, sideOnly: !written.some(item => item.place === 'main'),
      authority: () => port.isCurrentGeneration() && port.screenKey() === key,
      onRefused: () => { options?.onRefused?.(stale ? 'stale' : 'write'); },
      resolve: (live, policy) => {
        const plan = planRestoreConditions(live, written, policy.registry, options?.onWritten);
        stale = plan === null;
        return plan;
      },
    });
  });
}
