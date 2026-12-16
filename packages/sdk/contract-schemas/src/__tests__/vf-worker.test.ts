import { matchesJsonSchema } from './json-schema-assertions.ts';
import { describe, expect, it } from 'vitest';

import { toJsonSchema, vfFollowupClaimInputSchema, vfFollowupHeartbeatInputSchema, vfFollowupResultInputSchema, vfReviewSnapshotInputSchema } from '../index.ts';

describe('VF worker request artifacts', () => {
  it('declares a type next to every numeric bound so a strict-types validator can compile each artifact', () => {
    const missing: string[] = [];
    const walk = (node: unknown, path: string, inheritedType: boolean): void => {
      if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${path}/${i}`, inheritedType));
      if (node === null || typeof node !== 'object') return;
      const object = node as Record<string, unknown>;
      const typed = 'type' in object || 'const' in object || 'enum' in object;
      if (('minimum' in object || 'maximum' in object) && !typed) missing.push(path);
      for (const [key, child] of Object.entries(object)) walk(child, `${path}/${key}`, typed);
    };
    for (const [name, schema] of Object.entries({
      claim: vfFollowupClaimInputSchema, heartbeat: vfFollowupHeartbeatInputSchema,
      result: vfFollowupResultInputSchema, snapshot: vfReviewSnapshotInputSchema,
    })) walk(toJsonSchema(schema), name, false);
    expect(missing).toEqual([]);
  });

  it('publishes the engine profile filter and the capability declarations on an open claim body', () => {
    const claim = toJsonSchema(vfFollowupClaimInputSchema);
    expect(claim).toMatchObject({
      type: 'object',
      properties: { engineProfiles: { minItems: 1, maxItems: 20, uniqueItems: true, items: { minLength: 1, maxLength: 200 } } },
    });
    // Not closed: the server ignores unknown fields, so the artifact must not refuse them.
    expect(claim.additionalProperties).toEqual({});
    const properties = claim.properties as Record<string, Record<string, unknown>>;
    expect(Object.keys(properties)).toEqual(['engineProfiles', 'decisionProvenance', 'carriedDecisions']);
    // The server accepts and ignores `decisionProvenance` today; the artifact must say so.
    expect(properties.decisionProvenance!.description).toEqual(expect.stringContaining('accepts this field and ignores it'));
    for (const field of ['decisionProvenance', 'carriedDecisions']) {
      // Unconstrained in the artifact; the `true`-only rule is stated in its description.
      expect(Object.keys(properties[field]!)).toEqual(['description']);
      expect(properties[field]!.description).toEqual(expect.stringContaining('Only the boolean true declares it'));
      // Only `true` declares a capability; the server accepts any other value and reads it as undeclared.
      expect([true, false, 'true', null, 0].map((value) => vfFollowupClaimInputSchema.safeParse({ [field]: value }).success)).toEqual([true, true, true, true, true]);
    }
    expect(vfFollowupClaimInputSchema.safeParse({ other: 1, worker: { kind: 'vf' } }).success).toBe(true);
    expect(vfFollowupClaimInputSchema.safeParse({ carriedDecisions: true, engineProfiles: [] }).success).toBe(false);
  });

  it('publishes a bounded, positive attempt number on a closed heartbeat body', () => {
    expect(toJsonSchema(vfFollowupHeartbeatInputSchema)).toMatchObject({
      required: ['attemptNo'],
      additionalProperties: false,
      properties: { attemptNo: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
    });
  });

  it('publishes exactly three closed result branches with their own outcome literals', () => {
    expect(toJsonSchema(vfFollowupResultInputSchema)).toMatchObject({
      anyOf: [
        { additionalProperties: false, properties: { outcome: { const: 'succeeded' } } },
        { additionalProperties: false, properties: { outcome: { const: 'unchanged' } } },
        { additionalProperties: false, properties: { outcome: { const: 'failed' } } },
      ],
    });
  });

  it('declares holdReasonCode next to each required of the hold rule so Ajv strictRequired compiles', () => {
    // Ajv with `strictRequired` refuses `required` that names a property the same schema does not declare.
    const artifact = toJsonSchema(vfReviewSnapshotInputSchema) as {
      properties: { items: { items: { allOf: { then?: { required?: string[]; properties?: Record<string, unknown> }; else?: { not: { properties?: Record<string, unknown> } } }[] } } };
    };
    const rule = artifact.properties.items.items.allOf.find((entry) => entry.then?.required?.includes('holdReasonCode'));
    expect(rule?.then?.properties).toEqual({ holdReasonCode: {} });
    expect(rule?.else?.not.properties).toEqual({ holdReasonCode: {} });
  });

  it('publishes review item caps and conditional requirements', () => {
    expect(toJsonSchema(vfReviewSnapshotInputSchema)).toMatchObject({
      properties: {
        schemaVersion: { const: 1 },
        items: {
          maxItems: 500,
          items: {
            allOf: [
              {
                if: { properties: { reviewState: { const: 'hold' } } },
                then: { required: ['holdReasonCode'] },
                else: { not: { required: ['holdReasonCode'] } },
              },
              {
                if: { properties: { itemKind: { const: 'single' } } },
                then: { properties: { memberCount: { const: 1 } } },
                else: { properties: { memberCount: { minimum: 2 } } },
              },
            ],
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 160, pattern: expect.stringContaining('\\ufeff') },
              checkIds: { minItems: 1, maxItems: 100, uniqueItems: true },
              reviewKind: { enum: ['defect_candidate', 'review_candidate'] },
              recommendation: {
                additionalProperties: false,
                required: ['recommendedClass'],
                properties: {
                  recommendedClass: { enum: ['defect', 'practice', 'false_positive'] },
                  rationale: { type: 'string', minLength: 0, maxLength: 600 },
                  similarCases: { maxItems: 3 },
                  checks: {
                    maxItems: 10,
                    items: { additionalProperties: false, required: ['checkId'], properties: { expected: { maxLength: 120 }, observed: { maxLength: 120 } } },
                  },
                },
              },
              stableKey: {
                additionalProperties: false,
                required: ['checkId', 'target'],
                properties: { target: { type: 'string', minLength: 1, maxLength: 200 } },
              },
              logRefs: {
                maxItems: 10,
                items: {
                  additionalProperties: false,
                  required: ['fileRef', 'lineRange', 'role'],
                  properties: { fileRef: { type: 'string', minLength: 1, maxLength: 1024 }, role: { enum: ['defect', 'related'] } },
                },
              },
            },
          },
        },
      },
    });
  });

  it('states the k2 item rules in the snapshot artifact, not only in the runtime', () => {
    const snapshot = toJsonSchema(vfReviewSnapshotInputSchema);
    const ref = { artifactId: 'report', sha256: 'a'.repeat(64), mediaType: 'application/json', locator: 'artifact:report', contentClass: 'synthetic' };
    const base = {
      itemId: 'item:1', itemKind: 'single', reviewState: 'decidable', checkIds: ['R1'], memberCount: 1,
      claimDigest: 'a'.repeat(64), membershipDigest: 'a'.repeat(64), evidenceDigest: 'a'.repeat(64), ruleDigest: 'a'.repeat(64),
      contentRef: ref, membersRef: ref, evidenceRefs: [ref],
    };
    const matches = (entry: Record<string, unknown>) =>
      matchesJsonSchema(snapshot, { schemaVersion: 1, verdictRevision: 'rev:1', snapshotDigest: 'a'.repeat(64), items: [{ ...base, ...entry }] });
    const logRef = { fileRef: 'run#20261208_14.txt', lineRange: { start: 48211, end: 48213 }, role: 'defect' };
    expect(matches({ stableKey: { checkId: 'EQ-0123', target: 'Module3/LotChange' }, logRefs: [logRef], recommendation: { recommendedClass: 'practice' } })).toBe(true);
    expect(matches({ reviewKind: 'defect_candidate' })).toBe(true);
    expect(matches({ title: '검수 항목  Δ' })).toBe(true);
    expect(matches({ title: '😀'.repeat(160) })).toBe(true);
    for (const title of [null, 1, '', ' ', ' leading', 'trailing\u00a0', '\ufeffleading', 'trailing\ufeff', 'a\nb', 'a\u2028b', 'a\ud800b', '😀'.repeat(161)]) {
      expect(matches({ title }), JSON.stringify(title)).toBe(false);
    }
    // Legacy excerpt and log reference rules refuse lone UTF-16 surrogates in the runtime.
    const body = (items: unknown[]) => ({ schemaVersion: 1, verdictRevision: 'rev:1', snapshotDigest: 'a'.repeat(64), items });
    expect(vfReviewSnapshotInputSchema.safeParse(body([{ ...base, recommendation: { recommendedClass: 'defect', rationale: 'a\ud800b' } }])).success).toBe(false);
    expect(vfReviewSnapshotInputSchema.safeParse(body([{ ...base, logRefs: [{ ...logRef, fileRef: 'a\ud800b' }] }])).success).toBe(false);
    // The stored key is `checkId|target`: two items may share one of the two parts.
    const keyed = (stableKey: unknown, itemId: string) => ({ ...base, stableKey, itemId });
    expect(vfReviewSnapshotInputSchema.safeParse(body([keyed({ checkId: 'EQ-0123', target: 'Module3' }, 'item:1'), keyed({ checkId: 'EQ-0124', target: 'Module3' }, 'item:2')])).success).toBe(true);
    expect(vfReviewSnapshotInputSchema.safeParse(body([keyed({ checkId: 'EQ-0123', target: 'Module3' }, 'item:1'), keyed({ checkId: 'EQ-0123', target: 'Module3' }, 'item:2')])).success).toBe(false);
    // `|`, line breaks, NUL and other control characters are refused by the artifact pattern.
    for (const target of ['', 'a|b', 'a\nb', 'a\0b', 'a\u2028b']) {
      expect(matches({ stableKey: { checkId: 'EQ-0123', target } }), target).toBe(false);
    }
    for (const entry of [
      { reviewKind: 'defect' },
      { recommendation: { recommendedClass: 'legacy_reject' } },
      { recommendation: { recommendedClass: 'defect', confidence: 0.9 } },
      { logRefs: [{ ...logRef, role: 'cause' }] },
      { logRefs: [{ ...logRef, role: 'defect', excerpt: 'raw' }] },
      { logRefs: Array.from({ length: 11 }, () => logRef) },
      { logRefs: [{ ...logRef, fileRef: 'a\nb' }] },
    ]) {
      expect(matches(entry), JSON.stringify(entry)).toBe(false);
    }
  });
});
