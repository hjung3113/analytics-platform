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
 */
export function MenuQueryHost({ navigate = noNavigate, time, lang, ids, children }: { navigate?: HostNavigate; time?: HostSeam['time']; lang?: HostSeam['lang']; ids?: HostSeam['ids']; children: ReactNode }) {
  const host = useMemo<HostSeam>(() => ({ canLink: cannotLink, Link: InertLink, notifyError: noNotice, notifySuccess: noNotice, useNavigate: () => navigate, ...(time ? { time } : {}), ...(lang ? { lang } : {}), ...(ids ? { ids } : {}) }), [navigate, time, lang, ids]);
  return <HostSeamProvider value={host}>{children}</HostSeamProvider>;
}
