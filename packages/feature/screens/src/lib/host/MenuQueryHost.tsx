import { useMemo, type ReactNode } from 'react';
import { HostSeamProvider, type HostNavigate, type HostSeam } from './host-seam';

const noNavigate: HostNavigate = () => undefined;
const InertLink: HostSeam['Link'] = ({ children }) => <span>{children}</span>;
const noNotice = () => undefined;
const cannotLink = () => false;

/**
 * Host for an operator screen that a menu mounts natively with `useMenuQuery` (no feature REST session). The menu supplies
 * navigation, instant notation and ID functions as needed. Links and notices stay inert because these screens reach other
 * pages through `navigate` and raise notices through the platform. Without `navigate`, navigation does nothing (#3195).
 * A stable `useUnsavedGuard` lets a screen's unsent text ask before the page goes away.
 */
export function MenuQueryHost({ navigate = noNavigate, time, lang, ids, useUnsavedGuard, children }: { navigate?: HostNavigate; time?: HostSeam['time']; lang?: HostSeam['lang']; ids?: HostSeam['ids']; useUnsavedGuard?: HostSeam['useUnsavedGuard']; children: ReactNode }) {
  const host = useMemo<HostSeam>(() => ({ canLink: cannotLink, Link: InertLink, notifyError: noNotice, notifySuccess: noNotice, useNavigate: () => navigate, ...(time ? { time } : {}), ...(lang ? { lang } : {}), ...(ids ? { ids } : {}), ...(useUnsavedGuard ? { useUnsavedGuard } : {}) }), [navigate, time, lang, ids, useUnsavedGuard]);
  return <HostSeamProvider value={host}>{children}</HostSeamProvider>;
}
