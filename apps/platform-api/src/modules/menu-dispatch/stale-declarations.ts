// Declaration version check (#4459, ADR-0156): the web sends the digest of the menu declaration snapshot it was built with. When the
// digests differ, the body meets the shared request shape and the first refusal comes from this server's declaration, the answer is
// `declarations_stale` instead of a misleading declaration error; every other request keeps its answer. Both menu ports
// decide with `staleDeclarationsMessage`, so the trigger lives in one place.

/** Request header, lowercase as Fastify exposes it (`X-Platform-Declarations`). */
export const DECLARATIONS_HEADER = 'x-platform-declarations';

const DIGEST = /^sha256:[0-9a-f]{64}$/;

export interface DeclarationsMismatch {
  readonly web: string;
  readonly server: string;
}

/**
 * The two digests when they differ. A missing or malformed header, an equal digest and a server without a snapshot are no mismatch;
 * only a value that matches the pattern ever leaves this function, so nothing else can be echoed or logged.
 */
export function declarationsMismatch(header: unknown, server: string | undefined): DeclarationsMismatch | undefined {
  if (server === undefined || typeof header !== 'string' || !DIGEST.test(header) || header === server) return undefined;
  return { web: header, server };
}

/** A refusal, marked where it is judged: `undeclared` = this server's declaration refuses a body that meets the shared request shape. */
export interface DeclarationFailure {
  readonly undeclared?: true;
}

/** The `error` message that replaces a failure's answer, or `undefined` to answer as usual. Fits the client's 200-character message limit. */
export function staleDeclarationsMessage(mismatch: DeclarationsMismatch | undefined, failure: DeclarationFailure): string | undefined {
  if (!mismatch || !failure.undeclared) return undefined;
  return `declarations_stale: web ${mismatch.web}, server ${mismatch.server}`;
}

/** The client chooses the header value, so the remembered pairs and the log lines are bounded. */
const MAX_RECORDED_PAIRS = 50;

/** Passes each (web, server) digest pair to `warn` once, and nothing more once the bound is reached. One per process, shared by both ports. */
export function createDeclarationsMismatchRecord(warn: (mismatch: DeclarationsMismatch) => void): (mismatch: DeclarationsMismatch) => void {
  const seen = new Set<string>();
  return (mismatch) => {
    const pair = `${mismatch.web} ${mismatch.server}`;
    if (seen.has(pair) || seen.size >= MAX_RECORDED_PAIRS) return;
    seen.add(pair);
    warn(mismatch);
  };
}
