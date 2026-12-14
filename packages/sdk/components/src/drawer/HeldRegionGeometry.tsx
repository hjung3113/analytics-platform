import { Component } from 'react';
import { isScrollable } from '../visibleArea';
import type { ScrollOwner } from '../heldScroll';

const FOLLOW_MS = 1000;

type GeometryProps = {
  owner: ScrollOwner;
  holding: boolean;
  paused?: boolean;
  preserveBlockSize?: boolean;
  areas?: (root: HTMLElement) => (HTMLElement | null)[];
  focusWithin?: (element: HTMLElement, root: HTMLElement) => HTMLElement | null;
  waitWhile?: () => boolean;
  onGaveUp?: () => void;
};

function focusedIn(scroller: HTMLElement) {
  const active = scroller.ownerDocument.activeElement;
  if (!(active instanceof HTMLElement) || active === scroller || !scroller.contains(active)) return null;
  for (let node = active.parentElement; node && node !== scroller; node = node.parentElement) {
    if (isScrollable(node)) return null;
  }
  return active;
}

/** Leading sibling of the content. Capture pre-mutation and dispatch before the content's layout effects. */
export class HeldRegionGeometry extends Component<GeometryProps> {
  private spacer: HTMLElement | null = null;
  private gaveUp = false;

  private configure() {
    const { owner, holding, paused, areas } = this.props;
    owner.held = holding;
    owner.paused = paused === true;
    owner.owns = areas ? element => {
      const root = owner.root.current;
      return !!root && areas(root).includes(element);
    } : undefined;
    owner.options = element => ({
      until: { ms: FOLLOW_MS },
      waitWhile: () => this.props.waitWhile?.() ?? false,
      keepInView: () => {
        const root = owner.root.current;
        const policy = this.props.focusWithin;
        return root && policy ? policy(element, root) : focusedIn(element);
      },
      onEnd: ({ reason, waitedOut }) => {
        if (reason !== 'expired' || !waitedOut || this.gaveUp) return;
        this.gaveUp = true;
        this.props.onGaveUp?.();
      },
    });
  }

  override componentDidMount() {
    this.configure();
    this.props.owner.update();
  }

  override getSnapshotBeforeUpdate(previous: GeometryProps): number {
    const { owner, holding, preserveBlockSize, areas } = this.props;
    this.configure();
    if (!holding || previous.holding) return 0;
    this.gaveUp = false;
    const root = owner.root.current;
    if (!root || root.closest('[hidden]')) return preserveBlockSize ? owner.blockSize : 0;
    owner.connect();
    if (areas) {
      for (const area of areas(root)) if (area && !area.closest('[hidden]')) owner.capture(area);
      return 0;
    }
    const record = (element: HTMLElement, deepest: boolean) => {
      if (element.scrollTop || isScrollable(element)) owner.capture(element, { deepest });
    };
    if (preserveBlockSize) {
      const { body, documentElement, scrollingElement } = root.ownerDocument;
      for (let node = root.parentElement; node && node !== body && node !== documentElement; node = node.parentElement) {
        record(node, false);
      }
      if (scrollingElement instanceof HTMLElement) owner.capture(scrollingElement);
      owner.cacheDescendantSizes(descendant => {
        const node = descendant.root.current;
        if (node && root.contains(node) && !node.closest('[hidden]')) {
          descendant.blockSize = node.getBoundingClientRect().height;
        }
      });
    }
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: node => node instanceof HTMLElement && node.hidden ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    record(root, true);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof HTMLElement) record(node, true);
    }
    return preserveBlockSize ? root.getBoundingClientRect().height : 0;
  }

  override componentDidUpdate(_previous: GeometryProps, _state: unknown, blockSize: number) {
    const { owner, holding } = this.props;
    if (holding && blockSize > 0 && owner.root.current) {
      this.spacer = owner.root.current;
      this.spacer.style.minBlockSize = `${blockSize}px`;
    }
    if (!holding) this.clearSpacer();
    owner.update({ stabilizeAncestors: blockSize > 0 });
  }

  override componentWillUnmount() {
    this.clearSpacer();
    this.props.owner.disconnect();
  }

  private clearSpacer() {
    if (!this.spacer) return;
    this.spacer.style.minBlockSize = '';
    this.spacer = null;
  }

  override render() {
    return null;
  }
}
