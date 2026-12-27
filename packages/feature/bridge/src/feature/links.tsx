import { PlatformLink, usePlatform } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import type { HostLinkProps, HostNavigate } from '@ap/feature-screens/global-screens/core';
import { UnlinkedLink } from './unlinked-link';
import { isReachable } from './reachable';

export type PlatformTarget = { menuId: string; params?: Record<string, string>; page?: Record<string, string | null> };
export type TargetOf = (to: string) => PlatformTarget | null;
/** Where the link is drawn: the current menu, its path params and the current page keys. */
export type LinkHere = { menuId: string | undefined; params: Readonly<Record<string, string>>; pageParam: (key: string) => string | null };
/** Adds context of the current page to a target at the moment a link is drawn or followed (never in `targetOf`, which has no current page). */
export type CarryTarget = (target: PlatformTarget, here: LinkHere) => PlatformTarget;

/**
 * The host seam's `canLink`/`Link` for the feature paths any of `targets` maps to a platform destination (ADR-0071 decision 10, amended);
 * every other path is unlinked, and so is a path whose menu is not in the current registry (`Link`, `useNavigate`; `FeatureBridge` applies the same
 * rule to `canLink` when it is given `targetOf`). `returnTo` lands only where the destination declares it. `FeatureBridge` memoizes its seam on these
 * identities, so call this once at module level, never in render.
 */
export function hostLinks(...targets: TargetOf[]) {
  return hostLinksCarrying(null, ...targets);
}

/** {@link hostLinks} whose `Link` and `useNavigate` first pass the mapped target through `carry` (the survey list context, `surveyCarry`). `targetOf`/`canLink` stay context-free. */
export function hostLinksCarrying(carry: CarryTarget | null, ...targets: TargetOf[]) {
  const targetOf: TargetOf = to => {
    for (const target of targets) {
      const found = target(to);
      if (found !== null) return found;
    }
    return null;
  };
  const canLink = (to: string) => targetOf(to) !== null;
  /** `to` is the complete feature path+query, rebuilt through `linkTo` from the mapped record only, so a key absent from `to` is cleared; an unmapped `to` moves nowhere (ADR-0071 decision 10). The answer is the Kernel's: `false` when the move was held or refused. `guard` is its host-only option (ADR-0115). */
  function useNavigate(): HostNavigate {
    const { linkTo, navigate, registry, route, pageParam } = useHostPlatform();
    return (to: string, options?: { replace?: boolean; guard?: boolean }) => {
      const found = targetOf(to);
      if (!isReachable(registry, found)) return false;
      const target = carry === null ? found : carry(found, { menuId: route?.menu.id, params: route?.params ?? {}, pageParam });
      return navigate(linkTo(target.menuId, { params: target.params, page: target.page, returnTo: true }), { replace: options?.replace === true, ...(options?.guard === true && { guard: true }) });
    };
  }
  function Link({ to, children, ...rest }: HostLinkProps) {
    const { linkTo, registry, route, pageParam } = usePlatform();
    const found = targetOf(to);
    if (!isReachable(registry, found)) return <UnlinkedLink to={to} {...rest}>{children}</UnlinkedLink>;
    const target = carry === null ? found : carry(found, { menuId: route?.menu.id, params: route?.params ?? {}, pageParam });
    return <PlatformLink href={linkTo(target.menuId, { params: target.params, page: target.page, returnTo: true })} {...rest}>{children}</PlatformLink>;
  }
  return { canLink, Link, useNavigate, targetOf };
}

export const permissionRequestsHistoryPage = { tab: 'history' } as const;

/** The feature route for viewing existing requests maps to the requester History tab. */
export function permissionRequestsTarget(to: string): PlatformTarget | null {
  return to === '/permission-requests' ? { menuId: 'permission-requests', page: { ...permissionRequestsHistoryPage, returnTo: null } } : null;
}

/** `/notifications` is the notifications page (the home `내 할 일` "모두 보기" overflow target). */
export function notificationsTarget(to: string): PlatformTarget | null {
  return to === '/notifications' ? { menuId: 'notifications' } : null;
}
