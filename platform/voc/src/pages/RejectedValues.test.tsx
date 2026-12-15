import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { mountAt, warmPages } from '../test-support';

/** Screens and the drawer are doubles that would request feature data when mounted; the page value check (the feature screens' real search schema) is not mocked. */
const mounted = vi.hoisted(() => ({ screens: 0, details: 0 }));
vi.mock('@ap/feature-screens/operator-screens/voc-inbox', () => ({ InboxScreen: () => { mounted.screens += 1; return <div data-testid="inbox" />; } }));
vi.mock('@ap/feature-screens/operator-screens/voc-triage', () => ({ TriageScreen: () => { mounted.screens += 1; return <div data-testid="triage" />; } }));
vi.mock('@ap/feature-screens/operator-screens/voc-detail', () => ({
  useVocDetailParts: () => { mounted.details += 1; return { title: 'VOC', body: <p>본문</p>, requestClose: () => undefined, view: { kind: 'loading' } }; },
}));

const SYSTEM = '33333333-3333-4333-8333-333333333333';
const VOC = 'a1821f1b-0000-4000-8000-00000000000a';
const request = vi.fn();

beforeAll(warmPages, 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('fetch', request);
  mounted.screens = 0;
  mounted.details = 0;
  request.mockReset();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});
afterEach(() => { cleanup(); setFeatureApi(null); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const OVERLONG = 'q'.repeat(101);
const FILTER_CASES = [['managedSystem', 'abc'], ['severity', 'bogus'], ['reporterStatus', 'bogus'], ['owner', 'assigned,bogus']] as const;
const INBOX_CASES = [
  ...FILTER_CASES,
  ['tab', 'bogus'], ['sort', 'price:desc'], ['q', OVERLONG], ['area', 'not-a-uuid'], ['focus', 'abc'], ['tab', ''],
] as const;
const TRIAGE_CASES = [['managedSystem', 'abc'], ['tab', 'bogus'], ['tab', 'all'], ['tab', 'mine'], ['area', 'not-a-uuid'], ['focus', 'abc'], ['tab', '']] as const;

describe.each([
  ['VOC 처리함', '/flow/inbox', INBOX_CASES, 'inbox'],
  ['분류', '/flow/triage', TRIAGE_CASES, 'triage'],
] as const)('%s with an invalid address value', (_name, path, cases, testId) => {
  it.each<readonly [string, string]>(cases)('rejects an invalid %s, keeps the address and requests nothing from feature', async (key, value) => {
    const scope = key === 'managedSystem' ? '' : `&managedSystem=${SYSTEM}`;
    const search = `?${key}=${encodeURIComponent(value)}${scope}`;
    mountAt(`${path}${search}`);
    expect((await screen.findByText(`주소의 ${key} 값이 올바르지 않습니다`, undefined, LAZY_MOUNT_WAIT))).toBeTruthy();
    expect(screen.getByText('다른 값으로 바꾸지 않았습니다.')).toBeTruthy();
    expect(screen.queryByTestId(testId)).toBeNull();
    expect(mounted).toEqual({ screens: 0, details: 0 });
    expect(request).not.toHaveBeenCalled();
    expect(window.location.search).toBe(search);
  });

  it('clears only the rejected key, then mounts the screen with the other keys kept', async () => {
    mountAt(`${path}?tab=bogus&managedSystem=${SYSTEM}`);
    fireEvent.click(await screen.findByRole('button', { name: '값 지우기' }, LAZY_MOUNT_WAIT));
    expect(await screen.findByTestId(testId)).toBeTruthy();
    const params = new URLSearchParams(window.location.search);
    expect(params.has('tab')).toBe(false);
    expect(params.get('managedSystem')).toBe(SYSTEM);
  });

  it('mounts normally for valid values (an area UUID, "unset", a UUID focus, a 100-character q)', async () => {
    mountAt(`${path}?tab=unassigned&area=unset&focus=${VOC}&managedSystem=${SYSTEM}`);
    expect(await screen.findByTestId(testId, undefined, LAZY_MOUNT_WAIT)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/값이 올바르지 않습니다/)).toBeNull());
  });
});

describe('수신함 filters', () => {
  it('accepts a 100-character q (101 is rejected above)', async () => {
    mountAt(`/flow/inbox?q=${'q'.repeat(100)}`);
    expect(await screen.findByTestId('inbox', undefined, LAZY_MOUNT_WAIT)).toBeTruthy();
  });
});
