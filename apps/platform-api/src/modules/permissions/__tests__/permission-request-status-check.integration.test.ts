import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type DbHandle, createDb } from '../../../db/client.js';
import * as schema from '../../../db/schema/index.js';
import { defined } from '../../../test-support/defined.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const guidance = 'Keep PERMISSION_REQUEST_STATUSES and the status CHECK installed by migration 0058_permission_request_revision.sql in sync.';
// PostgreSQL deparses the text IN list as = ANY over an array of text literals.
const textLiteral = /'((?:[^'\\]|'')*)'::text/;
const membership = new RegExp(String.raw`^CHECK \(\(status = ANY \(ARRAY\[${textLiteral.source}(?:, ${textLiteral.source})*\]\)\)\)$`);

describe.skipIf(!runIntegration)('permission request status CHECK', () => {
  let dbHandle: DbHandle;

  beforeAll(() => {
    dbHandle = createDb(APP_URL);
  });

  afterAll(async () => {
    await dbHandle.pool.end();
  });

  it('matches the migrated status domain to the schema enum', async () => {
    const { rows } = await dbHandle.pool.query<{ conname: string; definition: string }>(
      `select c.conname, pg_get_constraintdef(c.oid) as definition
         from pg_catalog.pg_constraint c
        where c.conrelid = 'permission.permission_requests'::regclass
          and c.contype = 'c'
          and (0 = any(c.conkey)
               or (select a.attnum
                     from pg_catalog.pg_attribute a
                    where a.attrelid = c.conrelid and a.attname = 'status' and not a.attisdropped) = any(c.conkey))`,
    );
    const names = rows.map(({ conname }) => conname);
    expect(names, `Expected one CHECK referencing permission.permission_requests.status. ${guidance}`).toHaveLength(1);

    const { conname, definition } = defined(rows[0], guidance);
    expect(definition, `${conname} must use a single-column status membership CHECK. ${guidance}`).toMatch(membership);
    const statuses = new Set(Array.from(definition.matchAll(new RegExp(textLiteral, 'g')), ([, value]) =>
      defined(value, 'status literal').replaceAll("''", "'"),
    ));
    expect(statuses, `${conname} has a different status set. ${guidance}`).toEqual(new Set(schema.permissionRequests.status.enumValues));
  });
});
