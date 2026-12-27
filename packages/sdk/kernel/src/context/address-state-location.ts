import {
  addressStateId, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_KEY, ADDRESS_STATE_TTL_MS, isAddressStateHref, isRecord, SHARE_SNAPSHOT_HREF_MAX_BYTES,
  type AddressStateStore,
} from '@ap/contracts';
import { createAddressStateCache, type AddressCacheLimits, type AddressCacheRow } from './address-state-cache';
import { hasPersonalSettings, withPersonalSettings } from '../links/detail-expansion';
import { isAppPath, type PlatformLocation } from './location';
import { isBoardPath, isSharePath } from '../registry/registry';
import { isDropped } from '../platform/main-address-plan';

const COALESCE_MS = 75;
const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const MAX_CONCURRENT_PUTS = 4;
const PUT_TIMEOUT_MS = 10_000;
const COPY_TIMEOUT_MS = 10_000;

// A provider can recreate its location while the same store still has live requests.
type PutSlots = { used: number; onRelease: Set<() => void> };
const storeSlots = new WeakMap<AddressStateStore, PutSlots>();
const activeSessions = new WeakMap<AddressStateStore, Set<(actor: string) => string | null | undefined>>();

/** Ends the mounted address session for this actor, returning its current resolved short address as a deployment-relative v1 href, spelled as the entry showed it.
 * Null means the session ended with no resolved short address. Undefined means no matching session was mounted.
 */
export function retireAddressStateSession(store: AddressStateStore, userId: string): string | null | undefined {
  for (const retire of activeSessions.get(store) ?? []) {
    const href = retire(userId);
    if (href !== undefined) return href;
  }
}

export const addressPath = (href: string) => href.split('?')[0] ?? '';

/** Who a history entry's state belongs to: this person on this deployment. */
export const historyOwner = (deployment: string, userId: string) => JSON.stringify([deployment, userId]);

export function addressStateReference(href: string): { path: string; id: string } | null {
  const q = href.indexOf('?');
  if (q < 0) return null;
  const path = href.slice(0, q);
  if (isBoardPath(path) || isSharePath(path)) return null;
  const params = new URLSearchParams(href.slice(q + 1));
  if (!params.has(ADDRESS_STATE_KEY)) return null;
  const ids = params.getAll(ADDRESS_STATE_KEY);
  return { path, id: ids.length === 1 && params.size === 1 ? ids[0] ?? '' : '' };
}

export type AddressStatePolicy = {
  userId: string;
  canStore: (href: string) => boolean;
  samePath: (a: string, b: string) => boolean;
  isCurrent: () => boolean;
};

type Options = {
  location: PlatformLocation;
  store: AddressStateStore;
  userId: string;
  cacheLimits?: AddressCacheLimits;
} & (AddressStatePolicy | { getPolicy: () => AddressStatePolicy | undefined });

function isOversizedV1(href: string): boolean {
  const query = href.indexOf('?');
  if (query < 0 || new TextEncoder().encode(href).length <= SHARE_SNAPSHOT_HREF_MAX_BYTES || !isAppPath(href)) return false;
  const params = new URLSearchParams(href.slice(query + 1));
  const versions = params.getAll('v');
  return versions.length === 1 && versions[0] === '1' && !params.has(ADDRESS_STATE_KEY);
}

function explicitV1Href(href: string) {
  const query = href.indexOf('?');
  if (query < 0) return href;
  const search = href.slice(query + 1);
  const params = new URLSearchParams(search);
  return params.size > 0 && !params.has('v') ? href.slice(0, query) + '?v=1&' + search : href;
}

/** The settings window over a screen without a query, spelled so that it can be stored. The screen's own address stays without one. */
function explicitWindowHref(href: string) {
  return hasPersonalSettings(href) && !withPersonalSettings(href, false).includes('?') ? explicitV1Href(href) : href;
}

function isLogicalAddress(href: string) {
  const path = addressPath(href);
  if (isBoardPath(path) || isSharePath(path)) return false;
  const explicit = explicitV1Href(href);
  return isAddressStateHref(explicit) || isOversizedV1(explicit);
}

function isAcknowledged(row: AddressCacheRow | undefined) {
  return row?.acknowledgedAt != null && Date.now() - row.acknowledgedAt < ADDRESS_STATE_TTL_MS;
}

function isReadyToCopy(row: AddressCacheRow | undefined) {
  return row?.pending === false && isAcknowledged(row);
}

/** Clears the durable address cache and outbox after the host confirms sign-out. */
export function clearAddressStateCache(location: PlatformLocation, userId: string): void {
  createAddressStateCache(location.absoluteUrl('/'), userId).clear();
}

/** The short address `ref` stands for `href`. */
function names(ref: { path: string; id: string }, href: unknown, policy: AddressStatePolicy): href is string {
  return isAddressStateHref(href) && policy.samePath(ref.path, addressPath(href)) && policy.canStore(href) && addressStateId(href) === ref.id;
}

/** Translate writes at the browser boundary. Admission and all menus see logical addresses. */
export function createAddressStateLocation(options: Options) {
  const { location: base, store, userId, cacheLimits } = options;
  const deployment = base.absoluteUrl('/');
  const getPolicy = 'getPolicy' in options ? options.getPolicy : () => options;
  const cache = createAddressStateCache(deployment, userId, cacheLimits);
  const owner = historyOwner(deployment, userId);
  const inFlight = new Map<string, { pending: Promise<void>; controller: AbortController }>();
  const slots = storeSlots.get(store) ?? { used: 0, onRelease: new Set<() => void>() };
  storeSlots.set(store, slots);
  const cancelCopies = new Set<() => void>();
  const retries = new Map<string, { delay: number; at: number }>();
  let active = false;
  let retired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let replacement: { id: string; readyAt: number } | undefined;

  function livePolicy() {
    const policy = getPolicy();
    return !retired && policy?.userId === userId && policy.isCurrent() ? policy : undefined;
  }

  function isCurrent(policy: AddressStatePolicy) {
    return livePolicy() === policy;
  }

  function admits(policy: AddressStatePolicy, href: string) {
    return isCurrent(policy) && policy.canStore(href);
  }

  function allowsWrite(policy: AddressStatePolicy, href: string) {
    return isCurrent(policy) && (policy.canStore(href) || !isLogicalAddress(withPersonalSettings(href, false)));
  }

  /** `shown`: the address the entry was written for, where it is not the stored one. */
  function resolved(raw: string, policy: AddressStatePolicy): { id: string; href: string; shown?: string } | undefined {
    const ref = addressStateReference(raw);
    if (!ref || !ADDRESS_STATE_ID_PATTERN.test(ref.id)) return;
    const state = base.readState?.();
    const entry = isRecord(state) && state.apAddrOwner === owner && isRecord(state.apAddr) && state.apAddr.v === 1 ? state.apAddr.href : undefined;
    if (names(ref, entry, policy)) {
      const shown = isRecord(state) && isRecord(state.apAddr) ? state.apAddr.shown : undefined;
      return { id: ref.id, href: entry, ...(typeof shown === 'string' && explicitWindowHref(shown) === entry && { shown }) };
    }
    const href = cache.get(ref.id)?.href;
    if (names(ref, href, policy)) return { id: ref.id, href };
  }

  /** Whether two addresses are one, also where a short one is not resolved yet, as with an empty cache. */
  function sameAddress(policy: AddressStatePolicy, a: string, b: string) {
    const isShortOf = (raw: string, href: string) => {
      const ref = addressStateReference(raw);
      return ref !== null && names(ref, href, policy);
    };
    return a === b || isShortOf(a, b) || isShortOf(b, a);
  }

  /** Look up an already known destination with the same admission checks as Back/Forward. */
  function readReference(raw: string, policy: AddressStatePolicy): string | null {
    // This can run during render, before this render's policy has been committed.
    if (retired || policy.userId !== userId || !policy.isCurrent() || !policy.canStore(raw)) return null;
    return resolved(raw, policy)?.href ?? null;
  }

  function read(policy: AddressStatePolicy | undefined) {
    const raw = base.read();
    if (raw === null) return null;
    // During render, the caller supplies the snapshot for this render rather than the last commit.
    if (!retired && policy?.userId === userId && policy.isCurrent()) {
      const entry = resolved(raw, policy);
      if (entry) return entry.shown ?? entry.href;
      if (policy.canStore(raw)) return raw;
    }
    // The settings window opens over a screen that may not be shown too (ADR-0191); its key says nothing of that screen.
    return isLogicalAddress(raw) ? withPersonalSettings(addressPath(raw), hasPersonalSettings(raw)) : raw;
  }

  function schedule(delay: number) {
    if (!active) return;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }

  function setRow(id: string, row: AddressCacheRow) {
    if (!row.pending) retries.delete(id);
    for (const evicted of cache.set(id, row)) retries.delete(evicted);
  }

  function enqueue(policy: AddressStatePolicy, id: string, href: string, reason: 'observe' | 'commit' | 'open') {
    if (!admits(policy, href)) return;
    const row = cache.get(id);
    const usedAt = Date.now();
    const pending = reason === 'commit' || (reason === 'observe' && (row?.pending === true || !isAcknowledged(row)));
    setRow(id, { href, usedAt, acknowledgedAt: reason === 'open' ? usedAt : row?.acknowledgedAt ?? null, pending });
  }

  function send(policy: AddressStatePolicy, id: string, href: string): Promise<void> {
    const current = () => admits(policy, href);
    slots.used++;
    const controller = new AbortController();
    const { signal } = controller;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const timeout = setTimeout(() => controller.abort(new Error('Address state put timed out')), PUT_TIMEOUT_MS);
    const request = Promise.resolve().then(() => {
      signal.throwIfAborted();
      if (!active || !current()) throw new Error('Address state session ended');
      return store.put(href, { id, signal });
    });
    const pending = Promise.race([request, aborted]).then(answer => {
      if (!answer.ok || answer.value.id !== id) throw new Error('Address state was not stored');
      if (!current() || !active) throw new Error('Address changed while storing');
      const row = cache.get(id);
      if (row?.href === href) setRow(id, { ...row, acknowledgedAt: Date.now(), pending: false });
    }).catch((error: unknown) => {
      if (current() && active && cache.get(id)?.pending) {
        const previous = retries.get(id);
        const delay = previous ? Math.min(MAX_RETRY_MS, previous.delay * 2) : INITIAL_RETRY_MS;
        retries.set(id, { delay, at: Date.now() + delay });
      }
      throw error;
    }).finally(() => {
      clearTimeout(timeout);
    });
    const attempt = { pending, controller };
    inFlight.set(id, attempt);
    // The logical put can fail before an uncooperative store settles its transport.
    void Promise.allSettled([request, pending]).then(() => {
      if (inFlight.get(id) === attempt) inFlight.delete(id);
      slots.used--;
      for (const notify of slots.onRelease) notify();
    });
    return pending;
  }

  async function waitForSlot(deadline: Promise<never>) {
    let notify!: () => void;
    const released = new Promise<void>(resolve => { notify = resolve; });
    slots.onRelease.add(notify);
    try {
      await Promise.race([released, deadline]);
    } finally {
      slots.onRelease.delete(notify);
    }
  }

  async function confirmPut(policy: AddressStatePolicy, entry: { id: string; href: string }, sameAddress: () => boolean) {
    enqueue(policy, entry.id, entry.href, 'observe');
    let cancel!: () => void;
    let timeout!: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error('Address changed while storing'));
      timeout = setTimeout(() => reject(new Error('Address state copy timed out')), COPY_TIMEOUT_MS);
    });
    cancelCopies.add(cancel);
    try {
      while (active && admits(policy, entry.href) && sameAddress()) {
        if (isReadyToCopy(cache.get(entry.id))) return;
        const ongoing = inFlight.get(entry.id);
        if (ongoing && !ongoing.controller.signal.aborted) {
          return await Promise.race([ongoing.pending, deadline]);
        }
        if (!ongoing && slots.used < MAX_CONCURRENT_PUTS) {
          return await Promise.race([send(policy, entry.id, entry.href), deadline]);
        }
        await waitForSlot(deadline);
      }
      throw new Error('Address changed while storing');
    } finally {
      clearTimeout(timeout);
      cancelCopies.delete(cancel);
    }
  }

  function flush() {
    const policy = livePolicy();
    if (!active || !policy) return;
    for (const id of retries.keys()) {
      if (!cache.get(id)?.pending) retries.delete(id);
    }
    const now = Date.now();
    if (replacement && replacement.readyAt <= now) replacement = undefined;
    if (slots.used >= MAX_CONCURRENT_PUTS) return;
    let next = Infinity;
    for (const { id, row } of cache.all()) {
      if (!row.pending || inFlight.has(id)) continue;
      if (!isAddressStateHref(row.href) || !policy.canStore(row.href) || id !== addressStateId(row.href)) {
        retries.delete(id);
        continue;
      }
      const ready = replacement?.id === id ? replacement.readyAt : retries.get(id)?.at ?? now;
      if (now < ready) next = Math.min(next, ready);
      else {
        void send(policy, id, row.href).catch(() => { /* The persisted entry remains queued with backoff. */ });
        if (slots.used >= MAX_CONCURRENT_PUTS) return;
      }
    }
    if (next < Infinity) schedule(next - now);
  }

  function flushNow() {
    replacement = undefined;
    retries.clear();
    clearTimeout(timer);
    flush();
  }

  function observe() {
    replacement = undefined;
    const policy = livePolicy();
    const raw = base.read();
    if (raw === null || !policy) return;
    const entry = resolved(raw, policy);
    if (!entry) return;
    enqueue(policy, entry.id, entry.href, 'observe');
    schedule(0);
  }

  function write(kind: 'push' | 'replace', asked: string, options?: { keepFragment?: boolean; state?: unknown }, deferCommit = false) {
    const policy = livePolicy();
    if (!policy || !allowsWrite(policy, asked)) return;
    const explicit = explicitWindowHref(asked);
    const href = explicit !== asked && policy.canStore(explicit) ? explicit : asked;
    const state = options?.state;
    const path = addressPath(href);
    if (isBoardPath(path) || isSharePath(path) || !isAddressStateHref(href)) {
      if (kind === 'push') base.push(href, state, options);
      else base.replace(href, options);
      return;
    }
    const id = addressStateId(href);
    const visible = path + '?' + ADDRESS_STATE_KEY + '=' + id;
    const before = { url: base.read(), state: base.readState?.() };
    const stamped = { ...(isRecord(state) ? state : {}), apAddr: { v: 1, href, ...(href !== asked && { shown: asked }) }, apAddrOwner: owner };
    if (kind === 'push') base.push(visible, stamped, options);
    else base.replace(visible, { ...options, state: stamped });
    // The same visible address may be restamped when bootstrapping guarded history.
    if (before.url === visible) return;
    const publish = () => commit(policy, kind, id, href);
    // Planned writes use the main address's readback, including the resolved logical address.
    if (deferCommit) return publish;
    if (!isDropped(kind, before, { url: visible, state: stamped }, { url: base.read(), state: base.readState?.() })) publish();
  }

  function commit(policy: AddressStatePolicy, kind: 'push' | 'replace', id: string, href: string) {
    if (!admits(policy, href)) return;

    if (replacement && replacement.readyAt <= Date.now()) replacement = undefined;
    if (kind === 'replace' && replacement && replacement.id !== id && !inFlight.has(replacement.id)) {
      const old = cache.get(replacement.id);
      if (old?.pending && admits(policy, old.href)) setRow(replacement.id, { ...old, pending: false });
    }
    const previous = cache.get(id);
    enqueue(policy, id, href, 'commit');
    if (kind === 'replace' && !previous?.pending) replacement = { id, readyAt: Date.now() + COALESCE_MS };
    if (kind === 'push') replacement = undefined;
    schedule(0);
  }

  const location: PlatformLocation = {
    read: () => read(livePolicy()),
    push: (href, state, options) => { write('push', href, { ...options, state }); },
    replace: (href, options) => { write('replace', href, options); },
    ...(base.readState && { readState: () => base.readState?.() }),
    ...(base.go && { go: (delta: number) => base.go?.(delta) }),
    href: url => base.href(url),
    absoluteUrl: url => base.absoluteUrl(url),
  };

  function retire(actor: string) {
    const policy = livePolicy();
    if (!active || !policy || actor !== userId) return;
    const raw = base.read();
    const entry = raw === null ? undefined : resolved(raw, policy);
    const href = entry ? base.href(entry.shown ?? entry.href) : null;
    retired = true;
    stop();
    cache.clear();
    return href;
  }

  const onRelease = () => schedule(0);
  const hidden = () => { if (document.visibilityState === 'hidden') flushNow(); };
  function stop() {
    active = false;
    retries.clear();
    activeSessions.get(store)?.delete(retire);
    slots.onRelease.delete(onRelease);
    for (const cancel of cancelCopies) cancel();
    for (const { controller } of inFlight.values()) controller.abort();
    // The next generation can issue its own put for this ID. The old transport still owns its shared slot.
    inFlight.clear();
    clearTimeout(timer);
    window.removeEventListener('online', flushNow);
    document.removeEventListener('visibilitychange', hidden);
  }

  return {
    location, store, observe, read, readReference, sameAddress, isCurrent, allowsWrite,
    writeWithDeferredStore: (kind: 'push' | 'replace', href: string, options: { keepFragment?: boolean; state?: unknown }) => write(kind, href, options, true),
    /** Gives the shown entry another state at the address the browser shows. */
    restamp(state: unknown) {
      const raw = base.read();
      if (raw !== null) base.replace(raw, { keepFragment: true, state });
    },
    readVisible: () => base.read(), clearCache: cache.clear,
    /** What is stored for the long address the browser shows of the screen at `url`; the settings window's key stays in it. */
    legacyHref(url: string): { href: string; isVisible: boolean } | undefined {
      const policy = livePolicy();
      const raw = base.read();
      if (!policy || raw === null || (raw !== url && withPersonalSettings(raw, false) !== url) || !policy.canStore(raw)) return;
      const query = raw.indexOf('?');
      if (query < 0) return;
      const href = explicitV1Href(raw);
      if (isAddressStateHref(href) || (href !== raw && isOversizedV1(href))) return { href, isVisible: href === raw };
    },
    rememberOpen(policy: AddressStatePolicy, id: string, href: string) { enqueue(policy, id, href, 'open'); },
    async ensureAddressStored() {
      const policy = livePolicy();
      const raw = base.read();
      if (raw === null || !active || !policy) throw new Error('No current state address');
      const fragment = base.readFragment?.() ?? '';
      const sameAddress = () => base.read() === raw && (base.readFragment?.() ?? '') === fragment;
      // The browser can keep a long address that should have become short; its copy is short all the same.
      const long = explicitV1Href(raw);
      const shown = resolved(raw, policy);
      const current = shown ?? (isAddressStateHref(long) && admits(policy, long) ? { id: addressStateId(long), href: long } : undefined);
      if (!current) {
        if (isOversizedV1(raw) && admits(policy, raw)) return base.absoluteUrl(withPersonalSettings(raw, false)) + fragment;
        throw new Error('No current state address');
      }
      // A copied address gives the screen, never the settings window over it (ADR-0191).
      const href = withPersonalSettings(current.href, false);
      const entry = href === current.href ? current : { id: addressStateId(href), href };
      if (!isReadyToCopy(cache.get(entry.id))) await confirmPut(policy, entry, sameAddress);
      if (!active || !admits(policy, entry.href) || !sameAddress()) throw new Error('Address changed while storing');
      return base.absoluteUrl(entry === shown ? raw : addressPath(raw) + '?' + ADDRESS_STATE_KEY + '=' + entry.id) + fragment;
    },
    start() {
      if (retired) return stop;
      active = true;
      const sessions = activeSessions.get(store) ?? new Set();
      sessions.add(retire);
      activeSessions.set(store, sessions);
      slots.onRelease.add(onRelease);
      observe();
      window.addEventListener('online', flushNow);
      document.addEventListener('visibilitychange', hidden);
      schedule(0);
      return stop;
    },
  };
}
