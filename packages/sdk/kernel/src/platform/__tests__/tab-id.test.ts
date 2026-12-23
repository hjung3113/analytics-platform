import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '../../testing';
import { hasSeveralTabs, keepWindowTab, openingTab } from '../tab-id';

const windowTabId = (userId: string) => openingTab(userId, '/mars/editor', false);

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

  it('starts in the tab the window showed only at its address once there are several, else in a new one that it then keeps', () => {
    keepWindowTab('u4', 'b', '/mars/editor?v=1&q=x');
    expect(openingTab('u4', '/mars/editor?v=1&q=x', false)).toBe('b');
    const linked = openingTab('u4', '/mars/other', false);
    expect(linked).not.toBe('b');
    expect([openingTab('u4', '/mars/other', false), hasSeveralTabs('u4')]).toEqual([linked, true]);
    expect(openingTab('u4', '/mars/other', true)).not.toBe(linked);
  });

  it('starts in its one tab at any address again after the others were closed', () => {
    keepWindowTab('u5', 'b', '/mars/editor');
    keepWindowTab('u5', 'a', null);
    expect([openingTab('u5', '/mars/other', false), hasSeveralTabs('u5')]).toEqual(['a', false]);
    expect(sessionStorage.getItem('platform:tab:u5')).toBe('a');
  });

  it('keeps several tabs for the document where sessionStorage is blocked', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new DOMException('blocked', 'SecurityError'); } });
    keepWindowTab('u6', 'b', '/mars/editor');
    expect([hasSeveralTabs('u6'), openingTab('u6', '/mars/editor', false)]).toEqual([true, 'b']);
  });
});
