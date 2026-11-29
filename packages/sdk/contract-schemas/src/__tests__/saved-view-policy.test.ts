import { describe, expect, it } from 'vitest';
// The compiled leaf the core server imports (#3294), and the SDK entry that re-exports the same definitions.
import {
  type OfficialViewSummarySource,
  type ViewVisibility,
  projectSavedViewVisibility as projected,
  summarizeOfficialViewEdit as edited,
  summarizeOfficialViewRequest,
} from '../../dist/saved-view-policy/links/saved-view-policy.js';
import { isAppRelativePath } from '../../dist/saved-view-policy/links/app-relative-path.js';
import * as contracts from '@ap/contracts';

const menuView = (): OfficialViewSummarySource => ({
  kind: 'menu-view',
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
    expect(isAppRelativePath('/\t/evil.example/x')).toBe(false);
  });
});
