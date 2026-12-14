import { createContext, type RefObject } from 'react';
import { startScrollFollow, USER_SCROLL_INPUT } from './visibleArea';

type FollowOptions = Parameters<typeof startScrollFollow>[2];
type ScrollPort = { removeInputListener: () => void; claims: Map<ScrollOwner, Claim>; follower?: { claim: Claim; controls: ReturnType<typeof startScrollFollow> } };
type Claim = { owner: ScrollOwner; offset: number; outside: boolean; viewport: ScrollOwner | undefined; options: FollowOptions };

export const HeldScrollContext = createContext<ScrollOwner | null>(null);

function within(owner: ScrollOwner, parent: ScrollOwner): boolean {
  for (let current: ScrollOwner | null = owner; current; current = current.parent) {
    if (current === parent) return true;
  }
  return false;
}

function hasLayout(node: HTMLElement): boolean {
  return node.isConnected && !node.closest('[hidden]');
}

/**
 * One writer per actual scroll element. Only committed participants enter this index. The document
 * index lets independent roots share an ancestor scrollport and lets portals join through React.
 */
const documents = new WeakMap<Document, ScrollAuthority>();
function authorityFor(root: HTMLElement): ScrollAuthority {
  let authority = documents.get(root.ownerDocument);
  if (!authority) {
    authority = new ScrollAuthority();
    documents.set(root.ownerDocument, authority);
  }
  return authority;
}

class ScrollAuthority {
  readonly owners = new Set<ScrollOwner>();
  private readonly viewports = new WeakMap<HTMLElement, ScrollOwner>();
  private readonly ports = new Map<HTMLElement, ScrollPort>();

  register(owner: ScrollOwner, element: HTMLElement) {
    if (owner.kind === 'viewport') this.viewports.set(element, owner);
    else this.owners.add(owner);
  }

  unregister(owner: ScrollOwner, element: HTMLElement) {
    this.retireClaims(owner, { keepRequest: false });
    if (owner.kind === 'viewport') {
      if (this.viewports.get(element) === owner) this.viewports.delete(element);
    } else {
      this.owners.delete(owner);
    }
  }

  private viewport(element: HTMLElement) {
    return this.viewports.get(element);
  }

  capture(owner: ScrollOwner, element: HTMLElement, offset: number, options: FollowOptions) {
    const viewport = this.viewport(element);
    if (viewport?.changingResult && owner !== viewport) return;
    let port = this.ports.get(element);
    if (!port) {
      const cancel = () => this.clear(element);
      for (const type of USER_SCROLL_INPUT) element.addEventListener(type, cancel, { capture: true, passive: true });
      port = {
        claims: new Map(),
        removeInputListener: () => {
          for (const type of USER_SCROLL_INPUT) element.removeEventListener(type, cancel, { capture: true });
        },
      };
      this.ports.set(element, port);
    }
    if (port.claims.has(owner)) return;
    const root = owner.root.current;
    // A table hold can begin behind an enclosing hold. In that case the viewport
    // already clamped, so promote its earliest capture to the table's request.
    const saved = owner.kind === 'viewport' ? port.claims.values().next().value?.offset ?? offset : offset;
    port.claims.set(owner, { owner, offset: saved, outside: !!root && element !== root && element.contains(root), viewport, options });
  }

  /** Keep a table-owned request on eligible settlement, while retiring captures of its old result. */
  retireClaims(owner: ScrollOwner, { keepRequest }: { keepRequest: boolean }) {
    const element = owner.root.current;
    for (const [node, port] of this.ports) {
      for (const [claimOwner, claim] of port.claims) {
        if (claim.viewport !== owner && claimOwner !== owner) continue;
        if (keepRequest && claimOwner === owner && element === node) continue;
        port.claims.delete(claimOwner);
        if (port.follower?.claim === claim) this.stop(port);
      }
      if (!port.claims.size) this.clear(node);
    }
  }

  private clear(element: HTMLElement) {
    const port = this.ports.get(element);
    if (!port) return;
    this.stop(port);
    port.removeInputListener();
    this.ports.delete(element);
  }

  private stop(port: ScrollPort) {
    port.follower?.controls.stop();
    delete port.follower;
  }

  update(trigger: ScrollOwner, { stabilizeAncestors }: { stabilizeAncestors: boolean }) {
    for (const [element, port] of this.ports) {
      if (!element.isConnected) {
        this.clear(element);
        continue;
      }
      const table = this.viewport(element);
      const claims = [...port.claims.values()];
      const winner = (table && port.claims.get(table)) ?? claims[0];
      if (!winner) continue;
      if (!this.visible(element, port, winner)) {
        port.follower?.controls.pause();
        // Keep the visible outer scrollport at its pre-hide place once its spacer is in layout.
        if (stabilizeAncestors && winner.owner === trigger && winner.outside && !port.follower
          && !table?.blocked() && hasLayout(element) && element.scrollTop !== winner.offset) {
          element.scrollTop = winner.offset;
        }
        continue;
      }
      if (port.follower?.claim !== winner) this.stop(port);
      const selectedHere = claims.some(({ owner }) => within(owner, trigger));
      if (!selectedHere) continue;
      if (port.follower) {
        port.follower.controls.resume();
        continue;
      }
      this.follow(element, port, winner);
    }
  }

  private visible(element: HTMLElement, port: ScrollPort, claim: Claim) {
    if (!hasLayout(element) || this.viewport(element)?.blocked()) return false;
    if (!claim.owner.blocked()) return true;
    return claim.outside && [...port.claims.values()].some(({ owner }) => !owner.blocked());
  }

  private follow(element: HTMLElement, port: ScrollPort, claim: Claim) {
    if (claim.offset === 0 && element.scrollTop === 0) {
      this.clear(element);
      return;
    }
    const controls = startScrollFollow(element, claim.offset, {
      ...claim.options,
      takeOverFrom: 'owner',
      canWrite: () => this.visible(element, port, claim),
      onEnd: result => {
        if (claim.outside && (result.reason === 'expired' || result.reason === 'reached')) {
          port.claims.delete(claim.owner);
          if (result.reason === 'reached') {
            for (const owner of port.claims.keys()) if (!owner.blocked()) port.claims.delete(owner);
          }
          delete port.follower;
          if (!port.claims.size) this.clear(element);
        } else {
          this.clear(element);
        }
        claim.options.onEnd?.(result);
      },
    });
    port.follower = { claim, controls };
  }

  ownerOf(element: HTMLElement, fallback: ScrollOwner) {
    let owner = fallback;
    for (const candidate of this.owners) {
      if (!within(candidate, fallback)) continue;
      const root = candidate.root.current;
      if (!root?.contains(element) || candidate.owns?.(element) === false) continue;
      if (owner === fallback || owner.root.current?.contains(root)) owner = candidate;
    }
    return owner;
  }
}

export class ScrollOwner {
  private connection: { authority: ScrollAuthority; root: HTMLElement } | undefined;
  held = false;
  paused = false;
  changingResult = false;
  blockSize = 0;
  owns: ((element: HTMLElement) => boolean) | undefined;
  options: ((element: HTMLElement) => FollowOptions) | undefined;

  constructor(
    readonly root: RefObject<HTMLElement | null>,
    readonly parent: ScrollOwner | null,
    readonly kind: 'region' | 'viewport',
    readonly identity?: string | number,
  ) {}

  connect() {
    const root = this.root.current;
    if (root === this.connection?.root) return;
    this.disconnect();
    if (!root) return;
    const authority = authorityFor(root);
    authority.register(this, root);
    this.connection = { authority, root };
  }

  blocked(): boolean {
    return this.held || this.paused || !!this.root.current?.closest('[hidden]') || (this.parent?.blocked() ?? false);
  }

  capture(element: HTMLElement, { deepest = false, offset = element.scrollTop }: { deepest?: boolean; offset?: number } = {}) {
    this.connect();
    const authority = this.connection?.authority;
    const owner = deepest ? authority?.ownerOf(element, this) ?? this : this;
    const options = owner.options?.(element);
    if (options) authority?.capture(owner, element, offset, options);
  }

  settleViewport(options: { keepRequest: boolean }) {
    this.changingResult = true;
    this.connection?.authority.retireClaims(this, options);
  }

  update({ stabilizeAncestors = false }: { stabilizeAncestors?: boolean } = {}) {
    this.changingResult = false;
    this.connect();
    this.connection?.authority.update(this, { stabilizeAncestors });
  }

  disconnect() {
    const connection = this.connection;
    if (!connection) return;
    connection.authority.unregister(this, connection.root);
    this.connection = undefined;
  }

  cacheDescendantSizes(measure: (owner: ScrollOwner) => void) {
    for (const owner of this.connection?.authority.owners ?? []) {
      if (owner !== this && within(owner, this)) measure(owner);
    }
  }
}
