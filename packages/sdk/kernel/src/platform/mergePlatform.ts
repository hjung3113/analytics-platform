import { type AppState, type MainBound, type ScreenState } from './contexts';
import type { ScreenPlatform } from './subscriptions';

export function mergePlatform(pub: AppState, main: MainBound, screen: ScreenState): ScreenPlatform {
  const { pageParamsNow: _pageParamsNow, appliedNow: _appliedNow, analysisSelectionAvailability: _analysisSelectionAvailability, returnCarry: _returnCarry, recent: _recent, rejectedBasis: _rejectedBasis, explicitSavedViewEntry: _explicitSavedViewEntry, scopeValidationId: _scopeValidationId, ...snapshot } = screen;
  return { ...pub, ...main, ...snapshot };
}
