import { Component, useContext, useInsertionEffect, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { programmaticFocus } from './programmaticFocus';

type Offset = { top: number; left: number };
type Container = { node: HTMLElement; offsets: Map<Element, Offset> };
type Props = {
  structure: string;
  parking: RefObject<HTMLDivElement | null>;
  slot: (key: string) => HTMLElement | undefined;
  panels: ReadonlyMap<string, { slot: string; body: ReactNode; groupHidden?: boolean }>;
};
type State = { containers: Map<string, Container> };

const containersByNode = new WeakMap<Element, Container>();
const blockedSlot = '[data-dock-parking], [data-dock-group][hidden]';

function hasSavedOffset(element: Element) {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (containersByNode.get(node)?.offsets.has(element)) return true;
  }
  return false;
}

function readOffsets({ node, offsets }: Container) {
  for (const element of [node, ...node.querySelectorAll('*')]) {
    const top = element.scrollTop;
    const left = element.scrollLeft;
    // A nested dock can have saved an offset already in its own snapshot.
    if ((top || left) && !element.closest(blockedSlot) && !hasSavedOffset(element)) offsets.set(element, { top, left });
  }
}

function waitingContainer(element: Element, owner: Container) {
  // Start at the outermost blocking slot. Its dock will reconsider any deeper
  // slots once it places or reveals this container.
  let waiting: Container | undefined;
  for (let node: Element | null = element; node && node !== owner.node; node = node.parentElement) {
    const container = containersByNode.get(node);
    const parent = node.parentElement;
    if (container && (parent?.hasAttribute('data-dock-parking') || parent?.parentElement?.matches('[data-dock-group][hidden]'))) {
      waiting = container;
    }
  }
  return waiting;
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
      return [id, { node, offsets: new Map() }];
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
      const willHide = this.props.panels.get(id)?.groupHidden && !previous.panels.get(id)?.groupHidden;
      if ((structureChanged || willHide) && node.getClientRects().length) readOffsets(container);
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
      if (destination && node.parentElement !== destination) move(node, destination);
    }

    const ready = [...containers.values()].filter(({ node, offsets }) => offsets.size && !node.hidden && node.getClientRects().length);
    for (const container of ready) {
      for (const [element, offset] of container.offsets) {
        if (!container.node.contains(element)) continue;
        const waiting = waitingContainer(element, container);
        if (waiting) waiting.offsets.set(element, offset);
        else if (typeof element.scrollTo === 'function') element.scrollTo({ ...offset, behavior: 'instant' });
        else {
          element.scrollTop = offset.top;
          element.scrollLeft = offset.left;
        }
      }
      container.offsets.clear();
    }
    const focus = this.focus;
    this.focus = undefined;
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && focus.ownerDocument.activeElement === focus.ownerDocument.body) {
      programmaticFocus(() => focus.focus({ preventScroll: true }), 'recovery');
    }
  };

  override render() {
    return <><PlacePanels place={this.place} />{[...this.state.containers].map(([id, container]) =>
      createPortal(<PortalBody container={container}>{this.props.panels.get(id)?.body}</PortalBody>, container.node, id))}</>;
  }
}

function PlacePanels({ place }: { place: () => void }) {
  // An enclosing panel can reveal held offsets without changing this dock's drawing.
  useContext(WorkspacePanelVisibleContext);
  // This sibling runs before the layout effects inside every portal.
  useLayoutEffect(place);
  return null;
}

function PortalBody({ container, children }: { container: Container; children: ReactNode }) {
  // The container survives StrictMode layout-effect replay and goes with the portal on deletion.
  useInsertionEffect(() => {
    const { node } = container;
    containersByNode.set(node, container);
    return () => {
      containersByNode.delete(node);
      node.remove();
    };
  }, [container]);
  return children;
}
