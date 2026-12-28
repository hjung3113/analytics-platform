import { Component, useInsertionEffect, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { programmaticFocus } from './programmaticFocus';

type Position = { top: number; left: number };
type Offset = { element: Element; saved: Position; parked?: Position };

function position(element: Element): Position {
  return { top: element.scrollTop, left: element.scrollLeft };
}

function scrolledElements(node: HTMLElement): Offset[] {
  const offsets: Offset[] = [];
  for (const element of [node, ...node.querySelectorAll('*')]) {
    const saved = position(element);
    // A nested dock that is itself changing has already parked its own content.
    if ((saved.top || saved.left) && !element.closest('[data-dock-parking]')) offsets.push({ element, saved });
  }
  return offsets;
}

function supportsMoveBefore(target: HTMLElement): target is HTMLElement & { moveBefore(node: Node, before: Node | null): void } {
  return 'moveBefore' in target && typeof target.moveBefore === 'function';
}

function move(node: HTMLElement, target: HTMLElement) {
  if (node.isConnected && supportsMoveBefore(target)) target.moveBefore(node, null);
  else target.append(node);
}

type Props = {
  structure: string;
  visible: boolean;
  parking: RefObject<HTMLDivElement | null>;
  slot: () => HTMLElement | undefined;
  children: ReactNode;
};

/** A panel owns its portal container. The dock surface keeps it connected while React changes its slot. */
export class RetainedPanel extends Component<Props> {
  private readonly node = makeContainer();
  private offsets: Offset[] = [];
  private focus: HTMLElement | undefined;

  override getSnapshotBeforeUpdate(previous: Props) {
    const { structure, visible, parking } = this.props;
    const target = parking.current;
    const node = this.node;
    if (previous.structure === structure && previous.visible === visible) return null;
    if (!target || !node.isConnected || node.parentElement === target) return null;

    if (previous.visible) this.offsets = scrolledElements(node);
    if (!supportsMoveBefore(target)) this.rememberFocus();
    move(node, target);
    // A body can write scroll in mutation-phase cleanup, between parking and attaching.
    if (previous.visible && visible) {
      for (const offset of this.offsets) offset.parked = position(offset.element);
    }
    return null;
  }

  // Attach's layout effect runs before the portal body's layout effects.
  override componentDidUpdate() {}

  private rememberFocus() {
    const active = this.node.ownerDocument.activeElement;
    if (active instanceof HTMLElement && this.node.contains(active)) this.focus = active;
  }

  private attach = () => {
    const { slot, parking, visible } = this.props;
    const node = this.node;
    const target = slot();
    if (!target) {
      const park = parking.current;
      if (park && node.parentElement !== park) move(node, park);
      node.hidden = true;
      node.inert = true;
      this.focus = undefined;
      return;
    }

    if (node.parentElement !== target) {
      if (!supportsMoveBefore(target)) this.rememberFocus();
      for (const offset of this.offsets) {
        if (!offset.parked) continue;
        const now = position(offset.element);
        if (now.top !== offset.parked.top) offset.saved.top = now.top;
        if (now.left !== offset.parked.left) offset.saved.left = now.left;
        offset.parked = undefined;
      }
      node.hidden = false;
      node.inert = false;
      move(node, target);
    }

    if (visible) {
      for (const { element, saved } of this.offsets) {
        if (!node.contains(element)) continue;
        const current = position(element);
        if (current.top === saved.top && current.left === saved.left) continue;
        if (typeof element.scrollTo === 'function') element.scrollTo({ ...saved, behavior: 'instant' });
        else {
          element.scrollTop = saved.top;
          element.scrollLeft = saved.left;
        }
      }
      this.offsets = [];
    }
    const focus = this.focus;
    this.focus = undefined;
    const doc = node.ownerDocument;
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && doc.activeElement === doc.body) {
      programmaticFocus(() => focus.focus({ preventScroll: true }), 'recovery');
    }
  };

  override render() {
    return createPortal(<><Attach node={this.node} place={this.attach} />{this.props.children}</>, this.node);
  }
}

function makeContainer() {
  const node = document.createElement('div');
  node.className = 'dv-render-overlay';
  return node;
}

function Attach({ node, place }: { node: HTMLElement; place: () => void }) {
  // The portal is owned until deletion, including through StrictMode layout-effect replay.
  useInsertionEffect(() => () => { node.remove(); }, [node]);
  useLayoutEffect(place);
  return null;
}
