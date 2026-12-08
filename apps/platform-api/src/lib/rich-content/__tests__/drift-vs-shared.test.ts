// PLAN-22 C9 — drift assertion between backend SURFACE_ALLOWLISTS and the
// shared @ap/feature-shared SHARED_ALLOWLISTS. If this test fails, someone changed
// one side without the other; align them before merging.

import { COMMENT_ALLOWLIST, COMMENT_EXTENSION_CAPABILITIES } from '@ap/contract-schemas/rich-content';
import {
  FEATURE_SURFACES,
  SHARED_ALLOWLISTS,
  SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES,
  SHARED_SURFACE_EXTENSION_CAPABILITIES,
} from '@ap/feature-shared';
import { describe, expect, it } from 'vitest';

import {
  RICH_CONTENT_EXTENSION_CAPABILITIES,
  SURFACES,
  SURFACE_ALLOWLISTS,
  SURFACE_EXTENSION_CAPABILITIES,
} from '../surface-allowlists.js';

// The sources the backend composes: the feature surfaces plus the SDK comment surface.
const SHARED_SURFACES = [...FEATURE_SURFACES, 'comment'] as const;
const SHARED_CAPABILITIES = { ...SHARED_SURFACE_EXTENSION_CAPABILITIES, comment: COMMENT_EXTENSION_CAPABILITIES };

describe('backend ↔ shared allowlist drift', () => {
  it('SURFACES tuple matches SHARED_SURFACES (set equality)', () => {
    expect(new Set(SURFACES)).toEqual(new Set(SHARED_SURFACES));
  });

  it('surface extension capability maps match shared', () => {
    expect(RICH_CONTENT_EXTENSION_CAPABILITIES).toEqual(SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES);
    expect(SURFACE_EXTENSION_CAPABILITIES).toEqual(SHARED_CAPABILITIES);
  });

  it.each(['voc-description', 'reporter-reply', 'public-update', 'internal-comment', 'comment'] as const)(
    '%s — node names, leaf node names, mark names, and attr key shape match shared',
    (surface) => {
      const be = SURFACE_ALLOWLISTS[surface];
      const sh = surface === 'comment' ? COMMENT_ALLOWLIST : SHARED_ALLOWLISTS[surface];

      expect([...be.nodes].sort()).toEqual([...sh.nodes].sort());
      expect([...be.leafNodes].sort()).toEqual([...sh.leafNodes].sort());
      expect([...be.marks].sort()).toEqual([...sh.marks].sort());
      expect(Object.keys(be.nodeAttrs).sort()).toEqual(Object.keys(sh.nodeAttrs).sort());
      expect(Object.keys(be.markAttrs).sort()).toEqual(Object.keys(sh.markAttrs).sort());

      // Per-node attr key sets and AttrSchema.kind must match (deep enough to
      // catch a typo'd attr name on one side).
      for (const nodeType of Object.keys(sh.nodeAttrs)) {
        const sNode = sh.nodeAttrs[nodeType];
        const bNode = be.nodeAttrs[nodeType];
        if (sNode === undefined || bNode === undefined) {
          throw new Error(`Missing node attrs: ${surface}/${nodeType}`);
        }
        expect(Object.keys(bNode).sort()).toEqual(Object.keys(sNode).sort());
        for (const k of Object.keys(sNode)) {
          const sAttr = sNode[k];
          const bAttr = bNode[k];
          if (sAttr === undefined || bAttr === undefined) {
            throw new Error(`Missing node attr: ${surface}/${nodeType}/${k}`);
          }
          expect(bAttr).toEqual(sAttr);
        }
      }
      for (const markType of Object.keys(sh.markAttrs)) {
        const sMark = sh.markAttrs[markType];
        const bMark = be.markAttrs[markType];
        if (sMark === undefined || bMark === undefined) {
          throw new Error(`Missing mark attrs: ${surface}/${markType}`);
        }
        expect(Object.keys(bMark).sort()).toEqual(Object.keys(sMark).sort());
        for (const k of Object.keys(sMark)) {
          const sAttr = sMark[k];
          const bAttr = bMark[k];
          if (sAttr === undefined || bAttr === undefined) {
            throw new Error(`Missing mark attr: ${surface}/${markType}/${k}`);
          }
          expect(bAttr).toEqual(sAttr);
        }
      }

      expect(be.maxTextBytes).toBe(sh.maxTextBytes);
      expect(be.maxDepth).toBe(sh.maxDepth);
      expect(be.maxNodes).toBe(sh.maxNodes);
      expect(be.maxMarks).toBe(sh.maxMarks);
    },
  );
});
