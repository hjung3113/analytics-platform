// Shipped server runner (#4466 slices 1 and 2a): the core runner plus the Log and equipment visualization contributions.

import type { FastifyInstance } from 'fastify';

import { logJobRegistrars } from '../composition/log.js';
import { sourceAssemblyFromEnv } from '../modules/log-explorer/source-assembly.js';
import { type BuildServerOptions, buildServer, shippedServerContributions } from '../server.js';
import { type RunCoreServerDeps, type RunningServer, runCoreServer } from './run-core-server.js';

export type { RunningServer, ServerSignal } from './run-core-server.js';

export interface RunServerDeps extends Omit<RunCoreServerDeps, 'buildServer'> {
  sourceAssemblyFromEnv?: typeof sourceAssemblyFromEnv;
  buildServer?: (opts: BuildServerOptions) => Promise<FastifyInstance>;
}

export async function runServer(deps: RunServerDeps = {}): Promise<RunningServer | undefined> {
  return runCoreServer({ ...deps, buildServer: deps.buildServer ?? buildServer }, () => {
    const { sourceReadPort, sourceOwnerAccess } = (deps.sourceAssemblyFromEnv ?? sourceAssemblyFromEnv)();
    return {
      server: shippedServerContributions(sourceReadPort ? { logExplorer: { sourceReadPort, sourceOwnerAccess } } : {}),
      jobRegistrars: logJobRegistrars,
    };
  });
}
