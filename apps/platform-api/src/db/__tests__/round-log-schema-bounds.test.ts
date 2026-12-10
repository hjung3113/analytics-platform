import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOG_ARCHIVE_TOTAL_MAX_BYTES } from '@ap/contract-schemas/log-archive-inspector';

// The Drizzle schema writes the inflated-total bound as a literal so `db:generate` loads without a built
// contract-schemas package; this keeps the literal, migration 0175 and the shared limit equal.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('round-log inflated-total bound', () => {
  it('matches the shared limit in the schema and in migration 0175', () => {
    const bound = `archive_inflated_bytes" between 0 and ${LOG_ARCHIVE_TOTAL_MAX_BYTES} and`;
    expect(read('../schema/voc.ts')).toContain(`\${t.archiveInflatedBytes} between 0 and ${LOG_ARCHIVE_TOTAL_MAX_BYTES} and`);
    expect(read('../../../migrations/0175_round_log_files.sql')).toContain(bound);
  });
});
