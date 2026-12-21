// Thin shipped backend entry (#4466 slice 1). All boot, registration, signal
// handling and graceful shutdown live in `entrypoints/run-server.ts`.

import { runServer } from './entrypoints/run-server.js';

await runServer();
