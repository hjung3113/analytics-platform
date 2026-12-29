import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { findingTaskCommands } from '../../../test-support/finding-task-commands.js';
import { insertFindingRow } from '../../../test-support/findings-fixtures.js';
import { cleanupSeededWorkspace } from '../../../test-support/seeded-workspace.js';
import {
  FINDING_TASK_LINK_CLASSES,
  type FindingTaskLinkComparison,
  type FindingTaskLinkCounts,
} from '../task-link-comparison.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && process.env.WORKSPACE_ID);
const WORKSPACE_ID = randomUUID();
const PREFIX = `it-4482-compare-${WORKSPACE_ID}`;
const NONE: FindingTaskLinkCounts = {
  findings: 0,
  with_past_links: 0,
  field_is_oldest_link: 0,
  field_is_newest_link: 0,
  with_same_time_links: 0,
};

describe.skipIf(!runIntegration)(
  'Finding Task link comparison (#4482)',
  () => {
    let handle: DbHandle;
    let migrate: DbHandle;
    let app: FastifyInstance;
    let admin: string;
    let ms: string;
    const cookies: Record<string, string> = {};

    beforeAll(async () => {
      process.env.NODE_ENV = 'test';
      handle = createDb(APP_URL);
      migrate = createDb(MIGRATE_URL);
      await migrate.pool.query('insert into core.workspaces (id,name) values ($1,$2)', [
        WORKSPACE_ID,
        PREFIX,
      ]);
      app = await buildServer({ config: { ...loadConfig(), WORKSPACE_ID }, dbHandle: handle });
      await app.ready();
      for (const name of ['admin', 'requester', 'reviewer', 'converter']) {
        const externalId = `${PREFIX}-${name}`;
        const actor = await insertActorRow(handle, {
          workspaceId: WORKSPACE_ID,
          externalId,
          roleLevel: 'admin',
        });
        if (name === 'admin') admin = actor.id;
        cookies[name] = await loginAs(app, externalId);
      }
      ms = await insertMsDirectly(handle, WORKSPACE_ID, `${PREFIX}-${randomUUID()}`, 'Compare MS');
    });
    afterAll(async () => {
      await app.close();
      await cleanupSeededWorkspace(migrate, WORKSPACE_ID);
      await handle.close();
      await migrate.close();
    });

    function runCli(workspaceId: string) {
      return spawnSync(
        process.execPath,
        ['--import', 'tsx', 'src/cli/finding-task-links.ts'],
        {
          encoding: 'utf8',
          timeout: 15_000,
          env: { ...process.env, WORKSPACE_ID: workspaceId },
        },
      );
    }
    function run(): FindingTaskLinkComparison {
      const result = runCli(WORKSPACE_ID);
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout);
    }
    async function newFinding() {
      const row = await insertFindingRow(migrate, {
        workspaceId: WORKSPACE_ID,
        primaryManagedSystemId: ms,
        sourceId: randomUUID(),
        status: 'active',
        createdBy: admin,
      });
      return row.id;
    }
    async function detachLink(finding: string, targetType: string, target: string) {
      const { rows } = await handle.pool.query<{ id: string }>(
        `select id from core.entity_links_app where source_type='finding' and source_id=$1 and target_type=$2 and target_id=$3 and status='active'`,
        [finding, targetType, target],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/entity-links/${defined(rows[0]).id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${cookies.admin}` },
        payload: { reason: 'Synthetic reason' },
      });
      expect(response.statusCode).toBe(200);
    }
    /** For what no command writes: active Task links of one creation time, with or without the field. */
    async function insertLinks(finding: string, targets: string[]) {
      await migrate.pool.query(
        `insert into core.entity_links (workspace_id,source_type,source_id,target_type,target_id,relation_type,visibility,status,managed_system_id,created_by)
         select $1,'finding',$2,'task',t,'requested_task','internal_only','active',$3,$4 from unnest($5::uuid[]) t`,
        [WORKSPACE_ID, finding, ms, admin, targets],
      );
    }
    async function storedRows() {
      const { rows } = await migrate.pool.query(
        `select 'finding' as kind, f.id, f.xmin::text, to_jsonb(f) as data from finding.findings f where workspace_id=$1
         union all select 'link', l.id, l.xmin::text, to_jsonb(l) from core.entity_links l where workspace_id=$1
         order by 1,2`,
        [WORKSPACE_ID],
      );
      return rows;
    }

    it('answers zeros for a workspace without Findings', () => {
      expect(run()).toEqual({
        classes: Object.fromEntries(FINDING_TASK_LINK_CLASSES.map((name) => [name, NONE])),
        links: {},
      });
    });

    it('refuses a workspace that is not in the database', () => {
      const { status, stdout, stderr } = runCli(randomUUID());
      expect({ status, stdout, stderr }).toEqual({
        status: 2,
        stdout: '',
        stderr: 'finding-task-links: WORKSPACE_ID names no workspace in this database.\n',
      });
    });

    it('counts every class once, prints counts only and changes no row', async () => {
      const tasks = findingTaskCommands(app, {
        requester: defined(cookies.requester),
        reviewer: defined(cookies.reviewer),
        converter: defined(cookies.converter),
      });

      // Agree without a link: never linked, and linked then detached.
      await newFinding();
      const cleared = await newFinding();
      await detachLink(cleared, 'task', await tasks.convertNew(cleared));
      // Field without an active link: the request link was detached before the conversion.
      const unlinked = await newFinding();
      const request = await tasks.approvedRequest(unlinked);
      await detachLink(unlinked, 'task_request', request);
      await tasks.convert(request);
      // Field on a detached Task while another is active: a detach now moves it, so put the old value back.
      const stale = await newFinding();
      const detached = await tasks.convertNew(stale);
      await tasks.convertNew(stale);
      await detachLink(stale, 'task', detached);
      await migrate.pool.query('update finding.findings set linked_task_id=$1 where id=$2', [
        detached,
        stale,
      ]);
      // One active Task, and several.
      const single = await newFinding();
      await tasks.convertNew(single);
      const several = await newFinding();
      await tasks.convertNew(several);
      await tasks.convertNew(several);
      // No command reaches these two.
      await insertLinks(await newFinding(), [randomUUID()]);
      await insertLinks(await newFinding(), [randomUUID(), randomUUID()]);

      const rows = await storedRows();
      const compared = run();
      expect(await storedRows()).toEqual(rows);

      expect(compared.classes).toEqual({
        no_field_no_link: { ...NONE, findings: 2, with_past_links: 1 },
        no_field_active_link: { ...NONE, findings: 2, with_same_time_links: 1 },
        field_no_active_link: { ...NONE, findings: 1 },
        field_not_linked_other_active: { ...NONE, findings: 1, with_past_links: 1 },
        field_is_only_link: {
          ...NONE,
          findings: 1,
          field_is_oldest_link: 1,
          field_is_newest_link: 1,
        },
        field_is_one_of_several: { ...NONE, findings: 1, field_is_oldest_link: 1 },
      } satisfies FindingTaskLinkComparison['classes']);
      expect(compared.links).toEqual({ active: 7, detached: 2 });
      expect(JSON.stringify(compared)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    });
  },
);
