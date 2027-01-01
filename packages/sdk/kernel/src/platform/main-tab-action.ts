import type { RefObject } from 'react';
import type { AppValue, ChartKeysReader, ScreenState } from './contexts';
import type { useMainAddress } from './main-address';
import type { MainCommitOptions } from './main-address-plan';

declare const tabActionBrand: unique symbol;

/** An opaque action run by `useMainTab().act(...)`. Built only by the action helpers exported from `@ap/kernel/host`. */
export type MainTabAction = { readonly [tabActionBrand]: true };

/** Internal runtime port passed to tab actions by `MainScreenProvider`. Never exported from `@ap/kernel/host`. It holds single values and not `AppValue`, whose identity changes with every app state: `MainTabs` would change with it. */
export type MainTabPort = {
  readonly registry: AppValue['pub']['registry'];
  readonly canOpen: AppValue['pub']['canOpen'];
  readonly isCurrentGeneration: AppValue['pub']['isCurrentGeneration'];
  readonly mainAddress: ReturnType<typeof useMainAddress>[0];
  readonly screenKey: () => string;
  readonly commit: (next: string, how: 'push' | 'replace', options?: MainCommitOptions) => boolean;
  readonly mainState: RefObject<(() => { readonly screen: ScreenState }) | null>;
  readonly sideChartKeys: RefObject<Map<string, ChartKeysReader>>;
};

type MainTabRunner = (port: MainTabPort, screenKey: string) => boolean;

const runners = /* #__PURE__ */ new WeakMap<MainTabAction, MainTabRunner>();

export function createMainTabAction(run: MainTabRunner): MainTabAction {
  const action = Object.freeze({}) as MainTabAction;
  runners.set(action, run);
  return action;
}

export function runMainTabAction(action: MainTabAction, port: MainTabPort, screenKey: string): boolean {
  const run = runners.get(action);
  return run ? run(port, screenKey) : false;
}
