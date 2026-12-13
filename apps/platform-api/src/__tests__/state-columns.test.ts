import { readFileSync } from 'node:fs';

import { AUDIT_EVENT_DETAIL_SCHEMAS, apiTokenItemSchema } from '@ap/feature-shared';
import { apiTokenKindSchema } from '@ap/contract-schemas';
import { is } from 'drizzle-orm';
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

import { checkValues } from '../db/schema/check-values.js';
import * as schema from '../db/schema/index.js';

const missingCheckEnum = 'missing enumValues for a bounded CHECK domain';
const missingNamedEnum = 'missing enumValues for a state name';

// Grandfathered at #4032 T0. Remove each entry when its column complies or is removed.
const existingViolations: Readonly<Record<string, string>> = {
  'attempt_diagnostic_item.origin': missingCheckEnum,
  'catalog_import_job.entity_type': missingCheckEnum,
  'catalog_import_job.file_type': missingCheckEnum,
  'catalog_import_job.status': missingCheckEnum,
  'catalog_import_resolution.resolution': missingCheckEnum,
  'catalog_import_row.apply_status': missingCheckEnum,
  'catalog_import_row.plan_state': missingCheckEnum,
  'common_concept.kind': missingCheckEnum,
  'development_event.kind': missingCheckEnum,
  'development_project.kind': missingCheckEnum,
  'development_project.stage': missingCheckEnum,
  'draft.origin': missingCheckEnum,
  'draft.proposal_type': missingCheckEnum,
  'draft.status': missingCheckEnum,
  'draft_review.decision': missingCheckEnum,
  'draft_revision.author_auth': missingCheckEnum,
  'equipment_model.access_mode': missingCheckEnum,
  'execution_attempt.outcome': missingCheckEnum,
  'execution_attempt.verdict': missingCheckEnum,
  'execution_request.cancelled_from': missingCheckEnum,
  'execution_request.state': missingCheckEnum,
  'external_identity_map.mapping_state': missingCheckEnum,
  'external_identity_map.target_kind': missingCheckEnum,
  'gate_decision.decision': missingCheckEnum,
  'gate_decision.from_stage': missingCheckEnum,
  'gate_decision.target_stage': missingCheckEnum,
  'idempotency_keys.response_status': missingNamedEnum,
  'item_assessment_event.new_state': missingCheckEnum,
  'item_assessment_event.prior_state': missingCheckEnum,
  'item_comment_reference.delimiter': missingCheckEnum,
  'item_event_relation_record.kind': missingCheckEnum,
  'item_link.link_kind': missingCheckEnum,
  'item_revision_evidence.source_kind': missingCheckEnum,
  'item_revision_subject.subject_relation': missingCheckEnum,
  'item_revision_subject.target_kind': missingCheckEnum,
  'knowledge_item.access_mode': missingCheckEnum,
  'knowledge_item.processing_state': missingCheckEnum,
  'knowledge_item.publication_state': missingCheckEnum,
  'knowledge_item.verification_state': missingCheckEnum,
  'knowledge_item_revision.type_code': missingCheckEnum,
  'model_spec_revision.state': missingCheckEnum,
  'object_access_rule.effect': missingCheckEnum,
  'object_access_rule.target_kind': missingCheckEnum,
  'outcome_follow_up_decisions.state': missingCheckEnum,
  'outcome_recovery_history.evidence': missingCheckEnum,
  'outcome_recovery_history.outcome': missingCheckEnum,
  'outcome_recovery_identities.state': missingCheckEnum,
  'outcome_recovery_presentations.state': missingCheckEnum,
  'public_update_review_candidates.status': missingCheckEnum,
  'round_evidence_ref.origin_kind': missingCheckEnum,
  'round_evidence_ref.status': missingCheckEnum,
  'rule_result.result': missingCheckEnum,
  'search_backfill_progress.state': missingCheckEnum,
  'search_outbox.reason': missingCheckEnum,
  'search_outbox.state': missingCheckEnum,
  'software_version.access_mode': missingCheckEnum,
  'spec_concept_mapping.origin': missingCheckEnum,
  'spec_concept_mapping.relation_kind': missingCheckEnum,
  'spec_concept_mapping.review_state': missingCheckEnum,
  'spec_concept_mapping.target_kind': missingCheckEnum,
  'spec_sw_change.change_kind': missingCheckEnum,
  'spec_sw_change.target_kind': missingCheckEnum,
  'survey_questions.branch_depth': missingCheckEnum,
  'survey_questions.kind': missingCheckEnum,
  'survey_response_answers.answer_kind': missingCheckEnum,
  'surveys.status': missingCheckEnum,
  'surveys.type': missingCheckEnum,
  'usage_events.via': missingCheckEnum,
  'validation_issue_attachment_event.action': missingCheckEnum,
  'validation_issue_comment_reference.delimiter': missingCheckEnum,
  'validation_issue_event.field': missingCheckEnum,
  'validation_issue_transition.from_state': missingCheckEnum,
  'validation_issue_transition.to_state': missingCheckEnum,
  'validation_round.stage': missingCheckEnum,
  'validation_round.status': missingCheckEnum,
  'vf_followup_request.state': missingNamedEnum,
  'vf_item_decision.choice': missingCheckEnum,
  'vf_review_item.review_kind': missingCheckEnum,
  'vf_review_item.review_state': missingCheckEnum,
};

const guidance = 'Use text(..., { enum: STATES }) and build the CHECK from the same STATES array.';
const stateName = /(^|_)(status|state)$/;

type SqlToken = string | SqlToken[];
type Domains = Map<string, Set<string>>;

function tokenize(sql: string): SqlToken[] {
  // Keep quoted values intact so commas, parentheses and keywords inside them stay literal.
  const tokens = sql.match(/'(?:[^']|'')*'|(?:"(?:[^"]|"")*"|[a-z_][\w$]*)(?:\.(?:"(?:[^"]|"")*"|[a-z_][\w$]*))*|[+-]?\d+(?:\.\d+)?|<>|!=|<=|>=|::|\S/gi) ?? [];
  const root: SqlToken[] = [];
  const groups = [root];
  for (const token of tokens) {
    const current = groups.at(-1) ?? root;
    if (token === '(') {
      const group: SqlToken[] = [];
      current.push(group);
      groups.push(group);
    } else if (token === ')') {
      if (groups.length === 1) throw new Error('unbalanced CHECK parentheses');
      groups.pop();
    } else {
      current.push(token.startsWith("'") || token.includes('"') ? token : token.toUpperCase());
    }
  }
  if (groups.length !== 1) throw new Error('unbalanced CHECK parentheses');
  return root;
}

function literal(token: SqlToken | undefined): string | undefined {
  if (typeof token !== 'string') return;
  if (/^'(?:[^']|'')*'$/.test(token)) return token.slice(1, -1).replaceAll("''", "'");
  if (/^[+-]?\d+(?:\.\d+)?$/.test(token)) return token;
}

function literalList(tokens: SqlToken[]): Set<string> {
  const values = new Set<string>();
  for (const [index, token] of tokens.entries()) {
    if (index % 2 === 1 && token === ',') continue;
    const value = literal(token);
    if (index % 2 === 1 || value === undefined) throw new Error('expected a scalar literal list');
    values.add(value);
  }
  if (tokens.length % 2 === 0) throw new Error('expected a nonempty scalar literal list');
  return values;
}

function splitOn(tokens: SqlToken[], keyword: 'AND' | 'OR'): SqlToken[][] {
  const first: SqlToken[] = [];
  const branches = [first];
  let current = first;
  let between = false;
  for (const token of tokens) {
    if (token === keyword && !between) {
      current = [];
      branches.push(current);
      continue;
    }
    if (token === 'BETWEEN') between = keyword === 'AND';
    if (token === 'AND') between = false;
    current.push(token);
  }
  return branches;
}

function hasMembership(tokens: SqlToken[]): boolean {
  return tokens.some(token => Array.isArray(token) ? hasMembership(token) : token === 'IN' || token === 'ANY');
}

function checkDomains(sql: string, columnNames: ReadonlyMap<string, string>): Domains {
  const vocabularyColumns = new Set<string>();

  // A missing domain means the branch does not bound that column. AND intersects
  // bounds, OR unions them only when every branch bounds the column. An IS NULL
  // branch contributes no non-null values, and a literal equality contributes one.
  function domains(tokens: SqlToken[]): Domains {
    const [first, operator, operand, modifier, trailing] = tokens;
    if (tokens.length === 1 && Array.isArray(first)) return domains(first);

    for (const keyword of ['OR', 'AND'] as const) {
      const branches = splitOn(tokens, keyword);
      if (branches.length === 1) continue;

      return branches.map(domains).reduce((combined, branch) => {
        if (keyword === 'OR') {
          for (const [column, values] of combined) {
            const other = branch.get(column);
            if (other) combined.set(column, new Set([...values, ...other]));
            else combined.delete(column);
          }
        } else {
          for (const [column, values] of branch) {
            const other = combined.get(column);
            combined.set(column, other ? new Set([...values].filter(value => other.has(value))) : values);
          }
        }
        return combined;
      });
    }

    const column = typeof first === 'string' ? columnNames.get(first) : undefined;
    if (column && operator === 'IN' && Array.isArray(operand) && tokens.length === 3) {
      vocabularyColumns.add(column);
      return new Map([[column, literalList(operand)]]);
    }
    if (column && operator === '=' && tokens.length === 3) {
      const value = literal(operand);
      if (value !== undefined) {
        if (stateName.test(column)) vocabularyColumns.add(column);
        return new Map([[column, new Set([value])]]);
      }
    }
    if (column && operator === 'IS' && operand === 'NULL' && tokens.length === 3) {
      return new Map([[column, new Set()]]);
    }

    // These are row predicates, exclusions or tuple checks. Their memberships
    // can constrain a branch or a combination of columns without bounding a scalar.
    if (first === 'NOT') {
      domains(tokens.slice(1));
      return new Map();
    }
    if (Array.isArray(first) && tokens.length === 3 && (operator === '=' || operator === '<>')) {
      domains(first);
      if (Array.isArray(operand)) domains(operand);
      return new Map();
    }
    if (Array.isArray(first) && operator === 'IS' && operand === 'TRUE' && tokens.length === 3) return domains(first);
    if (Array.isArray(first) && first.includes(',') && operator === 'IN') return new Map();
    if (column && operator === 'NOT' && operand === 'IN' && Array.isArray(modifier)) return new Map();
    // A count of non-null fields constrains the row, and array column contents vary by row.
    if (first === 'NUM_NONNULLS' && Array.isArray(operator) && operand === 'IN' && Array.isArray(modifier)) return new Map();
    const collated = operator === 'COLLATE' && modifier === '=' && trailing === 'ANY';
    const array = tokens.at(-1);
    if (column && (collated || (operator === '=' && operand === 'ANY')) && Array.isArray(array)) {
      const [reference] = array;
      if (array.length === 1 && typeof reference === 'string' && columnNames.has(reference)) return new Map();
    }

    if (hasMembership(tokens)) throw new Error('unsupported CHECK membership expression');
    return new Map();
  }

  const bounds = domains(tokenize(sql));
  return new Map([...bounds].filter(([column]) => vocabularyColumns.has(column)));
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function findViolations() {
  const dialect = new PgDialect();
  const violations = new Map<string, string>();
  let stateColumns = 0;
  const tables = new Set(Object.values(schema).filter(value => is(value, PgTable)));
  const configs = [...tables].map(getTableConfig);
  const nameCounts = new Map<string, number>();
  for (const { name } of configs) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);

  for (const { name, schema: namespace, columns, checks } of configs) {
    // In particular, core.saved_views and platform.saved_views have separate columns.
    const tableName = (nameCounts.get(name) ?? 0) > 1 ? `${namespace ?? 'public'}.${name}` : name;
    const qualifier = namespace ? `${quote(namespace)}.${quote(name)}` : quote(name);
    const columnNames = new Map(columns.flatMap(({ name: column }) => [
      [column.toUpperCase(), column],
      [quote(column), column],
      [`${quote(name)}.${quote(column)}`, column],
      [`${qualifier}.${quote(column)}`, column],
    ]));
    const domainsByCheck = checks.map(check => {
      const { sql } = dialect.sqlToQuery(check.value);
      try {
        return { name: check.name, domains: checkDomains(sql, columnNames) };
      } catch (error) {
        throw new Error(`${tableName}.${check.name}: could not parse CHECK ${sql}. ${guidance}`, { cause: error });
      }
    });

    for (const column of columns) {
      const bounds = domainsByCheck.filter(check => check.domains.has(column.name));
      if (!stateName.test(column.name) && bounds.length === 0) continue;
      stateColumns += 1;

      const key = `${tableName}.${column.name}`;
      const enumValues = new Set<string>(column.enumValues);
      if (enumValues.size === 0) {
        violations.set(key, bounds.length > 0 ? missingCheckEnum : missingNamedEnum);
        continue;
      }

      const mismatches = bounds.flatMap(check => {
        const values = check.domains.get(column.name) ?? new Set<string>();
        if (values.size === enumValues.size && [...values].every(value => enumValues.has(value))) return [];
        return [`${check.name} allows ${JSON.stringify([...values])}`];
      });
      if (mismatches.length > 0) {
        violations.set(key, `enumValues ${JSON.stringify([...enumValues])} differ from ${mismatches.join(', ')}`);
      }
    }
  }

  return { violations, stateColumns };
}

it('requires state columns to expose enumValues matching their bounded CHECK domains', () => {
  const { violations, stateColumns } = findViolations();
  const listed = Object.keys(existingViolations);
  const unexpected = [...violations].filter(([column]) => !Object.hasOwn(existingViolations, column));
  const stale = listed.filter(column => !violations.has(column));
  const problems = [
    ...unexpected.sort(([left], [right]) => left.localeCompare(right)).map(([column, reason]) => `${column}: ${reason}`),
    ...stale.map(column => `${column}: remove stale allowlist entry (column now complies or no longer exists)`),
  ];

  expect(problems, `${guidance}\n${stateColumns} state columns, ${stateColumns - violations.size} compliant, ${listed.length} listed.\n${problems.join('\n')}`).toEqual([]);
  expect(listed).toEqual([...listed].sort());
});

it('keeps the response and audit token kinds in SDK order', () => {
  const sdkKinds = apiTokenKindSchema.options;
  expect(schema.apiTokens.kind.enumValues).toEqual(sdkKinds);
  expect(apiTokenItemSchema.shape.kind.options).toEqual(sdkKinds);
  expect(AUDIT_EVENT_DETAIL_SCHEMAS['api_token.issue'].shape.kind.options).toEqual(sdkKinds);
  expect(AUDIT_EVENT_DETAIL_SCHEMAS['api_token.revoke'].shape.kind.options).toEqual(sdkKinds);
});

function displayCounterCheck(migrationsSql: readonly string[]): string | undefined {
  const table = String.raw`(?:"core"|core)\s*\.\s*(?:"display_counters"|display_counters)`;
  const constraint = String.raw`(?:"display_counters_entity_type_chk"|display_counters_entity_type_chk)(?=\s|,|$)`;
  const createTable = new RegExp(String.raw`^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${table}\s*\(`, 'i');
  const alterTable = new RegExp(String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${table}\s+`, 'i');
  const inlineConstraint = new RegExp(String.raw`,\s*CONSTRAINT\s+${constraint}`, 'i');
  const operation = new RegExp(String.raw`(?:^|,)\s*(ADD|DROP)\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?${constraint}`, 'gi');
  const definition = /^\s*CHECK\s*\(\s*(?:"entity_type"|entity_type)\s+IN\s*(\([^)]*\))\s*\)/i;
  let predicate: string | undefined;

  // The CHECK predates the Drizzle snapshots. Replay its DDL in journal and statement order.
  for (const migration of migrationsSql) {
    if (!/display_counters/i.test(migration)) continue;
    for (const statement of migration.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, ' ').split(';')) {
      if (createTable.test(statement)) {
        const match = inlineConstraint.exec(statement);
        if (match) predicate = definition.exec(statement.slice(match.index + match[0].length))?.[1];
      }
      const alter = alterTable.exec(statement);
      if (!alter) continue;
      const actions = statement.slice(alter[0].length);
      for (const match of actions.matchAll(operation)) {
        predicate = match[1]?.toUpperCase() === 'ADD'
          ? definition.exec(actions.slice(match.index + match[0].length))?.[1]
          : undefined;
      }
    }
  }
  return predicate;
}

it('matches the display counter enum to the SQL-managed CHECK', () => {
  const migrations = new URL('../../migrations/', import.meta.url);
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', migrations), 'utf8')) as {
    entries: { tag: string }[];
  };
  const predicate = displayCounterCheck(journal.entries.map(({ tag }) =>
    readFileSync(new URL(`${tag}.sql`, migrations), 'utf8')));
  expect(predicate, 'core.display_counters must have display_counters_entity_type_chk').toBeDefined();
  const list = new PgDialect().sqlToQuery(checkValues(schema.displayCounters.entityType.enumValues));
  expect(list).toEqual({ sql: predicate, params: [] });
});

const dropDisplayCounterCheck = 'ALTER TABLE core.display_counters DROP CONSTRAINT IF EXISTS display_counters_entity_type_chk;';
const addDisplayCounterCheck = (values: string) =>
  `ALTER TABLE "core"."display_counters" ADD CONSTRAINT "display_counters_entity_type_chk" CHECK ("entity_type" IN ${values});`;
const replacementValues = "('task','milestone')";

it.each([
  ['a final DROP', dropDisplayCounterCheck, undefined],
  [
    'a drop followed by a replacement',
    [addDisplayCounterCheck("('task','survey')"), dropDisplayCounterCheck, addDisplayCounterCheck(replacementValues)].join('\n'),
    replacementValues,
  ],
])('reads %s in journal and statement order', (_scenario, laterSql, expected) => {
  expect(displayCounterCheck([addDisplayCounterCheck("('task')"), laterSql])).toBe(expected);
});
