// #3808 f: every table of comment row citations carries the same CHECKs, from one definition (`rowReferenceChecks`).
// Its bounds are pinned to `ROW_REFERENCE_LIMITS` and the preview contract by
// `modules/log-lifecycle/__tests__/validation-issue-references.test.ts`.
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { itemCommentReferences } from '../schema/knowledge.js';
import { validationIssueCommentReferences } from '../schema/log-lifecycle.js';

/** Each CHECK as `<suffix>: <sql>`, with the table's own name taken out so two tables compare. */
function checksOf(table: PgTable): Record<string, string> {
  const { name, schema, checks } = getTableConfig(table);
  const dialect = new PgDialect();
  return Object.fromEntries(checks.map(check => [
    check.name.slice(name.length + 1),
    dialect.sqlToQuery(check.value).sql.replaceAll(`"${schema}"."${name}".`, ''),
  ]));
}

describe('row citation table CHECKs', () => {
  it('are the same four on the validation issue and the 지식 Item citation tables', () => {
    const issue = checksOf(validationIssueCommentReferences);
    expect(Object.keys(issue).sort()).toEqual(['format_check', 'ordinal_check', 'rows_check', 'sha256_check']);
    expect(checksOf(itemCommentReferences)).toEqual(issue);
    expect(issue.rows_check).toBe('"row_from" >= 1 and "row_to" >= "row_from" and "row_to" - "row_from" + 1 <= 1000');
  });
});
