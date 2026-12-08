// The one way a route iterates multipart parts (#3851): `req.parts()` plus the parser's verdict on the closing boundary.
// `@fastify/multipart` ends `req.parts()` normally when the parser reports "Unexpected end of multipart data" (`index.js`
// `parts()` resolves null), so a body cut off after its last part would read as complete. This iterator throws
// `MultipartUnexpectedEndError` after the last part instead; each route's existing `catch` judges it like any other parse
// error. Remove the watch once the plugin rejects `req.parts()` on that error by itself.

import type { IncomingMessage } from 'node:http';

import type { Multipart } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';

/** The parser's error for a body that ended before its closing boundary (`--boundary--`); busboy's Dicer raises it. */
const UNEXPECTED_END_OF_MULTIPART = 'Unexpected end of multipart data';

/** A body that ended without its closing boundary. `code` lets callers classify it beside the plugin's own `FST_*` codes. */
export class MultipartUnexpectedEndError extends Error {
  readonly code = 'MULTIPART_UNEXPECTED_END';

  constructor(cause: Error) {
    super('multipart body ended without its closing boundary', { cause });
    this.name = 'MultipartUnexpectedEndError';
  }
}

/**
 * The plugin creates its parser and pipes the request into it on the iterator's first step. Wrapping `pipe` on this one
 * request until then hears the parser's own verdict without reading a byte ahead of it.
 * `attachments/__tests__/upload-part-closing-boundary.test.ts` fails over a real socket if a plugin upgrade stops piping
 * the request this way.
 */
function watchUnexpectedEnd(raw: IncomingMessage): { error: () => Error | undefined; release: () => void } {
  let error: Error | undefined;
  const inheritedPipe = !Object.hasOwn(raw, 'pipe');
  const pipe = raw.pipe;
  const release = () => {
    if (inheritedPipe) Reflect.deleteProperty(raw, 'pipe');
    else raw.pipe = pipe;
  };
  raw.pipe = function pipeIntoParser(this: IncomingMessage, parser, options) {
    release();
    parser.on('error', (err: unknown) => {
      if (err instanceof Error && err.message === UNEXPECTED_END_OF_MULTIPART) error = err;
    });
    return pipe.call(this, parser, options);
  } as IncomingMessage['pipe'];
  return { error: () => error, release };
}

/**
 * `req.parts(options)` that throws `MultipartUnexpectedEndError` once the parts end if the body had no closing boundary.
 * A consumer that stops early (`return`/`break`) restores the request as well. The watch is installed on the first step,
 * right before the parser exists.
 */
export async function* multipartParts(
  req: FastifyRequest,
  options: Parameters<FastifyRequest['parts']>[0],
): AsyncGenerator<Multipart, void, undefined> {
  const parser = watchUnexpectedEnd(req.raw);
  try {
    yield* req.parts(options);
  } finally {
    parser.release();
  }
  // Recorded synchronously in the parser's `error` emit, before the plugin's null reached the loop above.
  const unexpectedEnd = parser.error();
  if (unexpectedEnd) throw new MultipartUnexpectedEndError(unexpectedEnd);
}
