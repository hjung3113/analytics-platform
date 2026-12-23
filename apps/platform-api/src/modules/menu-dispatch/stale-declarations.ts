// Declaration version check (#4459, ADR-0156): the web sends the digest of the menu declaration snapshot it was built with, and a
// request from another build is answered `declarations_stale` instead of a misleading declaration error. DB-free and pure; both
// menu routes decide with `staleDeclarationsMessage`, so the trigger lives in one place.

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

/** The `error` message that replaces the answer, or `undefined` to answer as usual. Fits the client's 200-character message limit. */
export function staleDeclarationsMessage(mismatch: DeclarationsMismatch | undefined): string | undefined {
  return mismatch && `declarations_stale: web ${mismatch.web}, server ${mismatch.server}`;
}
