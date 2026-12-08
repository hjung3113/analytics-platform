// The rows an `attachment` evidence pointer cites (#3808 f): the server's `[<sheet>!]<from>[-<to>]` locator, worded per language.
import { describe, expect, it } from 'vitest';
import { parseRowSpan, rowSpanText } from '../itemModel';

describe('parseRowSpan', () => {
  it.each([
    ['3-7', { sheet: null, from: 3, to: 7 }],
    ['3', { sheet: null, from: 3, to: 3 }],
    ['Sheet1!3-7', { sheet: 'Sheet1', from: 3, to: 7 }],
    ['매출 2026!12', { sheet: '매출 2026', from: 12, to: 12 }],
  ])('reads %s', (locator, span) => {
    expect(parseRowSpan(locator)).toEqual(span);
  });

  it.each(['', '0', '7-3', '3-', '-3', 'a!b!3', '!3', 'L120-L148', '§4.2', '03-7'])('is null for %j, which is not a row span', locator => {
    expect(parseRowSpan(locator)).toBeNull();
  });
});

describe('rowSpanText', () => {
  it.each([
    ['Sheet1!3-7', 'Sheet1 · 3–7행', 'Sheet1 · rows 3–7'],
    ['3-7', '3–7행', 'rows 3–7'],
    ['3', '3행', 'row 3'],
    ['5-5', '5행', 'row 5'],
  ])('words %s', (locator, ko, en) => {
    expect(rowSpanText(parseRowSpan(locator)!)).toEqual({ ko, en });
  });
});
