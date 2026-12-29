# Operational safety: rate limit, security headers, migrations, idempotency

## Status

Accepted.

Amended by [ADR-0064](0064-survey-provenance-read-boundary.md) (2026-10-13) on the decisions
recorded in the dated amendment below; affected historical text is superseded.

Four small but load-bearing decisions that the engineering skills and reviewers need a stable answer to. None of them is large enough to deserve a separate ADR; they share one document and one reopening discipline.

## Rate limit

`@fastify/rate-limit` is installed with a Postgres-backed store so limits survive across pods (the in-memory store would let an actor exceed the limit by hitting different pods). Defaults:

```text
- Per-Actor (when authenticated):     100 requests / minute
- Per-Actor session menu-query:       600 requests / minute (POST /api/v1/menu-query, session cookie only)
- Per-IP   (when unauthenticated):     50 requests / minute
- Per-Actor mutation tier:             10 requests / minute on POST/PUT/PATCH/DELETE
- Per-Actor VOC triage commit:          60 requests / minute (PATCH /vocs/:id)
- Per-Actor Sensitive Permission use:   5 requests / minute (Task Request Self-Approval, Permission Request decisions)
```

Authenticated rate-limit buckets are resolved in `onRequest` from the opaque
session cookie via a read-only session lookup, because `req.session` is only
populated later by route `preHandler`s. The lookup is fronted by a per-process
LRU cache keyed by `sha256(session_cookie)` with a 30-second TTL and 1000-entry
cap, so hot authenticated traffic does not spend one pool checkout per request
before route handlers run. Raw session tokens are not cache keys. If that lookup
fails or the session is not active, rate limiting falls back to the per-IP
anonymous bucket and logs a warn event instead of failing the request. Cross-pod
session-revoke staleness is bounded by the 30-second cache TTL.

Limit responses use the ADR-0012 envelope: `{ code: 'rate_limited.actor', message: '...', detail: { retry_after_seconds } }`. The response also carries `Retry-After` so generic HTTP clients honor it.

Rate-limit decisions are **not** audited (volume; would drown the audit log). They are logged at `warn` level so spikes are still visible in the company log collector (per ADR-0013).

Named per-route tiers are the `rateLimitConfig` object decorated on the app in `apps/backend/src/server.ts`. Pass the tier a plugin needs into that plugin's options, then set it on the one route with `config: { rateLimit: rateLimitConfig.<tier> }` (`apps/backend/src/modules/permissions/routes.ts` uses `sensitive`; `apps/backend/src/modules/attachments/routes.ts` uses `attachmentMutation`). The per-actor and per-IP defaults in the list above are the global plugin `max` in that same file, not keys on `rateLimitConfig`.

### Self-approval enforcement consequence (#1180)

The approve route retains its mutation tier. After loading and locking the stored
Task Request on an idempotency miss, self-approval increments the same Postgres
`(workspace_id:actor_id, sensitive)` bucket independently (60,000 ms, max 5).
A second `app.rateLimit()` handler cannot enforce both tiers: the plugin marks a
request as already checked. The independent increment persists across command
rollback; a 429 precedes even denied-approval audit, propagates the standard
envelope and Retry-After, and leaves no decision/notification/idempotency record.
Successful idempotent replays do not execute or charge the sensitive command again.

## Security headers

`@fastify/helmet` is mounted with the defaults enabled (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security`, `Referrer-Policy: strict-origin-when-cross-origin`) **plus** an explicit Content-Security-Policy:

```text
default-src 'self';
script-src 'self';                                                -- no inline scripts, no eval
style-src 'self' 'unsafe-inline';                                  -- shadcn/Tailwind generates inline style attributes; class-based wins long term
img-src 'self' data: {{ATTACHMENT_ORIGIN}};                        -- images include our attachment proxy origin
font-src 'self' data:;
connect-src 'self' {{ATTACHMENT_ORIGIN}};
frame-ancestors 'none';
form-action 'self';
base-uri 'self';
object-src 'none';
```

`{{ATTACHMENT_ORIGIN}}` is resolved at boot from `PUBLIC_ATTACHMENT_ORIGIN` env var; the attachment endpoint is always same-origin in MVP but the CSP slot is parameterised so a future ADR can move attachments to a sub-origin without code change. Inline scripts and `eval` are forbidden in MVP — this rules out a class of XSS escalations through rich-content rendering.

CORS: not enabled. Frontend and backend share an origin behind the ingress. Adding CORS later is a follow-up ADR with a explicit allowlist; we do not configure permissive CORS in dev to avoid the habit.

## DB migrations

Migrations are authored as **Drizzle Kit-generated SQL files** committed to `apps/backend/migrations/`:

```text
1. Edit the Drizzle schema in apps/backend/src/db/schema/*.ts.
2. From the repository root, run `pnpm --filter backend db:generate` (bundle the schema, then run generate). The filename uses the four-digit `NNNN_slug.sql` form.
3. Review the generated SQL, journal, and snapshot together. Hand-edit the SQL only if Drizzle's diff is wrong or unsafe (e.g. add `CONCURRENTLY`, split a one-line column rename into add+backfill+drop, declare an explicit `USING` for type changes).
4. Commit the schema change and the SQL file together.
5. The migration job (one k8s Job per release) runs `pnpm drizzle-kit migrate` against the target database.
```

`drizzle-kit push` is **not used** outside local dev. `drizzle-kit check` only validates journal/migration-file consistency — it cannot detect drift between the TS schema and the committed migrations. That drift is caught by the `pnpm gate:db-migration-drift` gate, which runs `drizzle-kit generate` against a throwaway copy of the committed migrations and fails if generate would emit any new SQL or journal entry.

Index conventions for review:

- Every foreign-key column gets its own index unless a covering composite already exists.
- Every `(workspace_id, ...)` query path starts with `workspace_id` in the index — workspace tenancy is the outermost filter on every read.
- `core.audit_log` indexed on `(workspace_id, created_at desc)` and `(workspace_id, subject_type, subject_id, created_at desc)`.
- `core.notifications` indexed on `(workspace_id, actor_id, read_at, created_at desc)`.
- `core.entity_links` indexed on `(workspace_id, source_type, source_id)` and `(workspace_id, target_type, target_id)`.

Other database conventions:

- All primary keys are `uuid` (v7 from `pg_uuidv7` if available, else app-side v4).
- All timestamps are `timestamptz`, defaulted to `now()` server-side.
- All money/quantity columns use explicit `numeric(p, s)` — no `float`.
- Soft delete is *not* the default; if a domain needs it, a per-table `archived_at` column with explicit query helpers, never a global `WHERE deleted_at IS NULL` middleware.

## Idempotency

Mutation endpoints accept an optional `Idempotency-Key` header (UUIDv4 client-generated). When present, the handler:

1. Looks up `core.idempotency_keys WHERE actor_id, key` (24-hour TTL).
2. If found and the stored request hash matches, returns the stored response verbatim.
3. If found but the request hash differs (same key, different payload — client bug), returns `409 conflict.idempotency_key_reuse`.
4. If not found, runs the handler, stores `(actor_id, key, request_hash, response_status, response_body, created_at)` inside the same transaction as the mutation, and returns the response.

```text
core.idempotency_keys
- actor_id        uuid  -- composite primary key (actor_id, key)
- key             uuid
- request_hash    text
- response_status int
- response_body   jsonb
- created_at      timestamptz not null default now()
```

A periodic pg-boss job purges rows older than 24h. The header is honored on all `POST/PUT/PATCH/DELETE` endpoints; `GET` is safe-by-spec so no key is required.

AGENTS.md already states "application services own transactions, permissions, audits, **idempotency**, and cross-system commands." This ADR is the implementation contract for that responsibility.

DB-constraint-only idempotency was rejected: it surfaces as `409 conflict.duplicate_key` to clients that legitimately retry on network timeout, forcing each client to re-handle the conflict differently per endpoint.

### Response-body cap (DB-C-1 amendment, 2026-05-24)

`core.idempotency_keys.response_body` is a cache field, not durable domain
history. To keep the mutation hot path from turning rich VOC envelopes into
unbounded OLTP table growth, the application caps cached response bodies at
16 KiB (`16 * 1024` serialized JSON bytes).

If the response exceeds the cap, the mutation still succeeds, but the
idempotency row stores an explicit skipped-body marker instead of the full
body. The stored request hash is also marked as skipped so a later retry with
the same idempotency key follows the existing `409 conflict.idempotency_key_reuse`
path rather than replaying an incomplete response. Normal-size responses keep
the original request hash and continue to replay verbatim.

The retention policy remains the existing pg-boss `core.idempotency_purge`
schedule: delete rows where `created_at < now() - interval '24 hours'`.
No schema change is required for this amendment.

### Race surface (S-001 amendment, 2026-05-17)

Two concurrent first-time retries with the same `(actor_id, key)` originally
raced on the domain table's unique constraint, surfacing 409 `conflict.duplicate_slug`
or sibling errors to the loser instead of replaying the winner's response.

Mitigation: every register / create path that consumes an idempotency key
takes `pg_advisory_xact_lock(hashtext(actor_id), hashtext(key))` inside the
open transaction BEFORE its first `idempotencyService.lookup` call. The
loser blocks until the winner commits, then re-runs `lookup`, observes the
committed row, and replays the stored response.

This amendment does not change the locked decisions in this ADR; it
documents the race surface that those decisions implicitly required and the
lock pattern that closes it. Applies to `registerManagedSystem` (managed-systems module), `registerAnalyticsArea`
(analytics-areas module), and `createRequest` (permissions module).

## What this ADR locks

- One rate-limit plugin, Postgres-backed, four tiers (anon-IP, authenticated, mutation, Sensitive Permission). Limit responses use the ADR-0012 envelope.
- `@fastify/helmet` defaults + explicit, no-inline-script CSP. No CORS in MVP.
- Drizzle Kit-generated, hand-reviewed SQL migrations. No `drizzle-kit push` outside local dev. Index and timestamp conventions are required for new tables.
- Optional `Idempotency-Key` header on every mutation endpoint, persisted for 24h.

## Reopening

Each section is independently reopenable. Tightening or relaxing rate limits, switching off CSP, adopting a different migration tool, or removing the idempotency table each warrants a new ADR. Adding new index types or new rate-limit tiers within the established structure is *not* a reopen.

## Amended 2026-10-13 — Survey-derived legacy response caches (ADR-0064)

ADR-0064 authorizes one targeted exception to verbatim historical replay during
#739/#740 cutover: inventory cached Finding create/status/link responses and
include nested Task source Finding summaries, and sanitize only confirmed
Survey-derived generated copies to metadata-only
summaries. Preserve Actor/key/request hash/response status, retention and exactly-once
side effects; do not reset unrelated caches. New cached mutations contain safe
metadata only; active excerpt text requires a fresh authorized read. This cache
exception does not authorize rewriting independently authored Task/Task Request
text or altering the Drizzle-generated migration/journal/snapshot discipline.

## Amended 2026-10-13 — bounded paid preview (implemented #1099)

ADR-0068 requires a separate preview request-abuse bucket (10/minute/actor),
not the read or VOC-submit mutation bucket. It additionally reserves actor
2/minute·20/UTC day and workspace 10/minute·100/UTC day atomically in Postgres
across all pods/roles. Budget storage failure fails closed before paid egress.
These ceilings apply only to draft preview; rate-limit events remain logs, not
domain audits.

For `POST /vocs/similarity-preview`, a VOC-owned workspace/actor/UUIDv4-key
ledger replaces verbatim response caching: claim and four budgets commit before
one bounded provider call, then completion commits separately. No raw input or
candidate IDs/titles are cached. Identical replay reauthorizes/requeries from a
compatible vector retained at most ten minutes; tombstones last 24h. Unknown
outcome/expiry never redispatches automatically. Changed text/MS conflicts;
there is no exactly-once external-billing claim. This narrow exception leaves
existing mutation idempotency contracts intact.

## Amended 2026-10-16 — VOC replay after access loss (accepted MVP limit, #1196)

Verbatim replay can return a cached VOC write envelope that carries fields the
actor may no longer read: an operator writes, then loses `voc.read` and
`voc.triage`, then resends the same request with the same key within the 24h
TTL. The cache hit returns before the command re-authorizes. ADR-0004 (severity
is not Reporter-visible) and the read-access matrix therefore hold only for
fresh executions. The owner accepted this window for the MVP (2026-10-16). The
post-MVP fix: on a cache hit, recheck current entitlement and redact or reject
the cached VOC envelope without re-running writes or audits
(`docs/design/14-post-mvp-backlog.md`).

## Amended 2026-12-28 — session menu-query bucket (#4934)

Authenticated session calls to `POST /api/v1/menu-query` use a separate
per-actor bucket of 600 requests per minute (`<workspace_id>:<actor_id>:menu-query`
in the global route group), because reading one day in 30-minute chunks sends
49 queries and downstream sources are bounded by per-target concurrency. Menu
queries do not consume the actor's 100/minute general bucket and vice versa.
API token calls, unauthenticated calls, unknown or revoked sessions, and failed
session lookups keep their existing key, route group, and limit (100/minute per
token or 50/minute per IP). `POST /api/v1/menu-action` and all other routes are
unchanged.

