// Free-text input checks of the catalog report (design §5.1, ADR-0117 decision 7 «input checks»). Secrets use the
// server's one list (`lib/secret-text.ts` `findSecretPattern`): a hit refuses the whole report (`secret_pattern`), and
// the platform never stores or echoes the matching text.
//
// Control characters are refused here (`hasControlCharacter`): no stripping, so the stored text is exactly what the
// Validator sent or the report is rejected.

/** C0 (tab and newline included), DEL, C1 controls, and ill-formed Unicode (a lone UTF-16 surrogate): refused, never rewritten. */
export function hasControlCharacter(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- the point of the check
  return /[\x00-\x1f\x7f-\x9f]/.test(text) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
