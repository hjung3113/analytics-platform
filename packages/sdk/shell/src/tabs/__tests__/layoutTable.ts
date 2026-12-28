/**
 * The rules of a saved layout (#4523), one row for each decided case, read by `savedLayouts.test.ts`.
 *
 * Saved sheets are written `x Daily a+b@30 | y Trend c`: id, name and screens. `+` side by side, `@` the share of the first screen in percent where it
 * is not 50, `/` one over the other, `&` in one group, `_` an empty pane, `a.1` menu a at another query. `new` is a sheet that was just made.
 * Tabs are written as in `tabTable.ts`, with their link: `a|*b+c@30=x` shows b and c and is linked to x. In an answer `=x!` reads as changed and
 * `=x?` also as changed elsewhere; a link whose sheet is gone reads as none. The menu `lost` is one the app no longer has.
 */
export type Given = {
  saved: string; tabs: string;
  /** What another window has stored since this one read the Board. */
  elsewhere?: string;
  /** A person with one tab and no list yet. */
  noList?: true;
  /** The Board was saved by a newer build, or the browser refuses the write. */
  storage?: 'newer' | 'refuses';
};
export type Asked = { do: 'save' } | { do: 'save-as'; name: string } | { do: 'rename'; id: string; name: string } | { do: 'delete'; id: string };
export type Answer = 'saved' | 'unchanged' | 'nothing' | 'needs-name' | 'blank' | 'duplicate' | 'full' | 'conflict' | 'removed' | 'gone' | 'changed' | 'newer' | 'failed';
export type Row = [name: string, given: Given, asked: Asked, answer: Answer, saved: string, tabs: string];

const TWENTY = Array.from({ length: 20 }, (_, i) => `s${i} N${i} m${i}`).join(' | ');
const save: Asked = { do: 'save' };
const saveAs = (name: string): Asked => ({ do: 'save-as', name });

export const SAVING: Row[] = [
  ['save as puts one sheet at the end and links the tab', { saved: 'x Daily a', tabs: 'c|*a+b@30' }, saveAs('  Pair '), 'saved', 'x Daily a | new Pair a+b@30', 'c|*a+b@30=new'],
  ['save as from a linked tab moves the link and leaves the old layout', { saved: 'x Daily a', tabs: '*a.1=x' }, saveAs('Other'), 'saved', 'x Daily a | new Other a.1', '*a.1=new'],
  ['save as with a blank name', { saved: 'x Daily a', tabs: '*b' }, saveAs('  '), 'blank', 'x Daily a', '*b'],
  ['save as with a name in use, after trimming', { saved: 'x Daily a', tabs: '*b' }, saveAs(' Daily '), 'duplicate', 'x Daily a', '*b'],
  ['save as with the name of its own layout', { saved: 'x Daily a', tabs: '*a.1=x' }, saveAs('Daily'), 'duplicate', 'x Daily a', '*a.1=x!'],
  ['save as with a name another window took', { saved: 'x Daily a', tabs: '*b', elsewhere: 'x Daily a | y Trend c' }, saveAs('Trend'), 'duplicate', 'x Daily a | y Trend c', '*b'],
  ['save as with a name another window gave up', { saved: 'x Daily a', tabs: '*b', elsewhere: 'x Week a' }, saveAs('Daily'), 'saved', 'x Week a | new Daily b', '*b=new'],
  ['save over one of the sheets that share a name', { saved: 'x Daily a | y Daily c', tabs: '*c.1=y' }, save, 'saved', 'x Daily a | y Daily c.1', '*c.1=y'],
  ['save as with 20 sheets', { saved: TWENTY, tabs: '*b' }, saveAs('Pair'), 'full', TWENTY, '*b'],
  ['save as with 20 sheets by another window', { saved: 'x Daily a', tabs: '*b', elsewhere: TWENTY }, saveAs('Pair'), 'full', TWENTY, '*b'],
  ['save, linked and changed', { saved: 'w Week d | x Daily a+b | y Trend c', tabs: 'c|*a.1+d@30=x' }, save, 'saved', 'w Week d | x Daily a.1+d@30 | y Trend c', 'c|*a.1+d@30=x'],
  ['save, the layout changed elsewhere', { saved: 'x Daily a', tabs: '*a.1=x', elsewhere: 'x Daily b' }, save, 'conflict', 'x Daily b', '*a.1=x?'],
  ['save as, the layout changed elsewhere', { saved: 'x Daily a', tabs: '*a.1=x', elsewhere: 'x Daily b' }, saveAs('Mine'), 'saved', 'x Daily b | new Mine a.1', '*a.1=new'],
  ['save, the layout was renamed and moved elsewhere', { saved: 'x Daily a | y Trend c', tabs: '*a.1=x', elsewhere: 'y Trend c | x Week a' }, save, 'saved', 'y Trend c | x Week a.1', '*a.1=x'],
  ['save, not changed', { saved: 'x Daily a+b@30', tabs: '*a+b@30=x' }, save, 'unchanged', 'x Daily a+b@30', '*a+b@30=x'],
  ['save, another window stored the same already', { saved: 'x Daily a', tabs: '*a.1=x', elsewhere: 'x Daily a.1' }, save, 'unchanged', 'x Daily a.1', '*a.1=x'],
  ['save, not linked', { saved: 'x Daily a', tabs: '*a' }, save, 'needs-name', 'x Daily a', '*a'],
  ['save, the layout is gone', { saved: 'x Daily a | y Trend c', tabs: '*a.1=x', elsewhere: 'y Trend c' }, save, 'needs-name', 'y Trend c', '*a.1'],
  ['save as of a person with one tab', { saved: 'x Daily a', tabs: '*b', noList: true }, saveAs('Mine'), 'saved', 'x Daily a | new Mine b', '*b=new'],
  ['save at an address of no menu', { saved: 'x Daily a', tabs: 'c|~a.1=x' }, save, 'nothing', 'x Daily a', 'c|~a.1=x!'],
  ['save as at an address of no menu', { saved: 'x Daily a', tabs: 'c|~b' }, saveAs('Mine'), 'nothing', 'x Daily a', 'c|~b'],
  ['save on a read-only Board', { saved: 'x Daily a', tabs: '*a.1=x', storage: 'newer' }, save, 'newer', '', '*a.1=x!'],
  ['save as on a read-only Board', { saved: 'x Daily a', tabs: '*b', storage: 'newer' }, saveAs('Mine'), 'newer', '', '*b'],
  ['save, the write is refused', { saved: 'x Daily a', tabs: '*a.1=x', storage: 'refuses' }, save, 'failed', 'x Daily a', '*a.1=x!'],
  ['save as, the write is refused', { saved: 'x Daily a', tabs: '*b', storage: 'refuses' }, saveAs('Mine'), 'failed', 'x Daily a', '*b'],
  ['save, another window changed other sheets', { saved: 'x Daily a | y Trend c', tabs: '*a.1=x', elsewhere: 'x Daily a | y Trend d | z Month e' }, save, 'saved', 'x Daily a.1 | y Trend d | z Month e', '*a.1=x'],
  ['save, the layout has a screen whose menu is gone', { saved: 'x Daily a+lost', tabs: '*a=x' }, save, 'removed', 'x Daily a+lost', '*a=x!'],
  ['save, the layout has only screens whose menu is gone', { saved: 'x Daily lost', tabs: 'c|*b=x' }, save, 'removed', 'x Daily lost', 'c|*b=x!'],
  ['save, another window put such a screen into the layout', { saved: 'x Daily a', tabs: '*a.1=x', elsewhere: 'x Daily a+lost' }, save, 'removed', 'x Daily a+lost', '*a.1=x?'],
  ['save, only another layout has such a screen', { saved: 'x Daily a | y Trend lost', tabs: '*a.1=x' }, save, 'saved', 'x Daily a.1 | y Trend lost', '*a.1=x'],
  ['save as from a tab whose layout has such a screen', { saved: 'x Daily a+lost', tabs: '*a=x' }, saveAs('Mine'), 'saved', 'x Daily a+lost | new Mine a', '*a=new'],
];

export const RENAMING: Row[] = [
  ['rename', { saved: 'x Daily a', tabs: '*a.1=x' }, { do: 'rename', id: 'x', name: ' Week ' }, 'saved', 'x Week a', '*a.1=x!'],
  ['rename to its own name', { saved: 'x Daily a', tabs: '*a=x' }, { do: 'rename', id: 'x', name: ' Daily' }, 'unchanged', 'x Daily a', '*a=x'],
  ['rename to its own name, which an older sheet shares', { saved: 'x Daily a | y Daily c', tabs: '*b' }, { do: 'rename', id: 'x', name: 'Daily' }, 'unchanged', 'x Daily a | y Daily c', '*b'],
  ["rename to another sheet's name", { saved: 'x Daily a | y Trend c', tabs: '*b' }, { do: 'rename', id: 'x', name: 'Trend ' }, 'duplicate', 'x Daily a | y Trend c', '*b'],
  ['rename to a name another window took', { saved: 'x Daily a', tabs: '*b', elsewhere: 'x Daily a | y Trend c' }, { do: 'rename', id: 'x', name: 'Trend' }, 'duplicate', 'x Daily a | y Trend c', '*b'],
  ['rename to a blank name', { saved: 'x Daily a', tabs: '*b' }, { do: 'rename', id: 'x', name: ' ' }, 'blank', 'x Daily a', '*b'],
  ['rename a sheet that is gone', { saved: 'x Daily a | y Trend c', tabs: '*b', elsewhere: 'y Trend c' }, { do: 'rename', id: 'x', name: 'Week' }, 'gone', 'y Trend c', '*b'],
  ['rename on a read-only Board', { saved: 'x Daily a', tabs: '*b', storage: 'newer' }, { do: 'rename', id: 'x', name: 'Week' }, 'newer', '', '*b'],
  ['rename, the write is refused', { saved: 'x Daily a', tabs: '*b', storage: 'refuses' }, { do: 'rename', id: 'x', name: 'Week' }, 'failed', 'x Daily a', '*b'],
  ['delete leaves the open tab with its work', { saved: 'x Daily a | y Trend c', tabs: 'c=y|*a.1=x' }, { do: 'delete', id: 'x' }, 'saved', 'y Trend c', 'c=y|*a.1'],
  ['delete the last sheet', { saved: 'x Daily a', tabs: '*a=x' }, { do: 'delete', id: 'x' }, 'saved', 'new Sheet-1 _', '*a'],
  ['delete a sheet that is gone', { saved: 'x Daily a | y Trend c', tabs: '*b', elsewhere: 'y Trend c' }, { do: 'delete', id: 'x' }, 'gone', 'y Trend c', '*b'],
  ['delete on a read-only Board', { saved: 'x Daily a', tabs: '*a=x', storage: 'newer' }, { do: 'delete', id: 'x' }, 'newer', '', '*a=x'],
  ['delete, the write is refused', { saved: 'x Daily a', tabs: '*a=x', storage: 'refuses' }, { do: 'delete', id: 'x' }, 'failed', 'x Daily a', '*a=x'],
];

/** `since`: what another window stored, or that the tab was closed, between the change and its undo. */
export type UndoRow = [name: string, given: Given, asked: Asked, since: { saved?: string; closed?: true; storage?: Given['storage'] }, answer: Answer, saved: string, tabs: string];
const overwrite: Given = { saved: 'x Daily a+b@30', tabs: 'c|*a.1=x' };
const made: Given = { saved: 'x Daily a', tabs: 'c|*a.1=x' };
export const UNDOING: UndoRow[] = [
  ['an overwrite', overwrite, save, {}, 'saved', 'x Daily a+b@30', 'c|*a.1=x!'],
  ['an overwrite, other sheets changed since', overwrite, save, { saved: 'y Trend c | x Daily a.1' }, 'saved', 'y Trend c | x Daily a+b@30', 'c|*a.1=x!'],
  ['an overwrite, the screens changed since', overwrite, save, { saved: 'x Daily d' }, 'changed', 'x Daily d', 'c|*a.1=x?'],
  ['an overwrite, the name changed since', overwrite, save, { saved: 'x Week a.1' }, 'changed', 'x Week a.1', 'c|*a.1=x'],
  ['an overwrite, the sheet is gone since', overwrite, save, { saved: 'y Trend c' }, 'changed', 'y Trend c', 'c|*a.1'],
  ['an overwrite, the tab was closed since', overwrite, save, { closed: true }, 'saved', 'x Daily a+b@30', '*c'],
  ['an overwrite, the write is refused', overwrite, save, { storage: 'refuses' }, 'failed', 'x Daily a.1', 'c|*a.1=x'],
  ['an overwrite, the Board is read-only since', overwrite, save, { storage: 'newer' }, 'newer', '', 'c|*a.1=x'],
  ['save as gives the tab the link it had', made, saveAs('Mine'), {}, 'saved', 'x Daily a', 'c|*a.1=x!'],
  ['save as of a tab without a link', { saved: 'x Daily a', tabs: '*b' }, saveAs('Mine'), {}, 'saved', 'x Daily a', '*b'],
  ['save as, the sheet changed since', made, saveAs('Mine'), { saved: 'x Daily a | new Mine d' }, 'changed', 'x Daily a | new Mine d', 'c|*a.1=new?'],
  ['save as, the tab was closed since', made, saveAs('Mine'), { closed: true }, 'saved', 'x Daily a', '*c'],
  ['a delete puts the sheet in its place and the tab reads as linked', { saved: 'w Week d | x Daily a | y Trend c', tabs: 'c|*a.1=x' }, { do: 'delete', id: 'x' }, {}, 'saved', 'w Week d | x Daily a | y Trend c', 'c|*a.1=x!'],
  ['a delete of the last sheet', { saved: 'x Sheet-1 a', tabs: '*a=x' }, { do: 'delete', id: 'x' }, {}, 'saved', 'x Sheet-1 a', '*a=x'],
  ['a delete, its name was taken since', { saved: 'x Daily a | y Trend c', tabs: '*a=x' }, { do: 'delete', id: 'x' }, { saved: 'y Trend c | z Daily d' }, 'changed', 'y Trend c | z Daily d', '*a'],
  ['a delete, an older sheet shared its name before', { saved: 'x Daily a | y Daily c', tabs: '*a=x' }, { do: 'delete', id: 'x' }, {}, 'saved', 'x Daily a | y Daily c', '*a=x'],
  ['a delete, the Board has 20 sheets since', { saved: 'x Daily a | y Trend c', tabs: '*a=x' }, { do: 'delete', id: 'x' }, { saved: TWENTY }, 'changed', TWENTY, '*a'],
  ['a delete, the write is refused', { saved: 'x Daily a | y Trend c', tabs: '*a=x' }, { do: 'delete', id: 'x' }, { storage: 'refuses' }, 'failed', 'y Trend c', '*a'],
];

export type OpenRow = [name: string, given: Given, id: string, write: 'none' | 'show' | 'full' | 'removed', tabs: string, focus: 'caller' | 'title' | `card ${number}`];
const TABS_20 = ['*a', ...Array.from({ length: 19 }, (_, i) => `m${i}`)].join('|');
export const OPENING: OpenRow[] = [
  ['no open tab is linked', { saved: 'x Daily a+b@30', tabs: '*a+b@30|c' }, 'x', 'show', 'a+b@30|c|*a+b@30=x', 'card 3'],
  ['the start screen alone keeps its tab', { saved: 'x Daily a', tabs: '*start', noList: true }, 'x', 'show', 'start|*a=x', 'card 2'],
  ['a hidden tab is linked, with changes', { saved: 'x Daily a+b', tabs: 'a.1=x|*c' }, 'x', 'show', '*a.1=x!|c', 'card 1'],
  ['the shown tab is linked, at an address of no menu', { saved: 'x Daily a', tabs: 'c|~a.1+b=x' }, 'x', 'show', 'c|*a.1+b=x!', 'card 2'],
  ['the shown tab is linked and shown', { saved: 'x Daily a', tabs: 'c|*a.1=x' }, 'x', 'none', 'c|*a.1=x!', 'card 2'],
  ['20 tabs, none linked', { saved: 'x Daily a', tabs: TABS_20 }, 'x', 'full', TABS_20, 'caller'],
  ['20 tabs, one linked', { saved: 'x Daily m18', tabs: `${TABS_20}=x` }, 'x', 'show', `${TABS_20.replace('*', '').replace('m18', '*m18')}=x`, 'card 20'],
  ['a stacked sheet', { saved: 'x Daily a/b', tabs: '*c' }, 'x', 'show', 'c|*a+b=x', 'card 2'],
  ['a grouped sheet', { saved: 'x Daily a&b', tabs: '*c' }, 'x', 'show', 'c|*a+b=x', 'card 2'],
  ['a partly empty sheet', { saved: 'x Daily _+a@30', tabs: '*c' }, 'x', 'show', 'c|*a=x', 'card 2'],
  ['a sheet of four panes with two screens', { saved: 'x Daily _+a+b+_', tabs: '*c' }, 'x', 'show', 'c|*a+b=x', 'card 2'],
  ['a sheet of three screens', { saved: 'x Daily a+b+c+_', tabs: '*c' }, 'x', 'show', 'c|*a+b+c=x', 'card 2'],
  ['a sheet with a screen whose menu is gone', { saved: 'x Daily a+lost', tabs: '*c' }, 'x', 'show', 'c|*a+lost=x', 'card 2'],
  ['a sheet whose first screen is one', { saved: 'x Daily lost+a+b', tabs: '*c' }, 'x', 'show', 'c|*a+lost+b=x', 'card 2'],
  ['a sheet of such screens only, 20 tabs', { saved: 'x Daily lost', tabs: TABS_20 }, 'x', 'removed', TABS_20, 'caller'],
  ['a sheet with such a screen, an open tab is linked', { saved: 'x Daily a+lost', tabs: 'a=x|*c' }, 'x', 'show', '*a=x!|c', 'card 1'],
  ['a sheet with such a screen, the shown tab is linked', { saved: 'x Daily a+lost', tabs: 'c|*a=x' }, 'x', 'none', 'c|*a=x!', 'card 2'],
  ['the linked tab shows a screen whose menu is gone', { saved: 'x Daily a', tabs: 'lost=x|*c' }, 'x', 'show', 'lost|c|*a=x', 'card 3'],
  ['the linked tab has such a screen beside the first one', { saved: 'x Daily a', tabs: 'a+lost=x|*c' }, 'x', 'show', 'a+lost|c|*a=x', 'card 3'],
  ['a sheet without a screen', { saved: 'x Daily _', tabs: '*c' }, 'x', 'none', '*c', 'caller'],
  ['a sheet deleted meanwhile, with a tab that was linked to it', { saved: 'y Trend c', tabs: 'a=x|*c' }, 'x', 'none', 'a|*c', 'caller'],
];
