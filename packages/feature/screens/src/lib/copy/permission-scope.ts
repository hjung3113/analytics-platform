// Site·공정 (Scope) permission targets (ADR-0154 decision 6). GLOSSARY: a room is «공정» in screen copy.

export type PermissionScopeTargetKind = 'site' | 'site_room';

export const PERMISSION_SCOPE_COPY = {
  kind: '범위 종류',
  kindPlaceholder: '선택하세요',
  kindCapability: '기능',
  kindSystem: '시스템',
  kindSite: 'Site 전체 (이후 추가되는 공정 포함)',
  kindSiteRoom: 'Site·공정',
  target: '요청 대상',
  site: 'Site',
  sitePlaceholder: 'Site 선택',
  room: '공정',
  roomPlaceholder: '공정 선택',
  loading: 'Site·공정 후보를 불러오는 중입니다.',
  loadError: 'Site·공정 후보를 불러오지 못했습니다.',
  retry: '다시 시도',
  noSites: '선택할 수 있는 Site가 없습니다',
  noRooms: '선택할 수 있는 공정이 없습니다',
  kindMissing: '범위 종류를 선택하세요.',
  siteMissing: 'Site를 선택하세요.',
  roomMissing: '공정을 선택하세요.',
  notInCatalog: '카탈로그에 없음',
  unknownSpace: { ko: '알 수 없는 업무 시스템', en: 'Unknown space' },
} as const;

export const GRANT_SCOPE_TEXT = {
  ko: { ...PERMISSION_SCOPE_COPY, requiredText: '· 필수', siteAndRoomMissing: 'Site와 공정을 선택하세요.' },
  en: {
    kind: 'Scope type',
    kindPlaceholder: 'Select an option',
    kindCapability: 'Feature permission',
    requiredText: '· Required',
    kindSystem: 'Managed System',
    kindSite: 'Entire Site (including future processes)',
    kindSiteRoom: 'Site and process',
    target: 'Request target',
    site: 'Site',
    sitePlaceholder: 'Select a Site',
    room: 'Process',
    roomPlaceholder: 'Select a process',
    loading: 'Loading Sites and processes.',
    loadError: 'Could not load Sites and processes.',
    retry: 'Try again',
    noSites: 'There are no Sites to select.',
    noRooms: 'There are no processes to select.',
    kindMissing: 'Select a scope type.',
    siteMissing: 'Select a Site.',
    roomMissing: 'Select a process.',
    siteAndRoomMissing: 'Select a Site and a process.',
    notInCatalog: 'Missing from catalog',
    unknownSpace: 'Unknown space',
  },
} as const;

const scopeTargetText = {
  ko: {
    site: (site: string) => `Site ${site} 전체`,
    site_room: (site: string, room: string) => `Site ${site} · 공정 ${room}`,
  },
  en: {
    site: (site: string) => `Entire Site ${site}`,
    site_room: (site: string, room: string) => `Site ${site} · Process ${room}`,
  },
};

/** One-line target label for rows, drawers and summaries: `Site SITE-A 전체` / `Site SITE-A · 공정 RA1`. */
export function formatPermissionScopeTarget(
  kind: PermissionScopeTargetKind,
  site: string,
  room?: string | null,
  lang: keyof typeof scopeTargetText = 'ko',
): string {
  return scopeTargetText[lang][kind](site, room ?? '');
}

/** Display the explicit Site or room target. Managed System and Space labels are resolved by the caller. */
export function scopeTargetLabelOf(
  row: {
    scope_kind?: string | undefined;
    scope_site?: string | null | undefined;
    scope_room?: string | null | undefined;
  },
  lang: keyof typeof scopeTargetText = 'ko',
): string | null {
  if ((row.scope_kind === 'site' || row.scope_kind === 'site_room') && row.scope_site) {
    return formatPermissionScopeTarget(row.scope_kind, row.scope_site, row.scope_room, lang);
  }
  return null;
}

/** Same as `scopeTargetLabelOf` for request rows (`requested_scope_*`). */
export function requestedScopeTargetLabel(
  row: {
    requested_scope_kind?: string | undefined;
    requested_scope_site?: string | null | undefined;
    requested_scope_room?: string | null | undefined;
  },
  lang: keyof typeof scopeTargetText = 'ko',
): string | null {
  return scopeTargetLabelOf({
    scope_kind: row.requested_scope_kind,
    scope_site: row.requested_scope_site,
    scope_room: row.requested_scope_room,
  }, lang);
}

/** Same as `scopeTargetLabelOf` for a held grant (`granted_scope_*`), e.g. a request detail's covering grant. */
export function grantedScopeTargetLabel(
  row: {
    granted_scope_kind?: string | undefined;
    granted_scope_site?: string | null | undefined;
    granted_scope_room?: string | null | undefined;
  },
  lang: keyof typeof scopeTargetText = 'ko',
): string | null {
  return scopeTargetLabelOf({
    scope_kind: row.granted_scope_kind,
    scope_site: row.granted_scope_site,
    scope_room: row.granted_scope_room,
  }, lang);
}
