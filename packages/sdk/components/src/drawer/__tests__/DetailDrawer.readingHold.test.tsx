import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, Popover, PopoverContent, PopoverTrigger, useDetailPanelSlotHost } from '@ap/ui';
import { DetailDrawer, type DetailDrawerRegions } from '../DetailDrawer';
import { DetailRegions, useDetailReading } from '../DetailRegions';

afterEach(cleanup);

function Host() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
function Fixture({ regions, identity = 'one' }: { regions: DetailDrawerRegions; identity?: string }) {
  return <I18nProvider><DetailPanelSlotProvider><Host />
    <DetailDrawer title="Record" identity={identity} onClose={() => {}} tabs={[{ id: 'main', label: 'Main', regions }]} />
  </DetailPanelSlotProvider></I18nProvider>;
}

/** A write's local state inside a region: what the person typed. */
function Draft() {
  const [value, setValue] = useState('');
  return <input aria-label="Draft" value={value} onChange={event => setValue(event.target.value)} />;
}
/** Records what `useDetailReading` says in each render of the content it sits in. */
const seen: boolean[] = [];
function ReadingProbe() {
  seen.push(useDetailReading());
  return null;
}
afterEach(() => { seen.length = 0; });

const content = (answer = 'Answer one'): DetailDrawerRegions => ({
  body: <p>{answer}</p>, properties: <><Draft /><ReadingProbe /></>, activity: <p>Activity of {answer}</p>,
});
const standIn = (reading: boolean | undefined): DetailDrawerRegions => (reading === undefined ? { body: <p>Loading</p> } : { body: <p>Loading</p>, reading });
const refusal: DetailDrawerRegions = { body: <p role="alert">Not allowed</p> };
const draft = () => screen.getByLabelText<HTMLInputElement>('Draft');
const grids = () => [...document.querySelectorAll<HTMLElement>('[data-detail-regions]')];
/** Text outside `[hidden]`: what a person can see. */
function visibleText(): string {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) text += node.textContent;
  return text;
}

// Preserve the draft while the new authorization judgment may revoke the earlier answer.
it('keeps the regions mounted behind the stand-in through a reading pass, hidden and inert, so what was typed survives', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed reason' } });

  rerender(<Fixture regions={standIn(true)} />);
  const [front, kept] = grids();
  expect(grids()).toHaveLength(2);
  expect(front?.hidden).toBe(false);
  expect(front?.textContent).toBe('Loading');
  expect(kept?.hidden).toBe(true);
  expect(kept?.hasAttribute('inert')).toBe(true);
  expect(kept?.contains(draft())).toBe(true);
  expect(visibleText()).toContain('Loading');
  expect(visibleText()).not.toContain('Answer one');
  expect(screen.queryByRole('textbox', { name: 'Draft' })).toBeNull();

  rerender(<Fixture regions={content('Answer two')} />);
  expect(grids()).toHaveLength(1);
  expect(grids()[0]?.hidden).toBe(false);
  expect(grids()[0]?.hasAttribute('inert')).toBe(false);
  expect(draft().value).toBe('typed reason');
  expect(visibleText()).toContain('Answer two');
  expect(visibleText()).not.toContain('Loading');
});

it('tells the kept content that it is held through useDetailReading, and when it is shown again', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  expect(seen.at(-1)).toBe(false);
  rerender(<Fixture regions={standIn(true)} />);
  expect(seen.at(-1)).toBe(true);
  rerender(<Fixture regions={content('Answer two')} />);
  expect(seen.at(-1)).toBe(false);
});

it('keeps the old behaviour without the option: the stand-in replaces the regions and what was typed is gone', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed reason' } });
  rerender(<Fixture regions={standIn(undefined)} />);
  expect(grids()).toHaveLength(1);
  expect(document.body.textContent).not.toContain('Answer one');
  expect(screen.queryByLabelText('Draft')).toBeNull();
  rerender(<Fixture regions={content()} />);
  expect(draft().value).toBe('');
});

it('shows the stand-in alone on a first read, with nothing to keep', () => {
  const { rerender } = render(<Fixture regions={standIn(true)} />);
  expect(grids()).toHaveLength(1);
  expect(grids()[0]?.hidden).toBe(false);
  expect(grids()[0]?.textContent).toBe('Loading');
  rerender(<Fixture regions={content()} />);
  expect(grids()).toHaveLength(1);
  expect(visibleText()).toContain('Answer one');
});

it.each([
  ['a refusal', refusal, 'Not allowed'],
  ['a stand-in without the option (the read failed)', { body: <p role="alert">Could not read</p>, reading: false }, 'Could not read'],
] satisfies [string, DetailDrawerRegions, string][])('drops the kept regions when the pass ends in %s: nothing of the earlier answer stays', (_, ended, says) => {
  const { rerender } = render(<Fixture regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed reason' } });
  rerender(<Fixture regions={standIn(true)} />);
  rerender(<Fixture regions={ended} />);
  expect(grids()).toHaveLength(1);
  expect(document.querySelector('[hidden]')).toBeNull();
  expect(document.body.textContent).not.toContain('Answer one');
  expect(screen.queryByLabelText('Draft')).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe(says);
});

it('keeps nothing for a different target: a changed identity during the pass starts fresh', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed reason' } });
  rerender(<Fixture regions={standIn(true)} identity="two" />);
  expect(grids()).toHaveLength(1);
  expect(document.body.textContent).not.toContain('Answer one');
  rerender(<Fixture regions={content()} identity="two" />);
  expect(draft().value).toBe('');
});

/** A region control with a portaled picker (as the assignee Combobox): its search field lives in a popover outside the regions. */
function Picker() {
  return <Popover defaultOpen><PopoverTrigger>Pick</PopoverTrigger><PopoverContent><input aria-label="Search people" /></PopoverContent></Popover>;
}
const withPicker = (answer = 'Answer one'): DetailDrawerRegions => ({ body: <p>{answer}</p>, properties: <><Draft /><Picker /></>, activity: <p>Activity of {answer}</p> });
const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search people"]');

it.each([
  ['the drawer', (regions: DetailDrawerRegions) => <Fixture regions={regions} />],
  ['the page form', (regions: DetailDrawerRegions) => <I18nProvider><div data-platform-page><DetailRegions regions={{ ...regions, navigation: undefined }} /></div></I18nProvider>],
] as const)('closes a popover the kept regions opened when a reading pass starts in %s, and keeps what was typed', (_, view) => {
  const { rerender } = render(view(withPicker()));
  fireEvent.change(draft(), { target: { value: 'typed reason' } });
  search()!.focus();
  expect(document.activeElement).toBe(search());

  rerender(view(standIn(true)));
  // The popover is portaled outside the hidden grid: the pass must close it, so no earlier choice or focus stays on screen.
  expect(search()).toBeNull();
  expect(document.activeElement).not.toBe(document.querySelector('input[aria-label="Search people"]'));

  rerender(view(withPicker('Answer two')));
  expect(draft().value).toBe('typed reason');
  expect(search()).toBeNull();
});
