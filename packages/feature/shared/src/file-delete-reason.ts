import { z } from 'zod';

import { reasonHasEmail } from './core/file-delete-reason.js';
import { unsafeText } from './core/text-safety.js';
import { prose } from './prose.js';
import { VALIDATION_ISSUE_FILE_DELETE_REASON_MAX } from './validation-issue-limits.js';

/** Log file parents use the validation issue's original text and email rules. */
export const fileDeleteReason = prose(VALIDATION_ISSUE_FILE_DELETE_REASON_MAX, true).superRefine((reason, ctx) => {
  if (reasonHasEmail(reason)) ctx.addIssue({ code: 'custom', message: 'contains_email' });
});

/** Project material reasons use the same body rule after checking that the input can round-trip as text. */
export const projectMaterialDeleteReason = z.string({ required_error: 'malformed', invalid_type_error: 'malformed' })
  .refine(value => !unsafeText(value), { message: 'malformed' }).pipe(fileDeleteReason);
