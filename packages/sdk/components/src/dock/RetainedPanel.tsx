import { Component, useContext, useInsertionEffect, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { programmaticFocus } from './programmaticFocus';

type Offset = { element: Element; top: number; left: number };
type Container = { node: HTMLElement; offsets?: Offset[] };
type Props = {
  structure: string;
  parking: RefObject<HTMLDivElement | null>;
  slot: (key: string) => HTMLElement | undefined;
  panels: ReadonlyMap<string, { slot: string; body: ReactNode }>;
};
type State = { containers: Map<string, Container> };

function readOffsets(node: HTMLElement) {
  const offsets: Offset[] = [];
  for (const element of [node, ...node.querySelectorAll('*')]) {
    const top = element.scrollTop;
    const left = element.scrollLeft;
    // A nested dock that is itself changing has already parked its own content.
    if ((top || left) && !element.closest('[data-dock-parking]')) offsets.push({ element, top, left });
  }
  return offsets.length ? offsets : undefined;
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
      return [id, { node }];
    })) };
  }

  override getSnapshotBeforeUpdate(previous: Props) {
    const parking = this.props.parking.current;
    if (previous.structure === this.props.structure || !parking) return null;
    const moving = [...this.state.containers.values()].filter(({ node }) => node.isConnected && node.parentElement !== parking);
    const active = parking.ownerDocument.activeElement;
    if (!supportsMoveBefore(parking) && active instanceof HTMLElement && moving.some(({ node }) => node.contains(active))) {
      this.focus = active;
    }
    for (const container of moving) {
      if (container.node.getClientRects().length) container.offsets = readOffsets(container.node);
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

    const ready = [...containers.values()].filter(({ node, offsets }) => offsets && !node.hidden && node.getClientRects().length);
    for (const container of ready) {
      for (const { element, top, left } of container.offsets ?? []) {
        if (!container.node.contains(element)) continue;
        if (typeof element.scrollTo === 'function') element.scrollTo({ top, left, behavior: 'instant' });
        else {
          element.scrollTop = top;
          element.scrollLeft = left;
        }
      }
      container.offsets = undefined;
    }
    const focus = this.focus;
    this.focus = undefined;
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && focus.ownerDocument.activeElement === focus.ownerDocument.body) {
      programmaticFocus(() => focus.focus({ preventScroll: true }), 'recovery');
    }
  };

  override render() {
    return <><PlacePanels place={this.place} />{[...this.state.containers].map(([id, { node }]) =>
      createPortal(<PortalBody node={node}>{this.props.panels.get(id)?.body}</PortalBody>, node, id))}</>;
  }
}

function PlacePanels({ place }: { place: () => void }) {
  // An enclosing panel can reveal held offsets without changing this dock's drawing.
  useContext(WorkspacePanelVisibleContext);
  // This sibling runs before the layout effects inside every portal.
  useLayoutEffect(place);
  return null;
}

function PortalBody({ node, children }: { node: HTMLElement; children: ReactNode }) {
  // The container survives StrictMode layout-effect replay and goes with the portal on deletion.
  useInsertionEffect(() => () => { node.remove(); }, [node]);
  return children;
}
