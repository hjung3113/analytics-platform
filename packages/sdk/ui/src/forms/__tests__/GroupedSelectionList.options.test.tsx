import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GroupedSelectionList, type GroupedSelectionListProps } from '../GroupedSelectionList';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const groups = [
  { id: 'g', label: 'Group', items: [
    { id: 'a', label: 'Alpha', description: 'First description' },
    { id: 'b', label: 'Beta' },
    { id: 'c', label: 'Blocked', description: 'Blocked description', disabledReason: 'Session only' },
  ] },
  { id: 's', label: 'Session', items: [{ id: 'd', label: 'Delta', disabledReason: 'Session only' }] },
];
const many = [{ id: 'm', label: 'Many', items: Array.from({ length: 9 }, (_, index) => ({ id: `i${index}`, label: `Item ${index}` })) }];
type MultipleOptions = Partial<Extract<GroupedSelectionListProps, { mode: 'multiple' }>>;
function Multiple({ initial = [], ...options }: MultipleOptions & { initial?: string[] }) {
  const [value, onChange] = useState<string[]>(initial);
  return <GroupedSelectionList mode="multiple" groups={groups} value={value} onChange={onChange} aria-label="Choices"
    presets={[{ id: 'p', label: 'Preset', description: 'Adds Alpha and Beta', itemIds: ['a', 'b', 'c'] }]} {...options} />;
}

describe('GroupedSelectionList opt-in options (#2405)', () => {
  it('folds unavailable rows behind a toggle that names the reason, and unfolds them with the reason as text', () => {
    render(<Multiple hideDisabled messages={{ hiddenItems: count => `Session-only ${count}` }} />);
    expect(screen.queryByRole('checkbox', { name: 'Blocked' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Session' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Session-only 2' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('checkbox', { name: 'Blocked' })).toBeDisabled();
    expect(screen.getAllByText('Session only')).toHaveLength(2);
  });
  it('keeps a selected unavailable row in place and counts only folded rows', () => {
    render(<Multiple hideDisabled initial={['c']} />);
    expect(screen.getByRole('checkbox', { name: 'Blocked' })).toBeChecked();
    expect(screen.getByRole('button', { name: '선택할 수 없는 항목 1개' })).toBeInTheDocument();
  });
  it('counts folded rows within the search and does not claim «no results» when only folded rows match', () => {
    render(<Multiple hideDisabled />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'delta' } });
    expect(screen.queryByText('검색 결과 없음')).toBeNull();
    expect(screen.getByRole('button', { name: '선택할 수 없는 항목 1개' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('검색 결과 없음')).toBeVisible();
    expect(screen.queryByRole('button', { name: /선택할 수 없는 항목/ })).toBeNull();
  });
  it('compact rows keep one tab stop: the ⓘ tip is out of the Tab order and the checkbox carries description and reason', () => {
    render(<Multiple density="compact" />);
    const alpha = screen.getByRole('checkbox', { name: 'Alpha' });
    expect(alpha).toHaveAccessibleDescription('First description');
    expect(screen.getByRole('button', { name: 'Alpha 설명' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('checkbox', { name: 'Blocked' })).toHaveAccessibleDescription('Blocked description Session only');
    expect(screen.getAllByText('Session only', { selector: 'p' })[0]).toBeVisible();
    expect(screen.queryByText('First description', { selector: 'p' })).toBeNull();
  });
  it('compact rows show the description on keyboard focus of the row control and close it with Escape, without changing the selection', async () => {
    const user = userEvent.setup();
    render(<Multiple density="compact" />);
    const alpha = screen.getByRole('checkbox', { name: 'Alpha' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    while (document.activeElement !== alpha) await user.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('First description');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(alpha).toHaveFocus();
    expect(alpha).not.toBeChecked();
    await user.tab();
    expect(screen.getByRole('checkbox', { name: 'Beta' })).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
  it('compact rows wrap a name that does not fit, so no part of it is cut (#4873)', () => {
    render(<Multiple density="compact" />);
    for (const label of document.querySelectorAll('label')) expect(label).not.toHaveClass('truncate');
    expect(document.querySelectorAll('label.wrap-anywhere').length).toBeGreaterThan(0);
  });

  it('compact row descriptions wrap a long token inside the tooltip width bound (#3764)', async () => {
    const user = userEvent.setup();
    render(<Multiple density="compact" />);
    const alpha = screen.getByRole('checkbox', { name: 'Alpha' });
    while (document.activeElement !== alpha) await user.tab();
    const content = (await screen.findByRole('tooltip')).closest<HTMLElement>('[data-side]')!;
    expect(content).toHaveClass('max-w-72', 'wrap-anywhere');
  });
  it('lists the selection as removable chips and folds past six into «+N» without an inner scroll', () => {
    function Chips() {
      const [value, onChange] = useState(many[0]!.items.map(item => item.id));
      return <GroupedSelectionList mode="multiple" groups={many} value={value} onChange={onChange} aria-label="Choices" selectionSummary="chips" />;
    }
    render(<Chips />);
    const chips = screen.getByRole('group', { name: '선택 9개' });
    expect(within(chips).getAllByRole('button', { name: /선택 해제$/ })).toHaveLength(6);
    expect(chips.className).not.toMatch(/overflow|max-h/);
    fireEvent.click(within(chips).getByRole('button', { name: '+3' }));
    expect(within(chips).getAllByRole('button', { name: /선택 해제$/ })).toHaveLength(9);
    fireEvent.click(within(chips).getByRole('button', { name: 'Item 8 선택 해제' }));
    expect(screen.getByRole('checkbox', { name: 'Item 8' })).not.toBeChecked();
    fireEvent.click(within(screen.getByRole('group', { name: '선택 8개' })).getByRole('button', { name: '접기' }));
    expect(screen.getByRole('button', { name: '+2' })).toHaveAttribute('aria-expanded', 'false');
  });
  it('previews every item a preset would add, and says when nothing is left to add', () => {
    render(<Multiple presetPreview />);
    const preset = screen.getByRole('button', { name: 'Preset' });
    expect(preset).toHaveAccessibleDescription('Adds Alpha and Beta +2개 Alpha · Beta');
    fireEvent.click(preset);
    expect(preset).toHaveAccessibleDescription('Adds Alpha and Beta 추가할 항목 없음');
  });
  it('without the options keeps the original rows, header and visible disabled rows', () => {
    render(<Multiple />);
    expect(screen.getByRole('checkbox', { name: 'Blocked' })).toBeDisabled();
    expect(screen.getByText('First description', { selector: 'p' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /설명$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /선택할 수 없는 항목/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Preset' })).toHaveAccessibleDescription('Adds Alpha and Beta');
  });
  it('folds unavailable rows in single mode too', () => {
    render(<GroupedSelectionList mode="single" groups={groups} value={null} onChange={() => {}} aria-label="One" hideDisabled />);
    expect(screen.queryByRole('radio', { name: 'Delta' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '선택할 수 없는 항목 2개' }));
    expect(screen.getByRole('radio', { name: 'Delta' })).toBeDisabled();
  });
});

// #3928: a chip removed from the keyboard unmounts its focused button; without a recovery focus lands on <body>.
describe('GroupedSelectionList chip keyboard removal (#3928)', () => {
  const chip = (label: string) => screen.getByRole('button', { name: `${label} 선택 해제` });
  function Chips({ initial, accept = true, label = 'Choices' }: { initial: string[]; accept?: boolean; label?: string }) {
    const [value, onChange] = useState<string[]>(initial);
    return <>
      <GroupedSelectionList mode="multiple" groups={groups} value={value} onChange={accept ? onChange : () => {}} aria-label={label} selectionSummary="chips" />
      <button type="button">Outside</button>
    </>;
  }
  it.each(['{Enter}', ' '])('moves focus to the next chip when %s removes a chip', async key => {
    const user = userEvent.setup();
    render(<Chips initial={['a', 'b']} />);
    chip('Alpha').focus();
    await user.keyboard(key);
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
    expect(chip('Beta')).toHaveFocus();
  });
  it('moves focus to the previous chip when the last one is removed', async () => {
    const user = userEvent.setup();
    render(<Chips initial={['a', 'b']} />);
    chip('Beta').focus();
    await user.keyboard('{Enter}');
    expect(chip('Alpha')).toHaveFocus();
  });
  it('falls back to the search field when no enabled chip is left', async () => {
    const user = userEvent.setup();
    render(<Chips initial={['a', 'c']} />);
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });
  it('lands on the chip that moves into the collapsed row', async () => {
    const user = userEvent.setup();
    function Many() {
      const [value, onChange] = useState(many[0]!.items.map(item => item.id));
      return <GroupedSelectionList mode="multiple" groups={many} value={value} onChange={onChange} aria-label="Choices" selectionSummary="chips" />;
    }
    render(<Many />);
    chip('Item 5').focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: '+2' })).toHaveAttribute('aria-expanded', 'false');
    expect(chip('Item 6')).toHaveFocus();
  });
  it('keeps focus on a chip whose removal the owner rejects, and leaves no stale request', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Chips initial={['a', 'b']} accept={false} />);
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(chip('Alpha')).toHaveFocus();
    rerender(<Chips initial={['a', 'b']} accept={false} label="Renamed" />);
    expect(chip('Alpha')).toHaveFocus();
    // A pointer click on a non-focusable spot parks focus on <body>; a later unrelated update must not move it.
    chip('Alpha').blur();
    rerender(<Chips initial={['a', 'b']} accept={false} label="Renamed" />);
    expect(document.body).toHaveFocus();
    rerender(<Chips initial={['a', 'b']} label="Renamed" />);
    expect(document.body).toHaveFocus();
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(chip('Beta')).toHaveFocus();
  });
  it('keeps a focus move the owner makes while removing', async () => {
    const user = userEvent.setup();
    function Owner() {
      const [value, onChange] = useState<string[]>(['a', 'b']);
      const outside = useRef<HTMLButtonElement | null>(null);
      return <>
        <GroupedSelectionList mode="multiple" groups={groups} value={value} aria-label="Choices" selectionSummary="chips"
          onChange={ids => { onChange(ids); outside.current?.focus(); }} />
        <button type="button" ref={outside}>Outside</button>
      </>;
    }
    render(<Owner />);
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
  });
  it('goes to the next chip although the owner blurs while accepting the removal, and an update later moves nothing', async () => {
    const user = userEvent.setup();
    function Owner({ label }: { label?: string }) {
      const [value, onChange] = useState<string[]>(['a', 'b']);
      return <GroupedSelectionList mode="multiple" groups={groups} value={value} aria-label={label ?? 'Choices'} selectionSummary="chips"
        onChange={ids => { onChange(ids); (document.activeElement as HTMLButtonElement | null)?.blur(); }} />;
    }
    const { rerender } = render(<Owner />);
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: 'Alpha 선택 해제' })).toBeNull();
    expect(chip('Beta')).toHaveFocus();
    act(() => { chip('Beta').blur(); });
    rerender(<Owner label="Renamed" />);
    expect(document.body).toHaveFocus();
  });
  // An activation whose chip button does not hold the focus (focus is on the document): `detail` is 0 and the click does not move focus.
  const activateFromDocument = (label: string) => fireEvent.click(chip(label), { detail: 0 });
  it('moves focus to the next chip when a detail=0 activation comes with focus on the document', () => {
    render(<Chips initial={['a', 'b']} />);
    expect(document.body).toHaveFocus();
    activateFromDocument('Alpha');
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
    expect(chip('Beta')).toHaveFocus();
  });
  it('falls back to the search field when a document-focused activation removes the last enabled chip', () => {
    render(<Chips initial={['a', 'c']} />);
    activateFromDocument('Alpha');
    expect(screen.queryByRole('button', { name: 'Alpha 선택 해제' })).toBeNull();
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });
  it('keeps the control the owner focuses during a document-focused activation', () => {
    function Owner() {
      const [value, onChange] = useState<string[]>(['a', 'b']);
      const outside = useRef<HTMLButtonElement | null>(null);
      return <>
        <GroupedSelectionList mode="multiple" groups={groups} value={value} aria-label="Choices" selectionSummary="chips"
          onChange={ids => { onChange(ids); outside.current?.focus(); }} />
        <button type="button" ref={outside}>Outside</button>
      </>;
    }
    render(<Owner />);
    activateFromDocument('Alpha');
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
  });
  it('leaves focus on the document when the owner declines a document-focused activation, and leaves no stale request', () => {
    const { rerender } = render(<Chips initial={['a', 'b']} accept={false} />);
    activateFromDocument('Alpha');
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(chip('Alpha')).toBeInTheDocument();
    expect(document.body).toHaveFocus();
    rerender(<Chips initial={['a', 'b']} accept={false} label="Renamed" />);
    expect(document.body).toHaveFocus();
  });
  const catalog = [{ id: 'g', label: 'Group', items: [
    { id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }, { id: 'd', label: 'Delta' },
  ] }];
  it('moves focus by the order at activation when the owner removes the chip from the list in the same change', async () => {
    const user = userEvent.setup();
    function Owner() {
      const [value, onChange] = useState(catalog[0]!.items.map(item => item.id));
      const [list, setList] = useState(catalog);
      return <GroupedSelectionList mode="multiple" groups={list} value={value} aria-label="Choices" selectionSummary="chips"
        onChange={ids => { onChange(ids); setList([{ ...catalog[0]!, items: catalog[0]!.items.filter(item => ids.includes(item.id)) }]); }} />;
    }
    render(<Owner />);
    chip('Gamma').focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('checkbox', { name: 'Gamma' })).toBeNull();
    expect(chip('Delta')).toHaveFocus();
  });
  it('moves to the next chip when the last chip leaves the collapsed row', async () => {
    const user = userEvent.setup();
    function Owner() {
      const [value, onChange] = useState(many[0]!.items.map(item => item.id));
      return <GroupedSelectionList mode="multiple" groups={many} value={value} onChange={onChange} aria-label="Choices" selectionSummary="chips" />;
    }
    render(<Owner />);
    expect(screen.queryByRole('button', { name: 'Item 8 선택 해제' })).toBeNull();
    chip('Item 0').focus();
    await user.keyboard('{Enter}');
    expect(chip('Item 1')).toHaveFocus();
  });
  it('moves nothing while the owner rejects and blurs, goes to the next chip when a later update drops it, and serves a fresh accepted activation', async () => {
    const user = userEvent.setup();
    function Owner({ accept, drop }: { accept: boolean; drop?: boolean }) {
      const [value, onChange] = useState(['a', 'b']);
      return <GroupedSelectionList mode="multiple" groups={groups} value={drop ? value.filter(id => id !== 'a') : value} aria-label="Choices" selectionSummary="chips"
        onChange={ids => { if (accept) onChange(ids); else (document.activeElement as HTMLButtonElement | null)?.blur(); }} />;
    }
    const { rerender } = render(<Owner accept={false} />);
    chip('Alpha').focus();
    await user.keyboard('{Enter}');
    expect(chip('Alpha')).toBeInTheDocument();
    expect(document.body).toHaveFocus();
    rerender(<Owner accept={false} />);
    rerender(<Owner accept={false} drop />);
    expect(screen.queryByRole('button', { name: 'Alpha 선택 해제' })).toBeNull();
    expect(chip('Beta')).toHaveFocus();
    rerender(<Owner accept />);
    chip('Beta').focus();
    await user.keyboard('{Enter}');
    expect(chip('Alpha')).toHaveFocus();
  });
});

describe('GroupedSelectionList single field header (#2409)', () => {
  it('announces required state and submits a regular form after one option is selected', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const submit = vi.fn();
    function Form() {
      const [value, onChange] = useState<string | null>(null);
      return <form onSubmit={event => { event.preventDefault(); submit(value); }}>
        <GroupedSelectionList mode="single" header="field" groups={groups.slice(0, 1)} value={value} onChange={onChange} aria-label="Choice" required />
        <button type="submit">Save</button>
      </form>;
    }
    render(<Form />);
    expect(screen.getByRole('radiogroup', { name: 'Choice' })).toHaveAttribute('aria-required', 'true');
    expect(screen.getByText('· 필수')).toBeVisible();
    await userEvent.click(screen.getByRole('radio', { name: 'Alpha' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(submit).toHaveBeenCalledExactlyOnceWith('a');
  });
  const lone = [{ id: 'g', label: 'Group', items: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta', disabledReason: 'Restricted' }] }];
  it('drops the selection line and puts a lone group heading above the search', () => {
    render(<GroupedSelectionList mode="single" header="field" groups={lone} value="a" onChange={() => {}} aria-label="Choice" />);
    expect(screen.queryByText(/^선택:/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    const heading = screen.getByRole('heading', { name: 'Group' });
    const search = screen.getByRole('searchbox');
    expect(heading.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('heading', { name: 'Group' })).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked();
  });
  it('keeps the heading while a search filters every row out', async () => {
    render(<GroupedSelectionList mode="single" header="field" groups={lone} value={null} onChange={() => {}} aria-label="Choice" />);
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByRole('heading', { name: 'Group' })).toBeInTheDocument();
    expect(screen.getByText('검색 결과 없음')).toBeInTheDocument();
  });
  it('leaves the default header unchanged', () => {
    render(<GroupedSelectionList mode="single" groups={lone} value="a" onChange={() => {}} aria-label="Choice" />);
    expect(screen.getByRole('status')).toHaveTextContent('선택: Alpha');
  });
});
