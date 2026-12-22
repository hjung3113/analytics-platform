// Shipped server runner (#4466): the core runner plus the Log, equipment visualization and Reference contributions.

import type { FastifyInstance } from 'fastify';

import { logJobRegistrars } from '../composition/log.js';
import { referenceJobRegistrars } from '../composition/reference.js';
import { sourceAssemblyFromEnv } from '../modules/log-explorer/source-assembly.js';
import { createEmbeddingProvider } from '../modules/voc/embedding/factory.js';
import { type BuildServerOptions, buildServer, shippedServerContributions } from '../server.js';
import { type RunCoreServerDeps, type RunningServer, runCoreServer } from './run-core-server.js';

export type { RunningServer, ServerSignal } from './run-core-server.js';

export interface RunServerDeps extends Omit<RunCoreServerDeps, 'buildServer'> {
  sourceAssemblyFromEnv?: typeof sourceAssemblyFromEnv;
  buildServer?: (opts: BuildServerOptions) => Promise<FastifyInstance>;
}

export async function runServer(deps: RunServerDeps = {}): Promise<RunningServer | undefined> {
  return runCoreServer({ ...deps, buildServer: deps.buildServer ?? buildServer }, (config) => {
    const { sourceReadPort, sourceOwnerAccess } = (deps.sourceAssemblyFromEnv ?? sourceAssemblyFromEnv)();
    const embeddingProvider = createEmbeddingProvider(config);
    return {
      server: shippedServerContributions({
        config,
        embeddingProvider,
        ...(sourceReadPort ? { logExplorer: { sourceReadPort, sourceOwnerAccess } } : {}),
      }),
      jobRegistrars: [...logJobRegistrars, ...referenceJobRegistrars({ config, embeddingProvider })],
    };
  });
}
