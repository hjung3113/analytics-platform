import type { DragPoint } from '../workspace/usePointerDrag';
import { DOCK_EDGE_BAND, DOCK_CONTENT_BAND } from './dockPresentation';
import type { DockDrop, DockEdit } from './dockTypes';

export type MoveEdit = Extract<DockEdit, { kind: 'drop' }>;
export type Point = { x: number; y: number };
export type MoveBox = Point & { width: number; height: number };
export type TabBox = { id: string; box: MoveBox };
export type GroupBox = { box: MoveBox; header: MoveBox; tabs: TabBox[]; clip?: MoveBox };
export type MoveGeometry = { bounds: MoveBox; groups: GroupBox[]; floating: MoveBox[] };

export const DOCK_MOVE_TAB = '[role="tab"][data-tab-panel-id]';
export const DOCK_MOVE_POSITIONS = ['left', 'right', 'top', 'bottom', 'center'] as const;
const CAPTION_GAP = 6;

export function ownedDockElements(root: HTMLElement, selector: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter(element => element.closest('[data-dock-layout]') === root);
}

export function dockTabChoice(target: EventTarget | null, root: HTMLElement | null) {
  if (!(target instanceof Element) || target.closest('[data-dock-layout]') !== root
    || target.closest('button, a, input, [data-dock-tab-action]')) return null;
  return target.closest<HTMLElement>(DOCK_MOVE_TAB);
}

export function movableDockTab(target: EventTarget | null, root: HTMLElement | null) {
  const tab = dockTabChoice(target, root);
  return tab && !tab.closest('[data-dock-floating]') ? tab : null;
}

export function dockTabById(root: HTMLElement, panelId: string) {
  return ownedDockElements(root, DOCK_MOVE_TAB).find(tab => tab.dataset.tabPanelId === panelId);
}

export const boxOf = (element: HTMLElement): MoveBox => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x, y, width, height };
};

export function dockLineClip(root: HTMLElement, element: Element | null): MoveBox | undefined {
  const line = element?.closest<HTMLElement>('[data-dock-scrolls]');
  if (!line || line.closest('[data-dock-layout]') !== root) return;
  const rect = line.getBoundingClientRect();
  return { x: rect.left + line.clientLeft, y: rect.top + line.clientTop, width: line.clientWidth, height: line.clientHeight };
}

export function landingClip(box: MoveBox, clip: MoveBox | undefined): string {
  if (!clip) return '';
  const insets = [clip.y - box.y, box.x + box.width - clip.x - clip.width, box.y + box.height - clip.y - clip.height, clip.x - box.x];
  return insets.some(value => value > 0) ? `inset(${insets.map(value => `${Math.max(0, value)}px`).join(' ')})` : '';
}

export const offsetFrom = (to: Point, from: Point): Point => ({ x: to.x - from.x, y: to.y - from.y });
export const pointerPoint = ({ clientX, clientY }: DragPoint): Point => ({ x: clientX, y: clientY });

export function landingCaption(landing: MoveBox, pickup: MoveBox, viewport: MoveBox, size: Pick<MoveBox, 'width' | 'height'>): Point {
  const center = { x: landing.x + (landing.width - size.width) / 2, y: landing.y + (landing.height - size.height) / 2 };
  const nearest = (box: MoveBox) => {
    const left = box.x + CAPTION_GAP;
    const top = box.y + CAPTION_GAP;
    const right = box.x + box.width - CAPTION_GAP;
    const bottom = box.y + box.height - CAPTION_GAP;
    const spaces = [
      { left, top, right, bottom: Math.min(bottom, pickup.y - CAPTION_GAP) },
      { left, top: Math.max(top, pickup.y + pickup.height + CAPTION_GAP), right, bottom },
      { left, top, right: Math.min(right, pickup.x - CAPTION_GAP), bottom },
      { left: Math.max(left, pickup.x + pickup.width + CAPTION_GAP), top, right, bottom },
    ];
    let best: { point: Point; distance: number } | undefined;
    for (const space of spaces) {
      if (space.right - space.left < size.width || space.bottom - space.top < size.height) continue;
      const x = Math.max(space.left, Math.min(center.x, space.right - size.width));
      const y = Math.max(space.top, Math.min(center.y, space.bottom - size.height));
      const distance = Math.hypot(x - center.x, y - center.y);
      if (!best || distance < best.distance) best = { point: { x, y }, distance };
    }
    return best?.point;
  };
  return nearest(landing) ?? nearest(viewport) ?? center;
}

const contains = (box: MoveBox, point: Point) => point.x >= box.x && point.x < box.x + box.width
  && point.y >= box.y && point.y < box.y + box.height;

export const groupAt = <Group extends GroupBox>(point: Point, groups: readonly Group[]) =>
  groups.find(group => contains(group.box, point) && (!group.clip || contains(group.clip, point)));

function sideAt(point: Point, box: MoveBox, band: { width: number; height: number }): Exclude<DockDrop['position'], 'center'> | undefined {
  const { x, y } = offsetFrom(point, box);
  if (x < band.width) return 'left';
  if (x > box.width - band.width) return 'right';
  if (y < band.height) return 'top';
  if (y > box.height - band.height) return 'bottom';
}

export function moveTarget(point: Point, geometry: MoveGeometry, id: string, judge?: (drop: DockDrop) => boolean) {
  if (!contains(geometry.bounds, point) || geometry.floating.some(box => contains(box, point))) return null;
  const recipient = groupAt(point, geometry.groups);
  const header = recipient && contains(recipient.header, point);
  const overTab = header && recipient.tabs.some(tab => contains(tab.box, point));
  const edge = DOCK_EDGE_BAND;
  const outer = overTab ? undefined : sideAt(point, geometry.bounds, { width: edge, height: edge });
  const ids = recipient?.tabs.map(tab => tab.id) ?? [];
  const anchor = ids.find(panel => panel !== id);
  if (!outer && !recipient) return null;

  const contentY = recipient ? recipient.header.y + recipient.header.height : 0;
  const content = recipient && { ...recipient.box, y: contentY, height: recipient.box.y + recipient.box.height - contentY };
  const inner = content && !header ? sideAt(point, content, {
    width: content.width * DOCK_CONTENT_BAND, height: content.height * DOCK_CONTENT_BAND,
  }) : undefined;
  const position: DockDrop['position'] = outer ?? inner ?? 'center';
  const target = outer ? { root: outer } : anchor && { panelId: anchor, position };
  if (!target) return null;
  if (judge && !judge({ panelId: id, targetGroupPanelIds: outer ? [] : ids, position })) return null;

  const otherTabs = recipient?.tabs.filter(tab => tab.id !== id) ?? [];
  const before = otherTabs.findIndex(({ box }) => point.x < box.x + box.width / 2);
  const tabIndex = !outer && header ? (before === -1 ? otherTabs.length : before) : undefined;
  const oldIndex = ids.indexOf(id);
  if (!outer && oldIndex >= 0 && position === 'center' && (tabIndex === undefined || tabIndex === oldIndex)) return null;
  const edit: MoveEdit = { kind: 'drop', panels: [id], whole: false, target, ...(tabIndex !== undefined && { tabIndex }) };
  return { edit, position, clip: outer ? undefined : recipient?.clip };
}
