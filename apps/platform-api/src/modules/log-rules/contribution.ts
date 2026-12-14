import type { MenuDispatchContribution } from '../menu-dispatch/types.js';
import { catalogEndpoints } from './catalog-endpoints.js';
import { coverageEndpoints } from './coverage-endpoints.js';
import type { LogRulesContributionDeps } from './deps.js';

/** The catalog and coverage reads for the Menu Dispatch registry. No actions: the only write is the token-only report REST, which enforces the shared pre-commit authority judgment on every transaction. */
export function logRulesContribution(deps: LogRulesContributionDeps) {
  return {
    endpoints: [...catalogEndpoints(deps), ...coverageEndpoints(deps)] as const,
    actions: [] as const,
  } satisfies MenuDispatchContribution;
}
