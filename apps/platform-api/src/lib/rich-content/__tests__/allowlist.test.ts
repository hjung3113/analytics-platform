import { describe, expect, it } from 'vitest';

import { SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES } from '@ap/feature-shared';

import {
  SURFACES as SHARED_SURFACES,
  SURFACE_ALLOWLISTS as SHARED_ALLOWLISTS,
  type Surface as SharedSurface,
  type SurfaceAllowlists as SharedAllowlists,
  getExtensionsForSurface,
} from '../surface-allowlists.js';

describe('shared rich-content allowlist', () => {
  it('SHARED_SURFACES tuple has 5 entries', () => {
    expect(SHARED_SURFACES).toHaveLength(5);
    expect(SHARED_SURFACES).toContain('voc-description');
    expect(SHARED_SURFACES).toContain('reporter-reply');
    expect(SHARED_SURFACES).toContain('public-update');
    expect(SHARED_SURFACES).toContain('internal-comment');
    expect(SHARED_SURFACES).toContain('comment');
  });

  it('each surface defines nodes, leafNodes, marks, nodeAttrs, markAttrs maps', () => {
    for (const surface of SHARED_SURFACES) {
      const a = SHARED_ALLOWLISTS[surface];
      expect(a).toBeDefined();
      expect(a.nodes instanceof Set).toBe(true);
      expect(a.leafNodes instanceof Set).toBe(true);
      expect(a.marks instanceof Set).toBe(true);
      expect(typeof a.nodeAttrs).toBe('object');
      expect(typeof a.markAttrs).toBe('object');
      expect(a.allowedLinkSchemes instanceof Set).toBe(true);
      expect(typeof a.maxTextBytes).toBe('number');
      expect(typeof a.maxDepth).toBe('number');
      expect(typeof a.maxNodes).toBe('number');
      expect(typeof a.maxMarks).toBe('number');
    }
  });

  it('AttrSchema variants cover uuid, url, string', () => {
    // attachmentRef.id is uuid; link.href is url; codeBlock.language is string-nullable.
    const ic = SHARED_ALLOWLISTS['internal-comment'];
    expect(ic.nodeAttrs.attachmentRef?.id?.kind).toBe('uuid');
    expect(ic.markAttrs.link?.href?.kind).toBe('url');
    expect(ic.nodeAttrs.codeBlock?.language?.kind).toBe('string');
  });

  it('public-update has no link mark and no attachmentRef node', () => {
    const pu = SHARED_ALLOWLISTS['public-update'];
    expect(pu.marks.has('link')).toBe(false);
    expect(pu.nodes.has('attachmentRef')).toBe(false);
    expect(pu.leafNodes.has('attachmentRef')).toBe(false);
    expect(pu.allowedLinkSchemes.size).toBe(0);
  });

  it('surface extension capabilities match the surface contract', () => {
    expect(SHARED_RICH_CONTENT_EXTENSION_CAPABILITIES).toEqual([
      'bold',
      'italic',
      'underline',
      'code',
      'list',
      'link',
      'mention',
      'attachmentRef',
      'heading', 'strike', 'highlight', 'color', 'blockquote', 'horizontalRule',
      'codeBlock', 'taskList', 'table', 'details', 'tableOfContents', 'image',
    ]);
    expect(getExtensionsForSurface('voc-description')).toEqual([
      'bold',
      'italic',
      'underline',
      'code',
      'list',
      'link',
      'attachmentRef',
      'heading', 'strike', 'highlight', 'color', 'blockquote', 'horizontalRule',
      'codeBlock', 'taskList', 'table', 'details', 'tableOfContents', 'image',
    ]);
    expect(getExtensionsForSurface('reporter-reply')).toEqual([
      'bold',
      'italic',
      'link',
      'attachmentRef',
      'codeBlock',
      'table',
    ]);
    expect(getExtensionsForSurface('public-update')).toEqual(['bold', 'italic', 'list', 'codeBlock', 'table']);
    expect(getExtensionsForSurface('internal-comment')).toEqual([
      'bold', 'italic', 'underline', 'code', 'list', 'link', 'mention', 'attachmentRef',
      'heading', 'strike', 'highlight', 'color',
      'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents',
    ]);
    expect(getExtensionsForSurface('comment')).toEqual([
      'bold', 'italic', 'underline', 'code', 'list', 'link',
      'heading', 'strike', 'highlight', 'color',
      'blockquote', 'horizontalRule', 'codeBlock', 'taskList', 'table', 'details', 'tableOfContents',
    ]);
  });

  it('attachmentRef and mention are leaf nodes wherever they are allowed', () => {
    for (const surface of SHARED_SURFACES) {
      const a = SHARED_ALLOWLISTS[surface];
      if (a.nodes.has('attachmentRef')) {
        expect(a.leafNodes.has('attachmentRef')).toBe(true);
      }
      if (a.nodes.has('mention')) {
        expect(a.leafNodes.has('mention')).toBe(true);
      }
    }
  });

  it('SharedAllowlists type accepts the exported map', () => {
    const x: SharedAllowlists = SHARED_ALLOWLISTS;
    const s: SharedSurface = 'voc-description';
    expect(x[s]).toBeDefined();
  });
});
