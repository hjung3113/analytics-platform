// Core-only boot entry (#4466): the core runner without any product contribution, so no Log, EQV or Reference route,
// menu, job or pool exists. `tsconfig.core.json` holds only what this file reaches;
// `entrypoints/__tests__/artifact-boot.integration.test.ts` emits it into a temporary directory, boots that output and
// fails when a product file is in it. The shipped entry stays `src/index.ts`: `tsconfig.json` excludes this file, so
// the build emits no `dist/` output for it (the source file is still in the deployed package), and
// `tsconfig.platform-tests.json` type-checks it.

import { runCoreServer } from './run-core-server.js';

await runCoreServer();
