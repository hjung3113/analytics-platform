import { fileURLToPath } from 'node:url';

import { AUDIT_EVENT_DETAIL_SCHEMAS, apiTokenItemSchema } from '@ap/feature-shared';
import { apiTokenKindSchema } from '@ap/contract-schemas';
import { is } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

import * as schema from '../db/schema/index.js';

const missingCheckEnum = 'missing enumValues for a bounded CHECK domain';
const missingNamedEnum = 'missing enumValues for a state name';

// Grandfathered at #4032 T0. Remove each entry when its column complies or is removed.
const existingViolations: Readonly<Record<string, string>> = {
  'alias_rules.level': missingCheckEnum,
  'attempt_diagnostic_item.origin': missingCheckEnum,
  'baseline_event.kind': missingCheckEnum,
  'catalog_import_job.entity_type': missingCheckEnum,
  'catalog_import_job.file_type': missingCheckEnum,
  'catalog_import_job.status': missingCheckEnum,
  'catalog_import_resolution.resolution': missingCheckEnum,
  'catalog_import_row.apply_status': missingCheckEnum,
  'catalog_import_row.plan_state': missingCheckEnum,
  'catalog_report.outcome': missingCheckEnum,
  'common_concept.kind': missingCheckEnum,
  'dataset.share_scope': missingCheckEnum,
  'dataset.status': missingCheckEnum,
  'dataset_candidate.origin': missingCheckEnum,
  'dataset_candidate.status': missingCheckEnum,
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
  'expected_baseline.status': missingCheckEnum,
  'external_identity_map.mapping_state': missingCheckEnum,
  'external_identity_map.target_kind': missingCheckEnum,
  'gate_decision.decision': missingCheckEnum,
  'gate_decision.from_stage': missingCheckEnum,
  'gate_decision.target_stage': missingCheckEnum,
  'idempotency_keys.response_status': missingNamedEnum,
  'investigation.origin': missingCheckEnum,
  'investigation.status': missingCheckEnum,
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
  'platform.saved_views.approval': missingCheckEnum,
  'platform.saved_views.kind': missingCheckEnum,
  'platform.saved_views.visibility_kind': missingCheckEnum,
  'public_update_review_candidates.status': missingCheckEnum,
  'round_evidence_ref.origin_kind': missingCheckEnum,
  'round_evidence_ref.status': missingCheckEnum,
  'rule.support': missingCheckEnum,
  'rule_result.result': missingCheckEnum,
  'rule_set_revision.status': missingCheckEnum,
  'sample_window.state': missingCheckEnum,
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
  'suite_review_label.label': missingCheckEnum,
  'survey_questions.branch_depth': missingCheckEnum,
  'survey_questions.kind': missingCheckEnum,
  'survey_response_answers.answer_kind': missingCheckEnum,
  'surveys.status': missingCheckEnum,
  'surveys.type': missingCheckEnum,
  'type_dictionary.level': missingCheckEnum,
  'usage_events.name': missingCheckEnum,
  'usage_events.source': missingCheckEnum,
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
  const tokens = sql.match(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|(?:"(?:[^"]|"")*"|[a-z_][\w$]*)(?:\.(?:"(?:[^"]|"")*"|[a-z_][\w$]*))*|[+-]?\d+(?:\.\d+)?|<>|!=|<=|>=|::|\S/gi) ?? [];
  const root: SqlToken[] = [];
  const groups = [root];
  for (const token of tokens) {
    if (token.startsWith('--') || token.startsWith('/*')) continue;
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

function splitOn(tokens: SqlToken[], keyword: 'AND' | 'OR' | ',' | ';'): SqlToken[][] {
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

function checkDomains(tokens: SqlToken[], columnNames: ReadonlyMap<string, string>, { strict = false } = {}): Domains {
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

    if (strict) throw new Error('unsupported CHECK predicate');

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

  const bounds = domains(tokens);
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
        return { name: check.name, domains: checkDomains(tokenize(sql), columnNames) };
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

it('matches permission request status to the effective CHECK in the migration journal', () => {
  const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));
  const constraint = 'permission_requests_status_check';
  const constraintNames = [constraint.toUpperCase(), quote(constraint)];
  let predicate: SqlToken[] | undefined;

  for (const migration of readMigrationFiles({ migrationsFolder })) {
    for (const sql of migration.sql) {
      if (!sql.toLowerCase().includes(constraint)) continue;
      for (const statement of splitOn(tokenize(sql), ';')) {
        if (!statement.some(token => typeof token === 'string' && constraintNames.includes(token))) continue;
        const [alter, table, ...targetAndActions] = statement;
        if (alter !== 'ALTER' || table !== 'TABLE') throw new Error(`unsupported DDL for ${constraint}`);
        if (targetAndActions[0] === 'IF' && targetAndActions[1] === 'EXISTS') targetAndActions.splice(0, 2);
        if (targetAndActions[0] === 'ONLY') targetAndActions.shift();
        const [target, ...actions] = targetAndActions;
        if (typeof target !== 'string' || !/^(?:(?:PERMISSION|"permission")\.)?(?:PERMISSION_REQUESTS|"permission_requests")$/.test(target)) continue;

        for (const [verb, object, ...definition] of splitOn(actions, ',')) {
          if (!definition.some(token => typeof token === 'string' && constraintNames.includes(token))) continue;
          if (verb === 'DROP' && object === 'CONSTRAINT' && definition[0] === 'IF' && definition[1] === 'EXISTS') {
            definition.splice(0, 2);
          }
          const [name, check, expression] = definition;
          if (typeof name === 'string' && constraintNames.includes(name) && object === 'CONSTRAINT') {
            if (verb === 'DROP') {
              predicate = undefined;
              continue;
            }
            if (verb === 'ADD' && check === 'CHECK' && Array.isArray(expression) && definition.length === 3) {
              predicate = expression;
              continue;
            }
          }
          throw new Error(`unsupported DDL for ${constraint}`);
        }
      }
    }
  }

  if (!predicate) throw new Error(`missing ${constraint} after replaying the migration journal`);
  const columnNames = new Map([['STATUS', 'status'], ['"status"', 'status']]);
  const checkedStatuses = checkDomains(predicate, columnNames, { strict: true }).get('status');
  expect(checkedStatuses, constraint).toEqual(new Set(schema.permissionRequests.status.enumValues));
});

it('keeps the response and audit token kinds in SDK order', () => {
  const sdkKinds = apiTokenKindSchema.options;
  expect(schema.apiTokens.kind.enumValues).toEqual(sdkKinds);
  expect(apiTokenItemSchema.shape.kind.options).toEqual(sdkKinds);
  expect(AUDIT_EVENT_DETAIL_SCHEMAS['api_token.issue'].shape.kind.options).toEqual(sdkKinds);
  expect(AUDIT_EVENT_DETAIL_SCHEMAS['api_token.revoke'].shape.kind.options).toEqual(sdkKinds);
});
