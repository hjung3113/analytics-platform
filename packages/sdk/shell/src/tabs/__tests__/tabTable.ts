/**
 * Where each action on the tabs leads from each state (#4523): one table, read by the pure plan (`tabMoves.test.ts`) and by the assembled shell
 * (`menuTabs.table.test.tsx`).
 *
 * Tabs are written in the order of their cards: `a|*b+c` is a tab with menu a and the shown one with b and c beside it. `~` marks the tab that an
 * entry of no menu, such as the board, belongs to; such an entry may also belong to a closed tab (`closedAt`). `closed` lists the closed tabs, the
 * newest first, with the place each one had. Where no tab is marked, the entry belongs to a tab that the list does not hold (`outside`).
 */
export type State = { tabs: string; closed?: string; closedAt?: string; outside?: true; noList?: boolean };
export const STATES = {
  'one tab': { tabs: '*a', noList: true },
  'two tabs': { tabs: 'a|*b' },
  'a menu beside the shown one that another tab shows first': { tabs: 'a|c|*b+c' },
  'a menu only beside another in a hidden tab': { tabs: 'a+c|*b' },
  'a detail screen in a hidden tab': { tabs: 'b-detail|*a' },
  'the start screen alone': { tabs: '*start', noList: true },
  'the start screen next to a tab': { tabs: 'a|*start' },
  'the start screen after the other tab was closed': { tabs: '*start', closed: 'a@0' },
  'a hidden tab just closed': { tabs: 'a|*c', closed: 'b@1' },
  'the shown tab just closed': { tabs: 'a|*c', closed: 'b@1' },
  'the board from a tab with two screens': { tabs: 'a|~b+c' },
  'the board from the only tab': { tabs: '~a', noList: true },
  'the board from a tab closed since': { tabs: 'a|c', closed: 'b@1', closedAt: 'b' },
  'the board opened anew at its address': { tabs: 'a|b', outside: true },
} satisfies Record<string, State>;

export type Action =
  | { do: 'pick'; menu: string; row?: boolean }
  /** «이어서» of a system, to the address of the menu it was left at. */
  | { do: 'resume'; menu: string }
  | { do: 'new'; menu: string }
  /** `tab`: the place of its card, from 1. */
  | { do: 'show' | 'close' | 'duplicate'; tab: number }
  /** The newest closed tab: from a list, or by the undo of its close (`undo`: whether it was the shown one). */
  | { do: 'reopen'; undo?: 'shown' | 'hidden' };
/**
 * `none`: nothing. `here`: the shown tab goes to the menu, as in a shell without tabs. `open`: a new tab. `show`: a tab as it was left, one Back
 * step. `swap`: the same in the place of the entry.
 */
export type Write = 'none' | 'here' | 'open' | 'show' | 'swap' | 'put';
/** `caller`: what was pressed, or what opened the search or menu that is gone. `title`: the page's. */
export type Focus = 'caller' | 'title' | 'side' | `card ${number}`;
export type Row = [state: keyof typeof STATES, action: Action, write: Write, after: string, focus: Focus];

export const TABLE: Row[] = [
  ['one tab', { do: 'pick', menu: 'a' }, 'here', '*a', 'caller'],
  ['one tab', { do: 'pick', menu: 'b' }, 'open', 'a|*b', 'title'],
  ['one tab', { do: 'new', menu: 'a' }, 'open', 'a|*a', 'title'],

  ['two tabs', { do: 'pick', menu: 'a' }, 'show', '*a|b', 'caller'],
  ['two tabs', { do: 'pick', menu: 'b' }, 'here', 'a|*b', 'caller'],
  ['two tabs', { do: 'pick', menu: 'c' }, 'open', 'a|b|*c', 'title'],
  ['two tabs', { do: 'new', menu: 'a' }, 'open', 'a|b|*a', 'title'],
  ['two tabs', { do: 'show', tab: 1 }, 'show', '*a|b', 'card 1'],
  ['two tabs', { do: 'show', tab: 2 }, 'none', 'a|*b', 'card 2'],
  ['two tabs', { do: 'close', tab: 1 }, 'none', '*b', 'title'],
  ['two tabs', { do: 'close', tab: 2 }, 'swap', '*a', 'title'],
  ['two tabs', { do: 'duplicate', tab: 1 }, 'show', 'a|b|*a', 'card 3'],

  ['a menu beside the shown one that another tab shows first', { do: 'pick', menu: 'c' }, 'none', 'a|c|*b+c', 'side'],
  ['a menu beside the shown one that another tab shows first', { do: 'pick', menu: 'a' }, 'show', '*a|c|b+c', 'caller'],
  ['a menu beside the shown one that another tab shows first', { do: 'close', tab: 3 }, 'swap', 'a|*c', 'card 2'],
  ['a menu beside the shown one that another tab shows first', { do: 'close', tab: 1 }, 'none', 'c|*b+c', 'card 1'],
  ['a menu beside the shown one that another tab shows first', { do: 'close', tab: 2 }, 'none', 'a|*b+c', 'card 1'],
  ['a menu beside the shown one that another tab shows first', { do: 'duplicate', tab: 3 }, 'show', 'a|c|b+c|*b+c', 'card 4'],

  ['a menu only beside another in a hidden tab', { do: 'pick', menu: 'c' }, 'show', '*a+c|b', 'side'],
  ['a menu only beside another in a hidden tab', { do: 'show', tab: 1 }, 'show', '*a+c|b', 'card 1'],

  ['a detail screen in a hidden tab', { do: 'pick', menu: 'b', row: true }, 'show', '*b-detail|a', 'caller'],
  ['a detail screen in a hidden tab', { do: 'pick', menu: 'b' }, 'open', 'b-detail|a|*b', 'title'],

  ['the start screen alone', { do: 'pick', menu: 'a' }, 'here', '*a', 'title'],
  ['the start screen next to a tab', { do: 'pick', menu: 'c' }, 'here', 'a|*c', 'title'],
  ['the start screen next to a tab', { do: 'pick', menu: 'a' }, 'show', '*a|start', 'caller'],
  ['the start screen next to a tab', { do: 'resume', menu: 'a' }, 'show', '*a|start', 'caller'],
  ['the start screen after the other tab was closed', { do: 'resume', menu: 'a' }, 'open', 'start|*a', 'title'],
  ['the start screen after the other tab was closed', { do: 'pick', menu: 'a' }, 'here', '*a', 'title'],
  ['the start screen after the other tab was closed', { do: 'reopen' }, 'show', '*a|start', 'card 1'],

  ['a hidden tab just closed', { do: 'reopen' }, 'show', 'a|*b|c', 'card 2'],
  ['a hidden tab just closed', { do: 'reopen', undo: 'hidden' }, 'none', 'a|b|*c', 'card 3'],
  ['a hidden tab just closed', { do: 'pick', menu: 'b' }, 'open', 'a|c|*b', 'title'],
  ['the shown tab just closed', { do: 'reopen', undo: 'shown' }, 'show', 'a|*b|c', 'card 2'],

  ['the board from a tab with two screens', { do: 'pick', menu: 'b' }, 'show', 'a|*b+c', 'card 2'],
  ['the board from a tab with two screens', { do: 'pick', menu: 'c' }, 'show', 'a|*b+c', 'side'],
  ['the board from a tab with two screens', { do: 'pick', menu: 'a' }, 'show', '*a|b+c', 'caller'],
  ['the board from a tab with two screens', { do: 'pick', menu: 'news' }, 'open', 'a|b+c|*news', 'title'],
  ['the board from a tab with two screens', { do: 'resume', menu: 'b' }, 'show', 'a|*b+c', 'card 2'],
  ['the board from a tab with two screens', { do: 'show', tab: 2 }, 'show', 'a|*b+c', 'card 2'],
  ['the board from a tab with two screens', { do: 'show', tab: 1 }, 'show', '*a|b+c', 'card 1'],
  ['the board from a tab with two screens', { do: 'close', tab: 1 }, 'none', '~b+c', 'title'],
  ['the board from a tab with two screens', { do: 'close', tab: 2 }, 'swap', '*a', 'title'],

  ['the board from the only tab', { do: 'pick', menu: 'a' }, 'show', '*a', 'title'],
  ['the board from the only tab', { do: 'pick', menu: 'b' }, 'open', 'a|*b', 'title'],
  ['the board from the only tab', { do: 'resume', menu: 'a' }, 'show', '*a', 'title'],

  ['the board from a tab closed since', { do: 'pick', menu: 'b' }, 'open', 'a|c|*b', 'title'],
  ['the board from a tab closed since', { do: 'pick', menu: 'a' }, 'show', '*a|c', 'caller'],
  ['the board from a tab closed since', { do: 'show', tab: 2 }, 'show', 'a|*c', 'card 2'],
  ['the board from a tab closed since', { do: 'close', tab: 2 }, 'none', 'a', 'title'],
  ['the board from a tab closed since', { do: 'duplicate', tab: 1 }, 'show', 'a|c|*a', 'card 3'],

  // Only a menu picked by its name may take the entry's own tab.
  ['the board opened anew at its address', { do: 'new', menu: 'a' }, 'open', 'a|b|*a', 'title'],
  ['the board opened anew at its address', { do: 'new', menu: 'c' }, 'open', 'a|b|*c', 'title'],
  ['the board opened anew at its address', { do: 'pick', menu: 'c' }, 'here', 'a|b|*c', 'title'],
  ['the board opened anew at its address', { do: 'pick', menu: 'a' }, 'show', '*a|b', 'caller'],
];
export const nameOf = ([state, action, write]: Row) => `${state}: ${Object.values(action).filter(value => value !== true).join(' ')}${'row' in action ? ' in the sidebar' : ''} → ${write}`;

export const PUT_TABLE = [
  ['two tabs', 1, ['a'], '*b+a'],
  ['a menu only beside another in a hidden tab', 1, ['a', 'c'], '*b+a+c'],
  ['a menu beside the shown one that another tab shows first', 2, ['c'], 'a|*b+c+c'],
] as const;
