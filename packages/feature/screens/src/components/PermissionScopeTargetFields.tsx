// Site and 공정 pickers for a site/room permission target (ADR-0154 decision 6), shared by the request dialog, the
// requester's 권한 요청 page and the direct-grant form. Choices come only from the candidate read (decision 5).
// `request` mode offers only what the caller does not hold yet; `grant` mode offers the whole catalog.

import {
  Button,
  FieldLabel,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@ap/ui';
import * as React from 'react';

import {
  type PermissionScopeCatalogCandidate,
  usePermissionScopeCandidates,
} from '../lib/api/permission-scope-candidates';
import { GRANT_SCOPE_TEXT, PERMISSION_SCOPE_COPY as COPY, type PermissionScopeTargetKind } from '../lib/copy/permission-scope';
import { useHostLang } from '../lib/host/host-seam';

export interface PermissionScopeTargetDraft {
  kind: PermissionScopeTargetKind;
  site: string;
  room: string;
}

export function scopeSitesFor(
  sites: readonly PermissionScopeCatalogCandidate[],
  kind: PermissionScopeTargetKind,
  mode: 'request' | 'grant',
): PermissionScopeCatalogCandidate[] {
  if (mode === 'grant') return [...sites];
  return sites.filter((site) =>
    kind === 'site' ? !site.siteGranted : site.rooms.some((room) => !room.granted),
  );
}

export function scopeRoomsFor(
  sites: readonly PermissionScopeCatalogCandidate[],
  site: string,
  mode: 'request' | 'grant',
): string[] {
  const entry = sites.find((candidate) => candidate.site === site);
  return (entry?.rooms ?? [])
    .filter((room) => mode === 'grant' || !room.granted)
    .map((room) => room.room);
}

/** The first missing pick of a draft, or null when it is complete. */
export function scopeTargetMissing(draft: PermissionScopeTargetDraft): 'site' | 'room' | null {
  if (draft.site === '') return 'site';
  if (draft.kind === 'site_room' && draft.room === '') return 'room';
  return null;
}

export interface ScopeCandidatesRead {
  isPending: boolean;
  isError: boolean;
  isFetching?: boolean;
  data?: readonly PermissionScopeCatalogCandidate[] | undefined;
}

export type ScopeCandidatesState =
  | { kind: 'loading' | 'error'; notice: string }
  | { kind: 'ready'; sites: readonly PermissionScopeCatalogCandidate[] };

export function evaluateScopeCandidates(
  candidates: ScopeCandidatesRead,
  copy: { loading: string; loadError: string } = COPY,
): ScopeCandidatesState {
  if (candidates.isPending || (candidates.isFetching && !candidates.data)) {
    return { kind: 'loading', notice: copy.loading };
  }
  if (candidates.isError || !candidates.data) {
    return { kind: 'error', notice: copy.loadError };
  }
  return { kind: 'ready', sites: candidates.data };
}

export type ScopeTargetState = { kind: 'loading' | 'error' | 'no-sites' | 'no-rooms' | 'missing-site' | 'missing-room'; notice: string } | { kind: 'ready' };

export function evaluateScopeTarget(
  candidates: ScopeCandidatesRead,
  draft: PermissionScopeTargetDraft,
  mode: 'request' | 'grant',
  {
    showSite = true,
    copy = COPY,
  }: {
    showSite?: boolean;
    copy?: { loading: string; loadError: string; noSites: string; noRooms: string; siteMissing: string; roomMissing: string };
  } = {},
): ScopeTargetState {
  const readState = evaluateScopeCandidates(candidates, copy);
  if (readState.kind !== 'ready') return readState;
  const sites = scopeSitesFor(readState.sites, draft.kind, mode);
  if (showSite && sites.length === 0) return { kind: 'no-sites', notice: copy.noSites };
  if (!(showSite ? sites.some((c) => c.site === draft.site) : draft.site !== '')) return { kind: 'missing-site', notice: copy.siteMissing };
  if (draft.kind !== 'site_room') return { kind: 'ready' };
  const rooms = scopeRoomsFor(readState.sites, draft.site, mode);
  if (rooms.length === 0) return { kind: 'no-rooms', notice: copy.noRooms };
  return rooms.includes(draft.room) ? { kind: 'ready' } : { kind: 'missing-room', notice: copy.roomMissing };
}

export function PermissionScopeCandidatesStatus({
  id,
  candidates,
  copy = COPY,
}: {
  id: string;
  candidates: ScopeCandidatesRead & { refetch: () => unknown };
  copy?: { loading: string; loadError: string; retry: string };
}): React.ReactElement | null {
  const readState = evaluateScopeCandidates(candidates, copy);
  if (readState.kind === 'loading') {
    return (
      <output id={id} className="flex flex-col gap-2">
        <p className="text-sm text-text-muted">{readState.notice}</p>
        <Skeleton className="h-10 w-full" />
      </output>
    );
  }
  if (readState.kind === 'error') {
    return (
      <div className="flex items-center gap-2 text-sm text-text-danger-label">
        <p id={id} role="alert">{readState.notice}</p>
        <Button type="button" size="sm" variant="ghost" onClick={() => void candidates.refetch()}>
          {copy.retry}
        </Button>
      </div>
    );
  }
  return null;
}

export function PermissionScopeTargetFields({
  idPrefix,
  capability,
  draft,
  onChange,
  mode,
  showSite = true,
  disabled = false,
  siteError = null,
  roomError = null,
  siteRef,
  roomRef,
}: {
  idPrefix: string;
  /** The capability being targeted: Sites and processes are offered by what is held of this one. */
  capability: string;
  draft: PermissionScopeTargetDraft;
  onChange: (next: PermissionScopeTargetDraft) => void;
  mode: 'request' | 'grant';
  /** False when the site is fixed by the caller (a blocked place's Site target). */
  showSite?: boolean;
  disabled?: boolean;
  siteError?: string | null;
  roomError?: string | null;
  siteRef?: React.Ref<HTMLButtonElement>;
  roomRef?: React.Ref<HTMLButtonElement>;
}): React.ReactElement {
  const lang = useHostLang();
  const copy = GRANT_SCOPE_TEXT[lang];
  const candidates = usePermissionScopeCandidates(capability);

  const statusId = `${idPrefix}-status`;
  const readState = evaluateScopeCandidates(candidates, copy);

  if (readState.kind !== 'ready') {
    return <PermissionScopeCandidatesStatus id={statusId} candidates={candidates} copy={copy} />;
  }

  const sites = scopeSitesFor(readState.sites, draft.kind, mode);
  // A chosen Site or 공정 that left the list shows as not chosen, so the field asks for another one.
  const site = !showSite || sites.some((entry) => entry.site === draft.site) ? draft.site : '';
  const rooms = site === '' ? [] : scopeRoomsFor(readState.sites, site, mode);
  const siteId = `${idPrefix}-site`;
  const roomId = `${idPrefix}-room`;
  const noRooms = site !== '' && rooms.length === 0;

  return (
    <>
      {/* No choice left: the notice alone, without a label, picker or "select" prompt (#2409). */}
      {showSite && sites.length === 0 && <p id={statusId} className="text-sm text-text-muted">{copy.noSites}</p>}
      {showSite && sites.length > 0 && (
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={siteId} required requiredMark="text" requiredText={copy.requiredText}>{copy.site}</FieldLabel>
          <Select
            value={site}
            onValueChange={(site) => onChange({ ...draft, site, room: '' })}
            disabled={disabled}
          >
            <SelectTrigger
              ref={siteRef}
              id={siteId}
              aria-label={copy.site}
              aria-required="true"
              aria-invalid={siteError !== null}
              aria-describedby={siteError !== null ? `${siteId}-error` : undefined}
            >
              <SelectValue placeholder={copy.sitePlaceholder} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {sites.map((site) => (
                  <SelectItem key={site.site} value={site.site}>
                    {site.label && site.label !== site.site ? `${site.site} · ${site.label}` : site.site}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {siteError !== null && (
            <p id={`${siteId}-error`} role="alert" className="text-xs text-text-danger-label">
              {siteError}
            </p>
          )}
        </div>
      )}
      {draft.kind === 'site_room' && !(showSite && sites.length === 0) && noRooms && (
        <p id={statusId} className="text-sm text-text-muted">{copy.noRooms}</p>
      )}
      {draft.kind === 'site_room' && !(showSite && sites.length === 0) && !noRooms && (
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={roomId} required requiredMark="text" requiredText={copy.requiredText}>{copy.room}</FieldLabel>
          <Select
            value={rooms.includes(draft.room) ? draft.room : ''}
            onValueChange={(room) => onChange({ ...draft, room })}
            disabled={disabled || site === ''}
          >
            <SelectTrigger
              ref={roomRef}
              id={roomId}
              aria-label={copy.room}
              aria-required="true"
              aria-invalid={roomError !== null}
              aria-describedby={roomError !== null ? `${roomId}-error` : undefined}
            >
              <SelectValue placeholder={copy.roomPlaceholder} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {rooms.map((room) => (
                  <SelectItem key={room} value={room}>
                    {room}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {roomError !== null && (
            <p id={`${roomId}-error`} role="alert" className="text-xs text-text-danger-label">
              {roomError}
            </p>
          )}
        </div>
      )}
    </>
  );
}
