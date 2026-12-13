export {
  createMilestonesService,
  type MilestonesService,
  type MilestonesServiceDeps,
} from './service.js';
export { milestonesRoutes, type MilestonesRoutesOptions } from './routes.js';
export { insertMilestoneScaleFixture, lockMilestone, type MilestoneRow } from './repo.js';
