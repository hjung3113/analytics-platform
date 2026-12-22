import { describe, expect, it } from 'vitest';
import { chooseAssembly, e2eAppUse, legacyAddressExpression, MISSING_ASSEMBLY_MESSAGE } from './assembly-choice.ts';

const pick = (mode: string, command: 'build' | 'serve', isPreview = false, env: Record<string, string> = {}) =>
  chooseAssembly({ mode, command, isPreview, env });

describe('chooseAssembly (#154 FIX1)', () => {
  it('uses the real assembly only for the real-mode dev server', () => {
    expect(pick('real', 'serve')).toEqual({ kind: 'real-dev' });
  });

  it('keeps the production rule for a real-mode build: the env is required and wins', () => {
    expect(() => pick('real', 'build')).toThrow(MISSING_ASSEMBLY_MESSAGE);
    expect(pick('real', 'build', false, { AP_PLATFORM_ASSEMBLY: '/x/in-house.tsx' })).toEqual({ kind: 'injected', path: '/x/in-house.tsx' });
  });

  it('leaves real-mode preview unchanged: nothing is resolved', () => {
    expect(pick('real', 'serve', true)).toEqual({ kind: 'unresolved' });
  });

  it.each(['development', 'mock', 'test'])('uses the mock assembly in mode %s', (mode) => {
    expect(pick(mode, 'build')).toEqual({ kind: 'mock' });
    expect(pick(mode, 'serve')).toEqual({ kind: 'mock' });
  });

  it('requires the env for a production build and honours the graph-check exemption', () => {
    expect(() => pick('production', 'build')).toThrow();
    expect(pick('production', 'build', false, { AP_PROD_GRAPH_CHECK: '1' })).toEqual({ kind: 'unresolved' });
  });
});

describe('e2eAppUse (#4451)', () => {
  const use = (mode: string, command: 'build' | 'serve', isPreview = false, env: Record<string, string> = {}) =>
    e2eAppUse({ mode, command, isPreview, env });
  const E2E = { AP_E2E_BUILD: '1' };

  it('is the dev server, and the contract suite’s build and its preview', () => {
    expect(use('development', 'serve')).toBe('dev-server');
    expect(use('development', 'build', false, E2E)).toBe('build');
    expect(use('development', 'serve', true, E2E)).toBe('build');
  });

  it.each([
    ['demo build', 'mock', 'build', false, {}],
    ['demo build with the E2E variable', 'mock', 'build', false, E2E],
    ['demo build under a development NODE_ENV', 'mock', 'build', false, { ...E2E, NODE_ENV: 'development' }],
    ['demo preview with the E2E variable', 'mock', 'serve', true, E2E],
    ['development build without the E2E variable', 'development', 'build', false, { NODE_ENV: 'development' }],
    ['vitest', 'test', 'serve', false, E2E],
    ['real dev server', 'real', 'serve', false, E2E],
    ['production build', 'production', 'build', false, E2E],
  ] as const)('is off for a %s', (_name, mode, command, isPreview, env) => {
    expect(use(mode, command, isPreview, env)).toBeNull();
  });
});

describe('legacyAddressExpression (#4451)', () => {
  const legacyAt = (statePort: string, href: string) =>
    new Function('location', `return ${legacyAddressExpression(statePort)}`)(new URL(href)) as boolean;

  it.each(['80', '4194'])('gives short addresses only to the state server on port %s', (port) => {
    expect(legacyAt(port, `http://127.0.0.1:${port}/home`)).toBe(false);
    expect(legacyAt(port, 'http://127.0.0.1:4190/home')).toBe(true);
  });

  it('keeps legacy addresses on port 80 when another port is the state server', () => {
    expect(legacyAt('4194', 'http://127.0.0.1/home')).toBe(true);
  });
});
