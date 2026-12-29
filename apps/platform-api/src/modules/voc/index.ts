export { createConversationService, type ConversationService } from './conversation-service.js';
export {
  createPublicUpdateReviewCandidateService,
  type PublicUpdateReviewCandidateService,
} from './public-update-review-candidates/review-service.js';
export { createVocService, type VocService } from './service.js';
export { createVocReadService, type VocReadService } from './read-service.js';
export {
  createVocPublicReadService,
  type VocPublicReadService,
} from './public-read/service.js';
export type {
  CountVocsQuery,
  VocCountReader,
  VocDetailReader,
  VocDisplayIdReader,
  VocGroupedCountArgs,
  VocGroupedCountReader,
  VocGroupedCountRow,
  VocReferenceReader,
} from './read-contract.js';
export { canReadVocAsSource, isVocVisibleToActor, type Scope } from './authorization.js';
export {
  enqueueReleasedTaskReviewCandidates,
  TASK_RELEASED_REVIEW_CANDIDATES_QUEUE,
  type TaskReleasedReviewCandidatesPayload,
} from './jobs/released-review-candidates-contract.js';
// Exported for the Tasks release integration test only; production code enqueues
// through enqueueReleasedTaskReviewCandidates.
export { releasedReviewCandidatesHandler } from './jobs/released-review-candidates.js';
export { vocRoutes } from './routes/index.js';
export {
  createVocRecommendationsService,
  type VocRecommendationsService,
  vocRecommendationsRoutes,
  type VocRecommendationsRoutesOptions,
} from './recommendations/index.js';
export {
  createNoopVocEmbeddingEnqueuer,
  createVocEmbeddingEnqueuer,
  type VocEmbeddingEnqueuer,
} from './embedding/enqueue.js';
export { VOC_JOB_QUEUES, registerVocJobs, type VocJobDeps } from './jobs/index.js';
export { insertVocScaleFixture, selectVocForUpdate } from './repo.js';
export { permissionVocSourceSummary } from './permission-source-projection.js';

export {
  resolveVocEndpoint,
  selectEligibleVocLinksForReleasedTask,
  type ReleasedTaskVocLink,
} from './link-queries.js';
export { readVocEvidenceSources } from './evidence-projection.js';
export {
  vocRecoveryProjection,
  vocRecoveryRepairScope,
  releasedTaskVocRecoverySql,
  releasedTaskUnresolvedVocPredicate,
  readTaskRecoveryVocs,
} from './recovery-read.js';
