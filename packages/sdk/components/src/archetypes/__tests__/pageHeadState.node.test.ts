import { expect, it } from 'vitest';
import { actOnPageHead, arrivePageHead, movePageHead, type PageHeadPlace, type PageHeadValue } from '../pageHeadState';

const closed = () => false;
const open = () => true;

// The table of #4622. `-`: the value does not occur at that place. `*`: the arriving rule decides (closed here, auto when the head opens itself).
const MOVES: Record<PageHeadValue, Record<string, PageHeadValue | '-' | '*'>> = {
  //        head → line      head → row       line → head      line → row       row → head       row → line
  closed: { 'head line': 'closed', 'head row': 'closed', 'line head': '*', 'line row': 'closed', 'row head': '*', 'row line': 'closed' },
  auto: { 'head line': 'closed', 'head row': 'closed', 'line head': '-', 'line row': '-', 'row head': '-', 'row line': '-' },
  open: { 'head line': 'kept', 'head row': 'away', 'line head': 'kept', 'line row': 'kept', 'row head': 'kept', 'row line': 'kept' },
  used: { 'head line': 'kept', 'head row': 'kept', 'line head': '-', 'line row': '-', 'row head': '-', 'row line': '-' },
  kept: { 'head line': 'kept', 'head row': 'kept', 'line head': 'kept', 'line row': 'kept', 'row head': 'kept', 'row line': 'kept' },
  pinned: { 'head line': 'pinned', 'head row': 'pinned', 'line head': 'pinned', 'line row': 'pinned', 'row head': 'pinned', 'row line': 'pinned' },
  away: { 'head line': '-', 'head row': '-', 'line head': '-', 'line row': '-', 'row head': 'open', 'row line': 'closed' },
};
const moves = Object.entries(MOVES).flatMap(([value, row]) => Object.entries(row).filter(([, to]) => to !== '-')
  .map(([way, to]) => [value as PageHeadValue, ...way.split(' ') as [PageHeadPlace, PageHeadPlace], to as PageHeadValue | '*'] as const));

it.each(moves)('page conditions: %s moves %s → %s as %s', (value, from, to, want) => {
  const page = { editor: true, workspacePage: true };
  expect(movePageHead(value, from, to, { ...page, opensItself: closed })).toBe(want === '*' ? 'closed' : want);
  expect(movePageHead(value, from, to, { ...page, opensItself: open })).toBe(want === '*' ? 'auto' : want);
});

it.each(moves)('notes alone: %s moves %s → %s and never becomes an editor', (value, from, to) => {
  const page = { editor: false, workspacePage: true };
  expect(movePageHead(value, from, to, { ...page, opensItself: closed })).toBe('closed');
  expect(movePageHead(value, from, to, { ...page, opensItself: open })).toBe(to === 'head' ? 'auto' : 'closed');
});

it('starts the line of a live page closed over an opened, unused head', () => {
  const live = { editor: true, workspacePage: false, opensItself: closed };
  expect(movePageHead('open', 'head', 'line', live)).toBe('closed');
  expect(movePageHead('used', 'head', 'line', live)).toBe('kept');
});

it('carries page conditions in use, and nothing else, from a flow page to the line', () => {
  const live = { editor: true, workspacePage: false, opensItself: open };
  expect((['closed', 'used', 'kept', 'pinned'] as const).map(value => movePageHead(value, 'flow', 'line', live))).toEqual(['closed', 'kept', 'kept', 'pinned']);
});

it('opens by itself in the head only', () => {
  expect((['head', 'row', 'line', 'flow', null] as const).map(place => arrivePageHead(place, open))).toEqual(['auto', 'closed', 'closed', 'closed', 'closed']);
});

it('counts use only for an open head, and unpins to the editor of the place', () => {
  expect((['auto', 'open', 'kept', 'pinned'] as const).map(value => actOnPageHead(value, 'use', 'head'))).toEqual(['used', 'used', 'kept', 'pinned']);
  expect(actOnPageHead('open', 'use', 'line')).toBe('open');
  expect((['closed', 'kept', 'pinned'] as const).map(value => actOnPageHead(value, 'use', 'flow'))).toEqual(['used', 'kept', 'pinned']);
  expect((['head', 'row', 'line'] as const).map(place => actOnPageHead('pinned', 'unpin', place))).toEqual(['kept', 'open', 'open']);
});
