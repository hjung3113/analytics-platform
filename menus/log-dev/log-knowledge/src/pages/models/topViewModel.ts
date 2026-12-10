import { shortId, type FieldError, type Text } from '@ap/contracts';
import type { Lang } from '@ap/kernel';
import type { ModelTopViewData } from '../../endpoints';
import { commonMessages, modelsMessages } from '../../messages';

/** `sha256:<64 hex>` → the first 8 hex digits, enough to tell two Revisions apart in a line. */
export const shortRevision = (revision: string): string => revision.replace(/^sha256:/, '').slice(0, 8);

export const START_DEFAULT = '__default__';
export const startLabel = (version: string | null, lang: Lang = 'ko'): string => (version === null ? modelsMessages.modelDefault[lang] : version);

type Resolved = NonNullable<ModelTopViewData['resolved']>;
/** The header line naming what is shown. */
export const appliedLine = (resolved: Resolved): string =>
  `적용: ${startLabel(resolved.fromSoftwareVersion)} · Layout ${shortId(resolved.layoutId)} · Revision ${shortRevision(resolved.revision)}`;

const FIELD_TEXT: Record<string, Text> = modelsMessages.linkFieldErrors;
/** Server field errors of link by form field (`revision`, `fromSoftwareId`); anything else lands on `form`. */
export function linkFieldErrors(errors: readonly FieldError[], lang: Lang = 'ko'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const error of errors) {
    const head = error.path[0] ?? '';
    const key = head === 'revision' || head === 'fromSoftwareId' ? head : 'form';
    out[key] ??= (FIELD_TEXT[`${head}:${error.code}`] ?? commonMessages.invalid)[lang];
  }
  return out;
}
