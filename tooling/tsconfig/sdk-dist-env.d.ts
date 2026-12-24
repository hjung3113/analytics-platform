// The one Node global SDK source reads: dev-only checks compare `process.env.NODE_ENV`, which the consumer's bundler replaces
// (#2951, #3028). SDK dist builds run with `types: []` so the emitted declarations never need @types/node; this declares just
// that expression for them. Workspace typechecks get the full type from @types/node, listed in each package's `types` (TS 7 includes none by default, #3030).
declare const process: { readonly env: { readonly NODE_ENV?: string } };

// The one Node module: the test-only entry `@ap/components/testing/engines` runs under Vitest, and its emitted declarations do not name it (#4493).
declare module 'node:async_hooks' {
  export class AsyncLocalStorage { static snapshot(): <R>(fn: () => R) => R; }
}
