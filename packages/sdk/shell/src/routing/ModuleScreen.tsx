import { KeyRound, ServerCrash, UserX } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PlatformLink, routeParamNames, useI18n, useMessages, type ModuleMenuEntry } from '@ap/kernel';
import { isImplementedMenu, useHostPlatform, useModuleHost, type ModuleShellPorts } from '@ap/kernel/host';
import { DetailDrawer, Panel, PlatformPage, StateMessage, focusPageFallback } from '@ap/components';
import { Button } from '@ap/ui';
import type { ModuleStatus } from '@ap/contracts';
import { MODULE_MESSAGES } from './moduleText';

export type ModuleScreenProps = { entry: ModuleMenuEntry; params: Readonly<Record<string, string>> };

/**
 * Renders a module screen with `{ params, host }` (ADR-0053). The outer component owns the screen status and survives a
 * release; the ready instance below it owns the host. A non-ready status unmounts the instance — that is the release
 * (signal aborts, queries reject, subscriptions drop) — and Retry mounts a fresh one. RouteOutlet keys this by menu,
 * params and revision, so a screen, params or generation change also resets the status. The outer component draws the
 * platform page frame (head, Context bar, Scope gate) once around both branches, so a status change swaps only the body
 * (#804); arrival focus has one owner there, which lands on the registered `focusTarget` before the heading.
 */
export function ModuleScreen({ entry, params }: ModuleScreenProps) {
  const [status, setStatus] = useState<ModuleStatus>('ready');
  const [instance, setInstance] = useState(0);
  const target = useRef<HTMLElement | null>(null);
  const registerTarget = useCallback((el: HTMLElement | null) => { target.current = el; }, []);
  const arrivalTarget = useCallback(() => target.current, []);
  return <PlatformPage arrivalTarget={arrivalTarget}>
    {status !== 'ready'
      ? <StatusView status={status} onRetry={() => { setStatus('ready'); setInstance(n => n + 1); }} />
      : <ReadyInstance key={instance} entry={entry} params={params} setStatus={setStatus} registerTarget={registerTarget} />}
  </PlatformPage>;
}

function ReadyInstance({ entry, params, setStatus, registerTarget }: ModuleScreenProps & { setStatus: (next: ModuleStatus) => void; registerTarget: (el: HTMLElement | null) => void }) {
  const m = useMessages(MODULE_MESSAGES);
  // A setter from an instance that was released (status change, Retry, key change, unmount) must change nothing.
  const [token] = useState(() => ({ alive: true }));
  useLayoutEffect(() => {
    token.alive = true;
    return () => { token.alive = false; };
  }, [token]);
  const [detail, setDetail] = useState<{ node: ReactNode; label: string } | null>(null);

  const ports = useMemo((): ModuleShellPorts => ({
    status: next => { if (token.alive && next !== 'ready') setStatus(next); },
    focusTarget: el => { if (token.alive) registerTarget(el instanceof HTMLElement ? el : null); },
    detail: {
      show: (node, label) => { if (token.alive) setDetail({ node: node as ReactNode, label }); },
      clear: () => { if (token.alive) setDetail(null); },
    },
  }), [token, setStatus, registerTarget]);
  const host = useModuleHost(entry, params, ports);
  const Screen = entry.moduleScreen;

  return <>
    <Screen params={params} host={host} />
    {detail && <DetailDrawer title={detail.label} copyPage={null} onClose={() => setDetail(null)}
      tabs={[{ id: 'detail', label: m('moduleDetailTab'), content: detail.node }]} />}
  </>;
}

function StatusView({ status, onRetry }: { status: Exclude<ModuleStatus, 'ready'>; onRetry: () => void }) {
  const { t } = useI18n();
  const m = useMessages(MODULE_MESSAGES);
  const view = {
    auth_required: { icon: <KeyRound className="size-4" aria-hidden />, title: m('moduleAuthRequired') },
    identity_mismatch: { icon: <UserX className="size-4" aria-hidden />, title: m('moduleIdentityMismatch') },
    unavailable: { icon: <ServerCrash className="size-4" aria-hidden />, title: m('moduleUnavailable') },
  }[status];
  return <div className="p-6"><StateMessage tone="warning" icon={view.icon} title={view.title}
    action={<Button size="sm" variant="secondary" onClick={event => { focusPageFallback(event.currentTarget); onRetry(); }}>{t('retry')}</Button>} /></div>;
}

/** Registry-only menu: proves shell, permissions and Context transfer work before the screen exists. Lives with `ModuleScreen`: both draw the platform page frame, which only their routes need (#4380). */
export function PlannedPage() {
  const { route, registry, canOpen, linkTo } = useHostPlatform();
  const { tx } = useI18n();
  const m = useMessages(MODULE_MESSAGES);
  if (route === null) throw new Error('PlannedPage is shown only on a route');
  const menu = route.menu;
  const space = registry.spaceOf(menu);
  const siblings = registry.menus.filter(candidate =>
    (candidate.group === menu.group || (space !== null && registry.spaceOf(candidate) === space))
    && isImplementedMenu(candidate) && !candidate.navHidden
    && routeParamNames(candidate.path).length === 0 && canOpen(candidate.id));
  return <PlatformPage>
    <Panel title={m('plannedScreen', { menu: tx(menu.label) })} subtitle={tx(menu.description)} className="break-keep">
      {siblings.length > 0 && <>
        <h3 className="mb-2 text-xs font-medium text-text-secondary">{m('plannedLinks')}</h3>
        <div className="flex flex-wrap items-center gap-3">
          {siblings.map(candidate => <Button key={candidate.id} size="sm" variant="secondary" asChild>
            <PlatformLink className="break-keep" href={linkTo(candidate.id)}>{tx(candidate.label)}</PlatformLink>
          </Button>)}
        </div>
      </>}
    </Panel>
  </PlatformPage>;
}
