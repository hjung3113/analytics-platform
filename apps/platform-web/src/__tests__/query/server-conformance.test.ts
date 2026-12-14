import { EQUIPMENT_AXES } from '../../equipmentAxes';
/**
 * Server boundary conformance (#145): the adapter-agnostic kit judged against the mock adapter, over every menu
 * endpoint the app registers. The in-house server adapter runs the same harness shape
 * (docs/integration/real-server-checklist.md). The endpoint list is the mock assembly's own MOCK_ENDPOINTS (#153) — lint lets exactly this test import it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ACTORS, createMockAddressStateServer, createLocalSavedViewStore, createLocalShareSnapshotStore, createMockAdapter, defineMockAction, EQUIPMENT, MENU_ID_PATTERN, getRole, jobsForEquipmentDay, setRole, USERS, type RoleId } from '@ap/mock-server';
import { describeServerConformance, planServerConformance, type ConformanceCase, type ServerConformanceHarness } from '@ap/server-conformance';
import { setConformanceDataFiles, setConformanceIssueFilesToDelete, setConformanceIssueUploads, setConformanceItemFilesToDelete, setConformanceProjectFilesToDelete, setConformanceProjectUploads, setConformanceRoundArchives, stagedImport, specFixture, setConformanceUpload, MOCK_ACTIONS, MOCK_AUDIT_EVENTS, MOCK_ENDPOINTS, MOCK_WRITE_SAMPLES } from '../../dev/mock-assembly';
import { createRegistry, type MenuEntry } from '@ap/kernel';
import { buildShareLink } from '@ap/kernel/host';
import { createFakeSavedViewStore, createFakeShareSnapshotStore } from '@ap/kernel/testing';
import { ENDPOINT_PARAMS, occurrenceParams, sampleContext, SAMPLE_CONTEXT, SAMPLE_EQUIPMENT, SAMPLE_PAGE } from '../declarations/endpoint-samples';
import { GROUPS, MENUS, PERMISSIONS, registry } from '../../menus';
import { defineAction, emptyGlobal, menuPermission, menuPermissions, projectContext, spaceId, type Permission } from '@ap/contracts';

/** Exactly what the app registers: the mock assembly's lists, not a copy. */
const endpoints = MOCK_ENDPOINTS;

/** A real RecordSequence from the mock: the first job of the equipment's day. */
const OCCURRENCE_ANCHOR = jobsForEquipmentDay(EQUIPMENT.find(row => row.equipmentId === SAMPLE_EQUIPMENT)!, '2026-09-25')[0].anchor;

const SPEC_READ_DRAFT = specFixture().revisionId;
const IMPORT_READ_JOB = stagedImport(true).jobId;
// Read conformance fixtures: the seeded Layout and a published Revision and Template.
const studioAction = (id: string) => MOCK_ACTIONS.find(action => action.spec.id === `eqv.${id}`)!;
const studioRun = (id: string, input: Record<string, unknown>) => studioAction(id).handle({ input, actor: 'admin', scopeId: null }).data as Record<string, string>;
const studioRead = (id: string, params: Record<string, unknown>) => endpoints.find(({ spec }) => spec.id === `eqv.${id}`)!.handle({ equipment: [], context: emptyGlobal, params, actor: 'admin' }) as { document: Record<string, unknown> };
const STUDIO_LAYOUT = 'sample-layout';
const STUDIO_REVISION = studioRun('publishRevision', { layoutId: STUDIO_LAYOUT }).revision!;
const STUDIO_TEMPLATE = 'conformance-template';
studioRun('promoteTemplate', { layoutId: STUDIO_LAYOUT, revision: STUDIO_REVISION, templateId: STUDIO_TEMPLATE, name: 'Conformance' });
const PARAMS: Record<string, Record<string, unknown>> = {
  ...ENDPOINT_PARAMS,
  'analytics.execution.occurrence': occurrenceParams(OCCURRENCE_ANCHOR),
  'logKnowledge.specDraft': { revisionId: SPEC_READ_DRAFT },
  'logKnowledge.importDetail': { jobId: IMPORT_READ_JOB, ...SAMPLE_PAGE },
  'eqv.layoutDraft': { layoutId: STUDIO_LAYOUT },
  'eqv.layoutRevisions': { layoutId: STUDIO_LAYOUT },
  'eqv.layoutRevision': { layoutId: STUDIO_LAYOUT, revision: STUDIO_REVISION },
  'eqv.template': { templateId: STUDIO_TEMPLATE },
};

const OVERSIZE_PARAMS: Record<string, Record<string, unknown>> = { 'configuration.export': { ...PARAMS['configuration.export'], q: '' } };
// Left out, as the real-server run does (platform-conformance.integration.test.ts MENU_LEFT_OUT): the Revision picker is judged by
// `knowledge.catalog.manage` on top of `platform:view`, and the kit's granted account holds `platform:view` only, so it is answered
// `forbidden` where the kit wants `ok` or `empty`. `menus/log-dev/log-knowledge/src/mock/topview.test.ts` covers the refusal and the manager answer.
const LEFT_OUT = new Set(['logKnowledge.topViewRevisionOptions']);
// One fixed action checks the mock write engine independently of the registered menu actions (ADR-0054).
// existing analytics menu; the version counter is the stored row the handler bumps and `currentVersion` reads.
const trendSpec = endpoints.find(({ spec }) => spec.id === 'analytics.productivity.trend')!.spec;
const fixtureSave = defineAction<{ text: string }, { id: number }>({
  id: 'analytics.fixtureSave', menuId: trendSpec.menuId, inputKeys: { text: true }, permission: menuPermission('analytics:view'),
  requiresScope: true, concurrency: 'version', invalidates: [trendSpec],
});
let fixtureVersion = 1;
const fixtureMockAction = defineMockAction(fixtureSave, {
  version: () => String(fixtureVersion),
  handle: () => { fixtureVersion += 1; return { data: { id: fixtureVersion }, version: String(fixtureVersion) }; },
});

// Every action input comes from its menu's generated mock registration.
const menuSamples: Record<string, () => Record<string, unknown>> = Object.assign({}, ...MOCK_WRITE_SAMPLES);
const sampleOf = (actionId: string) => menuSamples[actionId];
// An action without a sample is reported by name in the harness test below instead of crashing the suite at load.
const actionCases = MOCK_ACTIONS.flatMap(action => {
  const sample = sampleOf(action.spec.id);
  if (sample === undefined) return [];
  const currentVersion = async () => action.version!({ input: sample(), actor: 'admin', scopeId: null }) ?? '';
  return [{ spec: action.spec, get input() { return sample(); }, ...(action.spec.concurrency === 'version' ? { currentVersion } : {}) }];
});
const GRANTED: RoleId = 'engineer';
// Only admin holds `knowledge:catalog-manage`, `knowledge:item-publish` and `improvement:manage` in the mock (the
// server: Admin or a workspace grant), so these writes run as admin; the removed-permission check removes the
// permission from admin's list too (`withoutPermission` below), so it really takes the action actor's right away.
const CATALOG_PERMISSION = menuPermission('knowledge:catalog-manage');
const ITEM_PUBLISH = menuPermission('knowledge:item-publish');
const IMPROVEMENT_MANAGE = menuPermission('improvement:manage');
const SPEC_PUBLISH = menuPermission('knowledge:spec-publish');
const EXPLORER_INVESTIGATE = menuPermission('explorer:investigate');
const EXPLORER_HANDOFF = menuPermission('explorer:handoff');
const asRole = async <T,>(role: RoleId, fn: () => Promise<T>): Promise<T> => {
  const previous = getRole();
  setRole(role);
  try { return await fn(); } finally { setRole(previous); }
};
const CONSOLE: RoleId = 'admin';
// Choose a granted group with different teams so the sample proves strict AND narrowing.
const grantedEquipment = EQUIPMENT.filter(e => e.site === 'MEM' && USERS[GRANTED].grants.MEM.includes(e.room));
const conditionSample = grantedEquipment.find(e => grantedEquipment.some(other => other.stgroup === e.stgroup && other.team !== e.team))!;
const secondGroup = grantedEquipment.find(e => e.stgroup !== conditionSample.stgroup)!;


describe('conformance harness covers what the app registers', () => {
  it('gets every registered action sample from its menu mock (#2010)', () => {
    expect(MOCK_ACTIONS.filter(action => menuSamples[action.spec.id] === undefined).map(action => action.spec.id)).toEqual([]);
  });

  it('gives a sample request to every endpoint that declares params', () => {
    const missing = endpoints.filter(({ spec }) => Object.keys(spec.paramKeys).length > 0 && !(spec.id in PARAMS)).map(({ spec }) => spec.id);
    expect(missing).toEqual([]);
  });

  it('gives a write sample to every action the app registers', () => {
    const missing = MOCK_ACTIONS.filter(action => sampleOf(action.spec.id) === undefined).map(action => action.spec.id);
    expect(missing).toEqual([]);
  });
});

// The vocabulary carries `eqv:view` (declared in PERMISSIONS for the viewer menus), so the mock roles are built from it (#801).
const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints, registry, permissions: registry.permissions, auditEvents: MOCK_AUDIT_EVENTS, actions: [fixtureMockAction, ...MOCK_ACTIONS], latency: 0 });
// Only the uploader reads an upload (ADR-0140 §6): the import sample's file belongs to the granted actor the eqv writes run as.
const onboardingBatchDir = join(process.cwd(), '../../packages/eqv/assets/observations/eqsynth01/windows');
const onboardingBatch = readFileSync(join(onboardingBatchDir, readdirSync(onboardingBatchDir)[0]!), 'utf8');
const onboardingUploadId = (await asRole(GRANTED, () => adapter.uploadFile!({ file: new Blob([onboardingBatch], { type: 'application/json' }), name: 'conformance.batch.json', idempotencyKey: crypto.randomUUID() }))).data!.id;
setConformanceUpload(onboardingUploadId);
// The kit samples repeatedly at planning and execution. Give each attach a fresh admin upload and each
// delete its own linked file. Link one additional file per endpoint and keep it for the preview reads.
const filesPerAction = 16;
async function stageAttachmentSamples(
  action: string,
  parentKey: 'id' | 'issueId' | 'projectId',
  setUploads: (ids: readonly string[]) => void,
) {
  return asRole('admin', async () => {
    const uploads = await Promise.all(Array.from({ length: filesPerAction * 2 + 1 }, async (_, n) => {
      const rawLog = parentKey === 'id' && n === 0;
      const projectMaterial = parentKey === 'projectId';
      const file = projectMaterial
        ? new Blob([`Project material ${n}`], { type: 'text/plain' })
        : new Blob([rawLog ? 'Time\tEquipment\tEvent\tValue\n2026-12-04 09:00:01\tEQ-A01\tSTEP_OUT\t2\n' : `run,step\n${n},PM\n`]);
      const upload = await adapter.uploadFile!({
        file, name: `conformance-${n}.${projectMaterial || rawLog ? 'txt' : 'csv'}`,
        idempotencyKey: crypto.randomUUID(), profile: projectMaterial ? 'default' : 'data-file',
      });
      if (upload.outcome !== 'ok' || !upload.data) throw new Error(`Could not stage upload for ${action}: ${upload.outcome}`);
      return upload.data.id;
    }));
    setUploads(uploads);
    const linkFile = async () => {
      const input = sampleOf(action)();
      const parentId = input[parentKey];
      const attachmentId = (input.attachmentIds as string[])[0]!;
      if (typeof parentId !== 'string') throw new Error(`Missing ${parentKey} in ${action} sample`);
      const linked = await adapter.menuAction({ action, input, context: {}, idempotencyKey: crypto.randomUUID() });
      if (linked.outcome !== 'ok') throw new Error(`Could not link sample file for ${action}: ${linked.outcome}`);
      return { parentId, attachmentId };
    };
    const preview = await linkFile();
    const deletes = [];
    for (let i = 0; i < filesPerAction; i++) deletes.push(await linkFile());
    return { preview, deletes };
  });
}
const itemFiles = await stageAttachmentSamples('logKnowledge.itemAttachFiles', 'id', setConformanceDataFiles);
const issueFiles = await stageAttachmentSamples('logLifecycle.validationIssueAttachFiles', 'issueId', setConformanceIssueUploads);
const projectFiles = await stageAttachmentSamples('logLifecycle.projectMaterialAttach', 'projectId', setConformanceProjectUploads);
setConformanceProjectFilesToDelete(projectFiles.deletes.map(({ parentId: projectId, attachmentId }) => ({ projectId, attachmentId })));
const roundArchives = await asRole('admin', async () => {
  const file = new Blob([new Uint8Array(gzipSync('Timestamp\tEvent\n2026-12-09\tStart\n'))]);
  return Promise.all(Array.from({ length: filesPerAction + 1 }, async () => {
    const upload = await adapter.uploadFile!({ file, name: 'conformance.gz', profile: 'log-archive', idempotencyKey: crypto.randomUUID() });
    if (upload.outcome !== 'ok' || !upload.data) throw new Error(`Could not stage conformance Round archive: ${upload.outcome}`);
    const attachmentId = upload.data.id;
    const { projectId } = sampleOf('logLifecycle.roundOpen')();
    const opened = await adapter.menuAction({
      action: 'logLifecycle.roundOpen', context: {}, input: { projectId, logUploads: { attachmentIds: [attachmentId] } },
      idempotencyKey: crypto.randomUUID(),
    });
    if (opened.outcome !== 'ok' || !opened.data) throw new Error(`Could not open conformance Round with logs: ${opened.outcome}`);
    return { attachmentId, roundId: (opened.data as { roundId: string }).roundId };
  }));
});
const [queryRound, ...deleteRounds] = roundArchives;
PARAMS['logLifecycle.roundLogFiles'] = { roundId: queryRound!.roundId };
setConformanceRoundArchives(deleteRounds.map(({ attachmentId }) => attachmentId));
PARAMS['logLifecycle.projectMaterials'] = { projectId: projectFiles.preview.parentId };
setConformanceItemFilesToDelete(itemFiles.deletes.map(({ parentId: id, attachmentId }) => ({ id, attachmentId })));
setConformanceIssueFilesToDelete(issueFiles.deletes.map(({ parentId: issueId, attachmentId }) => ({ issueId, attachmentId })));
PARAMS['logKnowledge.itemAttachmentPreview'] = { itemId: itemFiles.preview.parentId, attachmentId: itemFiles.preview.attachmentId, from: 1, limit: 10 };
PARAMS['logLifecycle.issueAttachmentPreview'] = { issueId: issueFiles.preview.parentId, attachmentId: issueFiles.preview.attachmentId, from: 1, limit: 10 };
it('opens the linked raw .txt log as TSV columns', async () => {
  const endpoint = 'logKnowledge.itemAttachmentPreview';
  const response = await asRole('admin', () => adapter.menuQuery({ endpoint, context: {}, params: PARAMS[endpoint] }));
  expect(response).toMatchObject({
    outcome: 'ok',
    data: { delimiter: 'tab', rows: expect.arrayContaining([{ row: 1, cells: ['Time', 'Equipment', 'Event', 'Value'] }]) },
  });
});
it('returns one exact row per limited raw log window and advances past it', async () => {
  const endpoint = 'logKnowledge.itemAttachmentPreview';
  const params = { ...PARAMS[endpoint], from: 1, limit: 1 };
  await asRole('admin', async () => {
    const read = (from: number) => adapter.menuQuery({ endpoint, context: {}, params: { ...params, from } });
    const first = await read(1);
    expect(first).toMatchObject({
      outcome: 'ok',
      data: { delimiter: 'tab', rows: [{ row: 1, cells: ['Time', 'Equipment', 'Event', 'Value'] }], nextFrom: 2 },
    });
    if (first.outcome !== 'ok') throw new Error('Expected a preview window');
    const { rows, nextFrom } = first.data as { rows: { row: number }[]; nextFrom: number };
    expect(nextFrom).toBeGreaterThan(rows.at(-1)!.row);
    expect(await read(nextFrom)).toMatchObject({
      outcome: 'ok',
      data: {
        delimiter: 'tab',
        rows: [{ row: 2, cells: ['2026-12-04 09:00:01', 'EQ-A01', 'STEP_OUT', '2'] }],
        nextFrom: 3,
      },
    });
  });
});

// #4057: 20 and 21 of the MEM equipment the granted engineer holds, narrowed by keys the server resolves (not a Selection).
// The lines of the at-limit sample hold the two units `configuration.history` asks for.
const EQUIPMENT_LIMIT: ConformanceCase['equipmentLimit'] = {
  atLimit: { roomNames: null, lineNames: ['L2', 'L3'] },
  overLimit: { roomNames: null, prcGroups: ['PRC-CVD-0', 'PRC-CVD-1', 'PRC-ETCH-0', 'PRC-PHOTO-1', 'PRC-PHOTO-2'] },
  // The same 21 units named, narrowed to one line: within the limit once resolved, still refused.
  overSelected: {
    roomNames: null,
    lineNames: ['L2'],
    selection: EQUIPMENT.filter(e => e.site === 'MEM' && ['PRC-CVD-0', 'PRC-CVD-1', 'PRC-ETCH-0', 'PRC-PHOTO-1', 'PRC-PHOTO-2'].includes(e.prcGroup)).map(e => e.equipmentId),
  },
};
// `EQUIPMENT_LIMIT` resolves to 20/21, so attach it only to specs declaring 20; 64-limit specs (HW Time) stay skipped here
// because the synthetic world cannot resolve 65 equipment and are covered by dedicated 64/65 tests (#4057).
const cases: ConformanceCase[] = endpoints.filter(({ spec }) => !LEFT_OUT.has(spec.id)).map(({ spec }) => ({
  spec, params: PARAMS[spec.id] ?? {}, oversizeParams: OVERSIZE_PARAMS[spec.id], context: sampleContext(spec.id),
  ...(spec.limits?.maxEquipment === 20 ? { equipmentLimit: EQUIPMENT_LIMIT } : {}),
}));

// The SavedViewStore conformance sample (#1131): the browser-local store judged by the same checks as the real
// server's. Both actors come from the mock directory of @ap/mock-server so the group share between them is real;
// the storage is this file's own memory (this test's import allowlist is deliberately narrow, #153) and one
// queue serializes the two stores like the origin lock.
const savedViewMemory = new Map<string, string>();
const savedViewStorage = {
  getItem: (name: string) => savedViewMemory.get(name) ?? null,
  setItem: (name: string, value: string) => void savedViewMemory.set(name, value),
  removeItem: (name: string) => void savedViewMemory.delete(name),
};
let savedViewTail = Promise.resolve();
const savedViewLocks = { request: <T>(_name: string, callback: () => T | Promise<T>): Promise<T> => {
  const result = savedViewTail.then(callback); savedViewTail = result.then(() => undefined, () => undefined); return result;
} };
const savedViewStoreOf = (role: 'engineer' | 'admin') => createLocalSavedViewStore({
  getStorage: () => savedViewStorage,
  locks: savedViewLocks,
  getActor: () => ACTORS[role],
  menuPermissionsOf: menuId => { try { return menuPermissions(registry.menuById(menuId)); } catch { return undefined; } },
});

const shareMenu = registry.menuById('productivity-overview');
const shareLink = buildShareLink({
  kind: 'conditions', route: { menu: shareMenu, params: {} }, global: emptyGlobal,
  page: [['drillEquipment', 'equipment#1//line\\module']], absoluteUrl: path => 'https://example.test/platform' + path,
  maxLength: 5,
});
if (shareLink.ok || shareLink.reason !== 'too-long') throw new Error('Expected a serialized snapshot href');
const shareInput = { menuId: shareMenu.id, href: shareLink.appHref };
let shareNow = Date.now();
const localShareStore = (userId: string, { workspaceId = 'mock', admin = false } = {}) => createLocalShareSnapshotStore({
  getStorage: () => savedViewStorage,
  locks: savedViewLocks,
  getActor: () => ({ userId, workspaceId, permissions: admin ? ['console:access'] : [] }),
  now: () => shareNow,
});

let addressStateNow = Date.now();
const addressStateServer = createMockAddressStateServer({
  now: () => addressStateNow,
});
const addressStateSession = (userId: string, workspaceId = 'mock') =>
  addressStateServer.connect(() => ({ userId, workspaceId }));

const conformanceAdapter = Object.assign(Object.create(adapter), {
  menuQuery: (req: Parameters<typeof adapter.menuQuery>[0]) => {
    if (req.endpoint !== 'logKnowledge.specDraft') return adapter.menuQuery(req);
    // serveEndpoint pins the actor synchronously before its first await. Restore immediately: granted
    // conformance reads run concurrently, so an awaited global role switch would leak admin to other ports.
    const previous = getRole(); setRole('admin');
    try { return adapter.menuQuery(req); } finally { setRole(previous); }
  },
  menuAction: (req: Parameters<typeof adapter.menuAction>[0]) =>
    req.action.startsWith('logKnowledge.') || req.action.startsWith('improvement.') || req.action.startsWith('logExplorer.') || req.action.startsWith('logLifecycle.') ? asRole('admin', () => adapter.menuAction(req)) : adapter.menuAction(req),
}) as typeof adapter;

const harness: ServerConformanceHarness = {
  adapter: conformanceAdapter,
  cases,
  actions: [{ spec: fixtureSave, input: { text: 'sample' }, currentVersion: async () => String(fixtureVersion) }, ...actionCases],
  context: SAMPLE_CONTEXT,
  foreignScopeId: 'XIA',
  // Real mock data: the equipment sample sits in MEM/PHOTO (an engineer room), the engineer holds MEM + FDRY and
  // every permission except console:access, and the annotation/telemetry samples follow the usage wire contract.
  // DIFF is a real MEM room granted to admin only — the room re-check sample (06 §22). cycle-time-trend is a
  // time axis, so the annotation range is wall-clock (06 §16).
  ports: {
    options: {
      axisId: 'model', knownValues: ['Lithius-Pro', 'Tactras'], query: 'Lithius', queryValue: 'Lithius-Pro',
      equipment: EQUIPMENT.filter(e => e.site === 'MEM' && USERS[GRANTED].grants.MEM.includes(e.room)).map(e => ({ equipmentId: e.equipmentId, room: e.room, axes: { ...Object.fromEntries(EQUIPMENT_AXES.map(a => [a.id, [e[a.id as 'maker']]])), lineNames: [e.line], prcGroups: [e.prcGroup] } })),
      globalOptions: (['lineNames', 'prcGroups'] as const).map(axisId => ({
        axisId, values: [...new Set(grantedEquipment.map(e => axisId === 'lineNames' ? e.line : e.prcGroup))],
        parents: { roomNames: ['PHOTO'] }, parentValues: [...new Set(grantedEquipment.filter(e => e.room === 'PHOTO').map(e => axisId === 'lineNames' ? e.line : e.prcGroup))],
      })),
      deniedRoomId: EQUIPMENT.find(e => e.site === 'MEM' && e.room === 'DIFF')!.equipmentId, deniedRoom: 'DIFF',
      foreignSiteId: EQUIPMENT.find(e => e.site === 'XIA')!.equipmentId, absentId: '__absent_equipment__',
      deniedOption: { axisId: 'stgroup', value: EQUIPMENT.find(e => e.site === 'MEM' && e.room === 'DIFF')!.stgroup },
      parent: { axisId: 'maker', value: 'TEL', childValue: 'Lithius-Pro' },
    },
    condition: {
      endpoint: 'equipment.master.page',
      axisA: { id: 'stgroup', values: [conditionSample.stgroup, secondGroup.stgroup] },
      axisB: { id: 'team', value: conditionSample.team },
      nonHistoryAxisId: 'stgroup',
    },
    entity: {
      ref: { type: 'equipment', id: 'PHOTO0103', scopeId: 'MEM' },
      permission: menuPermission('equipment:view'),
      ungrantedRoomRef: { type: 'equipment', id: 'DIFF0176', scopeId: 'MEM' },
    },
    annotation: { chartId: 'cycle-time-trend', from: '2026-09-25T10:00:00', to: '2026-09-25T11:00:00', permission: menuPermission('analytics:view') },
    usage: { name: 'entry', menuId: 'equipment', spaceId: spaceId('mars'), path: '/equipment', at: Date.now(), sessionId: 'conformance-tab' },
    clientError: { correlationId: 'client-conformance', menuId: 'equipment', spaceId: spaceId('mars'), path: '/equipment', name: 'TypeError' },
    otherGrantedScopeId: 'FDRY',
    visiblePersonId: GRANTED,
    shareSnapshots: {
      input: shareInput,
      issuer: localShareStore('issuer'),
      other: localShareStore('other'),
      admin: localShareStore('admin', { admin: true }),
      foreign: localShareStore('issuer', { workspaceId: 'foreign', admin: true }),
      expire: expiresAt => { shareNow = expiresAt; },
    },
    addressStates: {
      href: shareInput.href,
      writer: addressStateSession('issuer'),
      other: addressStateSession('other'),
      foreign: addressStateSession('issuer', 'foreign'),
      advance: duration => { addressStateNow += duration; },
    },
    savedViews: { user: savedViewStoreOf('engineer'), admin: savedViewStoreOf('admin'), menuId: 'productivity-overview' },
  },
  asGranted: async fn => {
    const previous = getRole();
    setRole(GRANTED);
    try { return await fn(); } finally { setRole(previous); }
  },
  withoutPermission: async (permission: Permission, fn) => {
    const previous = getRole();
    // The Item comment and both file deletes run as admin, so their permission checks must remove the grant from admin too.
    setRole(permission === 'platform:view' || permission === 'console:access' || permission === CATALOG_PERMISSION || permission === ITEM_PUBLISH || permission === IMPROVEMENT_MANAGE || permission === SPEC_PUBLISH || permission === EXPLORER_INVESTIGATE || permission === EXPLORER_HANDOFF || String(permission).startsWith('lifecycle:') ? 'admin' : GRANTED);
    // The adapter's world is built from the vocabulary above, not the default USERS, so the granted role's list is the session's own array.
    const permissions = adapter.session().user.permissions as Permission[];
    const kept = [...permissions];
    permissions.splice(0, permissions.length, ...kept.filter(p => p !== permission));
    try { return await fn(); } finally {
      permissions.splice(0, permissions.length, ...kept);
      setRole(previous);
    }
  },
  asConsole: async fn => {
    const previous = getRole();
    setRole(CONSOLE);
    try { return await fn(); } finally { setRole(previous); }
  },
  // admin: a different user from the granted engineer, with the chart permission and the MEM grant.
  asOtherAnnotator: async fn => {
    const previous = getRole();
    setRole(CONSOLE);
    try { return await fn(); } finally { setRole(previous); }
  },
};

describeServerConformance('server boundary conformance — mock adapter', harness);

describe('SavedViewStore conformance — SDK fake', () => {
  const fake = createFakeSavedViewStore();
  const user = fake.forActor({ userId: 'owner' });
  const admin = fake.forActor({ userId: 'approver', approver: true });
  const savedViews = { user, admin, menuId: 'productivity-overview' };
  const checks = planServerConformance({ ...harness, ports: { ...harness.ports, savedViews } })
    .filter(check => check.id.startsWith('port · savedViews:'));

  it.each(checks)('$id', async check => {
    expect(check.mode).not.toBe('skipped');
    const outcome = await check.run();
    if (check.uses?.includes('restore')) expect(outcome).toEqual({ skipped: 'restore is optional' });
    else expect(outcome).toBeNull();
  });
});

describe('hidden Scope presentation (#1251)', () => {
  it('no Scope-requiring endpoint belongs to a menu in a space with scopePresentation "hidden"', () => {
    const offenders = endpoints
      .filter(endpoint => endpoint.spec.requiresScope)
      .filter(endpoint => {
        const menu = registry.menus.find(entry => entry.id === endpoint.spec.menuId);
        return menu !== undefined && registry.spaceOf(menu)?.scopePresentation === 'hidden';
      })
      .map(endpoint => endpoint.spec.id);
    expect(offenders).toEqual([]);
  });

  // #3764 C-01: a space none of whose menus requires Scope drew an empty «Scope 선택» chip that changed nothing.
  it('every space with no Scope-requiring menu hides the Scope selector', () => {
    const spacesWithoutScope = registry.spaces
      .filter(space => !registry.menus.some(menu => menu.requiresScope && registry.spaceOf(menu)?.id === space.id))
      .filter(space => space.scopePresentation !== 'hidden')
      .map(space => space.id);
    expect(spacesWithoutScope).toEqual([]);
  });
});

// #605: usage `fromMenuId` is judged by MENU_ID_PATTERN (mock-server; platform-api keeps the same literal). A registered menu id it
// rejected would make every navigation out of that menu fail the whole usage batch.
describe('usage menu-id pattern (#605)', () => {
  it('every menu id the app registers matches it', () => {
    expect(registry.menus.length).toBeGreaterThan(0);
    expect(registry.menus.map(menu => menu.id).filter(id => !MENU_ID_PATTERN.test(id))).toEqual([]);
  });

  // The rule is the Registry's own id shape plus the leak shapes a usage field must not carry, so a downstream id the public Registry accepts is never dropped (R1).
  it.each(['설비목록', '_internal', '-menu', 'ops@daily', 'mars:lot.view', '가'.repeat(80)])('a real createRegistry accepts the menu id %s and the pattern matches it', id => {
    const group = GROUPS.find(g => g.space === null)!;
    const template = MENUS.find(m => m.group === group.id && m.module === undefined)!;
    const menu: MenuEntry = { ...template, id, path: '/downstream-menu', aliases: undefined, primary: true };
    expect(() => createRegistry({ spaces: [], groups: [group], menus: [menu], permissions: PERMISSIONS })).not.toThrow();
    expect(MENU_ID_PATTERN.test(id)).toBe(true);
  });
});


describe('ShareSnapshotStore conformance — SDK fake', () => {
  let now = Date.now();
  const fake = createFakeShareSnapshotStore({ now: () => now });
  const shareSnapshots = {
    input: shareInput,
    issuer: fake.forActor({ userId: 'issuer' }),
    other: fake.forActor({ userId: 'other' }),
    admin: fake.forActor({ userId: 'admin', permissions: ['console:access'] }),
    foreign: fake.forActor({ userId: 'issuer', workspaceId: 'foreign', permissions: ['console:access'] }),
    expire: (expiresAt: number) => { now = expiresAt; },
  };
  const checks = planServerConformance({ ...harness, ports: { ...harness.ports, shareSnapshots } })
    .filter(check => check.id.startsWith('port · shareSnapshots:'));

  expect(checks.length).toBeGreaterThan(0);
  it.each(checks)('$id', async check => {
    expect(check.mode).not.toBe('skipped');
    expect(await check.run()).toBeNull();
  });
});

it('runs all address-state checks against the mock server', () => {
  const checks = planServerConformance(harness).filter(check => check.id.startsWith('port · addressStates:'));
  expect(checks).toHaveLength(7);
  expect(checks.map(check => check.mode)).toEqual(Array(7).fill('sequential'));
});
