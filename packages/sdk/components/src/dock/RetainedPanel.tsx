import { Component, useInsertionEffect, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { isFocusUnclaimed } from '@ap/ui';
import { programmaticFocus } from './programmaticFocus';

type Offset = { top: number; left: number };
type ReadyOffset = { element: Element; offset: Offset };
type Container = { node: HTMLElement; needsOffsetPass: boolean };
type Props = {
  floatingSlots?: readonly string[];
  parking: RefObject<HTMLDivElement | null>;
  slot: (key: string) => HTMLElement | undefined;
  panels: ReadonlyMap<string, { slot: string; body: ReactNode; groupHidden?: boolean }>;
};
type State = { containers: Map<string, Container> };

const heldOffsets = new WeakMap<Element, Offset>();
const dockHidden = '[data-dock-parking], [data-dock-group][hidden]';

function hasLayout(element: Element) {
  return !element.closest('[data-dock-parking], [hidden]') && element.getClientRects().length > 0;
}

function readOffsets(node: HTMLElement) {
  for (const element of [node, ...node.querySelectorAll('*')]) {
    const top = element.scrollTop;
    const left = element.scrollLeft;
    const scrolled = top !== 0 || left !== 0;
    // What a box in sight shows is its place, the top too.
    if (!(scrolled || heldOffsets.has(element)) || !hasLayout(element)) continue;
    if (scrolled) heldOffsets.set(element, { top, left });
    else heldOffsets.delete(element);
  }
}

function clearOffsets(node: HTMLElement) {
  // Walk once without materializing a live indexed collection.
  const elements = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
  heldOffsets.delete(node);
  for (let element = elements.nextNode(); element; element = elements.nextNode()) heldOffsets.delete(element as Element);
}

function supportsMoveBefore(target: HTMLElement): target is HTMLElement & { moveBefore(node: Node, before: Node | null): void } {
  return 'moveBefore' in target && typeof target.moveBefore === 'function';
}

function move(node: HTMLElement, target: HTMLElement) {
  if (node.isConnected && supportsMoveBefore(target)) target.moveBefore(node, null);
  else target.append(node);
}

function movedFloatingSlots(previous?: readonly string[], next?: readonly string[]) {
  if (!previous?.length || !next?.length || previous === next) return;
  const oldIndices = new Map(previous.map((key, index) => [key, index]));
  const moved = new Set<string>();
  let lastPlacedIndex = -1;
  // React moves a keyed sibling when it falls behind a retained sibling already placed.
  for (const key of next) {
    const index = oldIndices.get(key);
    if (index === undefined) continue;
    if (index < lastPlacedIndex) moved.add(key);
    else lastPlacedIndex = index;
  }
  return moved;
}

/** The dock owns its portals while the drawing replaces or moves their slots. */
export class RetainedPanels extends Component<Props, State> {
  state: State = { containers: new Map() };
  private focus: HTMLElement | undefined;

  static getDerivedStateFromProps({ panels }: Props, { containers }: State): State | null {
    if (containers.size === panels.size && [...panels.keys()].every(id => containers.has(id))) return null;
    return { containers: new Map([...panels.keys()].map(id => {
      const existing = containers.get(id);
      if (existing) return [id, existing];
      const node = document.createElement('div');
      node.className = 'dv-render-overlay';
      return [id, { node, needsOffsetPass: false }];
    })) };
  }

  override getSnapshotBeforeUpdate(previous: Props) {
    const parking = this.props.parking.current;
    if (!parking) return null;
    const movedSlots = movedFloatingSlots(previous.floatingSlots, this.props.floatingSlots);
    const moving: HTMLElement[] = [];
    try {
      for (const [id, container] of this.state.containers) {
        const { node } = container;
        if (!node.isConnected || node.parentElement === parking) continue;
        const oldPanel = previous.panels.get(id);
        const panel = this.props.panels.get(id);
        const shouldMove = oldPanel?.slot !== panel?.slot || (panel && movedSlots?.has(panel.slot));
        if (shouldMove) moving.push(node);
        const groupHidden = Boolean(panel?.groupHidden);
        if (!shouldMove && Boolean(oldPanel?.groupHidden) === groupHidden) continue;
        container.needsOffsetPass = true;
        if ((shouldMove || groupHidden) && hasLayout(node)) readOffsets(node);
      }
      const ownerDocument = parking.ownerDocument;
      if (moving.length && !supportsMoveBefore(parking)) {
        const active = ownerDocument.activeElement;
        if (active instanceof HTMLElement && moving.some(node => node.contains(active))) this.focus = active;
      }
      for (const node of moving) move(node, parking);
    } catch (error) {
      this.clearHolds();
      throw error;
    }
    return null;
  }

  // React pairs the snapshot with this lifecycle. The preceding portal sibling handles placement.
  override componentDidUpdate() {}

  private clearHolds() {
    this.focus = undefined;
    for (const { node } of this.state.containers.values()) clearOffsets(node);
  }

  private placeAndEndHolds(ready: ReadyOffset[]) {
    const { parking, panels, slot } = this.props;
    const { containers } = this.state;
    for (const [id, container] of containers) {
      const { node } = container;
      const panel = panels.get(id);
      const target = panel && slot(panel.slot);
      const hidden = !target;
      if (node.hidden !== hidden) {
        node.hidden = hidden;
        node.inert = hidden;
      }
      const destination = target ?? parking.current;
      if (destination && node.parentElement !== destination) {
        if (node.isConnected) container.needsOffsetPass = true;
        move(node, destination);
      }
    }

    for (const container of containers.values()) {
      if (!container.needsOffsetPass) continue;
      const { node } = container;
      container.needsOffsetPass = false;
      for (const element of [node, ...node.querySelectorAll('*')]) {
        const offset = heldOffsets.get(element);
        if (!offset || element.closest(dockHidden)) continue;
        // End the hold even if something outside the dock still hides the box.
        heldOffsets.delete(element);
        if (hasLayout(element)) ready.push({ element, offset });
      }
    }
  }

  private place = () => {
    const ready: ReadyOffset[] = [];
    try {
      this.placeAndEndHolds(ready);
    } catch (error) {
      this.clearHolds();
      throw error;
    }
    // All eligible holds have ended before the first scroll write, which can throw.
    for (const { element, offset } of ready) {
      if (typeof element.scrollTo === 'function') element.scrollTo({ ...offset, behavior: 'instant' });
      else {
        element.scrollTop = offset.top;
        element.scrollLeft = offset.left;
      }
    }
    const focus = this.focus;
    this.focus = undefined;
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && isFocusUnclaimed(focus.ownerDocument)) {
      programmaticFocus(() => focus.focus({ preventScroll: true }), 'recovery');
    }
  };

  override render() {
    return <><PlacePanels place={this.place} />{[...this.state.containers].map(([id, container]) =>
      createPortal(<PortalBody node={container.node}>{this.props.panels.get(id)?.body}</PortalBody>, container.node, id))}</>;
  }
}

function PlacePanels({ place }: { place: () => void }) {
  // This sibling runs before the layout effects inside every portal.
  useLayoutEffect(place);
  return null;
}

function PortalBody({ node, children }: { node: HTMLElement; children: ReactNode }) {
  // The container survives StrictMode layout-effect replay and goes with the portal on deletion.
  useInsertionEffect(() => () => {
    clearOffsets(node);
    node.remove();
  }, [node]);
  return children;
}
