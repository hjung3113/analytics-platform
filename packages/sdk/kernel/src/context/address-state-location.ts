import {
  addressStateId, ADDRESS_STATE_ID_PATTERN, ADDRESS_STATE_KEY, ADDRESS_STATE_TTL_MS, isAddressStateHref, isRecord, SHARE_SNAPSHOT_HREF_MAX_BYTES,
  type AddressStateStore,
} from '@ap/contracts';
import { createAddressStateCache, type AddressCacheRow } from './address-state-cache';
import { isAppPath, type PlatformLocation } from './location';
import { isBoardPath, isSharePath } from '../registry/registry';

const COALESCE_MS = 75;
const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const MAX_CONCURRENT_PUTS = 4;
const PUT_TIMEOUT_MS = 10_000;

export const addressPath = (href: string) => href.split('?')[0] ?? '';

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

type Options = {
  location: PlatformLocation;
  store: AddressStateStore;
  userId: string;
  canStore: (href: string) => boolean;
  samePath: (a: string, b: string) => boolean;
  isCurrent: () => boolean;
};

function isOversizedV1(href: string): boolean {
  const query = href.indexOf('?');
  if (query < 0 || new TextEncoder().encode(href).length <= SHARE_SNAPSHOT_HREF_MAX_BYTES || !isAppPath(href)) return false;
  const params = new URLSearchParams(href.slice(query + 1));
  const versions = params.getAll('v');
  return versions.length === 1 && versions[0] === '1' && !params.has(ADDRESS_STATE_KEY);
}

function isAcknowledged(row: AddressCacheRow | undefined) {
  return row?.acknowledgedAt != null && Date.now() - row.acknowledgedAt < ADDRESS_STATE_TTL_MS;
}

/** Clears the durable address cache and outbox after the host confirms sign-out. */
export function clearAddressStateCache(location: PlatformLocation, userId: string): void {
  createAddressStateCache(location.absoluteUrl('/'), userId).clear();
}

/** Translate writes at the browser boundary. Admission and all menus see logical addresses. */
export function createAddressStateLocation({ location: base, store, userId, canStore, samePath, isCurrent }: Options) {
  const deployment = base.absoluteUrl('/');
  const cache = createAddressStateCache(deployment, userId);
  const owner = JSON.stringify([deployment, userId]);
  const inFlight = new Map<string, { pending: Promise<void>; controller: AbortController }>();
  const retries = new Map<string, { delay: number; at: number }>();
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let replacement: { id: string; readyAt: number } | undefined;

  function resolved(raw: string) {
    const ref = addressStateReference(raw);
    if (!ref || !ADDRESS_STATE_ID_PATTERN.test(ref.id)) return;
    const state = base.readState?.();
    const entry = isRecord(state) && state.apAddrOwner === owner && isRecord(state.apAddr) && state.apAddr.v === 1 ? state.apAddr.href : undefined;
    const matches = (href: unknown): href is string => isAddressStateHref(href)
      && samePath(ref.path, addressPath(href)) && canStore(href) && addressStateId(href) === ref.id;
    if (matches(entry)) return { id: ref.id, href: entry };
    const href = cache.get(ref.id)?.href;
    if (matches(href)) return { id: ref.id, href };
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

  function enqueue(id: string, href: string, reason: 'observe' | 'commit' | 'open') {
    const row = cache.get(id);
    const usedAt = Date.now();
    const pending = reason === 'commit' || (reason === 'observe' && (row?.pending === true || !isAcknowledged(row)));
    setRow(id, { href, usedAt, acknowledgedAt: reason === 'open' ? usedAt : row?.acknowledgedAt ?? null, pending });
  }

  function send(id: string, href: string): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const timeout = setTimeout(() => controller.abort(new Error('Address state put timed out')), PUT_TIMEOUT_MS);
    const request = Promise.resolve().then(() => {
      signal.throwIfAborted();
      if (!active || !isCurrent()) throw new Error('Address state session ended');
      return store.put(href, { id, signal });
    });
    const pending = Promise.race([request, aborted]).then(answer => {
      if (!answer.ok || answer.value.id !== id) throw new Error('Address state was not stored');
      if (isCurrent() && active) {
        const row = cache.get(id);
        if (row?.href === href) setRow(id, { ...row, acknowledgedAt: Date.now(), pending: false });
      }
    }).catch((error: unknown) => {
      if (isCurrent() && active && cache.get(id)?.pending) {
        const previous = retries.get(id);
        const delay = previous ? Math.min(MAX_RETRY_MS, previous.delay * 2) : INITIAL_RETRY_MS;
        retries.set(id, { delay, at: Date.now() + delay });
      }
      throw error;
    }).finally(() => {
      clearTimeout(timeout);
      inFlight.delete(id);
      schedule(0);
    });
    inFlight.set(id, { pending, controller });
    return pending;
  }

  function flush() {
    if (!active || !isCurrent()) return;
    for (const id of retries.keys()) {
      if (!cache.get(id)?.pending) retries.delete(id);
    }
    const now = Date.now();
    if (replacement && replacement.readyAt <= now) replacement = undefined;
    if (inFlight.size >= MAX_CONCURRENT_PUTS) return;
    let next = Infinity;
    for (const { id, row } of cache.all()) {
      if (!row.pending || inFlight.has(id)) continue;
      if (!isAddressStateHref(row.href) || !canStore(row.href) || id !== addressStateId(row.href)) {
        retries.delete(id);
        continue;
      }
      const ready = replacement?.id === id ? replacement.readyAt : retries.get(id)?.at ?? now;
      if (now < ready) next = Math.min(next, ready);
      else {
        void send(id, row.href).catch(() => { /* The persisted entry remains queued with backoff. */ });
        if (inFlight.size >= MAX_CONCURRENT_PUTS) return;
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
    const raw = base.read();
    const entry = raw === null ? undefined : resolved(raw);
    if (!entry) return;
    enqueue(entry.id, entry.href, 'observe');
    schedule(0);
  }

  function write(kind: 'push' | 'replace', href: string, options?: { keepFragment?: boolean; state?: unknown }) {
    const state = options?.state;
    if (!isAddressStateHref(href) || !canStore(href)) {
      if (kind === 'push') base.push(href, state);
      else base.replace(href, options);
      return;
    }
    const id = addressStateId(href);
    const visible = addressPath(href) + '?' + ADDRESS_STATE_KEY + '=' + id;
    const sameVisible = base.read() === visible;
    const stamped = { ...(isRecord(state) ? state : {}), apAddr: { v: 1, href }, apAddrOwner: owner };
    if (kind === 'push') base.push(visible, stamped);
    else base.replace(visible, { ...options, state: stamped });
    // The same visible address may be restamped when bootstrapping guarded history.
    if (sameVisible) return;

    if (replacement && replacement.readyAt <= Date.now()) replacement = undefined;
    if (kind === 'replace' && replacement && replacement.id !== id && !inFlight.has(replacement.id)) {
      const old = cache.get(replacement.id);
      if (old?.pending) setRow(replacement.id, { ...old, pending: false });
    }
    const previous = cache.get(id);
    enqueue(id, href, 'commit');
    if (kind === 'replace' && !previous?.pending) replacement = { id, readyAt: Date.now() + COALESCE_MS };
    if (kind === 'push') replacement = undefined;
    schedule(0);
  }

  const location: PlatformLocation = {
    ...base,
    read() {
      const raw = base.read();
      return raw === null ? null : resolved(raw)?.href ?? raw;
    },
    push: (href, state) => write('push', href, { state }),
    replace: (href, options) => write('replace', href, options),
  };

  return {
    location, store, observe, samePath, readVisible: base.read,
    legacyHref(href: string) {
      if (base.read() !== href || !canStore(href)) return;
      const query = href.indexOf('?');
      if (query < 0) return;
      const search = href.slice(query + 1);
      const params = new URLSearchParams(search);
      const explicit = params.size > 0 && !params.has('v') ? href.slice(0, query) + '?v=1&' + search : href;
      if (isAddressStateHref(explicit) || (explicit !== href && isOversizedV1(explicit))) return explicit;
    },
    rememberOpen(id: string, href: string) { enqueue(id, href, 'open'); },
    async ensureAddressStored() {
      const raw = base.read();
      const entry = raw === null ? undefined : resolved(raw);
      if (raw === null || !active || !isCurrent()) throw new Error('No current state address');
      if (!entry) {
        if (canStore(raw) && isOversizedV1(raw)) return base.absoluteUrl(raw);
        throw new Error('No current state address');
      }
      if (!isAcknowledged(cache.get(entry.id))) {
        enqueue(entry.id, entry.href, 'observe');
        while (active && isCurrent() && base.read() === raw) {
          const ongoing = inFlight.get(entry.id);
          if (ongoing) {
            await ongoing.pending;
            break;
          }
          if (isAcknowledged(cache.get(entry.id))) break;
          if (inFlight.size < MAX_CONCURRENT_PUTS) {
            await send(entry.id, entry.href);
            break;
          }
          await Promise.race(Array.from(inFlight.values(), ({ pending }) => pending.catch(() => {})));
        }
      }
      if (!active || !isCurrent() || base.read() !== raw) throw new Error('Address changed while storing');
      return base.absoluteUrl(raw);
    },
    start() {
      active = true;
      observe();
      window.addEventListener('online', flushNow);
      const hidden = () => { if (document.visibilityState === 'hidden') flushNow(); };
      document.addEventListener('visibilitychange', hidden);
      schedule(0);
      return () => {
        active = false;
        for (const { controller } of inFlight.values()) controller.abort();
        clearTimeout(timer);
        window.removeEventListener('online', flushNow);
        document.removeEventListener('visibilitychange', hidden);
      };
    },
  };
}
