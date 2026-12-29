import { describe, expect, it } from 'vitest';
import { evaluateScopeTarget } from '../PermissionScopeTargetFields';
import { PERMISSION_SCOPE_COPY as copy } from '../../lib/copy/permission-scope';

const site = { site: 'S1', label: 'S1', siteGranted: false, rooms: [{ room: 'R1', granted: false }] };
const siteWithoutRooms = { ...site, rooms: [] };
const valid = { kind: 'site_room', site: 'S1', room: 'R1' } as const;
const read = { data: [site], isPending: false, isError: false, confirmed: true };

describe.each(['grant', 'request'] as const)('evaluateScopeTarget in %s mode', (mode) => {
  it.each([
    ['first read', { data: undefined, isPending: true, confirmed: false }, valid, 'loading', copy.loading],
    ['refresh with offered draft', { confirmed: false }, valid, mode === 'grant' ? 'checking' : 'ready', mode === 'grant' ? copy.loading : undefined],
    ['refresh with missing Site', { confirmed: false }, { ...valid, site: 'S2' }, 'missing-site', copy.siteMissing],
    ['refresh with missing room', { confirmed: false }, { ...valid, room: 'R2' }, 'missing-room', copy.roomMissing],
    ['refresh with no Sites', { confirmed: false, data: [] }, valid, 'no-sites', copy.noSites],
    ['refresh with no rooms', { confirmed: false, data: [siteWithoutRooms] }, valid, mode === 'grant' ? 'no-rooms' : 'no-sites', mode === 'grant' ? copy.noRooms : copy.noSites],
    ['failed refresh', { isError: true, confirmed: false }, valid, 'error', copy.loadError],
    ['failure before a successful read', { data: undefined, isError: true, confirmed: false }, valid, 'error', copy.loadError],
    ['retry over a failed refresh', { isError: true, confirmed: false, isPending: true }, valid, 'error', copy.loadError],
    ['confirmed offer', {}, valid, 'ready', undefined],
    ['confirmed Site-only offer', {}, { ...valid, kind: 'site' as const, room: '' }, 'ready', undefined],
    ['confirmed missing Site', {}, { ...valid, site: 'S2' }, 'missing-site', copy.siteMissing],
    ['confirmed missing room', {}, { ...valid, room: 'R2' }, 'missing-room', copy.roomMissing],
    ['confirmed empty catalog', { data: [] }, valid, 'no-sites', copy.noSites],
    ['confirmed Site without rooms', { data: [siteWithoutRooms] }, valid, mode === 'grant' ? 'no-rooms' : 'no-sites', mode === 'grant' ? copy.noRooms : copy.noSites],
  ] as const)('judges %s', (_name, state, draft, kind, notice) => {
    const target = evaluateScopeTarget({ ...read, ...state }, draft, mode);
    expect(target.kind).toBe(kind);
    expect('notice' in target ? target.notice : undefined).toBe(notice);
  });

  it('offers the no-rooms notice for a fixed Site without rooms', () => {
    const target = evaluateScopeTarget({ ...read, data: [siteWithoutRooms] }, valid, mode, { showSite: false });
    expect(target).toMatchObject({ kind: 'no-rooms', notice: copy.noRooms });
  });
});
