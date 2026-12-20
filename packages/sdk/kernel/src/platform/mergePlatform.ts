import { use, useMemo } from 'react';
import { AppContext, LentPanelPlatformContext, MainBoundContext, PaneScreenContext, ScreenContext, type AppState, type MainBound, type ScreenState } from './contexts';
import type { HostPlatform } from './types';

export function mergePlatform(pub: AppState, main: MainBound, screen: ScreenState): HostPlatform {
  const { pageParamsNow: _pageParamsNow, analysisSelectionAvailability: _analysisSelectionAvailability, returnCarry: _returnCarry, rejectedBasis: _rejectedBasis, explicitSavedViewEntry: _explicitSavedViewEntry, scopeValidationId: _scopeValidationId, ...snapshot } = screen;
  return { ...pub, ...main, ...snapshot };
}

/** The saved-view controller pairs this render's address with the private traversal and guard state. */
export function useSavedViewPlatform(): HostPlatform {
  const app = use(AppContext);
  const main = use(MainBoundContext);
  const lent = use(LentPanelPlatformContext);
  const screen = use(PaneScreenContext) ?? (lent ? null : use(ScreenContext));
  const snapshot = useMemo(() => lent ?? (app && main && screen ? mergePlatform(app.pub, main, screen) : null), [app, main, screen, lent]);
  if (!snapshot) throw new Error('Saved views outside PlatformProvider');
  return snapshot;
}
