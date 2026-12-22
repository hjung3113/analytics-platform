import { prose } from './prose.js';

// The reason of an admin file delete (#3807 h). Every reader of the parent sees it beside the tombstone, so it must not
// carry what the deletion hides: the file's name (ATT-04, a name can hold personal data) or an e-mail address. These two
// checks and the shared secret rule are the whole rule; other personal data (a person's name, a phone number) is not
// detected and stays the admin's care, which the screen's hint says.

/** In Unicode code points after trimming (#3807 h); the DB check of `validation_issue_attachment_event.reason` holds the same bound. */
export const FILE_DELETE_REASON_MAX = 500;

/** One `local@domain.tld` run without spaces; an address without a dot in its domain (`someone@host`) is not caught. */
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@.]+/u;

/**
 * A name or stem shorter than this many code points is not looked for: a one-character stem (`a.log`) would refuse
 * almost every reason. The full name with its extension is always at least this long.
 */
export const FILE_NAME_MATCH_MIN_CHARS = 2;

const fold = (text: string) => text.normalize('NFC').toLowerCase();

export const reasonHasEmail = (reason: string): boolean => EMAIL.test(reason);

/**
 * Whether the reason holds the file's stored name, with or without its last extension, in any letter case and either
 * Unicode normal form (a name sent from macOS may be NFD).
 */
export function reasonNamesFile(reason: string, fileName: string): boolean {
  const text = fold(reason);
  const name = fold(fileName);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return [name, stem].some(part => [...part].length >= FILE_NAME_MATCH_MIN_CHARS && text.includes(part));
}

/** Log file parents use the validation issue's original text and email rules. */
export const fileDeleteReason = prose(FILE_DELETE_REASON_MAX, true).superRefine((reason, ctx) => {
  if (reasonHasEmail(reason)) ctx.addIssue({ code: 'custom', message: 'contains_email' });
});
