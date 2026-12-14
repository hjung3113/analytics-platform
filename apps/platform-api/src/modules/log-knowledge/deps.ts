import type pg from 'pg';

import type { Db } from '../../db/client.js';
import type { AttachmentsService } from '../attachments/index.js';
import type { EqvReadService } from '../eqv/read-service.js';
import type { CheckService } from '../permissions/check-service.js';
import type { TokenActiveCheck } from '../platform-port/permissions.js';
import type { ImportApplyHooks } from './import-apply-service.js';
import type { AnalyzeLog } from './repositories/search-analyze.js';
import type { SpecCoverageSource } from './spec-coverage-endpoint.js';

export interface LogKnowledgeDeps {
  db: Db;
  checkService: CheckService;
  /** The service that applies the Item parent gate and writes the file read audit. */
  attachmentPreview?: Pick<AttachmentsService, 'previewAttachment'>;
  /**
   * The runner pool of `importApply` (`createApplyRunnerPool`): separate from the command pool behind `db`, which the
   * action's own transaction occupies, so the runner never waits on command capacity. Every write and progress-read
   * transaction on that pinned runner connection ends with the shared pre-commit authority judgment.
   */
  runnerPool?: pg.Pool;
  /** Token activity check for the pre-commit authority judgment of `importApply` transactions (#4174). */
  tokenIsActive?: TokenActiveCheck;
  /** The 명세 커버리지 source of the spec screen badge (the log-rules `RuleCoveragePort`, injected by the assembly; #1496). Absent = «unavailable». */
  ruleCoverage?: SpecCoverageSource;
  /** The eqv read service behind the Top View reads and the link check (default: `eqvReadService`); tests inject a stub. */
  eqvRead?: EqvReadService;
  /** Time budget of one apply call (default `IMPORT_APPLY_BUDGET_MS`); tests shrink it. */
  applyBudgetMs?: number;
  /** Test seams (never set in production). `afterApply` runs once `runApply` returned, before the action record is written. */
  applyHooks?: ImportApplyHooks & { afterApply?(): Promise<void> };
  /** Structured warning logger for best-effort post-bulk maintenance (e.g. ANALYZE). */
  log?: AnalyzeLog;
}
