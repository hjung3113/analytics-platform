import type { TipTapDoc } from '@ap/feature-shared';
import { expect, expectTypeOf, it } from 'vitest';
import type {
  CursorPage,
  DiscussionComment,
  IssueActivityEntry,
  IssueActivityPage,
  ValidationIssueDetail,
  ValidationIssueRow,
  issueAttachmentPreviewEndpoint as menuIssueAttachmentPreview,
} from '../../../../../../menus/log-dev/log-models/src/endpoints.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from '../deps.js';
import { type buildLogLifecycleContribution, logLifecycleContribution } from '../index.js';
import type { issueAttachmentPreviewEndpoint } from '../validation-issue-preview.js';

type Declaration = ReturnType<typeof buildLogLifecycleContribution>['endpoints'][number];
type IssueRead = 'validationIssues' | 'validationIssueDetail' | 'validationIssueActivity' | 'roundDiscussion';
type Reply<Name extends IssueRead> =
  Awaited<ReturnType<Extract<Declaration, { spec: { id: `logLifecycle.${Name}` } }>['handle']>>;
type Success<Name extends IssueRead> = Extract<Reply<Name>, { outcome: 'ok' }>['data'];

it.each(['validationIssues', 'validationIssueDetail', 'validationIssueActivity', 'roundDiscussion'])(
  'registers the typed logLifecycle.%s handler',
  name => {
    const { endpoints } = logLifecycleContribution({} as LogLifecycleContributionDeps);
    const registered = endpoints?.filter(endpoint => endpoint.spec.id === `logLifecycle.${name}`);
    expect(registered?.map(hasTypedHandler)).toEqual([true]);
  },
);

it('retains the session refusal and both validation errors for issue reads', () => {
  type Failure =
    | { outcome: 'forbidden'; data: null }
    | { outcome: 'error'; data: null; message: 'invalid validation issue params' }
    | { outcome: 'error'; data: null; message: 'cursor_invalid' };
  type Failures = { [Name in IssueRead]: Exclude<Reply<Name>, { outcome: 'ok' }> };
  expectTypeOf<Failures>().toExtend<Record<IssueRead, Failure>>();
  expectTypeOf<Record<IssueRead, Failure>>().toExtend<Failures>();
});

it('returns a visible issue list with the screen rows and counts', () => {
  type List = Success<'validationIssues'>;
  expectTypeOf<List>().not.toBeAny();
  expectTypeOf<List>().not.toBeNever();
  expectTypeOf<List>().toExtend<CursorPage<ValidationIssueRow>>();
  expectTypeOf<keyof List>().toEqualTypeOf<keyof CursorPage<ValidationIssueRow> | 'counts'>();
  expectTypeOf<List['nextCursor']>().toEqualTypeOf<CursorPage<ValidationIssueRow>['nextCursor']>();
  expectTypeOf<List['rows'][number]>().toEqualTypeOf<ValidationIssueRow>();
  expectTypeOf<List['counts']>().toEqualTypeOf<{ open: number; closed: number; byState: Record<string, number> }>();
});

it('returns the menu detail with screen occurrences or null for a hidden issue', () => {
  type Detail = Success<'validationIssueDetail'>;
  type Visible = NonNullable<Detail>;
  expectTypeOf<Detail>().not.toBeAny();
  expectTypeOf<Visible>().not.toBeNever();
  expectTypeOf<Detail>().toExtend<ValidationIssueDetail | null>();
  expectTypeOf<keyof Visible>().toEqualTypeOf<keyof ValidationIssueDetail>();
  expectTypeOf<null>().toExtend<Detail>();
  expectTypeOf<Visible['occurrences']>().toEqualTypeOf<ValidationIssueDetail['occurrences']>();
  expectTypeOf<null>().toExtend<Visible['lastTransition']>();
  expectTypeOf<NonNullable<Visible['lastTransition']>>()
    .toEqualTypeOf<Omit<NonNullable<ValidationIssueDetail['lastTransition']>, never>>();
  expectTypeOf<Visible['allowedTransitions']>().toEqualTypeOf<ValidationIssueDetail['allowedTransitions']>();
});

it('returns the menu activity page including its discriminated entries, or null', () => {
  type Activity = Success<'validationIssueActivity'>;
  type Page = NonNullable<Activity>;
  type Row = Page['rows'][number];
  type Comment = Extract<Row, { kind: 'comment' }>;
  type MenuComment = Extract<IssueActivityEntry, { kind: 'comment' }>;
  expectTypeOf<Activity>().not.toBeAny();
  expectTypeOf<Row>().not.toBeNever();
  expectTypeOf<Activity>().toExtend<(Omit<IssueActivityPage, 'rows'> & { rows: Row[] }) | null>();
  expectTypeOf<null>().toExtend<Activity>();
  expectTypeOf<Omit<Page, 'rows'>>().toEqualTypeOf<Omit<IssueActivityPage, 'rows'>>();
  expectTypeOf<Row['kind']>().toEqualTypeOf<IssueActivityEntry['kind']>();
  expectTypeOf<Omit<Comment, 'bodyRichContent'>>().toEqualTypeOf<Omit<MenuComment, 'bodyRichContent'>>();
  // The server's opaque JSON document uses the shared wire schema. The menu's editor type also describes its nodes.
  expectTypeOf<Comment['bodyRichContent']>().toEqualTypeOf<TipTapDoc | null>();
  expectTypeOf<MenuComment['bodyRichContent']>().toExtend<Comment['bodyRichContent']>();
  expectTypeOf<NonNullable<Comment['bodyRichContent']>['type']>()
    .toEqualTypeOf<NonNullable<MenuComment['bodyRichContent']>['type']>();
  expectTypeOf<Omit<Extract<Row, { kind: 'transition' }>, never>>()
    .toEqualTypeOf<Omit<Extract<IssueActivityEntry, { kind: 'transition' }>, never>>();
  expectTypeOf<Extract<Row, { kind: 'correction' }>>().toEqualTypeOf<Extract<IssueActivityEntry, { kind: 'correction' }>>();
  expectTypeOf<Extract<Row, { kind: 'occurrence' }>>().toEqualTypeOf<Extract<IssueActivityEntry, { kind: 'occurrence' }>>();
  expectTypeOf<Extract<Row, { kind: 'attachment' }>>().toEqualTypeOf<Extract<IssueActivityEntry, { kind: 'attachment' }>>();
});

it('returns the Round discussion screen page or null', () => {
  type Discussion = Success<'roundDiscussion'>;
  expectTypeOf<Discussion>().not.toBeAny();
  expectTypeOf<NonNullable<Discussion>>().not.toBeNever();
  expectTypeOf<Discussion>().toEqualTypeOf<CursorPage<DiscussionComment> | null>();
});

it('previews text and worksheet windows from the menu, with null data for a hidden or missing file', () => {
  type Reply = Awaited<ReturnType<ReturnType<typeof issueAttachmentPreviewEndpoint>['handle']>>;
  type Success = Extract<Reply, { outcome: 'ok' }>['data'];
  type MenuWindow = NonNullable<(typeof menuIssueAttachmentPreview)['_types']>['data'];
  type Text = Omit<Extract<MenuWindow, { format: 'text' }>, never>;
  type Sheet = Omit<Extract<MenuWindow, { format: 'sheet' }>, never>;
  expectTypeOf<Success>().toEqualTypeOf<Text | Sheet | null>();
  expectTypeOf<Extract<Reply, { outcome: 'forbidden' }>['data']>().toEqualTypeOf<null>();
});
