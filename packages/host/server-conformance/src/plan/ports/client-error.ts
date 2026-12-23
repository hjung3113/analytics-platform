import { clientCorrelationId, type ClientErrorReport } from '@ap/contracts';
import type { ConformanceCheck, ServerConformanceHarness } from '../../types';

export function planClientErrorChecks(harness: ServerConformanceHarness): ConformanceCheck[] {
  const { adapter, ports } = harness;
  const checks: ConformanceCheck[] = [];
  // Client error reports (checklist §2 fire-and-forget): identity fields only — no URL, no Context value, no
  // free-text message. The sample-accepted check is the positive control: a server that rejects everything would
  // pass every rejection check, so that one must fail it.
  // Each report made from the sample has a trace of its own: a server that keeps one row per trace would answer a repeated one as it answered the sample.
  const variant = (patch: Record<string, unknown>): ClientErrorReport => ({ ...ports.clientError, correlationId: clientCorrelationId(), ...patch }) as unknown as ClientErrorReport;
  const expectReported = (report: ClientErrorReport, accepted: boolean, why: string) => async () => {
    const r = await adapter.reportClientError(report);
    return r.accepted === accepted ? null : `${why}: expected accepted ${accepted}, got ${r.accepted}`;
  };
  checks.push({
    id: 'port · reportClientError accepts the sample',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(ports.clientError, true, 'the sample report is the declared wire shape'),
  });
  // Same space rule as recordUsage: clone the sample with spaceId null, and reject a malformed space id.
  checks.push({
    id: 'port · reportClientError accepts a global menu (spaceId null)',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ spaceId: null }), true, 'a global menu (spaceId null)'),
  });
  // The board is no menu: it reports under an id no menu list has (`BOARD_REPORT_ID` of the Registry, which refuses it as a menu id).
  checks.push({
    id: 'port · reportClientError accepts a failure of the analysis board (menuId board)',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ menuId: 'board', spaceId: null, path: '/board' }), true, 'a failure of the analysis board'),
  });
  checks.push({
    id: 'port · reportClientError: a malformed spaceId is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ spaceId: 'a b' }), false, 'a space id with whitespace'),
  });
  checks.push({
    id: 'port · reportClientError: an unknown key (free-text message) is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ message: 'Cannot read properties of undefined (lot L-123)' }), false, 'a free-text message is an unknown key'),
  });
  checks.push({
    id: 'port · reportClientError: an absolute URL path is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ path: 'https://example.com/equipment' }), false, 'an absolute URL — only the app-relative manifest route pattern travels'),
  });
  checks.push({
    id: 'port · reportClientError: a path with a query is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ path: `${ports.clientError.path}?scopeId=MEM` }), false, 'a path with a query string'),
  });
  checks.push({
    id: 'port · reportClientError: a free-text name is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(variant({ name: 'TypeError: lot L-123 missing' }), false, 'a free-text name — name is identifier-shaped only'),
  });
  const { name: _reportedName, ...reportWithoutName } = variant({});
  checks.push({
    id: 'port · reportClientError: a missing field is rejected',
    uses: ['reportClientError'],
    mode: 'granted',
    nonEnvelope: true,
    run: expectReported(reportWithoutName as ClientErrorReport, false, 'a report missing its name'),
  });
  return checks;
}
