import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '../../testing';
import { windowTabId } from '../tab-id';

beforeEach(() => { vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the live tab id of a window (#4523)', () => {
  it('gives each person their own id and keeps it for the window', () => {
    const mine = windowTabId('u1');
    const theirs = windowTabId('u2');
    expect(mine).not.toBe('');
    expect(theirs).not.toBe(mine);
    expect([windowTabId('u1'), windowTabId('u2')]).toEqual([mine, theirs]);
    expect([sessionStorage.getItem('platform:tab:u1'), sessionStorage.getItem('platform:tab:u2')]).toEqual([mine, theirs]);
  });

  it('keeps the id a person came with when the storage is cleared under the document', () => {
    sessionStorage.setItem('platform:tab:u3', 't-held');
    expect(windowTabId('u3')).toBe('t-held');
    sessionStorage.clear();
    expect(windowTabId('u3')).toBe('t-held');
  });

  it('still names a tab when sessionStorage is blocked', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new DOMException('blocked', 'SecurityError'); },
      setItem: () => { throw new DOMException('blocked', 'SecurityError'); },
    });
    const held = windowTabId('u1');
    expect(held).not.toBe('');
    expect(windowTabId('u1')).toBe(held);
  });
});
