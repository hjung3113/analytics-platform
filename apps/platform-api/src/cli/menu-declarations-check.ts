// Judges a declaration bundle and its menu snapshot as the starting server would, without starting one (#4655). upgrade.sh
// runs it in the target image while the old service still serves. The rules and messages are the server's own.
// Usage: node dist/cli/menu-declarations-check.js <bundle-file> <snapshot-file>
// It opens these two files only: no environment, database, network, credential or key file. It cannot see what depends on
// those, so exit 0 does not mean that the server will start.
// Stdout: the snapshot schemaVersion this server reads. Exit 0: nothing refused; 3: the server would refuse these files,
// with its message on stderr; 2: usage; anything else: the check could not run.
import { serverMenuContributions } from '../composition/core-server.js';
import { createDb } from '../db/client.js';
import { readMenuDeclarations } from '../menu-declarations.js';
import { DeclarationBundleError } from '../modules/menu-dispatch/declarations-file.js';
import { declaredContribution } from '../modules/menu-dispatch/declared-endpoints.js';
import { MENU_SNAPSHOT_SCHEMA_VERSION } from '../modules/menu-dispatch/menu-snapshot.js';
import { MenuDispatchRegistrationError, createMenuDispatchRegistry } from '../modules/menu-dispatch/registry.js';
import { createCheckService } from '../modules/permissions/check-service.js';
import { shippedMenuContributions } from '../server.js';

export const REFUSED_EXIT_CODE = 3;

/** Stands in for what menus call only on a request. Reading or calling it while the menus are declared is a fault of this check. */
function requestTimeOnly<T extends object>(name: string): T {
  const refuse = (): never => {
    throw new Error(`the menu declaration check has no ${name}`);
  };
  return new Proxy(refuse, { get: refuse, apply: refuse }) as unknown as T;
}

/** Throws the server's own `DeclarationBundleError` or `MenuDispatchRegistrationError`. */
export async function checkMenuDeclarations(bundleFile: string, snapshotFile: string): Promise<void> {
  const { bundle, snapshot } = await readMenuDeclarations(bundleFile, snapshotFile);
  // The pool connects on its first query, and declaring menus sends none. The address does not resolve.
  const handle = createDb('postgresql://menu-declarations-check.invalid/none');
  const closers: (() => Promise<void>)[] = [];
  try {
    const declared = declaredContribution({
      bundle,
      snapshot,
      forwarder: requestTimeOnly('forwarder'),
      checkService: (capabilities) => createCheckService({ db: handle.db, capabilities }),
    });
    const contributions = serverMenuContributions({ menuContributions: shippedMenuContributions(), menuDispatch: [declared] }, {
      db: handle.db,
      pool: handle.pool,
      checkService: createCheckService({ db: handle.db }),
      notify: requestTimeOnly('notifier'),
      entityLinks: requestTimeOnly('entity links service'),
      tokenIsActive: requestTimeOnly('token service'),
      attachments: requestTimeOnly('attachments service'),
      log: requestTimeOnly('log'),
      onClose: (close) => void closers.push(close),
    });
    createMenuDispatchRegistry(contributions, {
      // Whether the installation has a Scope source depends on its env file, so its absence is never a problem here.
      scopeResolver: requestTimeOnly('Scope resolver'),
      ...(bundle.timeDomainAssertions ? { timeDomainAssertions: bundle.timeDomainAssertions } : {}),
    });
  } finally {
    await Promise.all([...closers.map((close) => close()), handle.close()]);
  }
}

async function main(): Promise<void> {
  const [bundleFile, snapshotFile, ...rest] = process.argv.slice(2);
  if (!bundleFile || !snapshotFile || rest.length > 0) {
    console.error('usage: menu-declarations-check.js <bundle-file> <snapshot-file>');
    process.exitCode = 2;
    return;
  }
  console.info(MENU_SNAPSHOT_SCHEMA_VERSION);
  try {
    await checkMenuDeclarations(bundleFile, snapshotFile);
  } catch (error) {
    if (!(error instanceof DeclarationBundleError || error instanceof MenuDispatchRegistrationError)) throw error;
    console.error(error.message);
    process.exitCode = REFUSED_EXIT_CODE;
  }
}

if (/(?:^|\/)menu-declarations-check\.(?:ts|js)$/.test(process.argv[1] ?? '')) await main();
