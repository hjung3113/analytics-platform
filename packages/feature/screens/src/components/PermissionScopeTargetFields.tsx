// Site and 공정 pickers for a site/room permission target (ADR-0154 decision 6), shared by the request dialog, the
// requester's 권한 요청 page, direct-grant form and department rules. Choices come from the candidate read (decision 5).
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

import type { PermissionScopeCatalogCandidate, ScopeCandidatesRead } from '../lib/api/permission-scope-candidates';
import { GRANT_SCOPE_TEXT, PERMISSION_SCOPE_COPY as COPY, type PermissionScopeTargetKind } from '../lib/copy/permission-scope';
import { useHostLang } from '../lib/host/host-seam';

export interface PermissionScopeTargetDraft {
  kind: PermissionScopeTargetKind;
  site: string;
  room: string;
}

function scopeSitesFor(
  sites: readonly PermissionScopeCatalogCandidate[],
  kind: PermissionScopeTargetKind,
  mode: 'request' | 'grant',
): PermissionScopeCatalogCandidate[] {
  if (mode === 'grant') return [...sites];
  return sites.filter((site) =>
    kind === 'site' ? !site.siteGranted : site.rooms.some((room) => !room.granted),
  );
}

function scopeRoomsFor(
  sites: readonly PermissionScopeCatalogCandidate[],
  site: string,
  mode: 'request' | 'grant',
): string[] {
  const entry = sites.find((candidate) => candidate.site === site);
  return (entry?.rooms ?? [])
    .filter((room) => mode === 'grant' || !room.granted)
    .map((room) => room.room);
}

export type ScopeCandidatesState =
  | { kind: 'loading' | 'error'; notice: string }
  | { kind: 'ready'; sites: readonly PermissionScopeCatalogCandidate[] };

export function evaluateScopeCandidates(
  candidates: Omit<ScopeCandidatesRead, 'refetch' | 'confirmed'>,
  copy: { loading: string; loadError: string } = COPY,
): ScopeCandidatesState {
  if (candidates.isError) return { kind: 'error', notice: copy.loadError };
  if (candidates.isPending) {
    return { kind: 'loading', notice: copy.loading };
  }
  if (!candidates.data) {
    return { kind: 'error', notice: copy.loadError };
  }
  return { kind: 'ready', sites: candidates.data };
}

export type ScopeTarget = {
  draft: PermissionScopeTargetDraft;
  showSite: boolean;
  sites: readonly PermissionScopeCatalogCandidate[];
  rooms: readonly string[];
} & (
  | { kind: 'loading' | 'error' | 'no-sites' | 'no-rooms' | 'missing-site' | 'missing-room' | 'checking'; notice: string }
  | { kind: 'ready' }
);

export function evaluateScopeTarget(
  candidates: Omit<ScopeCandidatesRead, 'refetch'>,
  draft: PermissionScopeTargetDraft,
  mode: 'request' | 'grant',
  {
    showSite = true,
    copy = COPY,
  }: {
    showSite?: boolean;
    copy?: { loading: string; loadError: string; noSites: string; noRooms: string; siteMissing: string; roomMissing: string };
  } = {},
): ScopeTarget {
  const catalog = candidates.data ?? [];
  const sites = scopeSitesFor(catalog, draft.kind, mode);
  const siteOffered = draft.site !== '' && (!showSite || sites.some(candidate => candidate.site === draft.site));
  const rooms = siteOffered && draft.kind === 'site_room' ? scopeRoomsFor(catalog, draft.site, mode) : [];
  const target = { draft, showSite, sites, rooms };
  const readState = evaluateScopeCandidates(candidates, copy);
  if (readState.kind !== 'ready') return { ...target, ...readState };
  if (showSite && sites.length === 0) return { ...target, kind: 'no-sites', notice: copy.noSites };
  if (!siteOffered) return { ...target, kind: 'missing-site', notice: copy.siteMissing };
  if (draft.kind === 'site_room') {
    if (rooms.length === 0) return { ...target, kind: 'no-rooms', notice: copy.noRooms };
    if (!rooms.includes(draft.room)) return { ...target, kind: 'missing-room', notice: copy.roomMissing };
  }
  if (mode === 'grant' && !candidates.confirmed) return { ...target, kind: 'checking', notice: copy.loading };
  return { ...target, kind: 'ready' };
}

export function PermissionScopeCandidatesStatus({
  id,
  state,
  refetch,
  retry = COPY.retry,
}: {
  id: string;
  state: { kind: 'loading' | 'error'; notice: string };
  refetch: () => unknown;
  retry?: string;
}): React.ReactElement {
  if (state.kind === 'loading') {
    return (
      <output id={id} className="flex flex-col gap-2">
        <p className="text-sm text-text-muted">{state.notice}</p>
        <Skeleton className="h-10 w-full" />
      </output>
    );
  }
  return (
    <div className="flex items-center gap-2 text-sm text-text-danger-label">
      <p id={id} role="alert">{state.notice}</p>
      <Button type="button" size="sm" variant="ghost" onClick={() => void refetch()}>
        {retry}
      </Button>
    </div>
  );
}

export function PermissionScopeTargetFields({
  idPrefix,
  target,
  refetch,
  onChange,
  disabled = false,
  siteError = null,
  roomError = null,
  siteRef,
  roomRef,
}: {
  idPrefix: string;
  target: ScopeTarget;
  refetch: () => unknown;
  onChange: (next: PermissionScopeTargetDraft) => void;
  disabled?: boolean;
  siteError?: string | null;
  roomError?: string | null;
  siteRef?: React.Ref<HTMLButtonElement>;
  roomRef?: React.Ref<HTMLButtonElement>;
}): React.ReactElement {
  const lang = useHostLang();
  const copy = GRANT_SCOPE_TEXT[lang];
  const statusId = `${idPrefix}-status`;
  const { kind, draft, showSite, sites, rooms } = target;
  if (kind === 'loading' || kind === 'error') {
    return <PermissionScopeCandidatesStatus id={statusId} state={{ kind, notice: target.notice }} refetch={refetch} retry={copy.retry} />;
  }

  // A chosen Site or 공정 that left the list shows as not chosen, so the field asks for another one.
  const site = kind === 'missing-site' ? '' : draft.site;
  const siteId = `${idPrefix}-site`;
  const roomId = `${idPrefix}-room`;

  return (
    <>
      {/* No choice left: the notice alone, without a label, picker or "select" prompt (#2409). */}
      {kind === 'no-sites' && <p id={statusId} className="text-sm text-text-muted">{target.notice}</p>}
      {showSite && kind !== 'no-sites' && (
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
      {kind === 'no-rooms' && (
        <p id={statusId} className="text-sm text-text-muted">{target.notice}</p>
      )}
      {draft.kind === 'site_room' && kind !== 'no-sites' && kind !== 'no-rooms' && (
        <div className="flex flex-col gap-2">
          <FieldLabel htmlFor={roomId} required requiredMark="text" requiredText={copy.requiredText}>{copy.room}</FieldLabel>
          <Select
            value={kind === 'ready' || kind === 'checking' ? draft.room : ''}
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
