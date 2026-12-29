import { isShareSnapshotHref, SHARE_SNAPSHOT_HREF_MAX_BYTES } from '@ap/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { vocCreatedDetailSchema } from '../../audit/voc.js';
import { createVocRequestSchema } from '../create-request.js';
import { vocDetailEnvelopeSchema } from '../detail.js';
import {
  editDescriptionRequestSchema,
  FORBIDDEN_EDIT_DESCRIPTION_FIELD_ERROR_CODES,
  FORBIDDEN_EDIT_DESCRIPTION_FIELDS,
} from '../edit-description-request.js';
import {
  FORBIDDEN_PATCH_FIELD_ERROR_CODES,
  FORBIDDEN_PATCH_FIELDS,
  patchVocRequestSchema,
} from '../patch-request.js';
import { publicVocListItemSchema, publicVocViewSchema } from '../public-view.js';
import {
  VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_MAX_ITEMS,
  VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_SCREEN_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH,
  VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH,
  vocScreenContextSchema,
} from '../screen-context.js';

const U1 = '01919b8c-0000-7000-8000-000000000001';
const U2 = '01919b8c-0000-7000-8000-000000000002';

const VALID_SCREEN_CONTEXT = {
  screen: 'MARS · 생산성 개요',
  items: [
    { label: '기간', value: '2026-10-20 09:00 – 2026-10-23 18:00' },
    { label: '공정', value: 'ETCH, CVD' },
  ],
  path: '/mars/productivity?from=2026-10-20T09:00:00&room=ETCH',
};

const VALID_CREATE = {
  primary_managed_system_id: U1,
  title: 'Chart filter mismatch',
  description_rich_content: {
    type: 'doc' as const,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Repro steps' }] }],
  },
};

const VALID_DETAIL = {
  id: U1,
  display_id: 'VOC-001',
  title: 'Test VOC',
  primary_managed_system_id: U2,
  analytics_area_id: null,
  reporter_id: U1,
  owner_user_id: null,
  owner_team_id: null,
  severity: null,
  reporter_facing_status: 'received' as const,
  triage_state: 'untriaged' as const,
  source_context: 'direct_use' as const,
  trace_id: null,
  created_at: '2026-10-20T09:00:00.000Z',
  updated_at: '2026-10-20T09:00:00.000Z',
  similar_count: 0,
  attachment_count: 0,
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: {
    allowed: ['reviewing'] as const,
    forbidden: { assigned: 'not ready' },
  },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
};

describe('vocScreenContextSchema (#4694)', () => {
  it('accepts a valid screen_context with screen, items, and relative path', () => {
    expect(vocScreenContextSchema.parse(VALID_SCREEN_CONTEXT)).toEqual(VALID_SCREEN_CONTEXT);
  });

  it('accepts null screen, null path, empty items, and empty item value', () => {
    const empty = { screen: null, items: [{ label: 'q', value: '' }], path: null };
    expect(vocScreenContextSchema.parse(empty)).toEqual(empty);
    expect(vocScreenContextSchema.parse({ screen: null, items: [], path: null })).toEqual({
      screen: null,
      items: [],
      path: null,
    });
  });

  it('accepts values right at the configured bounds', () => {
    const halfTotal = VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH;
    const atBounds = {
      screen: 's'.repeat(VOC_SCREEN_CONTEXT_SCREEN_MAX_LENGTH),
      items: Array.from({ length: VOC_SCREEN_CONTEXT_MAX_ITEMS }, (_, i) => ({
        label: `k${i}`.padEnd(VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH, 'a'),
        value: i < 2 ? 'v'.repeat(halfTotal) : '',
      })),
      path: `/${'p'.repeat(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH - 1)}`,
    };
    expect(vocScreenContextSchema.parse(atBounds)).toEqual(atBounds);
  });

  it('refuses combined item values over 128 Ki characters at path items (C4)', () => {
    const overTotal = {
      ...VALID_SCREEN_CONTEXT,
      items: [
        { label: 'a', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH) },
        { label: 'b', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH) },
        { label: 'c', value: 'x' },
      ],
    };
    const parsed = vocScreenContextSchema.safeParse(overTotal);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.path).toEqual(['items']);
    }
  });

  it.each([
    [
      'too many items',
      {
        ...VALID_SCREEN_CONTEXT,
        items: Array.from({ length: VOC_SCREEN_CONTEXT_MAX_ITEMS + 1 }, (_, i) => ({
          label: `k${i}`,
          value: 'v',
        })),
      },
    ],
    [
      'label over bound',
      {
        ...VALID_SCREEN_CONTEXT,
        items: [{ label: 'a'.repeat(VOC_SCREEN_CONTEXT_LABEL_MAX_LENGTH + 1), value: 'v' }],
      },
    ],
    [
      'empty label',
      {
        ...VALID_SCREEN_CONTEXT,
        items: [{ label: '', value: 'v' }],
      },
    ],
    [
      'value over bound',
      {
        ...VALID_SCREEN_CONTEXT,
        items: [{ label: 'k', value: 'v'.repeat(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH + 1) }],
      },
    ],
    [
      'screen over bound',
      {
        ...VALID_SCREEN_CONTEXT,
        screen: 's'.repeat(VOC_SCREEN_CONTEXT_SCREEN_MAX_LENGTH + 1),
      },
    ],
    [
      'empty screen string',
      {
        ...VALID_SCREEN_CONTEXT,
        screen: '',
      },
    ],
    [
      'path over the bound',
      {
        ...VALID_SCREEN_CONTEXT,
        path: `/${'p'.repeat(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH)}`,
      },
    ],
  ])('refuses out-of-bounds input: %s', (_name, bad) => {
    expect(() => vocScreenContextSchema.parse(bad)).toThrow(z.ZodError);
  });

  it.each([
    ['unknown top-level key', { ...VALID_SCREEN_CONTEXT, extra: true }],
    [
      'unknown item key',
      { ...VALID_SCREEN_CONTEXT, items: [{ label: 'k', value: 'v', id: 'menu' }] },
    ],
  ])('refuses unknown keys (strict): %s', (_name, bad) => {
    expect(() => vocScreenContextSchema.parse(bad)).toThrow(z.ZodError);
  });

  it.each([
    ['full https origin', 'https://evil.example/mars'],
    ['full http origin', 'http://evil.example/mars'],
    ['protocol-relative //', '//evil.example/mars'],
    ['slash-backslash /\\', '/\\evil.example/mars'],
    ['backslash after slash /\\/', '/\\/evil.example/mars'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,hi'],
    ['relative without leading slash', 'mars/productivity'],
    ['empty string', ''],
    ['leading space', ' /mars'],
    ['trailing space', '/mars '],
    ['embedded tab before slash', '/\t/evil.example'],
    ['embedded newline before slash', '/\n/evil.example'],
    ['embedded CR before slash', '/\r/evil.example'],
    ['embedded null byte', '/mars\u0000/x'],
    ['embedded DEL control', '/mars\u007f/x'],
    ['embedded C1 control', '/mars\u0085/x'],
    ['userinfo-style //user@host', '//user:pass@evil.example/path'],
    ['// inside the pathname', '/mars//evil.example'],
    ['dot segment before //', '/..//evil.example'],
    ['encoded // at the start', '/%2F/evil.example'],
    ['encoded backslash at the start', '/%5Cevil.example'],
    ['fragment', '/mars#x'],
    ['undecodable pathname', '/mars/%ZZ'],
  ])('refuses foreign or malformed path: %s', (_name, badPath) => {
    expect(() =>
      vocScreenContextSchema.parse({ ...VALID_SCREEN_CONTEXT, path: badPath }),
    ).toThrow(z.ZodError);
  });
});

describe('screen_context matches share-snapshot address bounds and refuses oversized paths (#4694)', () => {
  const longCondition = `/mars/productivity?v=1&f=${'x'.repeat(9000)}`;

  it('uses the bound of the addresses the platform already stores', () => {
    expect(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH).toBe(SHARE_SNAPSHOT_HREF_MAX_BYTES);
    // A page value is a part of the address, so it can be as long as the address.
    expect(VOC_SCREEN_CONTEXT_VALUE_MAX_LENGTH).toBe(VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH);
    expect(VOC_SCREEN_CONTEXT_VALUES_TOTAL_MAX_LENGTH).toBe(2 * VOC_SCREEN_CONTEXT_PATH_MAX_LENGTH);
  });

  it.each([
    ['a long condition list', longCondition],
    ['// and : in a query value', '/mars/productivity?v=1&at=09:00&q=a//b'],
    ['a Korean query value', `/mars/productivity?v=1&q=${encodeURIComponent('식각 장비')}`],
    ['an encoded route parameter', `/mars/${encodeURIComponent('설비 1')}?v=1`],
  ])('accepts what a share snapshot accepts: %s', (_name, path) => {
    expect(isShareSnapshotHref(path)).toBe(true);
    expect(vocScreenContextSchema.safeParse({ ...VALID_SCREEN_CONTEXT, path }).success).toBe(true);
  });

  it('accepts a condition value longer than 2,000 characters', () => {
    const items = [{ label: 'filter', value: 'x'.repeat(2400) }];
    expect(vocScreenContextSchema.safeParse({ ...VALID_SCREEN_CONTEXT, items }).success).toBe(true);
  });

  it.each([
    ['NUL', 'a\u0000b'],
    ['a lone surrogate', 'a\ud800b'],
  ])('refuses text that jsonb cannot store: %s', (_name, text) => {
    const refused = [
      { ...VALID_SCREEN_CONTEXT, screen: text },
      { ...VALID_SCREEN_CONTEXT, items: [{ label: text, value: 'v' }] },
      { ...VALID_SCREEN_CONTEXT, items: [{ label: 'k', value: text }] },
      { ...VALID_SCREEN_CONTEXT, path: `/mars?q=${text}` },
    ].map((value) => vocScreenContextSchema.safeParse(value).success);
    expect(refused).toEqual([false, false, false, false]);
  });
});

describe('screen_context wire integration across shared schemas (#4694)', () => {
  it('createVocRequestSchema accepts omitted or valid screen_context', () => {
    expect(createVocRequestSchema.parse(VALID_CREATE).screen_context).toBeUndefined();
    expect(
      createVocRequestSchema.parse({ ...VALID_CREATE, screen_context: VALID_SCREEN_CONTEXT })
        .screen_context,
    ).toEqual(VALID_SCREEN_CONTEXT);
  });

  it('vocDetailEnvelopeSchema accepts screen_context as object, null, or omitted', () => {
    expect(
      vocDetailEnvelopeSchema.parse({ ...VALID_DETAIL, screen_context: VALID_SCREEN_CONTEXT })
        .screen_context,
    ).toEqual(VALID_SCREEN_CONTEXT);
    expect(
      vocDetailEnvelopeSchema.parse({ ...VALID_DETAIL, screen_context: null }).screen_context,
    ).toBeNull();
    expect(vocDetailEnvelopeSchema.parse(VALID_DETAIL).screen_context).toBeUndefined();
  });

  it('old web detail schema (without screen_context) still accepts a new server answer', () => {
    const oldWebDetailSchema = vocDetailEnvelopeSchema.omit({ screen_context: true });
    const newServerAnswer = { ...VALID_DETAIL, screen_context: VALID_SCREEN_CONTEXT };
    const parsed = oldWebDetailSchema.parse(newServerAnswer);
    expect(parsed.id).toBe(U1);
    expect('screen_context' in parsed).toBe(false);
  });

  it('forbids screen_context on both PATCH schemas and forbidden field lists', () => {
    expect(FORBIDDEN_PATCH_FIELDS).toContain('screen_context');
    expect(FORBIDDEN_PATCH_FIELD_ERROR_CODES.screen_context).toBe('validation.unexpected_field');
    expect(() =>
      patchVocRequestSchema.parse({ screen_context: VALID_SCREEN_CONTEXT }),
    ).toThrow(z.ZodError);

    expect(FORBIDDEN_EDIT_DESCRIPTION_FIELDS).toContain('screen_context');
    expect(FORBIDDEN_EDIT_DESCRIPTION_FIELD_ERROR_CODES.screen_context).toBe(
      'validation.unexpected_field',
    );
    expect(() =>
      editDescriptionRequestSchema.parse({ screen_context: VALID_SCREEN_CONTEXT }),
    ).toThrow(z.ZodError);
  });

  it('public VOC schemas reject screen_context (strict allowlist)', () => {
    const basePublicItem = {
      id: U1,
      display_id: 'VOC-001',
      title: 'Public VOC',
      reporter_facing_status: 'received' as const,
      managed_system: { id: U2, name: 'Platform' },
      created_at: '2026-10-20T09:00:00.000Z',
      updated_at: '2026-10-20T09:00:00.000Z',
      mine: false,
    };
    expect(() =>
      publicVocListItemSchema.parse({ ...basePublicItem, screen_context: VALID_SCREEN_CONTEXT }),
    ).toThrow(z.ZodError);
    expect(() =>
      publicVocViewSchema.parse({
        ...basePublicItem,
        description_rich_content: { type: 'doc', content: [] },
        entries: [],
        attachments: [],
        screen_context: VALID_SCREEN_CONTEXT,
      }),
    ).toThrow(z.ZodError);
  });

  it('vocCreatedDetailSchema records only has_screen_context boolean, never content', () => {
    const parsed = vocCreatedDetailSchema.parse({
      voc_id: U1,
      workspace_id: U1,
      primary_managed_system_id: U2,
      analytics_area_id: null,
      reporter_id: U1,
      source_context: 'direct_use',
      has_screen_context: true,
    });
    expect(parsed.has_screen_context).toBe(true);
  });
});
