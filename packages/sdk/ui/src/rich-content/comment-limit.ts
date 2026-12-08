// The comment length limit, counted in Unicode code points of the plain text
// (`richContentPlainText`), line breaks included. `@ap/ui` keeps an identical copy
// for packages that may import only `@ap/ui` (boundary rule 11); the assembly test
// `apps/platform-web/src/__tests__/assembly/rich-content-plain-text-parity.test.ts`
// holds the two files identical.

/** Maximum number of Unicode code points in a comment's plain text. */
export const COMMENT_BODY_MAX = 4000;
