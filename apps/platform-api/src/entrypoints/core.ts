// Core-only boot entry (#4466 slice 2a). `tsconfig.core.json` holds only what this file reaches;
// `entrypoints/__tests__/artifact-boot.integration.test.ts` boots it from source and records the product modules it
// still pulls in. The shipped entry stays `src/index.ts`. Today it runs the full runner, so the closure is full too.

import { runServer } from './run-server.js';

await runServer();
