// #3809 e: the discussion-issue link state a VF read reports for one item. A client offers create and link only for `none`;
// `hidden` means a link exists to an issue the viewer cannot see (its id never reaches the wire).
export type VfIssueLink = 'none' | 'visible' | 'hidden';

/** `linked`: a link row exists for the item; `visible`: the viewer may see the linked issue and its request. */
export const vfIssueLinkState = (linked: boolean, visible: boolean): VfIssueLink => !linked ? 'none' : visible ? 'visible' : 'hidden';
