import type { PaneScreen } from '@ap/kernel/host';
import { describe, expect, it } from 'vitest';
import { groupsOf } from '../../board/boardDockTree';
import { MAX_GROUPS, MAX_TABS, type LayoutNode } from '../../board/boardModel';
import { screensOf, showTab, startTabs, type LiveTabs } from '../liveTabs';

const screen = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const tabOf = (doc: LiveTabs, id = 'a') => doc.board.sheets.find(s => s.id === id)!;
const treeIds = (tree: LayoutNode) => groupsOf(tree).flatMap(g => g.panes);

describe('showTab with three to eight screens (#4523)', () => {
  it('assigns each side screen its id, keeps a closed side pane empty in place, and restores it on Back', () => {
    let doc = startTabs(null, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')], sideIds: ['s1', 's2'] });
    const sheet3 = tabOf(doc);
    expect(sheet3.panes.map(p => [p.id, p.screen?.menuId])).toEqual([[sheet3.panes[0].id, 'm0'], ['s1', 'm1'], ['s2', 'm2']]);
    const treeBefore = sheet3.tree;

    // Close s1 -> s1 stays as an empty pane in the same tree place
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m2')], sideIds: ['s2'] });
    const [closedId] = ['s1'];
    expect(tabOf(doc).panes.find(p => p.id === closedId)?.screen).toBeNull();
    expect(tabOf(doc).tree).toEqual(treeBefore);
    expect(screensOf(tabOf(doc)).map(s => s.menuId)).toEqual(['m0', 'm2']);

    // Close s2 too -> only first screen left, empty panes stay
    doc = showTab(doc, { tab: 'a', screens: [screen('m0')] });
    expect(screensOf(tabOf(doc)).map(s => s.menuId)).toEqual(['m0']);
    expect(tabOf(doc).panes).toHaveLength(3);

    // Come back to s1 and s2 -> same ids, same tree
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')], sideIds: ['s1', 's2'] });
    expect(tabOf(doc).tree).toEqual(treeBefore);
    expect(screensOf(tabOf(doc)).map(s => s.menuId)).toEqual(['m0', 'm1', 'm2']);
  });

  it('adds a new side pane using addPane rules (splits up to MAX_GROUPS, then tabs) and keeps it on Back/Forward', () => {
    let doc = startTabs(null, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')], sideIds: ['s1', 's2'] });
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2'), screen('m3')], sideIds: ['s1', 's2', 's3'] });
    expect(groupsOf(tabOf(doc).tree)).toHaveLength(MAX_GROUPS);
    expect(treeIds(tabOf(doc).tree)).toContain('s3');

    // Fifth pane goes into an existing group (groups stay <= MAX_GROUPS) and board version becomes 3
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2'), screen('m3'), screen('m4')], sideIds: ['s1', 's2', 's3', 's4'] });
    expect(groupsOf(tabOf(doc).tree)).toHaveLength(MAX_GROUPS);
    expect(doc.board.v).toBe(3);
    const treeWithFive = tabOf(doc).tree;

    // Back (without s4), then Forward (with s4) -> exact same tree
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2'), screen('m3')], sideIds: ['s1', 's2', 's3'] });
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2'), screen('m3'), screen('m4')], sideIds: ['s1', 's2', 's3', 's4'] });
    expect(tabOf(doc).tree).toEqual(treeWithFive);
  });

  it('updates only the first screen on a main edit and keeps side panes and tree intact', () => {
    let doc = startTabs(null, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')], sideIds: ['s1', 's2'] });
    const treeBefore = tabOf(doc).tree;
    doc = showTab(doc, { tab: 'a', screens: [screen('m9', '?q=1'), screen('m1'), screen('m2')], sideIds: ['s1', 's2'] });
    expect(tabOf(doc).panes[0].screen).toEqual(screen('m9', '?q=1'));
    expect(tabOf(doc).panes[0].previous).toEqual(screen('m0'));
    expect(tabOf(doc).tree).toEqual(treeBefore);
  });

  it('evicts the oldest empty pane when at MAX_TABS and a new side id arrives', () => {
    const allIds = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];
    const allScreens = [screen('m0'), ...allIds.map(id => screen(id))];
    let doc = startTabs(null, { tab: 'a', screens: allScreens, sideIds: allIds });
    expect(tabOf(doc).panes).toHaveLength(MAX_TABS);

    // Close s5 first (oldest empty), then close s2 (newer empty)
    const withoutS5 = allIds.filter(id => id !== 's5');
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), ...withoutS5.map(id => screen(id))], sideIds: withoutS5 });
    const withoutS5S2 = withoutS5.filter(id => id !== 's2');
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), ...withoutS5S2.map(id => screen(id))], sideIds: withoutS5S2 });
    expect(tabOf(doc).panes).toHaveLength(MAX_TABS);

    // Now add s8 -> s5 (oldest empty) is evicted, s2 stays empty in place!
    const withS8 = [...withoutS5S2, 's8'];
    doc = showTab(doc, { tab: 'a', screens: [screen('m0'), ...withS8.map(id => screen(id))], sideIds: withS8 });
    const paneIds = tabOf(doc).panes.map(p => p.id);
    expect(paneIds).toHaveLength(MAX_TABS);
    expect(paneIds).not.toContain('s5');
    expect(paneIds).toContain('s2');
    expect(paneIds).toContain('s8');
    const keptEmptyId = allIds[1];
    expect(tabOf(doc).panes.find(p => p.id === keptEmptyId)?.screen).toBeNull();
  });

  it('reads an entry without sideIds as side, side-2, … as an older build wrote it', () => {
    const doc = startTabs(null, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')] });
    expect(tabOf(doc).panes.slice(1).map(p => p.id)).toEqual(['side', 'side-2']);
    expect(showTab(doc, { tab: 'a', screens: [screen('m0'), screen('m1'), screen('m2')] })).toBe(doc);
  });
});
