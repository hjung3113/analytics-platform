import { act } from '@testing-library/react';
import { vi } from 'vitest';

export type HistoryCall = ['push' | 'replace', string, unknown] | ['go', number];
export type HistoryEntry = { href: string; state: unknown };

/** A browser history a test moves by hand: `go` waits for `flush`, and the next push, replace or `go` can be refused as a rate-limited browser does. */
export function historyStack(start: string, state: unknown) {
  const place = window.history.replaceState.bind(window.history);
  const stack: HistoryEntry[] = [{ href: start, state }];
  const calls: HistoryCall[] = [];
  const queued: number[] = [];
  let cursor = 0;
  let fail = false;
  let failPush = false;
  let failReplace = false;
  place(state, '', start);
  function move(delta: number) {
    const destination = stack[cursor + delta];
    // A browser ignores a distance that leaves its history.
    if (!destination) return;
    cursor += delta;
    place(destination.state, '', destination.href);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  vi.spyOn(window.history, 'pushState').mockImplementation((state, _, href) => {
    const next = String(href);
    calls.push(['push', next, state]);
    if (failPush) {
      failPush = false;
      throw new DOMException('rate', 'SecurityError');
    }
    stack.splice(++cursor, stack.length, { href: next, state });
    place(state, '', next);
  });
  vi.spyOn(window.history, 'replaceState').mockImplementation((state, _, href) => {
    const next = String(href);
    calls.push(['replace', next, state]);
    if (failReplace) {
      failReplace = false;
      throw new DOMException('rate', 'SecurityError');
    }
    stack[cursor] = { href: next, state };
    place(state, '', next);
  });
  vi.spyOn(window.history, 'go').mockImplementation((delta = 0) => {
    calls.push(['go', delta]);
    if (fail) {
      fail = false;
      throw new DOMException('rate', 'SecurityError');
    }
    queued.push(delta);
  });
  return {
    calls,
    stack,
    cursor: () => cursor,
    pop: (delta: number) => act(() => move(delta)),
    flush: () => { while (queued.length) act(() => move(queued.shift() ?? 0)); },
    failNextGo: () => { fail = true; },
    failNextPush: () => { failPush = true; },
    failNextReplace: () => { failReplace = true; },
    /** No refusal was used by what ran since. */
    clearFailures: () => { fail = false; failPush = false; failReplace = false; },
    coalesce: () => {
      const delta = queued.at(-1) ?? 0;
      queued.length = 0;
      act(() => move(delta));
    },
    foreign: (entry: HistoryEntry) => { stack.splice(cursor + 1, stack.length, entry); },
  };
}
