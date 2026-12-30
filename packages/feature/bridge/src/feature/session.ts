import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { UNDO_WINDOW_MS } from '@ap/kernel';
import { useHostPlatform, useHostPlatformSelector, type HostPlatform } from '@ap/kernel/host';
import type { PlatformAdapter } from '@ap/contracts';
import { beginSessionDraftOwner, configureApiClient, createFeatureQueryClient, setMountedHostNotice, snapshotSessionDrafts, type HostNotice } from '@ap/feature-screens/global-screens/core';
import { featureApi, type FeatureApi } from '../feature-api';

/** One feature QueryClient for the whole app (ADR-0071 decision 5); cleared whenever the session generation changes. */
export const featureQueryClient = createFeatureQueryClient();

type Generation = { adapter: PlatformAdapter; revision: number; userId: string | null };
type Ready = Generation & { epoch: number; roleVersion: number };

/** The generation the cache was last cleared for. Written only inside the layout effect below, never during render. */
let lastReady: Ready | null = null;

/** Epoch whose session was lost. It stays retired, across page remounts too, until a new generation starts a new epoch. */
let retiredEpoch: number | null = null;
const retiredListeners = new Set<() => void>();
const subscribeRetired = (listener: () => void): (() => void) => {
  retiredListeners.add(listener);
  return () => { retiredListeners.delete(listener); };
};
const readRetired = (): number | null => retiredEpoch;

// The first confirmed /me names the role. Only a different confirmed role replaces the generation.
let role: string | undefined;
let roleVersion = 0;
const roleListeners = new Set<() => void>();
const subscribeRole = (listener: () => void): (() => void) => {
  roleListeners.add(listener);
  return () => { roleListeners.delete(listener); };
};
const readRoleVersion = () => roleVersion;

featureQueryClient.getQueryCache().subscribe((event) => {
  if (lastReady === null || lastReady.epoch === retiredEpoch || lastReady.roleVersion !== roleVersion ||
      event.type !== 'updated' || event.action.type !== 'success' || event.action.manual ||
      event.query.meta?.sessionIdentity !== true) return;
  const answer = event.query.state.data as { actor?: { role_level?: string } } | undefined;
  const nextRole = answer?.actor?.role_level;
  if (nextRole === undefined || nextRole === role) return;
  const previousRole = role;
  role = nextRole;
  if (previousRole === undefined) return;
  snapshotSessionDrafts(lastReady.userId);
  roleVersion += 1;
  for (const listener of [...roleListeners]) listener();
});

/**
 * Whether nothing may be sent any more; both transports ask at each send. The host's answer is the only one where it gives one: it changes with the
 * confirmed end, before any teardown, and needs no mounted feature session (#4342). For a host without it the bridge ends the session itself, so its
 * retired generation answers: the given identity's, or without one the mounted one's.
 */
export function isSessionOver(api: FeatureApi, identity?: SessionIdentity): boolean {
  if (api.isSessionOver) return api.isSessionOver();
  if (lastReady === null || retiredEpoch !== lastReady.epoch) return false;
  return identity === undefined || sameIdentity(identity, [lastReady.adapter, lastReady.revision, lastReady.userId]);
}

/** Retires the matching feature generation once the host confirms the loss. A feature 401 only starts the host's check (#4342), unless the assembly has none. */
export function retireFeatureSession(adapter: PlatformAdapter): void {
  const ready = lastReady;
  if (ready === null || ready.adapter !== adapter || retiredEpoch === ready.epoch) return;
  // Save the mounted forms' permitted fields before their draft readers unregister (#1887).
  snapshotSessionDrafts(ready.userId);
  retiredEpoch = ready.epoch;
  for (const listener of [...retiredListeners]) listener();
  featureQueryClient.clear();
}

/**
 * The Actor id a request outside the configured client sends (`SESSION_ACTOR_HEADER`): the user of the identity it runs under, or without
 * one the user of the mounted generation. Kernel's `user.id` is the server's Actor id: bootstrap answers `session.user.id` with it.
 */
export function sessionActorId(identity?: SessionIdentity): string | null {
  const userId = identity === undefined ? lastReady?.userId : identity[2];
  return typeof userId === 'string' ? userId : null;
}

/** The unauthorized handler of the generation configured last (`null` until a feature session mounted). Written only inside the layout effect. */
type Active = { epoch: number; fire: () => void };
let active: Active | null = null;

/** The host session a read started under: `[adapter, revision, userId]`, the same tuple `useFeatureSession` and the app's space-systems store key on. */
export type SessionIdentity = readonly unknown[];
const sameIdentity = (a: SessionIdentity, b: SessionIdentity): boolean => a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

/**
 * For reads outside React Query's configured client (the space-links transport): called when a request STARTS, with the host session identity it runs under;
 * the returned function is called by the transport only for a 401 on a request that was NOT aborted. The app aborts a request the moment the host session
 * changes (the store starts in a layout effect), so a non-aborted request is a current-host request. With an identity: if it is the generation the feature
 * session is configured for, shared unauthorized handling runs. The bridge retires before notifying a legacy callback, while an assembly may own both steps.
 * With no matching feature generation, only the host's `onSessionLost` runs. Without an identity (a read made under a mounted feature session), the reporter
 * binds to the epoch current at start.
 */
export function unauthorizedReporter(api: { onSessionLost: () => void }, identity?: SessionIdentity): () => void {
  const boundEpoch = active?.epoch ?? null;
  return () => {
    if (identity !== undefined) {
      if (active !== null && lastReady !== null && sameIdentity(identity, [lastReady.adapter, lastReady.revision, lastReady.userId])) active.fire();
      else api.onSessionLost();
      return;
    }
    // Only the session generation (epoch) decides: a hook mount inside the same generation replaces `active` but must not mute a live request.
    if (boundEpoch !== null && active?.epoch !== boundEpoch) return;
    if (active === null) api.onSessionLost(); else active.fire();
  };
}

/** Test-only: forget the module's session state so cases do not share one epoch. */
export function resetFeatureSessionForTests(): void {
  lastReady = null; retiredEpoch = null; active = null; role = undefined; roleVersion = 0;
  setMountedHostNotice(null);
  for (const listener of [...retiredListeners]) listener();
}

const sameGeneration = (a: Generation, b: Generation): boolean => a.adapter === b.adapter && a.revision === b.revision && a.userId === b.userId;

export type FeatureSession = { status: 'no-api' } | { status: 'pending' } | { status: 'retired' } | { status: 'ready'; epoch: number };

const TONE = { success: 'info', info: 'info', warning: 'warning', error: 'danger' } as const;

/** The platform uses its own undo window. For a notice with an action, Infinity uses the Kernel action default and stays until acted on or dismissed; a notice without an action gets the Kernel default. */
export function notifyFeature(toast: HostPlatform['toast'], { tone, message, description, action, durationMs }: HostNotice): string {
  const duration = durationMs ?? (action ? UNDO_WINDOW_MS : undefined);
  return String(toast(message, { tone: TONE[tone], detail: description, action, durationMs: Number.isFinite(duration) ? duration : undefined }));
}

/**
 * The one gate for everything that reads feature: the page, the bell popover and the unread badges (ADR-0071 decision 5). `ready` only for
 * the current (adapter, revision, user, role version) generation, after the cache was cleared for it; `retired` once that session is over, for every
 * mounted instance at once. Without a feature API (mock preview) it is `no-api` and nothing is requested.
 */
export function useFeatureSession(): FeatureSession {
  const { adapter, revision, user, isCurrentGeneration, toast } = useHostPlatform();
  return useFeatureSessionGeneration({ adapter, revision, userId: user?.id ?? null, isCurrentGeneration, toast });
}

export function useNotificationFeatureSession(): FeatureSession {
  const inputs = useHostPlatformSelector(({ adapter, revision, user, isCurrentGeneration, toast }) => ({
    adapter, revision, userId: user.id, isCurrentGeneration, toast,
  }), 'shallow');
  return useFeatureSessionGeneration(inputs);
}

function useFeatureSessionGeneration({ adapter, revision, userId, isCurrentGeneration, toast }: Generation & Pick<HostPlatform, 'isCurrentGeneration' | 'toast'>): FeatureSession {
  const api = featureApi();
  const [ready, setReady] = useState<Ready | null>(null);
  const retired = useSyncExternalStore(subscribeRetired, readRetired);
  const version = useSyncExternalStore(subscribeRole, readRoleVersion);

  useLayoutEffect(() => {
    if (api === null) return;
    const current: Generation = { adapter, revision, userId };
    const hostChanged = lastReady === null || !sameGeneration(lastReady, current);
    if (hostChanged || lastReady?.roleVersion !== version) {
      if (hostChanged) role = undefined;
      featureQueryClient.clear();
      lastReady = { ...current, epoch: (lastReady?.epoch ?? 0) + 1, roleVersion: version };
      // A new generation binds kept form drafts to this user; another user's drafts and expired ones are deleted unread (#1887).
      beginSessionDraftOwner(userId);
    }
    const ready = lastReady;
    const { epoch } = ready;
    const { onSessionLost } = api;
    const assemblyRetires = 'retiresFeatureSession' in onSessionLost && onSessionLost.retiresFeatureSession === true;
    const fire = () => {
      if (lastReady?.epoch !== epoch || roleVersion !== version) return;
      if (!assemblyRetires) retireFeatureSession(adapter);
      api.onSessionLost();
    };
    active = { epoch, fire };
    configureApiClient({
      basePath: api.basePath,
      actorId: userId,
      onUnauthorized: fire,
      // The host can publish a new generation before the bridge clears the shared cache.
      isSessionCurrent: () => lastReady === ready && roleVersion === version && retiredEpoch !== epoch && isCurrentGeneration(),
      isSessionOver: () => isSessionOver(api),
      // A confirmed role change retires reads immediately. A late save still reaches its caller.
      isSuperseded: () => lastReady !== ready || roleVersion !== version,
    });
    setMountedHostNotice(notice => notifyFeature(toast, notice));
    setReady(ready);
  }, [api, adapter, revision, userId, isCurrentGeneration, toast, version]);

  if (api === null) return { status: 'no-api' };
  if (ready === null || ready.roleVersion !== version || !sameGeneration(ready, { adapter, revision, userId })) return { status: 'pending' };
  if (ready.epoch === retired) return { status: 'retired' };
  return { status: 'ready', epoch: ready.epoch };
}
