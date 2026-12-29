// Thin shipped backend entry (#4466 slice 1). `entrypoints/run-server.ts` adds the product contributions; boot,
// registration, signal handling and graceful shutdown live in `entrypoints/run-core-server.ts`.

import { runServer } from './entrypoints/run-server.js';

await runServer();
