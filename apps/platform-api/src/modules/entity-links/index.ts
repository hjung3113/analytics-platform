export { entityLinksRoutes, type EntityLinksRoutesOptions } from './routes.js';
export {
  createEntityLinksService,
  type EntityLinksService,
  type EntityLinksServiceDeps,
  type EntityLinksActor,
} from './service.js';
export type { FindingExecutionReconciler, VocFollowUpReader } from './ports.js';
export type { EntityLinkRow, LinkEndpointRow } from './repo.js';
export { resolveVocEndpoint } from './repo.js';
export {
  createEntityLink,
  createSurveyFindingLink,
  detachEntityLink,
  findActiveEntityLink,
  selectActiveLinksForEndpoint,
  selectActiveLinksForEndpoints,
  selectEligibleVocLinksForReleasedTask,
} from './commands.js';
