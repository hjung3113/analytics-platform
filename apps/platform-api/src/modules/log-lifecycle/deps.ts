import type { Db } from '../../db/client.js';
import type { AttachmentsService } from '../attachments/index.js';
import type { EntityLinksService } from '../entity-links/index.js';
import type { KnowledgeLookup } from '../log-knowledge/index.js';
import type { CheckService } from '../permissions/check-service.js';
import type { RuleSetLookup } from './attempt-rule-set.js';

export interface LogLifecycleDeps {
  db: Db;
  checkService: CheckService;
  /** The log knowledge read port: model / software existence at write time and the spec pin of a round. */
  knowledgeLookup: KnowledgeLookup;
  /** Entity Links' no-Managed-System write path (ADR-0123): the 수동 검증 첨부 link is written in the attach transaction. */
  entityLinks: Pick<EntityLinksService, 'createNoManagedSystemLink'>;
  /** The rule catalog lookup behind the attempt RuleSet link of `requestDetail` (the log-rules `RuleCoveragePort`, injected by the assembly; #1496). */
  ruleCoverage: RuleSetLookup;
  /**
   * The Attachments preview behind `issueAttachmentPreview` (#3807 c1), injected by the assembly. Absent (a contribution
   * built for a unit test) = that endpoint is not registered.
   */
  attachmentPreview?: Pick<AttachmentsService, 'previewAttachment'>;
}
