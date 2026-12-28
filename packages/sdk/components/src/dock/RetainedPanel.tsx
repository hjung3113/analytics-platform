import { Component, useInsertionEffect, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { programmaticFocus } from './programmaticFocus';

type Offset = { top: number; left: number };
type ReadyOffset = { element: Element; offset?: Offset };
type Container = { node: HTMLElement; needsRestore: boolean };
type Props = {
  structure: string;
  parking: RefObject<HTMLDivElement | null>;
  slot: (key: string) => HTMLElement | undefined;
  panels: ReadonlyMap<string, { slot: string; body: ReactNode; groupHidden?: boolean }>;
};
type State = { containers: Map<string, Container> };

const heldOffsets = new WeakMap<Element, Offset>();
const blockedSlot = '[data-dock-parking], [hidden]';
let holdObserver: ResizeObserver | undefined;

function hasLayout(element: Element) {
  return !element.closest(blockedSlot) && element.getClientRects().length > 0;
}

function readOffsets(node: HTMLElement) {
  for (const element of [node, ...node.querySelectorAll('*')]) {
    const top = element.scrollTop;
    const left = element.scrollLeft;
    if ((top || left) && hasLayout(element)) heldOffsets.set(element, { top, left });
  }
}

function endHolds(ready: ReadyOffset[]) {
  for (const { element, offset } of ready) {
    heldOffsets.delete(element);
    holdObserver?.unobserve(element);
    if (!offset) continue;
    if (typeof element.scrollTo === 'function') element.scrollTo({ ...offset, behavior: 'instant' });
    else {
      element.scrollTop = offset.top;
      element.scrollLeft = offset.left;
    }
  }
}

function watchHold(element: Element) {
  if (typeof ResizeObserver === 'undefined') return;
  holdObserver ??= new ResizeObserver(entries => {
    const ready: ReadyOffset[] = [];
    for (const { target } of entries) {
      const offset = heldOffsets.get(target);
      if (!offset || !hasLayout(target)) continue;
      ready.push({ element: target, offset: target.scrollTop || target.scrollLeft ? undefined : offset });
    }
    endHolds(ready);
  });
  // The whole box: one that scrolls in its padding alone has a content area of 0x0, shown or not.
  holdObserver.observe(element, { box: 'border-box' });
}

function supportsMoveBefore(target: HTMLElement): target is HTMLElement & { moveBefore(node: Node, before: Node | null): void } {
  return 'moveBefore' in target && typeof target.moveBefore === 'function';
}

function move(node: HTMLElement, target: HTMLElement) {
  if (node.isConnected && supportsMoveBefore(target)) target.moveBefore(node, null);
  else target.append(node);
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
      return [id, { node, needsRestore: false }];
    })) };
  }

  override getSnapshotBeforeUpdate(previous: Props) {
    const parking = this.props.parking.current;
    if (!parking) return null;
    const structureChanged = previous.structure !== this.props.structure;
    const moving: Container[] = [];
    for (const [id, container] of this.state.containers) {
      const { node } = container;
      if (!node.isConnected || node.parentElement === parking) continue;
      if (structureChanged) moving.push(container);
      const wasHidden = previous.panels.get(id)?.groupHidden;
      const groupHidden = this.props.panels.get(id)?.groupHidden;
      if (wasHidden && !groupHidden) container.needsRestore = true;
      if (structureChanged || (groupHidden && !wasHidden)) {
        // Even if this panel had no offset to save, it can reveal one held by a nested box.
        container.needsRestore = true;
        if (hasLayout(node)) readOffsets(node);
      }
    }
    if (moving.length && !supportsMoveBefore(parking)) {
      const active = parking.ownerDocument.activeElement;
      if (active instanceof HTMLElement && moving.some(({ node }) => node.contains(active))) this.focus = active;
    }
    for (const { node } of moving) move(node, parking);
    return null;
  }

  // React pairs the snapshot with this lifecycle. The preceding portal sibling handles placement.
  override componentDidUpdate() {}

  private place = () => {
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
        if (node.isConnected) container.needsRestore = true;
        move(node, destination);
      }
    }

    const ready: ReadyOffset[] = [];
    for (const container of containers.values()) {
      if (!container.needsRestore) continue;
      const { node } = container;
      container.needsRestore = false;
      for (const element of [node, ...node.querySelectorAll('*')]) {
        const offset = heldOffsets.get(element);
        if (!offset) continue;
        if (hasLayout(element)) ready.push({ element, offset });
        else watchHold(element);
      }
    }
    endHolds(ready);
    const focus = this.focus;
    this.focus = undefined;
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && focus.ownerDocument.activeElement === focus.ownerDocument.body) {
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
  useInsertionEffect(() => () => node.remove(), [node]);
  return children;
}
