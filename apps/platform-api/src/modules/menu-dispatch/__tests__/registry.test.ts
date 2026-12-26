import { describe, expect, it } from 'vitest';

import { platformVocab } from '../../platform-port/__tests__/platform-vocab.js';
import { MenuDispatchRegistrationError, SITE_BOUND_KEYS, createMenuDispatchRegistry } from '../registry.js';
import { registryOf, testAction, testEndpoint } from './test-declarations.js';

const refused = (build: () => unknown) => {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(MenuDispatchRegistrationError);
    return (error as Error).message;
  }
  throw new Error('registration was accepted');
};

describe('menu dispatch registration validation', () => {
  it('accepts a consistent endpoint + action pair', () => {
    const endpoint = testEndpoint().declaration;
    const action = testAction({ invalidates: ['test.rows'] }).declaration;
    const registry = registryOf([endpoint], [action]);
    expect(registry.endpointIds).toEqual(['test.rows']);
    expect(registry.actionIds).toEqual(['test.save']);
  });

  it.each([
    ['endpoint requiresScope names #1087', () => registryOf([testEndpoint({ requiresScope: true }).declaration]), /requiresScope.*#1087/],
    ['endpoint mergeTimeDomain names #1087', () => registryOf([testEndpoint({ mergeTimeDomain: true }).declaration]), /mergeTimeDomain.*#1087/],
    ['action requiresScope names #1087', () => registryOf([], [testAction({ requiresScope: true }).declaration]), /requiresScope.*#1087/],
    ['duplicate endpoint id', () => registryOf([testEndpoint().declaration, testEndpoint().declaration]), /registered twice/],
    ['duplicate action id', () => registryOf([], [testAction().declaration, testAction().declaration]), /registered twice/],
    ['invalidates an unregistered endpoint', () => registryOf([], [testAction({ invalidates: ['test.gone'] }).declaration]), /not a registered endpoint/],
    [
      'invalidates an endpoint of another menu',
      () => registryOf([testEndpoint({ menuId: 'other' }).declaration], [testAction({ invalidates: ['test.rows'] }).declaration]),
      /belongs to menu other/,
    ],
    [
      "version action without currentVersion",
      () => {
        const { declaration } = testAction({ concurrency: 'version' });
        const { currentVersion: _reader, ...withoutReader } = declaration;
        return registryOf([], [withoutReader]);
      },
      /needs a currentVersion/,
    ],
    ['maxRows zero', () => registryOf([testEndpoint({ limits: { maxRows: 0 } }).declaration]), /positive integer/],
    ['maxRows fraction', () => registryOf([testEndpoint({ limits: { maxRows: 1.5 } }).declaration]), /positive integer/],
    ['maxRows on a paged endpoint', () => registryOf([testEndpoint({ paramKeys: ['page', 'pageSize'], limits: { maxRows: 10 } }).declaration]), /paged endpoint/],
    ['maxRows on a cursor endpoint', () => registryOf([testEndpoint({ paramKeys: ['cursor'], limits: { maxRows: 10 } }).declaration]), /paged endpoint/],
    ['maxEquipment zero', () => registryOf([testEndpoint({ requiresScope: true, limits: { maxEquipment: 0 } }).declaration]), /maxEquipment must be a positive integer/],
    ['maxEquipment fraction', () => registryOf([testEndpoint({ requiresScope: true, limits: { maxEquipment: 1.5 } }).declaration]), /maxEquipment must be a positive integer/],
    ['maxEquipment without Scope', () => registryOf([testEndpoint({ limits: { maxEquipment: 5 } }).declaration]), /maxEquipment needs requiresScope/],
    ['maxHours without time', () => registryOf([testEndpoint({ limits: { maxHours: 24 } }).declaration]), /context\.time/],
    ...(['roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'recipe', 'ppid'] as const).map(
      (key): [string, () => unknown, RegExp] => [
        `scope-free endpoint applying ${key} (rule 6)`,
        () => registryOf([testEndpoint({ context: { [key]: 'apply' } }).declaration]),
        new RegExp(`site-bound context ${key}`),
      ],
    ),
    ['requiredContext not applied', () => registryOf([testEndpoint({ requiredContext: ['line'] }).declaration]), /requiredContext line/],
  ])('refuses %s', (_name, build, message) => {
    expect(refused(build)).toMatch(message);
  });

  it('accepts scope-free time/metric/reference of a site-bound key', () => {
    expect(() =>
      registryOf([
        testEndpoint({ context: { time: 'apply', metric: 'apply', selection: 'reference' } })
          .declaration,
      ]),
    ).not.toThrow();
  });

  it('keeps the site-bound key list equal to the contract list in vocab.json', () => {
    expect([...SITE_BOUND_KEYS]).toEqual(platformVocab().siteBoundContextKeys);
  });

  it('reports every problem at once, not only the first', () => {
    const message = refused(() =>
      createMenuDispatchRegistry([
        {
          endpoints: [testEndpoint({ requiresScope: true }).declaration],
          actions: [testAction({ invalidates: ['test.gone'] }).declaration],
        },
      ]),
    );
    expect(message).toMatch(/requiresScope/);
    expect(message).toMatch(/not a registered endpoint/);
  });

  it('accepts a version action with a reader and maxRows on a non-paged endpoint', () => {
    expect(() =>
      registryOf(
        [testEndpoint({ limits: { maxRows: 100 } }).declaration],
        [testAction({ concurrency: 'version' }).declaration],
      ),
    ).not.toThrow();
  });
});

it('rejects a requiredAnyContext key outside the endpoint projection', () => {
  expect(() => registryOf([testEndpoint({ requiredAnyContext: ['selection'] }).declaration])).toThrow(/requiredAnyContext selection/);
});

it.each([
  ['missing receiptPaths', undefined, /receiptPaths is required/],
  ['overlapping receipt classes', { targets: ['id'], fixed: ['id'] }, /receipt\.id has multiple classifications/],
  ['blank metadata reason', { metadata: { id: ' ' } }, /receipt\.id needs a metadata reason/],
])('rejects an action with %s', (_name, receiptPaths, message) => {
  const { declaration } = testAction();
  Object.assign(declaration, { receiptPaths });
  const error = refused(() => registryOf([], [declaration]));
  expect(error).toContain('action test.save:');
  expect(error).toMatch(message);
});

it.each(['', '.id', 'item..id', 'item.[]', 'id.'])('rejects a receipt declaration with an empty segment in "%s"', path => {
  const { declaration } = testAction();
  declaration.receiptPaths = { targets: [path] };
  expect(refused(() => registryOf([], [declaration])))
    .toContain(`action test.save: invalid receipt path ${JSON.stringify(path)}`);
});

/** What `declaredContribution` adds: the ids and digest of the snapshot its bundle was checked against. */
const fromSnapshot = (endpointIds: readonly string[], digit = 'a') => ({ declarationSnapshot: { endpointIds, digest: `sha256:${digit.repeat(64)}` } });
const served = (id: string) => ({ endpoints: [testEndpoint({ id }).declaration] });
/** The JSON array that ends the missing-endpoints line, as an operator would copy it. */
const pastedIds = (message: string): unknown => JSON.parse(/does not serve.*?(\[.*\])$/m.exec(message)?.[1] ?? 'null');

describe('snapshot endpoints nobody serves (#4459, ADR-0156 decision 4)', () => {
  it('refuses every snapshot id no contribution registers, naming each and the way out, with the other problems', () => {
    const message = refused(() => createMenuDispatchRegistry(
      [fromSnapshot(['test.rows', 'sample.demo.x', 'sample.demo.y']), served('test.rows'), served('test.rows')],
    ));
    expect(message).toMatch(/does not serve.*declaration bundle's endpoints.*absent on purpose.*unimplementedEndpoints/);
    expect(pastedIds(message)).toEqual(['sample.demo.x', 'sample.demo.y']);
    expect(message).toMatch(/^- endpoint test\.rows: registered twice$/m);
  });

  it('keeps the list valid JSON for an id with a quote, and in snapshot order without repeats', () => {
    const ids = ['sample.demo."z"', 'sample.demo.a'];
    expect(pastedIds(refused(() => createMenuDispatchRegistry([fromSnapshot(ids), fromSnapshot(ids)])))).toEqual(ids);
  });

  it('shows no list when another problem refuses the start and no id is missing', () => {
    const message = refused(() => createMenuDispatchRegistry([fromSnapshot(['test.rows']), served('test.rows'), served('test.rows')]));
    expect(message).toBe('menu dispatch registration refused:\n- endpoint test.rows: registered twice');
  });

  it('accepts ids served by a module or by the bundle, whichever contribution registers them', () => {
    const bundle = { ...served('sample.demo.bundle'), ...fromSnapshot(['sample.demo.module', 'sample.demo.bundle']) };
    for (const contributions of [[served('sample.demo.module'), bundle], [bundle, served('sample.demo.module')]]) {
      expect([...createMenuDispatchRegistry(contributions).endpointIds].sort()).toEqual(['sample.demo.bundle', 'sample.demo.module']);
    }
  });

  it('refuses contributions built from different snapshots and accepts two built from the same one', () => {
    expect(refused(() => createMenuDispatchRegistry([fromSnapshot([], 'a'), fromSnapshot([], 'b')]))).toMatch(/different menu declaration snapshots: sha256:a{64}, sha256:b{64}/);
    expect(createMenuDispatchRegistry([fromSnapshot([]), fromSnapshot([])]).declarationsDigest).toBe(`sha256:${'a'.repeat(64)}`);
  });

  it('checks nothing without a snapshot', () => {
    expect(createMenuDispatchRegistry([served('test.rows')]).declarationsDigest).toBeUndefined();
  });
});

describe('deliberately absent endpoints: unimplementedEndpoints (#4459)', () => {
  it('accepts an id a contribution lists as unimplemented and names the list as the second way out for the others', () => {
    const listed = { unimplementedEndpoints: ['sample.demo.absent'] };
    expect(createMenuDispatchRegistry([listed, fromSnapshot(['sample.demo.absent'])]).isUnimplementedEndpoint?.('sample.demo.absent')).toBe(true);
    const message = refused(() => createMenuDispatchRegistry([listed, fromSnapshot(['sample.demo.absent', 'sample.demo.x'])]));
    expect(message).toMatch(/unimplementedEndpoints/);
    expect(pastedIds(message)).toEqual(['sample.demo.x']);
  });

  it.each(['before', 'after'])('refuses a bundle-listed id that a module registered %s it implements', (order) => {
    const list = { unimplementedEndpoints: ['test.rows'], unimplementedMustStayAbsent: true as const };
    const contributions = order === 'before' ? [served('test.rows'), list] : [list, served('test.rows')];
    expect(refused(() => createMenuDispatchRegistry(contributions))).toMatch(/endpoint test\.rows: .*this server implements it/);
  });
});
