import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '../../testing';
import { hasSeveralTabs, keepWindowTab, openingTab } from '../tab-id';

const at = (address: string) => (shown: string) => shown === address;
/** The tab a document starts in, once it is on the screen. */
const windowTabId = (userId: string) => {
  const tab = openingTab(userId, at('/mars/editor'));
  keepWindowTab(userId, tab, null);
  return tab;
};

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
    expect(sessionStorage.getItem('platform:tab:u3')).toBe('t-held');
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

  it('starts in the tab the window showed only at its address once there are several, else in a new one', () => {
    keepWindowTab('u4', 'b', '/mars/editor?v=1&q=x');
    expect(openingTab('u4', at('/mars/editor?v=1&q=x'))).toBe('b');
    expect(openingTab('u4', at('/mars/other'))).not.toBe('b');
  });

  it('keeps nothing until the tab it starts in is shown', () => {
    keepWindowTab('u7', 'b', '/mars/editor');
    openingTab('u7', at('/mars/other'));
    openingTab('u8', at('/mars/other'));
    expect([sessionStorage.getItem('platform:tab:u7'), sessionStorage.getItem('platform:tab-at:u7'), sessionStorage.getItem('platform:tab:u8')]).toEqual(['b', '/mars/editor', null]);
    expect(openingTab('u7', at('/mars/editor'))).toBe('b');
  });

  it('starts in its one tab at any address again after the others were closed', () => {
    keepWindowTab('u5', 'b', '/mars/editor');
    keepWindowTab('u5', 'a', null);
    expect([openingTab('u5', at('/mars/other')), hasSeveralTabs('u5')]).toEqual(['a', false]);
    expect(sessionStorage.getItem('platform:tab:u5')).toBe('a');
  });

  it('keeps several tabs for the document where sessionStorage is blocked', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new DOMException('blocked', 'SecurityError'); } });
    keepWindowTab('u6', 'b', '/mars/editor');
    expect([hasSeveralTabs('u6'), openingTab('u6', at('/mars/editor'))]).toEqual([true, 'b']);
  });
});
