import { type AppState, type MainBound, type ScreenState } from './contexts';
import type { HostPlatform } from './types';
import { useHostPlatform } from './hooks';

export function mergePlatform(pub: AppState, main: MainBound, screen: ScreenState): HostPlatform {
  const { pageParamsNow: _pageParamsNow, analysisSelectionAvailability: _analysisSelectionAvailability, returnCarry: _returnCarry, rejectedBasis: _rejectedBasis, explicitSavedViewEntry: _explicitSavedViewEntry, scopeValidationId: _scopeValidationId, ...snapshot } = screen;
  return { ...pub, ...main, ...snapshot };
}

/** The saved-view controller reads the same publication as the rendered screen. */
export const useSavedViewPlatform = useHostPlatform;
