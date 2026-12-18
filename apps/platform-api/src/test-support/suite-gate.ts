// Per-file gate for the watch entry points (`pnpm test:watch`, the Vitest IDE extension and UI) — #4382.
//
// `global-setup.ts` refuses an unauthorized database target before the first run, but Vitest keeps the loaded
// global setup and skips calling it again on a rerun, so a throwing first run would otherwise be followed by
// reruns whose suites write to the refused database. This setup file runs before every test file on every run
// and rerun, with the same policy, in process (a few microseconds per file).
//
// Silent and free without a database in the environment.

import { authorizeTestDbReset } from './test-db-guard.js';

await authorizeTestDbReset();
