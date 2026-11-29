import { describe, expect, it } from 'vitest';
// The canonical contracts sources the saved-view policy leaf compiles (#3294): the suite needs no built `dist`. The
// compiled subpaths (`./saved-view-policy`, `./app-relative-path`) run where the build goes first, in the
// `@ap/platform-api` suite. `@ap/contracts` is the SDK entry that re-exports the same definitions.
import {
  type OfficialViewSummarySource,
  type ViewVisibility,
  projectSavedViewVisibility as projected,
  summarizeOfficialViewEdit as edited,
  summarizeOfficialViewRequest,
  // eslint-disable-next-line ap/no-relative-package-escape -- the leaf compiles these canonical sources; the test must not need the built dist
} from '../../../contracts/src/links/saved-view-policy.ts';
// eslint-disable-next-line ap/no-relative-package-escape -- same leaf source as above
import { isAppRelativePath } from '../../../contracts/src/links/app-relative-path.ts';
import * as contracts from '@ap/contracts';

// A full menu draft: the SDK entry takes drafts, the leaf takes any `OfficialViewSummarySource` (a draft is one).
const menuView = () => ({
  schemaVersion: 1 as const,
  kind: 'menu-view' as const,
  menuId: 'm',
  name: '적합성',
  context: { relativePeriod: { hours: 24 } },
  menuSchemaVersion: 2,
  page: { grain: ['hour'] },
  chartOptions: {},
  layout: null,
  panels: null,
});
const standings = new Map([
  ['b', { manager: false }],
  ['c', { manager: false }],
]);

describe('saved-view policy leaf (#3294)', () => {
  it('answers what the contracts entry answers for the same inputs', () => {
    const approved = menuView();
    const proposed = { ...approved, name: '바뀐 이름', layout: [1] };
    const audience = { ownerId: 'owner', viewerId: 'reader', workspaceAdmin: false, groupStandings: standings };
    const groups: ViewVisibility = { kind: 'groups', groupIds: ['c', 'x', 'b', 'c'] };
    expect(summarizeOfficialViewRequest(approved, proposed)).toEqual(contracts.summarizeOfficialViewRequest(approved, proposed));
    expect(summarizeOfficialViewRequest(null, approved)).toEqual(contracts.summarizeOfficialViewRequest(null, approved));
    expect(projected(groups, audience)).toEqual(contracts.projectSavedViewVisibility(groups, audience));
    expect(edited(approved, proposed)).toEqual(contracts.summarizeOfficialViewEdit(approved, proposed));
  });

  // The SDK entry keeps the draft parameter it had: an inline literal with draft-only fields (`schemaVersion`, `menuId`)
  // still typechecks, and typecheck of this file fails if it stops doing so.
  it('accepts inline drafts at the SDK entry, draft-only fields included', () => {
    expect(contracts.summarizeOfficialViewEdit(
      { kind: 'condition-set', schemaVersion: 1, name: 'Before', context: {} },
      { kind: 'condition-set', schemaVersion: 1, name: 'After', context: {} },
    )).toEqual(['이름 "Before" → "After"']);
    expect(contracts.summarizeOfficialViewRequest(
      null,
      { schemaVersion: 1, kind: 'menu-view', name: '적합성', menuId: 'm', menuSchemaVersion: 2, context: {}, page: {}, chartOptions: {}, layout: null, panels: null },
    )).toEqual(['공식 등록 신청: "적합성"']);
    // A consumer deriving the draft type from the signature still reads draft fields (#3294 review round 2).
    const schemaVersionOf = (draft: Parameters<typeof contracts.summarizeOfficialViewEdit>[1]) => draft.schemaVersion;
    expect(schemaVersionOf(menuView())).toBe(1);
    const leafSource: OfficialViewSummarySource = menuView();
    expect(edited(leafSource, leafSource)).toEqual(['내용 변경 없이 재승인 요청']);
  });

  it('names the view for a first request and the changed fields for an edit of the approved copy', () => {
    const approved = menuView();
    expect(summarizeOfficialViewRequest(null, approved)).toEqual(['공식 등록 신청: "적합성"']);
    expect(summarizeOfficialViewRequest(approved, { ...approved, name: '바뀐 이름', layout: [1] })).toEqual(['이름 "적합성" → "바뀐 이름"', '레이아웃 변경']);
    expect(summarizeOfficialViewRequest(approved, approved)).toEqual(['내용 변경 없이 재승인 요청']);
  });

  it('projects a plain reader of several shared groups to their own groups, once and sorted', () => {
    const visibility: ViewVisibility = { kind: 'groups', groupIds: ['c', 'x', 'b', 'c'] };
    const audience = { ownerId: 'owner', viewerId: 'reader', groupStandings: standings };
    expect(projected(visibility, { ...audience, workspaceAdmin: false })).toEqual({ kind: 'groups', groupIds: ['b', 'c'] });
    expect(projected(visibility, { ...audience, workspaceAdmin: true })).toBe(visibility);
    expect(projected(visibility, { ...audience, viewerId: 'owner', workspaceAdmin: false })).toBe(visibility);
    const managed = new Map([['c', { manager: true }], ['b', { manager: false }]]);
    expect(projected(visibility, { ...audience, workspaceAdmin: false, groupStandings: managed })).toBe(visibility);
  });

  it('keeps the app-relative path rule', () => {
    expect(isAppRelativePath('/analysis/compare?x=1')).toBe(true);
    expect(isAppRelativePath('https://x.example/a')).toBe(false);
    expect(isAppRelativePath('')).toBe(false);
    expect(isAppRelativePath('/\t/evil.example/x')).toBe(false);
  });
});
