import { errorCodeSchema } from '@ap/feature-shared/core';
import type { FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

import { replyIfDbTimeout } from './db-timeout.js';
import { type ZodIssueShape, fieldsFromZodIssues, statusForCode } from './errors.js';

// ── Error handler ─ FO ADR-0012 envelope ────────────────────────────────
// Runs on the ROOT Fastify instance, never inside app.register(): a
// plugin's setErrorHandler is encapsulated and would not cover sibling
// product routes.
export function registerHttpErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    // HttpError instances carry an FO ADR-0012 code. Use the zod enum schema
    // (closed ErrorCode union from @ap/feature-shared) so an unknown code like
    // `internal.something_new` falls through to the generic 500 branch
    // below instead of being silently widened by a regex+`as never` cast.
    // `throw` takes any value, so `err` may be no Error: only its named fields are read. A thrown null fails on the next
    // line and Fastify answers 500 with that TypeError's text (fixed by core-transport-answers.test.ts).
    const thrown = err as { code?: unknown; message?: unknown };
    const rawCode = thrown.code;
    if (typeof rawCode === 'string') {
      const parsed = errorCodeSchema.safeParse(rawCode);
      if (parsed.success) {
        const status = statusForCode(parsed.data);
        const errDetail = (err as { detail?: Record<string, unknown> }).detail;
        if (status === 429 && typeof errDetail?.retry_after_seconds === 'number') {
          reply.header('Retry-After', String(errDetail.retry_after_seconds));
          req.log.warn({ code: parsed.data }, 'rate limit exceeded');
        }
        // F3: `requestable_permission` belongs at the top level of ErrorEnvelope
        // (FO ADR-0012 / packages/feature/shared/src/core/errors/codes.ts:67-71). Hoist it out
        // of `detail` when present so the wire format matches the typed contract.
        let hoisted: Record<string, unknown> | undefined;
        let cleanDetail: Record<string, unknown> | undefined = errDetail;
        if (errDetail && 'requestable_permission' in errDetail) {
          const { requestable_permission, ...rest } = errDetail;
          hoisted = requestable_permission as Record<string, unknown>;
          cleanDetail = Object.keys(rest).length > 0 ? rest : undefined;
        }
        const envelope: Record<string, unknown> = {
          code: parsed.data,
          message: thrown.message,
          detail: cleanDetail,
        };
        if (hoisted !== undefined) envelope.requestable_permission = hoisted;
        return reply.code(status).send(envelope);
      }
    }
    // #1266 b3: DB time budgets (statement/lock/idle-tx/pool acquire) → 503.
    const timedOut = replyIfDbTimeout(err, req, reply);
    if (timedOut) return timedOut;
    // Zod validation errors surface via fastify-type-provider-zod with
    // statusCode 400; remap to FO ADR-0012 envelope. The provider wraps each
    // Zod issue as `{ instancePath, params: { issue } }` (#3330), so unwrap
    // `params.issue` before slimming each entry to `{path, code}` so internal
    // messages and discriminator details are not exposed (review HTTP-M-1, CWE-209).
    const validation = (err as { validation?: unknown }).validation;
    if (validation) {
      const issues: ZodIssueShape[] = hasZodFastifySchemaValidationErrors(err)
        ? err.validation.map((entry) => entry.params.issue)
        : [];
      return reply.code(422).send({
        code: 'validation.failed',
        message: thrown.message,
        detail: { fields: fieldsFromZodIssues(issues) },
      });
    }
    const statusCode = (err as { statusCode?: unknown }).statusCode;
    if (
      typeof statusCode === 'number' &&
      Number.isInteger(statusCode) &&
      statusCode >= 400 &&
      statusCode <= 499
    ) {
      req.log.info(
        { ...(typeof rawCode === 'string' ? { code: rawCode } : {}), statusCode },
        'malformed request',
      );
      return reply.code(statusForCode('validation.malformed_request')).send({
        code: 'validation.malformed_request',
        message: 'malformed request',
      });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ code: 'internal.unexpected', message: 'internal server error' });
  });
}
