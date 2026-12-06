# Share Snapshots

[ADR-0179](../../../adr/0179-share-snapshot-port.md) defines which checks belong to the server, Kernel, and data boundary.

Send `POST /api/v1/platform/share-snapshots/commands` with the session cookie, `Content-Type: application/json`, and `X-CSRF-Token` from the same session's `GET /api/v1/platform/bootstrap`. All commands return `Cache-Control: no-store`. The server takes the actor and workspace from the cookie session. Command objects are strict and use `version: 1`.

| Command body | HTTP 200 success value | HTTP 200 refusal reason |
| --- | --- | --- |
| `{ "version": 1, "op": "issue", "input": { "menuId": "report", "href": "/analytics/report?v=1" } }` | `{ id, expiresAt }` | `invalid` for an invalid href or menu ID, `conflict` at the live cap |
| `{ "version": 1, "op": "open", "id": "0123456789AbCdEf" }` | `{ menuId, href, issuedAt, expiresAt }` | `unavailable` for a malformed, unknown, expired, revoked, or foreign-workspace ID |
| `{ "version": 1, "op": "revoke", "id": "0123456789AbCdEf" }` | `null` | The same `unavailable` cases as open, plus an actor who is neither the issuer nor a holder of `console:access` in the workspace |

Success is `{ "ok": true, "value": … }`. A refusal is `{ "ok": false, "reason": … }`. All unavailable results use exactly `{ "ok": false, "reason": "unavailable" }` and status 200. An invalid command body gets 422 `validation.malformed_request`. A command that is otherwise valid and carries a string ID of the wrong shape gets the unavailable result. A missing session cookie gets 401, a workspace mismatch for the session itself gets 403, and a missing or wrong CSRF token gets 403 `csrf.invalid`. The HTTP adapter rejects open on a transport or response validation failure. Issue and revoke resolve to `unavailable` on those failures, with no write retry.

The HTTP store stops sending commands after confirmed session loss. It discards pending replies when it observes a session revision change, CSRF rotation, or confirmed loss. An affected open rejects with `session_expired`, while issue and revoke resolve to `unavailable`.

## Lifetime and storage

IDs are random 16-character base62 strings. On issue, the server accepts a non-empty menu ID and an app-relative href with exactly one `v=1` and a maximum of 64 KiB in UTF-8. The Kernel checks menu registration, path, and the recipient's menu access before navigating. Data requests judge Scope and data access for the recipient.

Times on the wire are epoch milliseconds. Expiry is 30 days after issue. Each issuer can hold at most 10,000 live snapshots per workspace. Issuing deletes expired rows in the workspace as part of the issue transaction. Opening an expired row deletes that row. Issue and revoke append `share_snapshot_issued` and `share_snapshot_revoked` to the audit log in the same transaction, with only `snapshot_id` and `menu_id` in the detail.

## Revoke as a workspace admin

Sign in with `console:access` in the workspace where the link was issued. Read the CSRF token from bootstrap using that session. Use the ID at the end of the short URL (`/share/<id>`) in this request. Send it to the same origin as bootstrap.

```http
POST /api/v1/platform/share-snapshots/commands
Content-Type: application/json
Cookie: platform_session=<admin-session-cookie>
X-CSRF-Token: <csrfToken-from-this-session-bootstrap>

{"version":1,"op":"revoke","id":"0123456789AbCdEf"}
```

HTTP 200 with `{"ok":true,"value":null}` confirms revocation. Subsequent opens return `unavailable`.
