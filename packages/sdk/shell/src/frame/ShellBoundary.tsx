import { Component, type ReactNode } from 'react';
import { useI18n } from '@ap/kernel';
import { useFailurePlace, useHostPlatformSelector } from '@ap/kernel/host';
import { Button } from '@ap/ui';
import { isChunkLoadFailure } from '@ap/kernel/host';
import { reloadApp } from './reload';

type Props = {
  /** What a failed region renders instead (a function also gets the report's correlation id, absent until it was sent): absent = one compact line with a retry button; `null` = nothing (rail buttons, collapsed sidebar); any other node = that node (e.g. the menu list without counts). */
  fallback?: ReactNode | ((recovery: { retry: () => void; reloadRequired: boolean; correlationId: string | undefined }) => ReactNode);
  children: ReactNode;
  /** A region that owns its rollback retires the failed boundary when it receives the signal. */
  onFailure?: (reloadRequired: boolean) => void;
};

/**
 * Contains a render failure of one region the shell mounts outside the menu screen (a lazy shell chunk, a menu's `navTree.Source`, an injected
 * slot; 06 §4 Kernel duty: one menu's failure never blanks the platform). The rail, the other regions and the screen stay. The failure is
 * reported through Kernel `reportShellError` (the `reportError` payload, but a healthy screen's pending arrival focus stays); a new session user or server revision clears it unless the region owns recovery. Internal to the shell.
 */
export function ShellBoundary({ fallback, children, onFailure }: Props) {
  const { reportShellError, session, revision } = useHostPlatformSelector(({ reportShellError, session, revision }) => ({ reportShellError, session, revision }), 'shallow');
  const place = useFailurePlace();
  return <ShellBoundaryInner onError={error => reportShellError(error, place)} onFailure={onFailure} resetKey={onFailure ? null : `${session.user.id}|${revision}`} fallback={fallback}>{children}</ShellBoundaryInner>;
}

type InnerProps = Props & { onError: (error: unknown) => string; resetKey: string | null };
type State = { failed: boolean; reloadRequired: boolean; correlationId?: string };

/** A demanded screen-part import is cached by the module store, including evaluation errors. */
export class ScreenPartImportError extends Error {
  constructor(error: unknown) { super('Screen part import failed', { cause: error }); }
}

class ShellBoundaryInner extends Component<InnerProps, State> {
  state: State = { failed: false, reloadRequired: false };
  static getDerivedStateFromError(error: unknown): State {
    return { failed: true, reloadRequired: error instanceof ScreenPartImportError || isChunkLoadFailure(error) };
  }
  componentDidCatch(error: unknown) {
    const correlationId = this.props.onError(error instanceof ScreenPartImportError ? error.cause : error);
    if (this.props.onFailure) this.props.onFailure(this.state.reloadRequired);
    else this.setState({ correlationId });
  }
  componentDidUpdate(prev: InnerProps, prevState: State) {
    if (prevState.failed && this.state.failed && prev.resetKey !== this.props.resetKey) this.reset();
  }
  reset = () => this.setState({ failed: false, reloadRequired: false, correlationId: undefined });
  retry = () => { if (this.state.reloadRequired) reloadApp(); else this.reset(); };
  render() {
    if (!this.state.failed) return this.props.children;
    const { fallback, onFailure } = this.props;
    if (onFailure) return null;
    if (typeof fallback === 'function') return fallback({ retry: this.retry, reloadRequired: this.state.reloadRequired, correlationId: this.state.correlationId });
    return fallback === undefined ? <RegionRetry onRetry={this.retry} /> : fallback;
  }
}

/** The compact failure line. A region with no other place for the trace number passes it; the small shell regions leave it out. */
export function RegionRetry({ onRetry, correlationId }: { onRetry: () => void; correlationId?: string }) {
  const { t } = useI18n();
  return <div role="status" data-shell-boundary className="px-3 py-1 text-xs leading-4 text-text-muted break-keep">
    {t('hierarchyError')}<Button type="button" variant="navigation" size="toolbar" onClick={onRetry}>{t('retry')}</Button>
    {correlationId !== undefined && <span className="break-all">{t('correlationId')}: <span className="t-mono select-text">{correlationId}</span></span>}
  </div>;
}
