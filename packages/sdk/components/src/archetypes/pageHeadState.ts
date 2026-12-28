import type { PageExtensionSurface } from './usePageExtension';

/** Where the head's controls are: the page head, the folded query bar, or the conditions line. On a flow page (`flow`) the content is simply part of the page: nothing opens or closes, only its use counts. */
export type PageHeadPlace = 'head' | 'row' | 'line' | 'flow';
/**
 * The one open/closed state of a screen's page head and page conditions (#4622). It outlives a change of place.
 * `auto`: opened by itself, in the head only. `open`: opened by the person. `used`: an open head whose content was used.
 * `kept`: the temporary editor after a place change. `away`: the person's unused head, put away by folding the bar.
 */
export type PageHeadValue = 'closed' | 'auto' | 'open' | 'used' | 'kept' | 'pinned' | 'away';
export type PageHeadAct = 'open' | 'close' | 'use' | 'pin' | 'unpin';

const PLACES: Partial<Record<PageExtensionSurface, PageHeadPlace>> = { inline: 'head', head: 'row', line: 'line', flow: 'flow' };
/** Null while there is no head. */
export const pageHeadPlace = (surface: PageExtensionSurface) => PLACES[surface] ?? null;

export const isPageHeadShown = (value: PageHeadValue) => value !== 'closed' && value !== 'away';

/** What the person does to it. */
export function actOnPageHead(value: PageHeadValue, act: PageHeadAct, place: PageHeadPlace | null): PageHeadValue {
  switch (act) {
    case 'open': return 'open';
    case 'close': return 'closed';
    case 'pin': return 'pinned';
    case 'unpin': return place === 'head' ? 'kept' : 'open';
    case 'use': return place === 'head' && (value === 'auto' || value === 'open') || place === 'flow' && value === 'closed' ? 'used' : value;
  }
}

/** The head at a place with nothing of the person's to carry. `opensItself`: the stored choice is open, or a key needs attention. */
export const arrivePageHead = (place: PageHeadPlace | null, opensItself: () => boolean): PageHeadValue =>
  place === 'head' && opensItself() ? 'auto' : 'closed';

/** The page moves it. `editor`: page conditions exist; notes alone never become an editor. `workspacePage`: only there does an opened, unused head go on open on the line (#4615). */
export function movePageHead(value: PageHeadValue, from: PageHeadPlace, to: PageHeadPlace, { editor, workspacePage, opensItself }: {
  editor: boolean; workspacePage: boolean; opensItself: () => boolean;
}): PageHeadValue {
  const moved = editor ? carry(value, from, to, workspacePage) : 'closed';
  return moved === 'closed' ? arrivePageHead(to, opensItself) : moved;
}

function carry(value: PageHeadValue, from: PageHeadPlace, to: PageHeadPlace, workspacePage: boolean): PageHeadValue {
  switch (value) {
    case 'closed': case 'auto': return 'closed';
    case 'away': return to === 'head' ? 'open' : 'closed';
    case 'open':
      if (from !== 'head') return 'kept';
      if (to === 'row') return 'away';
      return workspacePage ? 'kept' : 'closed';
    // Content in use stays inline, so a new popover cannot take focus or Escape from its child layers.
    case 'used': case 'kept': return 'kept';
    case 'pinned': return 'pinned';
  }
}
