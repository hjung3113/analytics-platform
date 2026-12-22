// Closed lists of the attachment store. They name products, but back stored values and check constraints of one table.
export const ATTACHMENT_PARENT_KINDS = [
  'voc',
  'validation_round',
  'validation_round_log',
  'validation_issue',
  'knowledge_item',
  'development_project',
] as const;
export const ATTACHMENT_INTAKE_PROFILES = ['default', 'data-file', 'log-archive'] as const;

/** Project materials use the standard document and image upload intake. */
export const PROJECT_MATERIAL_UPLOAD_PROFILE = 'default';
