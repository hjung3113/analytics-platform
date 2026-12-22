# Platform port (`/api/v1/platform`)

This file owns what the core server implements of the platform port: routes, supported types, gates and exclusions. Method meaning is [`real-server-checklist.md`](../../../integration/real-server-checklist.md) §2. The wire format is [`http-adapter-contract.md`](../../../integration/http-adapter-contract.md).

`getEntity` and `entityAudit` answer the entity types registered in `PlatformEntityReadProviderRegistry` (`apps/platform-api/src/modules/platform-entity-read/index.ts`, contributed by `apps/platform-api/src/composition/reference.ts`): currently `voc`, `finding`, and `task`. Each registration declares its allowlisted `extraFields` and the core copies only the base fields plus those. An unregistered type behaves as an unknown entity type (`error` "Unknown entity type").

Implemented (#620): `GET /bootstrap` (session, permissions from the platform vocabulary table, `defaultRangeTo`, `sessionVersion`, `csrfToken`) and `GET /session-state` (`sessionVersion` only; does not touch `last_seen_at`). Server-wide: `X-Correlation-Id` is adopted when it matches `^[A-Za-z0-9._-]{1,128}$`, otherwise generated as `srv-<epoch-ms>-<random>`, echoed on every response and logged as `request_id`. `requireCsrf` (exported from the module) checks `X-CSRF-Token` against `core.sessions.csrf_token` and replies `403 { code: 'csrf.invalid' }`; the write routes below apply it.

Implemented (#1844d, ADR-0154): `GET /scopes/:scopeId/check` authenticates the session and returns plain `ScopeCheck` JSON with no-store. A catalog-unknown id (or absent catalog) is `unknown_scope` with `grantedRooms: []`; a known site without a grant or a resolver failure is `forbidden` with `[]`; otherwise it is `valid` with granted rooms in catalog order. Bootstrap, session-state and dispatch use the same resolver. A forwarded menu read can reuse the Scope grants it resolved during that request when it computes its identity token version. Each new request reads fresh grants. Catalog deployments expose granted sites in session `scopes` and ungranted sites in optional `requestableScopes`; resolver failure empties `scopes` and omits that optional field. The default deployment without a catalog keeps `scopes: []`.

Implemented (#621): `POST /audit-trail/search` (`AuditTrailQuery` → `ApiResponse<AuditTrailPage>`, gate `console:access`) and `POST /entity/audit` (`EntityRef` + optional `cursor` → `ApiResponse<{ events, nextCursor }>`, pages of 50 ordered `at` desc then `id` asc, `nextCursor` null on the last page, a cursor bound to the ref and read only after the gate (a bad or foreign one is `error` `Invalid cursor`), gate = the same entity read gate as `getEntity`). Read POSTs: no CSRF, every judged result (`forbidden`, `empty`, malformed body → `error`) is HTTP 200 + envelope, no session is 401. Reads go only through `core.platform_audit_events` (platform ADR-0069 decision 6; `core/AGENTS.md`); `AuditEvent` carries no `reason`; only API-token issue/revoke events with recorded, nonempty scopes carry `changes.scopes` as `[null, scopes]` / `[scopes, null]` (capability names joined by `, `; ADR-0069 amendment #1690). Audit search accepts the optional `includeLabels: true` to attach current actor names from the same workspace. It attaches current VOC, Finding, or Task titles only when the destination read gate permits them. It attaches the requested capability’s display name to a permission-request target only when the administrative review read permits access to that request in the same workspace. The envelope builder is `platform-port/envelope.ts`.

Labeled global Audit can also attach `target.label` for an `actor` target resolved by its internal UUID. Both this target and the event principal (resolved by its workspace-scoped external key) use the [internal person display policy](#internal-person-display). The optional collision values are `actorDisambiguation` and `target.disambiguation`. `actorIsTarget: true` confirms that both roles refer to the same internal person. `actorLabelIsLogin: true` indicates that the labeled global projection substituted a verified login for an internal actor’s stored name. Stored names and actors without a verified substitution omit the flag. Entity Audit and global Audit without `includeLabels: true` omit the person presentation fields and the person target label. Exact filters continue to use the event principal's external key and the target's internal UUID.


전역 `auditTrail`은 허용된 설정 항목의 전후 값도 `AuditEvent.changes`로 반환한다(#4039). 항목과 이름 표시 규칙은 [감사 응답](#감사-응답)을 따른다.

Implemented (#623): `POST /entity` (`EntityRef` → `ApiResponse<entity>`) and `POST /access-directory/search` (`AccessDirectoryQuery` → `ApiResponse<AccessDirectoryPage>`, gate `console:access`, internal members only). `sites` (#2015): with a Scope catalog, one `SiteGrant` per catalog site in catalog order, zero-grant sites included, from the members' active `scope.read` site/room grants (not revoked, superseded or expired; one query for all members), decided by the grant-table resolver's rule (values outside the catalog are dropped); `grantCount` sorts by granted room count. Without a catalog — the default deployment, and the HTTP grant-service deployment (`MENU_SCOPE_GRANT_SERVICE_URL`, which cannot have a catalog) — `sites: []`. The entity gate (`platform-port/entity-read.ts`) delegates to the registered `PlatformEntityReadProvider` — assembled from `resolveVocReference`, `getFinding`, `getTask` — shared by `getEntity` and `entityAudit`; a non-uuid, missing or unreadable id is one `forbidden` "Not readable" with `data: null`; `scopeId` set or any unregistered type is `error`. `getEntity` returns identifiers, title and status fields only (voc: `displayId`, `title`, `status`; finding adds `severity`, `managedSystemId`; task adds `priority`, `managedSystemId`, `dueDate`). `empty` is unreachable for `getEntity`.

Implemented (#622): `POST /usage-events` (`{ events }` → `{ accepted: n }`), `GET /usage-summary` and `POST /client-errors` (→ `{ accepted: boolean }`), plus the annotation gate. The two fire-and-forget POSTs run `requireCsrf` before the handler (missing or wrong token, or a dead cookie → `403 csrf.invalid`; no cookie → 401); any signed-in session may record. Every judged rejection is HTTP 200 with `accepted: 0` / `false` and nothing stored: validation mirrors the reference server (exact key set, 20-event batch cap, closed `UsageVia` and `SpaceId`, `via`/`fromMenuId` on an entry only (main: main navigation values including `my-menus`; board: `paneOpen`/`paneReplace`, each key optional), identifier-shaped ids (including sessionId: nonempty, at most 80 UTF-16 code units; all identifier fields reject Unicode `\p{C}`), no URL/query/message), and a malformed JSON body is the same answer. Only the global 100/min/actor rate limit applies (no per-route tier). `usageSummary` needs `console:access` before it reads the query, counts `entry` events only per menu from the server's `received_at` (never the client `at`), and answers `ok` with `menus: []` for zero rows. Both writes use the module's own tables (`platform.usage_events`, `platform.client_errors`, migration 0075; see `apps/platform-api/docs/04-database-and-migrations.md`). `GET /annotations`, `POST /annotations` and `POST /annotations/delete` authenticate and then answer `forbidden` "No permission analytics:view" (the permission is never granted, platform ADR-0069 decision 7); there is no annotation storage, validation, site check, author-only delete or delete audit (`.planning/backlog.md`).

`platform.client_errors` is insert-only and has no read API.

## Method support

Which of the 32 `PlatformAdapter` methods this server answers. `implemented`: served and judged by the conformance run (`fileDownloadHref` sends no request: it is served when `GET /attachments/:id/download` is, and the kit has no check of its own for it). `partial`: the route exists but answers only part of the declared contract (`menuQuery` answers the Scope-less endpoints the modules register, `menuAction` the writes they register; a Scope-requiring endpoint requires a configured Scope resolver at registration). `gate-only`: the route exists and answers `forbidden` to everyone, so the kit counts it as not implemented. `none`: no server handler. This table is checked against the constants `IMPLEMENTED`, `SERVED_PARTIAL` and `GATE_ONLY` of `apps/platform-api/src/modules/platform-port/__tests__/platform-conformance.integration.test.ts`; a method that changes status fails that test until the row changes with it.

| Method | Support |
| --- | --- |
| `session` | implemented |
| `publishedMetrics` | implemented |
| `defaultRangeTo` | implemented |
| `subscribe` | implemented |
| `validateScope` | implemented |
| `contextOptions` | none |
| `evaluateSelection` | none |
| `listAxisOptions` | none |
| `searchEquipment` | none |
| `listEquipmentFacts` | none |
| `resolveSelection` | none |
| `getEntity` | implemented |
| `menuQuery` | partial |
| `menuAction` | partial |
| `recordUsage` | implemented |
| `reportClientError` | implemented |
| `usageSummary` | implemented |
| `usageNextScreens` | implemented |
| `auditTrail` | implemented |
| `entityAudit` | implemented |
| `accessDirectory` | implemented |
| `listAnnotations` | gate-only |
| `saveAnnotation` | gate-only |
| `deleteAnnotation` | gate-only |
| `readPreferences` | implemented |
| `patchPreferences` | implemented |
| `importPreferences` | implemented |
| `lookupPeople` | implemented |
| `listNotices` | implemented |
| `saveNotice` | implemented |
| `deleteNotice` | implemented |
| `restoreNotice` | implemented |
| `uploadFile` | implemented |
| `fileDownloadHref` | implemented |

## 공지 되돌리기

`POST /api/v1/platform/notices/restore`(#3764, ADR-0183 rule 8): 삭제된 공지를 되돌린다. 삭제(`POST …/notices/delete`)는 한 트랜잭션에서 `platform.notices`의 행을 같은 id로 톰스톤 표 `platform.notice_deletions`에 옮긴다(마이그레이션 `0165_notice_deletions`). 이유: 이미지만 되돌리는 롤백(ADR-0177) 뒤에는 이전 백엔드가 `platform.notices`를 필터 없이 읽으므로, 거기에 `deleted_at` 열을 두면 삭제된 공지가 다시 보인다. 행이 옮겨졌으면 이전 백엔드도 삭제된 공지를 그냥 없는 것으로 본다. 읽기는 바뀌지 않는다: 관리 목록(`GET /notices`)과 Home 배너(`home.notices`)은 `platform.notices`만 읽어 삭제된 공지를 빼고, 남은 행이 있으면 `ok` 없으면 `empty`로 답한다. `not_found`는 쓰기의 결과다 — 삭제된 공지의 수정·삭제, 삭제되지 않은 공지·없는 id의 되돌리기. 톰스톤은 공지 본문을 담므로 되돌리기만 읽는다: 읽기 경로·감사 상세·영수증 본문에 나오지 않고 정리 작업 없이 보관한다(`.planning/backlog.md`). 입력은 삭제와 같은 `{ id, expectedVersion, idempotencyKey }`이고 `expectedVersion`은 삭제 답의 `version`이다. 판정 순서·헤더 규칙(`Idempotency-Key` = 본문 키, `If-Match` = `expectedVersion`)·권한(`console:access`, 본문을 읽기 전과 트랜잭션 안 두 번)은 삭제와 같다. site 지정 공지의 톰스톤은 `not_found`다 — 이 서버는 권위 있는 site 부여를 모른다(ADR-0098 §4) — 그리고 이 판정은 판 비교보다 먼저다(충돌의 판도 드러내지 않는다). 성공은 톰스톤을 같은 id로 `platform.notices`에 되옮기고 `revision`을 하나 더 올리며, `{ id }`와 새 `version`만 답한다(`ActionResponse<{ id }>`). 되돌리기의 영수증은 삭제의 것과 같이 아이디와 판만 담고 공지 본문을 담지 않는다: 그 뒤에 다른 쓰기(다시 삭제)가 있었어도 같은 키 재시도는 처음 답의 아이디와 판으로 `replayed: true`를 답하고, 행의 현재 내용을 드러내지 않으며 아무것도 쓰지 않는다. 감사는 `platform_notice_restored`(아이디·판만, 본문 없음). 판정된 결과는 모두 HTTP 200이다: `ok`(같은 키 재시도는 `replayed: true`), `conflict`(오래된 `expectedVersion` 또는 id 충돌, 현재 판을 싣는다), `not_found`(삭제되지 않은 공지, site 지정 공지의 톰스톤, 다른 작업 공간·없는 id), `invalid`(`fieldErrors`), `forbidden`(`console:access` 없음), `error`(헤더 불일치). 두 표는 각자 자신의 기본 키로 같은 id를 막는다. 평소 서버는 uuid를 만들고 한 번의 커밋된 이동마다 행이 한 표에만 남으므로 충돌이 나지 않지만, 직접 심거나 가져온 행으로 `platform.notices`에 톰스톤과 같은 id의 살아 있는 행이 이미 있으면 되돌리기는 `conflict`(현재 판, `data` 없음)다 — 톰스톤은 그대로 남고 살아 있는 행은 읽지도 바꾸지도 않으며 영수증·감사도 쓰지 않는다. 삭제도 톰스톤 표에 같은 id가 이미 있으면 같은 `conflict`다. 삭제와 되돌리기는 공용 조각 `apps/platform-api/src/lib/tombstone/row-move.ts`로 PostgreSQL 문 하나에서 행을 옮기고 판을 하나 올린다. 삭제할 때는 삭제 시각과 삭제한 사람도 함께 기록한다. 두 이동 모두 저장된 `created_at`의 마이크로초를 보존한다. 원본이 없으면 `not_found`, 도착 기본 키가 이미 있으면 `conflict`로 답한다. 삭제한 행 수와 삽입한 행 수가 다르거나 이동 중 고유 키 오류가 나면 PostgreSQL이 트랜잭션 전체를 롤백한다. 되돌리기는 `until`·`scopeId`를 바꾸지 않는다: 만료된 공지는 관리 목록에만 돌아오고, Home은 원래 `until`이 지나지 않았고 요청이 그 대상(`scopeId`, 전역은 null)을 지정할 때만 다시 보인다. 어댑터 포트 `restoreNotice`는 선택 역량이다(멤버가 없는 호스트는 적합성 검사에서 되돌리기 검사를 건너뛴다). 적합성 검사는 되돌리기의 성공 답이 `data: { id }`와 `version`만 싣기를 요구한다(공지 본문을 싣는 예전 꼴은 탈락).

## 파일 올리기

`POST /api/v1/platform/files`(#1741, [ADR-0140](../../../adr/0140-generic-file-upload-port.md)): multipart 본문의 `file` 부분 하나, `Idempotency-Key` 헤더(UUIDv4), `X-CSRF-Token`. 쿠키 세션과 `platform:view`가 필요하다(`every-session`). Bearer API 토큰은 받지 않는다: 이 라우트는 토큰 호출을 허용하지 않아 토큰으로 부르면 `permission.session_required`로 거절된다. 세션·CSRF·권한·키·미디어 타입 판정은 본문을 읽기 전(`preParsing`)에 끝나고, `Idempotency-Key`는 소문자로 바꾼 한 철자로 잠그고 기록한다. 같은 키로 같은 이름·형식·크기의 다른 내용을 보내면 내용 SHA-256이 달라 `conflict`다. 저장은 첨부 모듈의 `uploadAttachmentCommand`를 그대로 부른다 — [Attachments](attachments.md)의 저장소 경계, 멱등 틀, 파일 이름이 없는 `attachment_uploaded` 감사, 24시간 정리, 연결 안 된 행은 올린 사람만 내려받기가 같다. 한도는 요청당 32 MiB(`POST /attachments`는 25 MiB 그대로)이고 `file` 부분 하나만 받으며(다른 이름의 파일은 `required`, 두 번째 파일은 `too_many_parts`) 텍스트 필드는 작은 수만 허용한다. 운영 엣지(nginx)는 이 경로와 `log-archive` 경로를 34m까지 통과시킨다. 허용 MIME은 첨부 모듈의 닫힌 집합 하나다. 속도 제한은 첨부 쓰기 등급(`attachmentMutation`)이고 동시 올리기 슬롯은 `POST /attachments`와 같이 쓴다.

`POST /api/v1/platform/files/data-file`(#3807, ADR-0140 개정): `data-file` 프로필. 게이트·동시 올리기 슬롯·결과 형태·감사는 위와 같고 다른 점만 적는다. 한도는 64 MiB이고 본문은 메모리에 모으지 않고 저장소로 흘려보낸다(첨부 모듈 ATT-13). 형식은 선언한 MIME이 아니라 확장자(`.csv .tsv .txt .log .xlsx`, 대소문자 무관)와 내용으로 판정한다: 처음 64 KiB에 NUL 바이트가 있는 텍스트 파일(UTF-16 포함)이나 zip 서명으로 시작하지 않는 `.xlsx`는 `type_mismatch`, 그 밖의 확장자(`.xls` 포함)는 `unsupported_type`이다. 기록하는 MIME은 확장자의 것(`DATA_FILE_MIME_TYPES`)이고 성공 응답에 바이트의 `sha256`이 있다. 멱등 지문에 프로필이 들어가 같은 키를 두 경로에 쓰면 `conflict`다. 운영 엣지는 이 경로만 66m까지 통과시킨다.

`POST /api/v1/platform/files/log-archive`(#3933)는 받은 로그 올리기 경로다. Log 제품이 서버 조립에 Round 관리 권한을 넘길 때만 등록되고, 넘기지 않으면 모르는 경로로 404를 답한다(#4466). 공통 게이트에 Round 관리 권한(`lifecycle:round-manage`)을 더하고, gzip 또는 ZIP 파일을 압축 상태로 최대 32 MiB까지 받는다. 성공 응답의 `data`에는 압축 파일의 `sha256`과 엔트리별 이름·순서·해시·줄 수·압축 해제 바이트 수를 담은 `archiveEntries`가 추가된다. 검사 거절은 `invalid`와 `fieldErrors`의 `file` 오류 코드로 답한다. 전체 영수증 필드와 거절 코드는 [받은 로그 올리기 계약](attachments.md#received-log-upload-3933)에 있다.

받은 로그 올리기 전용 등급(`receivedLogUpload`)은 쿠키 세션에서 확인한 작업 공간과 행위자마다 60초 고정 구간에 120건이다. 세션이 없거나 행위자를 확인할 수 없으면 요청 IP마다 같은 구간에 20건을 적용한다. Bearer 요청은 유효한 세션 쿠키를 함께 보내도 토큰 사용을 거절하기 전에 IP의 20건 한도에 포함된다. 한도 안에서도 이 경로에는 로그인 세션이 필요하므로 유효한 토큰을 `permission.session_required`로 거절한다.

새 제한 구간에는 하루치 24개를 한 번에 선택해 올릴 수 있다. 차수당 최대 1,000개 요청을 120건 한도에서 처리하려면 최소 9개 구간에 걸쳐 요청해야 한다. 실제 소요 시간은 파일 크기, 전송·처리 속도와 공유 한도의 사용량에 따라 달라진다. 작업 공간과 행위자마다 한 구간에 수락할 수 있는 압축 파일은 최대 120 × 32 MiB(3,840 MiB)다. HTTP 429로 거절된 요청, 그 뒤의 재시도, 같은 멱등 키로 저장 결과를 다시 받는 요청도 각각 한 건으로 센다. 클라이언트는 동시에 2개씩 보내고, 서버는 공통 동시 올리기 슬롯과 파일당 32 MiB 압축 한도로 동시 작업을 제한한다. 이 요청 한도를 넘으면 HTTP 429와 남은 대기 시간(초)을 `Retry-After` 헤더와 `detail.retry_after_seconds`에 돌려준다.

답은 `ActionResponse<{ id, name, size, mimeType }>`이고 판정된 결과는 모두 HTTP 200이다: `ok`(같은 키·같은 파일의 재시도는 `replayed: true`), `invalid`(`fieldErrors`의 `code`: `too_large`·`unsupported_type`·`invalid_filename`·`too_many_parts`·`required`·`malformed`, 헤더 문제는 `path: ['headers', …]`), `conflict`(같은 키, 다른 파일), `forbidden`(`platform:view` 없음), `error`(저장소 장애, 또는 동시 올리기 슬롯이 없을 때 `Retry-After: 5`). 세션 없음 401, 다른 작업 공간 세션 403, CSRF 실패 403 `csrf.invalid`은 HTTP 오류다.

## 감사 응답

기능의 `auditTrail`·`entityAudit`(#621, [ADR-0069](../../../adr/0069-platform-port-in-feedbackops-backend.md) 결정 6·7·9): 응답의 `AuditEvent`에는 `reason`을 싣지 않는다. 비어 있지 않은 scopes가 기록된 `api_token.issue`·`api_token.revoke`는 `changes`에 `scopes: [null, 발급 권한]`·`scopes: [폐기 권한, null]`을 싣는다(권한 이름을 `, `로 이은 문자열). 요약·메모 본문과 민감 detail은 공개 범위에서 제외한다. `auditTrail`의 `type` 필터 문법은 [ADR-0101](../../../adr/0101-opaque-audit-target-filter.md)(불투명 토큰, 형식 맞는 미지 유형은 `empty`)이 소유하고, 응답 `target.type`은 기능 `subject_type` 25종(actor, voc, finding, task, task_request, entity_link, voc_cluster, permission_request, permission_grant, permission_deny, survey, survey_question, managed_system, analytics_area, milestone, attachment, public_update_review_candidate, voc_cluster_suggestion, workspace, improvement_item, catalog_report, queue_settings, excerpt_reader, investigation, api_token)이고 `scopeId`는 항상 `null`이다. `actor_role_changed`는 `actor` 주체의 `update`로 투영하며 `reason`과 detail은 내보내지 않는다. `api_token`은 `api_token.issue`·`api_token.revoke`만 공개하고, 실패 인증·세션 요구 거부 이벤트와 토큰 값·해시·prefix·`owner_actor_id`는 내보내지 않는다. SQL의 허용 목록은 43종이며(마이그레이션 `0180_platform_audit_settings_changes.sql`) 거기서 18종을 내보내지 않는다: `knowledge_*` 7종, `eqv_*` 8종, 수명주기 3종(`development_project`, `validation_round`, `execution_request`)은 소유 모듈의 열람 권한을 이 함수가 알 수 없어 뺀다. 나머지 행에서는 다음 셋을 뺀다: ① 설문 응답 주체·event와 한쪽 끝이 `survey_response`·`validation_round`인 `entity_link` 행, ② `detail.capability`가 비민감 허용 목록(`CAPABILITY_META.sensitive = false`)에 없는 권한 행(민감 권한 요청의 수정·취소·결정 이력 포함), ③ `detail.sensitive = true` 행. 빠진 행은 `items`·`total`·`targetId` 필터·페이지에 나타나지 않는다. `page`는 안전한 정수(≤ 2^53−1)만 받고, 끝을 넘은 먼 페이지는 `ok`·`items: []`·실제 `total`이다. `sync` 액션에 대응하는 기능 event는 아직 없다.

전역 `auditTrail`은 SQL에서 다음 설정 변경의 전후 값을 골라 `changes`에 싣는다.

- `workspace_settings_updated`(주체 `workspace`)는 `voc_cluster_suggestions_enabled`, `permission_self_approval`, `survey_anonymity_threshold`, 각 등록 지표의 `coverage_thresholds.<metric>.good_min_percent`와 `coverage_thresholds.<metric>.warn_min_percent`를 공개한다.
- `managed_system_updated`(주체 `managed_system`)는 `name`, `default_owner_actor_id`, `default_owner_team_id`, `default_reviewer_actor_id`, `default_reviewer_team_id`, `voc_create_mode`를 공개한다.
- `analytics_area_updated`(주체 `analytics_area`)는 `name`, `owner_team_id`를 공개한다.

전후 값이 모두 있고 서로 다른 스칼라 값만 `[string | null, string | null]` 쌍으로 반환한다. 불리언과 숫자는 문자열로 바꾼다. `includeLabels: true`이면 Actor·팀 ID를 같은 작업 공간의 현재 이름으로 바꾼다. Actor의 표시 이름이 같은 작업 공간의 다른 내부 구성원과 같으면 이름에 ` · `와 전자우편 주소의 `@` 앞부분을 붙인다. 같은 이름을 가진 구성원 사이에서 그 앞부분도 대소문자 구분 없이 같으면 해당 Actor의 전자우편 주소 전체를 붙인다. 작업 공간 안에서 이름이 고유하면 이름만 돌려준다. 팀은 활성 팀 이름이 고유하며, 전후 팀 이름이 같을 때는 기존대로 각 팀 ID의 처음 8자를 붙인다. 이름을 찾을 수 없는 ID와 `name` 필드의 값은 원문 그대로 반환한다. 이름은 행위자 열·접근 디렉터리와 같은 표시 이름이며, 표시 이름이 전자우편 주소 모양이어도 그대로 낸다(같은 `console:access`가 이미 보는 값이다). 등록·보관·`queue_settings`·권한·업무 기록과 `entityAudit`에는 설정 변경 전후 값을 싣지 않는다. 연결 문자열을 담을 수 있는 `external_key`는 공개 대상에서 제외한다. 공개할 값이 없으면 `changes`를 생략한다.

## Platform saved-view delete and restore

`POST /api/v1/platform/saved-views/commands` uses the existing cookie session, workspace, CSRF and saved-view object ACL (ADR-0099). All visibilities use the same owner-only delete. An unreachable view returns `invalid/not-found`, a reachable non-owner receives `forbidden`, and a supplied stale `expectedVersion` returns `conflict/view-changed`. On success, `remove` moves the view, shares and default assignments into tombstones under the workspace write lock. With an `idempotencyKey` it returns `{ ok: true, value: { id, version } }` with the next version. Without the key it returns the legacy acknowledgement `{ ok: true, value: null }`.

`restore` takes `{ id, expectedVersion, idempotencyKey }`. The expected version comes from the delete receipt. The tombstone must belong to the session workspace and actor. A missing or out-of-scope tombstone returns `invalid/not-found`, and a stale version returns `conflict/view-changed`. An exact stored name match on another live view of the same owner, kind and menu (including a null menu) returns `conflict/name-collision`. An occupied destination id returns `conflict` on either move.

Restore returns `{ id, version, notRestored }`. The version advances again. A default comes back if its slot is free and the actor is the owner, a restored person, a member or manager of a restored group, or the view is official. Missing group shares and skipped defaults are discarded and counted in `notRestored`. Non-private restores record `saved_view_restored` with `view_id`, `version`, `visibility` and `not_restored` in the same transaction.

Both commands accept a body UUIDv4 replay key, optional for `remove` and required for `restore`. The server scopes successful receipts to the actor, binds them to the operation, workspace, id and expected version, and writes them in the same transaction as the move. Within the 24-hour Core receipt window, a retry of the same request returns the original receipt and a changed request using that key returns `invalid/idempotency-key-reused`. The hourly purge removes receipts older than 24 hours. After purge, the command evaluates current state.

## Menu permission diagnostics

`GET /api/v1/platform/usage-summary` also carries the optional deployment diagnostic `undeclaredMenuPermissions` (#1846), specified in the [wire contract](../../../integration/http-adapter-contract.md). Production passes validated snapshot menu requirements into server assembly, which compares them with the assembled menu registry's built-in and deployment declarations plus the kernel table. The server logger warns once per mismatch, and this existing read receives the same findings; no new endpoint or permission is added. A server without a snapshot, or with no undeclared menu permission, omits the field. Diagnostics do not depend on usage rows or the requested usage range.


### Internal person display

Approved people controls can request presentation on saved-view `searchPeople`, `listGroups`, `createGroup`, and `updateGroup` with `X-AP-Person-Presentation: 1`. The v1 command body stays the same and calls without the header retain the original result shape. Search can return a normalized `displayName` and optional `disambiguation`. Successful editable group responses keep the original `displayName` and use `personDisplayName` for a changed presentation name, with the same optional `disambiguation`. Readers without the group's member-edit capability receive the original name and affiliation only. The command session, CSRF, group visibility and edit gates still apply. Labeled global Audit applies the same display policy under its own read gate.

The projection keeps the stored name unless it is blank or email-shaped and the same-workspace internal account has a confirmed address with a usable login ID. In that case it returns the login ID as the name. Namesakes are distinct internal actors in the session workspace with the same projected name. Their optional disambiguation is the confirmed login ID, or the whole confirmed address when another namesake shares that login ID case-insensitively. The projection leaves stored names alone. Common `POST /people/lookup` continues to return the stored name and affiliation without disambiguation.
