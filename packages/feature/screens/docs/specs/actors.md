# `GET /actors` — workspace actor list

General workspace identity read endpoint. Triage `<OwnerPicker>` actor choices
use `GET /vocs/:id/owner-candidates` instead (#1172), so workspace membership
alone never implies assignment eligibility.

## Contract

| | |
|---|---|
| Path | `GET /actors?workspace=current` |
| Auth | Required (any session). Intra-workspace read; no capability gate. |
| Workspace param | Pinned sentinel `current`. Other values → 422 `validation.failed`. |
| Type filter | Optional `actorType=internal_member` or `actorType=system`; omitted returns both. Unknown values → 422 `validation.failed` under `detail.fields`. |
| Order | `display_name ASC, id ASC` for stable iteration. |
| Status | 200 on success. 401 `auth.session_invalid` without session. 422 `validation.failed` on bad query. |

## Response

```json
{
  "actors": [
    { "id": "uuid", "display_name": "Mock Admin", "email": "admin@platform.local", "role_level": "admin", "actor_type": "internal_member" }
  ]
}
```

`role_level` is the canonical storage form (`admin | developer | user`,
FO ADR-0006). The `kind: 'user' | 'team'` taxonomy used by `<OwnerPicker>` is a
FE-only mapping in the Triage controller. Its VOC-scoped candidate API returns
Actors only; teams retain their existing source (FO ADR-0018 teams stub).

The normative query and response contract is [Workspace actors](../../../../../docs/architecture/platform-api/api/auth.md#workspace-actors). Actor activity status is not represented in the current schema.

## Schema

- Zod: `packages/feature/shared/src/core/auth/list-actors.ts` → `listActorsResponseSchema`.
- BE: `apps/platform-api/src/modules/auth/list-actors-routes.ts`.
- FE consumer: `packages/feature/screens/src/lib/cross-system/useWorkspaceActors.ts`.

## Drift guards

- Proxy coverage (BE→FE): `apps/platform-web/scripts/feature-proxy-completeness.test.ts`.
- Reverse drift (FE→BE): `apps/platform-web/scripts/fe-call-endpoints-exist.test.ts`.

Both discover backend routes by reading source, and both must parse **either**
fastify registration form — `app.route({ url: '/x' })` or the method shorthand
`app.get('/x', …)`. A form neither can see disappears from the check: the
reverse guard then reports a live route as missing (a false red the reader
learns to ignore), and the forward guard stops demanding a proxy entry for it
at all (a silent green). Both failure modes were live until #206.
