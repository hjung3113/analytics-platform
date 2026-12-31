# 실어댑터 전송 형식 (HTTP 경계)

> 상태: **Candidate** — 사내 백엔드 담당의 합의(#149)를 기다린다. 2026-10-02 에이전트 초안(#149)에서 출발해, 지금은 실어댑터(`@ap/http-adapter`, PR #632·#636)와 플랫폼 API 포트(#620–#623)가 이 문서를 기준으로 구현됐다. **[제안]** 표식이 남은 행은 아직 제안이며, 구현 지시가 아니다. 각 절의 표기: **[제안]** 에이전트 제안, **[백엔드]** 사내 백엔드 담당 확인, **[#151]** 배포·인프라, **[#150]** 사내 SSO, **[#148]** 선언 원본 결정, **[#165]**/**[#155]** 세대 신호.
> 참조 서버: 이 문서가 말하는 서버는 FastAPI가 아니라 **플랫폼 API(Fastify + zod)의 `/api/v1/platform` 모듈**이다([ADR-0069](../adr/0069-platform-port-in-feedbackops-backend.md)). 아래 "FastAPI" 표기는 초안 당시 가정이며, 와이어 형식(경로·camelCase·헤더)은 그대로 유효하다. §1의 `bootstrap`·`session-state`·CSRF(`X-CSRF-Token`)·Correlation ID(`X-Correlation-Id`) 행은 #620이 구현했다(O12 나머지).
> 서버 분담: 분석 데이터 엔드포인트는 Fastify 뒤 내부의 FastAPI가 맡고 입구는 Fastify 하나다([ADR-0095](../adr/0095-dual-backend-fastify-core-fastapi-analytics.md), Decided). 위 "참조 서버"는 코어(Fastify)를 가리키고, 아래 "FastAPI" 표기는 분석 데이터 서버로 읽는다.

## 읽는 순서·관계

- 메서드의 **의미**(무엇을 지키는가)의 원본은 [실서버 연결 체크리스트](real-server-checklist.md) §2(메서드 표·네 묶음), §3(`menuQuery` 판정 순서), §5(세션·사용자·시각), §6(시간). 이 문서는 그것을 **HTTP로 어떻게 나르는가**만 정한다. 충돌하면 체크리스트와 [06](../contract/platform-ui-contract.md)(§4 Correlation ID·Error Boundary, §6.3 wall-clock/instant, §19 envelope)을 따른다.
- 남은 사람 결정 목록은 [사내 적용 가이드](in-house-rollout.md) §2–§3. 이 문서의 질문 목록(§10)은 가이드 §3.3의 #149 항목을 펼친 것이다.
- 실어댑터는 `#platform-assembly`의 `createAssembly` 모듈로 꽂는다([ADR-0009](../adr/0009-production-assembly-injection.md), 구현 [#154](https://github.com/hjung3113/analytics-platform/issues/154)). 서버 구현은 [#155](https://github.com/hjung3113/analytics-platform/issues/155), 폴링·세대 재검증은 [#165](https://github.com/hjung3113/analytics-platform/issues/165).
- 타입 원본: `packages/sdk/contracts/src/adapter/adapter.ts`(`PlatformAdapter`), `adapter/response.ts`(`ApiResponse`), `menu/menu-query.ts`(`MenuQuery`).

## 1. 메서드 → HTTP 매핑

> 구현 상태(#620): `GET /api/v1/platform/bootstrap`, `GET /api/v1/platform/session-state`, 세션별 CSRF 토큰(`bootstrap`이 `csrfToken`으로 내려주고 쓰기 요청의 `X-CSRF-Token`과 상수 시간 비교, 불일치 `403 csrf.invalid`), 모든 응답의 `X-Correlation-Id` 반향(유효 `^[A-Za-z0-9._-]{1,128}$`이면 채택, 아니면 `srv-…` 생성)이 플랫폼 API에 구현돼 있다. `session-state`는 `last_seen_at`을 갱신하지 않는다(§4).

일곱 메서드(`validateScope`·`contextOptions`·`evaluateSelection`·`listAxisOptions`·`searchEquipment`·`resolveSelection`·`listEquipmentFacts`)의 행은 `Candidate:` 경로이며 코어 서버에 핸들러가 없다.

**[제안]** 공통 규칙:

- 접두사 하나: `/api/v1`. 플랫폼 포트는 `/api/v1/platform/...`, 메뉴 조회는 `/api/v1/menu-query` 한 경로.
- 요청·응답 본문은 JSON(`Content-Type: application/json; charset=utf-8`). 필드 이름은 `@ap/contracts` 타입 그대로(camelCase) — 어댑터가 이름을 바꾸지 않는다. 모르는 키는 체크리스트대로 서버가 거부한다(요청 쪽). 반대로 **어댑터는 응답의 모르는 키를 무시한다** — 서버가 필드를 더해도(§4 후보 (c), §8) 구버전 어댑터가 깨지지 않게. «무시»는 모르는 키 때문에 답을 거부하지 않는다는 뜻이다. [§8.1](#81-서버가-답에-더한-것)이 적용되는 답은 그 키를 버리고, 사람이 저장한 부분은 예외로 거부한다. 그 밖의 답은 중첩 객체 등에 모르는 키가 남은 채 호출자에게 갈 수 있으며, 호출자는 그 키에 기대지 않는다.
- **[제안] 모든 `/api/**` 응답은 `Cache-Control: no-store`.** `bootstrap`(csrfToken 포함)·`session-state`·`validateScope`·`contextOptions`·`listAnnotations`·`usageSummary`가 사용자별 GET이라, 사내 프록시·브라우저 휴리스틱 캐시가 재사용하면 낡은 권한 판정이나 다른 사용자의 응답이 보일 수 있다. 프록시 캐시 설정은 [#151].
- **배열·객체가 들어가는 조회 조건은 `POST` 본문**으로 보낸다(`menuQuery`·`evaluateSelection`·`auditTrail`·`accessDirectory`). 이유: `Condition`·`IdSet`·`sort`는 중첩·배열이라 쿼리스트링 인코딩 규칙(반복 키·대괄호·쉼표)을 양쪽이 따로 정해야 하고, 설비 Selection은 URL 길이 한도를 넘을 수 있으며, 쿼리스트링은 프록시·접근 로그에 남는다. 이 `POST`들은 상태를 바꾸지 않는 읽기다(CSRF 대상 아님 — §6).
- 스칼라 몇 개뿐인 읽기는 `GET` + 쿼리스트링(`validateScope`·`contextOptions`·`listAnnotations`·`usageSummary`).
- 목적지 단건(`getEntity`·`entityAudit`)은 `type`/`id`를 경로에 넣지 않고 `POST` 본문으로 보낸다. id는 opaque라 경로 인코딩·로그 노출을 피하고, `scopeId: null`(site 없는 type)을 그대로 보낼 수 있다.

| 메서드 | HTTP | 요청 | 응답 본문 |
| --- | --- | --- | --- |
| `session()` | (부트스트랩) `GET /api/v1/platform/bootstrap` | — | `{ session, publishedMetrics, defaultRangeTo, sessionVersion, csrfToken, generation? }` — §3 |
| `publishedMetrics()` | (부트스트랩) 같은 응답 | — | 위 `publishedMetrics` |
| `defaultRangeTo()` | (부트스트랩) 같은 응답 | — | 위 `defaultRangeTo`(naive wall-clock `YYYY-MM-DDTHH:mm:ss`, 06 §6.3) 또는 `null`(서버에 기준점 없음, [ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md)) — 키 누락·형식 오류는 부트스트랩 거부 |
| `subscribe(onChange)` | (네트워크 없음) 어댑터 내부 등록 + 폴링 `GET /api/v1/platform/session-state` | — | `{ sessionVersion: string, generation?: string }` — §4 |
| `validateScope(scopeId)` | Candidate: `GET /api/v1/platform/scopes/{scopeId}/check` | 경로 `scopeId` | `ScopeCheck` |
| `contextOptions(scopeId)` | Candidate: `GET /api/v1/platform/context-options?scopeId=…` | 쿼리 `scopeId` | `ConditionOptions` |
| `evaluateSelection(input)` | Candidate: `POST /api/v1/platform/selection/evaluate` | `SelectionInput` | `SelectionEvaluation` |
| `listAxisOptions(input)` | Candidate: `POST /api/v1/platform/axis-options` | `AxisOptionsInput` | `AxisOptionsPage` |
| `searchEquipment(input)` | Candidate: `POST /api/v1/platform/equipment-search` | `EquipmentSearchInput` | `EquipmentSearchPage` |
| `listEquipmentFacts(input)` | Candidate: `GET /api/v1/platform/equipment-facts?scopeId=…` (코어 서버 핸들러 없음) | 쿼리 `scopeId` | `EquipmentFacts` (`items: EquipmentSummary[]`, `version: string`), 선택 메서드 |
| `resolveSelection(input)` | Candidate: `POST /api/v1/platform/selection-resolve` | `SelectionResolveInput` | `SelectionResolveResult` |
| `getEntity(ref)` | `POST /api/v1/platform/entity` — 지원 type과 게이트는 [코어 서버 포트](../architecture/platform-api/api/platform-port.md) | `EntityRef` | `ApiResponse<unknown>` |
| `menuQuery(req)` | `POST /api/v1/menu-query` | `MenuQuery`(`{ endpoint, context, params }` 그대로) | `MenuQueryResponse<unknown>` (`ApiResponse<unknown>`과 HTTP 429 선택 `capacity`) — 이 레포 코어 서버(#1106)는 업무 모듈이 선언 등록부에 올린 Scope 없는 엔드포인트만 답한다(`composition/core-server.ts`의 `createMenuDispatchRegistry`). Scope가 필요한 분석 엔드포인트와 등록되지 않은 id는 HTTP 200 `error`다. 포트 메서드별 서버 지원은 [코어 서버 포트](../architecture/platform-api/api/platform-port.md) «Method support» |
| `menuAction(req)` | `POST /api/v1/menu-action` + 헤더 `Idempotency-Key`(= `req.idempotencyKey`)·`If-Match`(`req.expectedVersion`이 있을 때만, 따옴표 없는 opaque 문자열 그대로)·`X-CSRF-Token`([ADR-0054](../adr/0054-write-port-declared-actions-idempotency-version.md), [ADR-0069](../adr/0069-platform-port-in-feedbackops-backend.md) 결정 4). 서버(#1193)는 `POST /api/v1/menu-action`에서 업무 모듈이 등록한 쓰기만 답한다. 위 `menuQuery`와 같은 지원 표를 본다. 실패 변환: 서버가 보낸 올바른 `ActionResponse`(200)만 그대로 쓰고, 네트워크·타임아웃·5xx·그 밖의 상태·`invalid_response`·`invalid_envelope`·401·3xx는 `outcome: 'unknown'`(`data: null`, `version: null`, `fieldErrors: []`, `replayed: false`, `correlationId`, `message`는 §2.1의 짧은 코드)로 바꾼다 — 반영 여부를 모르기 때문이다. 401·3xx는 세션 재확인(§4)을 시작하고 403(CSRF)은 재부트스트랩으로 토큰을 갱신한다. 어느 경우도 자동 재전송하지 않는다 | `MenuAction`(`{ action, context, input, idempotencyKey, expectedVersion? }` 그대로) | `ActionResponse<unknown>` |
| `recordUsage(events)` | `POST /api/v1/platform/usage-events` + `X-CSRF-Token` — 코어 서버 구현은 [코어 서버 포트](../architecture/platform-api/api/platform-port.md). rate limit에 걸린 429는 어댑터가 `http_429`로 reject하고, Kernel이 그 reject를 삼킨다(사용 기록은 버려진다) | `{ events: UsageEvent[] }` | `{ accepted: number }` |
| `reportClientError(report)` | `POST /api/v1/platform/client-errors` + `X-CSRF-Token` — 코어 서버 구현은 [코어 서버 포트](../architecture/platform-api/api/platform-port.md). 429 처리는 `recordUsage`와 같다 | `ClientErrorReport` | `{ accepted: boolean }` |
| `usageSummary(range)` | `GET /api/v1/platform/usage-summary?preset=all` 또는 `?from=…&to=…`(epoch ms) — 쿼리는 `preset=all` 하나 또는 `from`·`to`(0 이상 안전 정수, `from < to`)만 받고 그 밖은 `error` "Invalid usage range". 의미는 체크리스트 §2 | 쿼리 | `ApiResponse<UsageSummary>` |
| `usageNextScreens(query)` | `POST /api/v1/platform/usage-next-screens` 본문 `{ menuId, includeBack? }`(#605 2부, 쓰기가 아니므로 CSRF 없음) — `usageSummary`와 같은 요청자별 속도 예산. `menuId`가 메뉴 id 모양(`/^[^\s?#&/=\p{C}]{1,80}$/u`)이 아니거나 `includeBack`이 있는데 불리언이 아니면 `error`(데이터 `null`). 의미·마스크·스냅샷 규칙은 체크리스트 §2 | 본문 | `ApiResponse<UsageNextScreens>` |
| `auditTrail(query)` | `POST /api/v1/platform/audit-trail/search` — 기능 구현됨(#621) | `AuditTrailQuery` | `ApiResponse<AuditTrailPage>` |
| `entityAudit(req)` | `POST /api/v1/platform/entity/audit` — 지원 type과 게이트는 `getEntity`와 같다([코어 서버 포트](../architecture/platform-api/api/platform-port.md)) | `EntityRef` + 선택 `cursor`(있을 때만 본문에 싣는다) | `ApiResponse<{ events: AuditEvent[]; nextCursor?: string \| null }>` — 쪽 나누기 규칙은 체크리스트 §2·ADR-0085 |
| `accessDirectory(query)` | `POST /api/v1/platform/access-directory/search` — 기능 구현됨(#623): `console:access`, 워크스페이스 내부 구성원만. `sites`(#2015): Scope 카탈로그가 있으면 카탈로그 사이트마다 한 행(카탈로그 순서, 권한 없는 사이트 포함), 유효한 `scope.read` 사이트·룸 권한에서 계산하고 카탈로그 밖 값은 버림. 카탈로그가 없으면(기본 배포, HTTP 권한 서비스 `MENU_SCOPE_GRANT_SERVICE_URL` 배포) `sites: []` | `AccessDirectoryQuery` | `ApiResponse<AccessDirectoryPage>` |
| `listAnnotations(ref)` | `GET /api/v1/platform/annotations?chartId=…&scopeId=…` — 기능 구현(#622): 게이트만, 항상 `forbidden`(`analytics:view`를 아무도 갖지 않는다) — 백로그 | 쿼리(`scopeId` 없으면 빼고 보냄 → 서버 `forbidden`) | `ApiResponse<{ items: ChartAnnotation[] }>` |
| `saveAnnotation(input)` | `POST /api/v1/platform/annotations` — 기능 구현(#622): 게이트만, CSRF 뒤 항상 `forbidden` — 백로그 | `AnnotationInput`(작성자·`at`·`id` 없음 — 있으면 거부) | `ApiResponse<ChartAnnotation>` |
| `deleteAnnotation(ref)` | `POST /api/v1/platform/annotations/delete` — 기능 구현(#622): 게이트만, CSRF 뒤 항상 `forbidden` — 백로그 | `{ chartId, scopeId, id }`(그 밖의 키는 `saveAnnotation`과 같이 거부) | `ApiResponse<{ id: string }>` |
| `readPreferences()` | `GET /api/v1/platform/preferences` — 세션 사용자의 설정([ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md), 구현 #1104). 사용자 id는 쿠키의 것이고 요청에 싣지 않는다 | — | `ApiResponse<PreferencesSnapshot>`(`{ values, importedAt }`, trust `null`) |
| `patchPreferences(patch)` | `POST /api/v1/platform/preferences/patch` + `X-CSRF-Token`(`Transport`에 PATCH가 없어 POST) | `{ set?, remove? }` — 겹치는 키·문법 밖 키·상한 초과·알 수 없는 키는 `error`(`too_large`) | `ApiResponse<PreferencesSnapshot>`(쓴 뒤 전체) |
| `importPreferences(input)` | `POST /api/v1/platform/preferences/import` + `X-CSRF-Token` — 원자적 1회, 서버 값이 이기고 완료 뒤 no-op | `{ values }` | `ApiResponse<PreferencesSnapshot>`(`importedAt !== null`이 완료 확인) |
| `lookupPeople(ids)` | `POST /api/v1/platform/people/lookup` — 정확한 id 일괄(최대 200). 없는·볼 수 없는 id는 빠진다 | `{ ids }` | `{ items: GroupMember[] }` — 어댑터는 `items`를 돌려준다. 판정된 4xx `{code,message,field?}`는 `PortError`(선택 포트와 같다) |
| 저장된 뷰 명령 (`SavedViewStore` + `importLocal`) | `POST /api/v1/platform/saved-views/commands` + `X-CSRF-Token`(읽기 명령도) — 서버 #1105a, 어댑터 저장소·`importLocal` #1105b([ADR-0099](../adr/0099-server-saved-view-persistence.md)). 본문 `{ version: 1, op, … }` 엄격 객체(`@ap/contract-schemas`의 `savedViewCommandSchema`), 행위자는 쿠키 세션 | `op`별 입력. `listMyMenus`는 별도 입력 없이 세션 기준으로 읽는다. `withdraw`는 `id`·`expectedVersion`을 받고 신청한 소유자의 대기 신청을 회수한다. | `ApiResponse`로 감싸지 않는다. 변경 명령은 200 `Result<T>`(`conflict`·`forbidden`·`invalid`), 읽기는 배열·항목·`null`·문자열. 스키마 위반·상한 초과는 422 `validation.malformed_request`(어댑터는 변경 명령을 `invalid`로, 읽기를 reject로. 그 밖의 변경 명령 전송·응답 오류는 `unavailable`, 재전송은 아래 삭제·저장 호환 규칙만 허용, 읽기는 정제된 `TransportError`), 인증 없음 401, CSRF 403. 모든 응답 `no-store`. 세션 종료를 확인한 뒤에는 명령을 보내지 않는다. 응답 대기 중 세션이 종료되거나 `sessionVersion` 또는 CSRF 토큰이 바뀌면 아래 저장 성공 답 외에는 응답(422 포함)을 버린다. 읽기는 `session_expired`로 reject하고, 변경 명령과 `importLocal`은 `unavailable`을 돌려준다. |
| 저장된 뷰 사람 표기 (#4198) | 같은 명령 경로. 호출자가 `personPresentation: true`를 요청하면 어댑터가 `searchPeople`·`listGroups`·`createGroup`·`updateGroup`에 `X-AP-Person-Presentation: 1`을 보낸다. | 기존 `{ version: 1, op, … }` 본문을 그대로 보낸다. | `searchPeople`은 표기용 `displayName`과 선택 필드 `disambiguation`을 돌려줄 수 있다. 그룹 응답은 기존 `displayName`·`affiliation`을 유지하며 선택 필드 `personDisplayName`·`disambiguation`은 [서버의 그룹별 권한 규칙](../architecture/platform-api/api/platform-port.md#internal-person-display)에 따라 포함한다. 헤더가 없으면 서버는 기존 응답 형식을 사용한다. 어댑터는 이전 서버가 헤더를 무시하고 기존 형식으로 답해도 같은 요청의 응답으로 받는다. |
| 저장된 뷰 저장·삭제·되돌리기 (#3764, #4803) | 같은 명령 경로, 쿠키 세션과 `X-CSRF-Token` | `save`의 `idempotencyKey`(UUIDv4)는 선택이며 호출자가 생략하면 어댑터도 넣지 않는다. `remove`의 `expectedVersion`·`idempotencyKey`(UUIDv4)는 선택이며 HTTP 어댑터는 호출자가 키를 생략하면 새 키를 넣는다. `restore`는 삭제 답의 `version`을 `expectedVersion`에 넣고 `idempotencyKey`를 함께 보낸다. | `save`는 같은 키와 같은 정규화 초안(앞뒤 공백을 제거한 이름)을 24시간 영수증 보장 기간 안에 다시 보내면 뷰를 새로 만들지 않고 현재 상태의 기존 뷰를 돌려주며, 그사이 삭제됐거나 접근할 수 없으면 `invalid`(`not-found`), 다른 초안·다른 명령이면 `invalid`(`idempotency-key-reused`)를 돌려준다. 삭제 성공 값은 키가 있으면 `{ id, version }`, 없으면 `null`. 어댑터는 두 답을 받으며 `null`은 되돌리기 없는 삭제 성공이다. 되돌리기 성공 값은 `{ id, version, notRestored }`. 같은 키와 같은 명령은 24시간 영수증 보장 기간 안에 `remove`·`restore`는 처음 답을 다시 받고, `save`는 현재 상태의 기존 뷰를 받는다. Core가 24시간이 지난 영수증을 매시간 지우며, 지운 뒤에는 현재 상태로 판정한다. [서버 판정](../architecture/platform-api/api/platform-port.md#platform-saved-view-delete-and-restore). |
| 주소 상태 명령 (`AddressStateStore`) | `POST /api/v1/platform/address-states/commands`. 세션 쿠키와 `X-CSRF-Token`, 응답은 `no-store`. | 엄격한 `{ version: 1, op, … }`. `put`은 `href`와 선택 항목인 예상 `id`를 보낸다. [주소 상태 API](../architecture/platform-api/api/address-states.md). | 200 `{ ok, value / reason }`. 열기 성공 값은 `{ href }`이며 열 수 없는 ID는 `unavailable`. 전송 실패·응답 형식 오류·세션 변경은 두 명령 모두 reject한다. 취소 신호가 fetch를 중단한다. |
| 공유 스냅샷 명령 (`ShareSnapshotStore`) | `POST /api/v1/platform/share-snapshots/commands`. 세션·CSRF·캐시 규칙과 서버 응답 모양은 [공유 스냅샷 API](../architecture/platform-api/api/share-snapshots.md)를 따른다. | 엄격한 `{ version: 1, op, … }`. 입력과 관리자 폐기 요청은 [공유 스냅샷 API](../architecture/platform-api/api/share-snapshots.md) 참조. | 200 `{ ok, value / reason }`. 열 수 없는 ID는 동일한 `unavailable` 응답. 전송 또는 응답 형식 오류는 `open`에서 reject, `issue`·`revoke`에서 `unavailable`. |
| `listNotices()` | `GET /api/v1/platform/notices` — 관리 목록(만료 포함, `notice:view`) | — | `ApiResponse<NoticeListPage>` |
| `saveNotice(input)` | `POST /api/v1/platform/notices/save` + 헤더 `Idempotency-Key`(= `input.idempotencyKey`)·`If-Match`(`expectedVersion`이 있을 때만)·`X-CSRF-Token` — `console:access`, 만들기는 id·작성자·시각 금지 | `CreateNoticeInput` \| `UpdateNoticeInput`(본문에도 키·버전을 싣는다) | `ActionResponse<Notice>`(`menuAction`과 같은 변환: 답을 못 받으면 `unknown`) |
| `deleteNotice(input)` | `POST /api/v1/platform/notices/delete` + 같은 헤더 | `{ id, expectedVersion, idempotencyKey }` | `ActionResponse<{ id }>` |
| `restoreNotice(input)` | `POST /api/v1/platform/notices/restore` + 같은 헤더 — `console:access` | `{ id, expectedVersion, idempotencyKey }`(`expectedVersion`은 삭제 답의 `version`) | `ActionResponse<{ id }>`(공지 아이디와 새 `version`만) |
| `fileDownloadHref(fileId)` (선택, 동기) | 요청 없음. 브라우저가 따라가는 `<base>/api/features/attachments/<id>/download`를 만든다. 앞단이 `/api/features`를 떼어 `GET /attachments/:id/download`로 보낸다([ADR-0071](../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md)). 세션 쿠키로 판정하고 감사하는 것은 서버다. | `fileId` (UUID) | `string`; UUID가 아니면 `null` |
| `uploadFile(input)` (선택) | `POST /api/v1/platform/files`(기본) 또는 `POST /api/v1/platform/files/data-file`·`POST /api/v1/platform/files/log-archive`(해당 프로필). 헤더 `Idempotency-Key`(= `input.idempotencyKey`)·`X-CSRF-Token`, 본문 `multipart/form-data`(`file` 부분 하나, 파일 이름 = `input.name`, 형식 = `file.type`). `Content-Type`의 경계 문자열은 브라우저가 만든다. 이 포트는 XHR로 보내고 전체 전송량이 알려진 진행 이벤트에서 `onProgress(sentBytes, totalBytes)`를 호출한다. `data-file`과 `log-archive`는 [프로필의 크기·확장자](../contract/kernel.md)를 전송 전에 점검한다. 클라이언트 마감은 기본 120 s 이상, 나머지 두 프로필은 240 s 이상이다. | `{ file: Blob, name, idempotencyKey, profile?, onProgress? }` | `UploadFileResponse` (`ActionResponse<UploadedFile>`과 선택 `capacity`). 사전 점검에서 거절하면 `invalid`, 전송 후 답을 못 받으면 `unknown`. 401 또는 로그인 리다이렉트는 `unknown`(`upload_relogin_required`) (§6). `ok`의 `data`는 [요청 프로필의 업로드 응답 스키마](../../packages/sdk/contract-schemas/README.md#업로드-응답-스키마)를 지켜야 한다. 크기 상한은 기본 32 MiB, `data-file` 64 MiB, `log-archive` 32 MiB다. `data-file`과 `log-archive`는 저장 바이트의 소문자 16진수 SHA-256이 필수다. `log-archive`는 [첨부 API](../architecture/platform-api/api/attachments.md#received-log-upload-3933)의 `archiveEntries`도 요구한다. 이 조건을 어기면 `unknown`(`invalid_response`). 모르는 키는 예외로, 어댑터가 [§8.1](#81-서버가-답에-더한-것)대로 버리고 받는다. 대기 슬롯 부족(200 + `error` + `Retry-After`)은 `capacity.reason: busy`, 요청 빈도 제한(429)은 `capacity.reason: rate_limit`을 싣는다. 유효한 지연 초는 `capacity.retryAfterSeconds`로 전달한다. |

`UsageSummary.undeclaredMenuPermissions?: { menuId: string; permission: string; reason: string }[]`는 서버가 메뉴 선언 스냅샷과 서버 권한 선언을 대조한 배포 진단이다(#1846). 이용 이력이 없는 메뉴도 포함하며 조회 기간과 무관하다. `reason`은 영어 진단 문자열이다. 스냅샷이 없거나 미선언 권한이 없으면 필드를 생략한다. 기존 `console:access` 권한으로만 읽고 권한 부여나 메뉴 접근 판정은 바꾸지 않는다. 이전 서버의 필드 없는 응답도 유효하다. 공유 스키마는 `@ap/contract-schemas`의 `usageSummarySchema`, 생성 파일은 `schemas/usageSummary.json`이다.

**세션 갱신을 지난 저장 성공 답 (#4746).** 저장소는 답을 돌려주기 직전에 확인한다. `save`와 `update`의 성공 답만 같은 사용자의 세션 갱신이나 CSRF 토큰 교체를 지나도 돌려준다. 보낸 사용자가 그때도 확인되어 있어야 한다. 재확인이 진행 중이거나 재시도를 기다리는 동안, 세션 종료가 확인된 뒤, 또는 그 사이 다른 계정이 확인되었으면 `unavailable`이다. 원래 계정으로 돌아와도 같다. 갱신을 지난 읽기, 이전(`importLocal`), 거절·실패, 그 밖의 변경 답은 위 표대로 버린다. 화면의 저장 표식, 덮어쓰기 버전과 새 세션의 목록·권한 적용은 [탭에 남는 작업](../contract/kernel/06-05-tab-work.md)을 따른다.

**이전 서버의 삭제·저장 호환**은 버전 없는 `remove`와 `idempotencyKey`가 붙은 `save`에 적용한다. 이전 서버는 키가 붙은 본문을 쓰기 전에 HTTP 422 `{ code: 'validation.malformed_request', message: 'invalid saved view command' }`로 거부한다. 이 답을 같은 세션에서 받으면 어댑터가 `idempotencyKey`를 빼고 한 번 더 보낸다(그 거부는 아무것도 쓰지 않았으므로 안전하다). 두 번째 답도 422이면 `invalid`(`malformed`)로 끝나며 세 번째 요청은 보내지 않는다. `idempotencyKey`가 붙은 `save`의 첫 요청이 위 거부가 아닌 다른 422를 받으면 재전송하지 않고 `unavailable`을 돌려준다. 버전 확인이 필요한 삭제와 키 없는 저장은 재전송하지 않고 422를 `invalid`로 돌려준다.

**`signal` 전파(새 포트 공통):** 읽기 포트는 호출자의 `AbortSignal`을 전송에 그대로 연결한다(중단은 `AbortError`). 첫 인수가 `signal`인 `readPreferences`·`listNotices`는 실제 `AbortSignal`이 아닌 값이 와도(드리프트 점검의 자리표시 인수) 동기 예외나 요청 생략 없이 요청을 보낸다. 쓰기(`patchPreferences`·`importPreferences`·`saveNotice`·`deleteNotice`·`restoreNotice`(선택 멤버))도 같은 방식으로 신호를 전달하되 보낸 쓰기는 되돌리지 못한다. 어댑터는 본문을 보내기 전에 클라이언트 쪽에서 검증하지 않는다 — 판정은 서버 몫이다.


`@ap/contracts`의 `PORT_INPUT_PATTERNS`는 기존 감사 type·메뉴 ID·필터 텍스트 문법의 원본이다. 콘솔과 mock은 같은 정규식·검증 함수를 사용한다. 다른 언어의 서버는 `vocab.json.portInputPatterns`의 `source`·`flags`를 기준으로 사본의 drift를 검사한다.

코어 서버의 `auditTrail`·`entityAudit` 응답 필드, 필터, 공개 범위, 지원 type은 [코어 서버 포트](../architecture/platform-api/api/platform-port.md)가 소유한다.
전역 `auditTrail`의 `AuditEvent.changes`에는 허용된 설정 변경의 전후 값이 `[string | null, string | null]` 쌍으로 들어간다(#4039). `includeLabels: true`를 보내면 같은 작업 공간의 Actor·팀 ID는 현재 이름으로 바뀐다. `entityAudit` 응답의 공개 범위에는 설정 변경 전후 값이 포함되지 않는다.

새 세 조회 경로도 다른 플랫폼 포트와 같은 `/api/v1/platform/...` 접두사 아래의 Candidate 매핑이다(#660, 플랫폼 API에 아직 구현 없음). 최종 경로는 백엔드 구현 때 확정한다. 성공은 HTTP 200 + 자기 JSON 타입(빈 페이지도 성공), 판정 실패는 4xx + `{code,message,field?}`다. invalid_input·invalid_cursor·invalid_period·unknown_axis·membership_basis_unsupported는 400, scope_forbidden·room_forbidden은 403, unknown_scope는 404다. 어댑터는 이를 PortError로 reject한다(HTTP 200 envelope 정책의 예외). 의미 원본은 [06 §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)다.

`listAxisOptions`의 JSON `axisId`는 주입 축 id 또는 SDK 전역 집합 키 `lineNames`·`prcGroups`다. 전역 키도 같은 경로와 페이지/오류 타입으로 전송하며, `parents`에는 다른 전역 키(예: `{roomNames:["PHOTO"]}`)의 배열 맵을 보낸다. 서버는 요청 Scope의 부여된 행에서만 옵션을 도출한다. `searchEquipment`와 성공한 `resolveSelection`의 `summary.axes`는 Line·PRC 소속도 담는다. 의미·부모 제한·맵 키 원본은 [06 §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)다.

`recordUsage`의 본문을 배열이 아닌 `{ events }`로 감싸는 이유: 최상위 JSON 배열은 나중에 필드(예: 배치 id)를 더할 수 없다.

`UsageEvent`의 `sessionId`는 비어 있지 않은 최대 80 UTF-16 code unit 문자열이다. `menuId`·`spaceId`(null 허용)·`stayId`도 최대 80, `path`는 최대 200이며, 이 식별 필드에는 `? # &`·공백·Unicode 제어 범주(`\p{C}`)를 허용하지 않는다. 하나라도 어기면 배치 전체를 HTTP 200 `{ accepted: 0 }`으로 거부하며 저장하지 않는다. 서버와 mock에 같은 검사를 적용한다.

`UsageEvent`의 선택 필드(#605): `source`·`stayId`(보드 칸)와 `entry` 전용 `via`·`fromMenuId`(메뉴 id 문자열 또는 `null`)다. 본 화면 `entry`의 `via`는 `sidebar`·`my-menus`·`switcher`·`palette`·`board`·`return`·`crossLink`·`drill`·`history`·`direct`·`link` 중 하나이고, `source: 'board'` `entry`의 `via`는 `paneOpen`·`paneReplace` 중 하나다(칸의 첫 화면과 같은 칸의 다음 화면; `fromMenuId`는 같은 칸이 바로 앞에 보인 메뉴 id, `paneOpen`은 `null`). 보드 `entry`에서 두 키는 각각 선택이다(옛 클라이언트는 없이 보낸다). `via`가 집합 밖이거나 `source`와 맞지 않거나(본 화면에 칸 값, 보드에 옛 값) `fromMenuId`가 메뉴 id(Registry의 id 규칙에 `=`·제어 문자 금지와 80 code point 상한을 더한 `/^[^\s?#&/=\p{C}]{1,80}$/u`: 공백·`? # & / =`·제어 문자·빈 문자열 불가이며, `=`를 포함한 Registry id는 쓸 수 없다)도 `null`도 아니거나, `dwell`에 두 필드가 있으면 배치 전체를 `{ accepted: 0 }`으로 거부한다. 실서버를 먼저 올린 뒤 클라이언트를 올린다(옛 서버는 칸 값 하나로 배치 전체를 거부한다).

**`menuQuery`의 엔드포인트 id는 경로가 아니라 본문에 둔다** [제안]. 이유: (1) 경로 하나라 프록시·인증·로그·rate limit 설정이 한 번이다. (2) 서버는 어차피 본문의 `endpoint`로 자기 선언 사본을 찾는다(체크리스트 §3 1단계 — "등록된 엔드포인트"도 요청 모양 판정의 일부) — 경로에도 있으면 둘이 다를 때의 규칙이 하나 더 생긴다. (3) 클라이언트가 경로를 조립하지 않으므로 `MenuQuery`를 그대로 직렬화하면 끝이다. 대안(한 줄): `POST /api/v1/menu-query/{endpointId}` — 접근 로그에서 엔드포인트별 집계가 쉽지만, 같은 정보는 서버가 구조화 로그에 `endpoint` 필드로 남기면 된다.

다른 대안(한 줄씩): 메서드마다 REST 리소스로 나누기(`GET /audit-events?...`) — 중첩 필터를 쿼리스트링에 인코딩해야 해서 기각. JSON-RPC 한 경로(`POST /api/v1/rpc { method, args }`) — 프록시·로그에서 메서드 구분이 안 되고 FastAPI 라우팅·OpenAPI 이점을 잃어서 기각.

## 2. HTTP 상태와 `outcome`

**[제안] 판정된 결과는 전부 HTTP 200.** envelope 메서드는 서버가 판정한 모든 결과(`ok`·`empty`·`forbidden`·`too_large`·`timeout`·판정 단계의 `error`)를 **200 + envelope**로 답한다. 클라이언트는 상태 코드를 `outcome`으로 바꾸는 표를 갖지 않는다 — `outcome`의 원본은 하나(본문)다. 권한 거부도 403이 아니라 200 + `forbidden`이다(체크리스트 §3 3·4단계, 거부 응답에는 데이터·행 필드 없음).

기존 비 envelope 메서드(`validateScope`·`contextOptions`·`evaluateSelection`)도 판정 결과는 200 + 자기 타입이다(`ScopeCheck.status: 'forbidden'`도 200). 요청 모양이 틀린 경우(모르는 키 등)는 422.

**[제안] fire-and-forget(`recordUsage`·`reportClientError`)의 판정된 거부는 200 + `{ accepted: 0 }`/`{ accepted: false }`** — 필수다(체크리스트 §2 "거부는 `accepted: 0`/`false`", 적합성 묶음 `expectAccepted`/`expectReported`는 resolve를 기대하고 reject를 실패로 센다). 모르는 키(`userId`·`url` 등)도 판정된 거부다. 422는 본문이 JSON으로 파싱조차 안 되는 경우에만 쓰고, 어댑터는 그 422도 `{ accepted: 0 }`/`{ accepted: false }`로 **푼다**(§2.2).

**[제안] FastAPI 기본 422를 envelope 경로에서 피한다.** FastAPI는 본문 모델 검증에 실패하면 핸들러보다 먼저 422 `{ detail: [...] }`를 돌려준다(Pydantic `extra='forbid'`면 모르는 키도). 그러면 체크리스트 §3 1단계(모르는 키·등록 안 된 endpoint → `error` envelope + 서버 `correlationId`)와 `saveAnnotation`의 작성자·`at`·`id` 거부가 envelope가 아니라 `http_422`가 되어 서버 로그와 잇는 id와 `message`를 잃는다. 그래서 envelope 경로와 fire-and-forget 경로는 본문을 원시 dict(`Body()`/`await request.json()`)로 받아 1단계 형식 판정을 직접 하거나, 그 경로에 한해 `RequestValidationError` 핸들러가 200 + `error` envelope(fire-and-forget는 200 + `accepted` 0/false)를 돌려준다 [백엔드].

**[제안] 서버 `message`는 사용자에게 보일 수 있는 짧은 문장이나 코드다.** `StateView`는 `forbidden`·`too_large`·`error`의 `message`를 화면에 그대로 렌더한다. 예외 문자열(`str(exc)`)·SQL·테이블명·스택·행 id·개인 값은 싣지 않는다(#101과 같은 이유). 상세는 서버 로그에 correlationId로 남긴다.

기존 포트에서 200이 아닌 것은 **전송·인프라 실패에만** 쓴다(새 세 포트의 판정 실패 4xx는 §1 예외):

| HTTP | 뜻 | 누가 |
| --- | --- | --- |
| 401 | 세션 없음·만료 | 서버 인증 계층(§6) |
| 403 | CSRF 토큰 불일치(§6). 권한 판정에는 쓰지 않는다 | 서버 |
| 404 | 경로 없음(배포·버전 불일치). 모르는 엔드포인트 id는 404가 아니라 200 + `error`(§3 1단계) | 서버·프록시 |
| 413 | 본문이 프록시·서버 한도를 넘음 | 프록시 |
| 422 | 비 envelope 메서드의 요청 모양 거부. fire-and-forget는 JSON 파싱 불가일 때만(어댑터가 `accepted` 0/false로 변환 — §2.2) | 서버 |
| 429 | rate limit(FO ADR-0015처럼 `Retry-After`) | 서버 |
| 5xx·502/503/504 | 처리 중 예외, 프록시·게이트웨이 | 서버·프록시 |

FO ADR-0012는 오류를 상태 코드 + `{ code, message, detail }`로 나른다. 이 플랫폼은 06 §19 envelope가 이미 결과를 나르므로 그 모양을 envelope 메서드에 쓰지 않는다. 200이 아닌 응답의 본문은 기능 API 모양(`{ code, message }`)을 써도 되지만 어댑터는 본문을 해석하지 않는다(아래 표). 대안(한 줄): 403/413/504를 `forbidden`/`too_large`/`timeout`에 매핑 — 프록시가 만든 403·504와 서버 판정이 구분되지 않고, 거부에도 `assessments`·`correlationId`가 필요해서 기각.

### 2.1 어댑터 변환 표 — envelope 메서드

envelope 메서드는 **reject하지 않는다**(체크리스트 §2). 실패는 아래처럼 envelope로 바꾼다. 모든 변환 envelope는 `data: null`, `assessments: []`, `trust: null`.

| 상황 | `outcome` | `message` | `correlationId` |
| --- | --- | --- | --- |
| 200 + 올바른 envelope | 그대로 | 진단 노출 규칙 적용(아래) | 서버 값 |
| Kernel이 넘긴 `signal`로 중단 | (outcome 아님) — 결과를 쓰지 않는다. 어댑터는 `AbortError`로 reject해도 되고 Kernel은 그 identity의 결과를 버린다(superseded) | — | — |
| 어댑터 내부 타임아웃(§5) | `timeout` | `client_timeout` | 요청 헤더로 보낸 id |
| 네트워크 실패(`fetch` reject: DNS·연결 끊김·CORS) | `error` | `network_error` | 요청 헤더로 보낸 id |
| 401 | `error` + 세션 재확인 시작(§4) | `session_expired` | 응답 헤더 id, 없으면 요청 id |
| 403(CSRF)·404·413·422·429·5xx | `error`(504도 `error` — 게이트웨이 타임아웃은 서버 판정이 아니다) | `http_<status>` | 응답 헤더 id, 없으면 요청 id |
| 200인데 JSON 아님 / 파싱 실패 | `error` | `invalid_response` | 응답 헤더 id, 없으면 요청 id |
| 200 JSON인데 envelope 아님(`outcome`이 6개 밖, `assessments` 배열 아님, `correlationId` 없음 등 — 모르는 키는 무시하고 판정하지 않는다) | `error` | `invalid_envelope` | 같음 |
| 3xx·`opaqueredirect`(SSO 게이트웨이 리다이렉트 — §6) | `error` + 세션 재확인 시작(§4) — 401과 같이 처리 | `session_expired` | 요청 id |

`message`는 짧은 코드 문자열이다(URL·응답 본문·스택을 싣지 않는다 — #101의 "자유 문장 금지"와 같은 이유). 선언 kind 검사(`contract_violation`)는 어댑터가 아니라 Kernel이 한다(체크리스트 §3 끝) — 어댑터는 envelope 모양만 본다. 어댑터가 만드는 코드(`http_503`·`network_error` 등)도 화면에 그대로 보이므로 같은 규칙을 지킨다. 서버가 구조상 올바른 envelope·ActionResponse·PortError 본문에 실어 보낸 `message`는 200자 이하이고 제어 문자·줄바꿈·`://`가 없을 때만 그대로 넘기고, 아니면 outcome과 나머지는 두고 `message`만 고정 코드 `server_message_redacted`로 바꾼다(`invalid_envelope`로 바꾸지 않는다).

설비 복구 목록 필드가 있는 envelope의 `message`는 목록을 정규화하기 전에 확인해 알려진 집계 사유 코드만 남긴다. 어댑터는 자체 타임아웃, 네트워크 실패, HTTP 429와 504, 지연 초 단위의 유효한 `Retry-After`가 있는 503에 `recovery.retryable: true`를 붙인다. HTTP 429 `menuQuery` 응답에는 `capacity: { reason: 'rate_limit', retryAfterSeconds? }`를 상태 코드와 `Retry-After` 헤더에서만 채워 붙이며(다른 envelope 메서드는 `ApiResponse` 그대로), 200 본문의 `capacity` 키는 무시한다(`base`가 다른 출처인 조립은 `Access-Control-Expose-Headers`에 `Retry-After`를 노출해야 브라우저가 지연을 읽을 수 있다). 판정된 200 envelope는 제공자의 유효한 복구 값을 전달한다.

### 2.2 그 밖의 묶음

- **비 envelope 비동기**(`validateScope`·`contextOptions`·`evaluateSelection`): 위 실패 상황에서 **reject**한다. 응답 모양 검사는 위 표의 실패 상황(JSON 아님·필수 필드 없음)만 보고, 모르는 키는 §1의 뜻대로 무시한다(거부하지 않으며, 호출자에게 남아 갈 수 있다). **어댑터 내부 타임아웃은 `AbortError`로 reject하지 않는 것을 권한다** — `AbortSignal.timeout`(`TimeoutError`)을 쓰거나 `AbortError`가 아닌 오류로 감싼다. Kernel은 `AbortError`라는 이름으로 취소를 판정하지 않는다(#183 — 취소 판정은 `kernelSignal.aborted`뿐이다), 그래서 이 표기는 이제 로그·디버깅 가독성을 위한 취향일 뿐 필수가 아니다. `validateScope`는 어댑터가 내부에서 짧게 재시도해도 된다(체크리스트 §2) [제안: 네트워크 실패·502/503에 한해 1회].
- **새 비 envelope 조회**(listAxisOptions·searchEquipment·resolveSelection·listEquipmentFacts): §1의 4xx(`{code,message,field?}` 본문)는 `PortError`로 reject하고, 그 밖의 실패 상황(네트워크·타임아웃·잘못된 응답)은 `PortError`가 아닌 오류로 reject한다. 성공·실패 세 갈래의 원본은 [실서버 체크리스트 §2](real-server-checklist.md#2-platformadapter-메서드별로-지킬-것)다.
- **fire-and-forget**(`recordUsage`·`reportClientError`): 200이면 본문(`{ accepted }`), 422면 `{ accepted: 0 }`/`{ accepted: false }`로 **푼다**(필수 — §2, 적합성 묶음이 거부 호출의 resolve를 기대한다). 그 밖의 전송 실패(네트워크·5xx 등)는 reject해도 된다(Kernel이 무시). 재시도하지 않는다.
- **동기 스냅샷**은 네트워크를 타지 않는다(§3).

## 3. 부트스트랩과 동기 메서드

`session()`·`publishedMetrics()`·`defaultRangeTo()`는 동기다. **[제안]** Provider가 마운트되기 전에 한 번 읽는다:

```
GET /api/v1/platform/bootstrap
200 { "session": Session, "publishedMetrics": PublishedMetric[], "defaultRangeTo": "2026-10-02T09:00:00" | null,
      "sessionVersion": "…", "csrfToken": "…", "generation": "…" }
401 → 로그인 필요(§6)
```

- `session.grantablePermissions`(선택, #3764): 이 서버가 누구에게든 줄 수 있는 권한 전부. 없으면 모든 권한을 줄 수 있는 것으로 읽는다(mock). 서버는 `user.permissions`를 이 목록의 부분집합으로 낸다. 문자열 배열이 아니면 부트스트랩을 거부한다.
- `sessionVersion`은 세션 내용(사용자·권한·부여 Scope)이 바뀔 때만 바뀌는 opaque 토큰 [제안]. 기본 만드는 법 [제안]: 세션 응답(`Session`)의 정규화 JSON 해시 — 사용자 교체, 라벨·부여 수 변화가 자동으로 포함된다. `generation`은 §4의 계산 세대(Open).
- **조립에서 받는 법 — 안 B 채택(#154)**: `CreateAssembly`는 `AssemblyOutcome | Promise<AssemblyOutcome>`를 돌려준다(`AssemblyOutcome` = 조립 `{ adapter, topBarTools }` | `{ redirect }` | `{ screen }`, `apps/platform-web/src/platform-assembly.d.ts`). `main.tsx`는 `await Promise.resolve(createAssembly(...))` 뒤에 렌더하고, `redirect`면 `window.location.replace`, `screen`이면 Kernel·셸 없이 그 화면만 렌더한다. mock 조립은 그대로 동기다. 안 A(부트스트랩 promise를 따로 내보내기)는 조립 계약이 둘이 되어 택하지 않았다.
  - **구현 위치**: 클라이언트는 `packages/host/http-adapter`(`@ap/http-adapter`, `bootstrapHttpAdapter` → `ready`·`login`·`unavailable`·`throttled`, reject 없음), 이 레포의 실서버 조립은 `apps/platform-web/src/real/http-assembly.tsx`다. `ready`면 `{ adapter, topBarTools: null }`, `login`이면 `/auth/login?return_to=<encodeURIComponent(pathname+search)>`로 이동(기능이 쿼리를 날것으로 읽어 인코딩하지 않은 `&`가 Context를 자르므로 전체를 인코딩), `unavailable`이면 "서버에 연결할 수 없습니다" + correlationId + 다시 시도 버튼만 있는 정적 화면. `throttled`(429)이면 같은 정적 화면 구조로 "요청이 너무 많습니다" + 기다림 안내(전송이 `Retry-After` 초를 실었을 때 1–59초는 `{n}초`, 60초 이상은 올림 `{m}분`, 값이 없거나 0이면 「잠시 후」)를 보여준다(#1179). 「다시 시도」는 현재 주소를 다시 읽고, 「홈으로」는 배포 기준 경로로 이동한다(#3764). `onSessionLost`도 같은 로그인 이동이고, 사유가 `account-changed`일 때만 로그인 대신 현재 주소를 다시 연다(§6). 개발은 `pnpm --filter @ap/platform-web dev:real`(vite mode `real`, `/api`·`/auth`를 env `AP_BACKEND_ORIGIN`(기본 `http://127.0.0.1:3011`)로 프록시). 운영 빌드는 여전히 env `AP_PLATFORM_ASSEMBLY`로 조립 모듈을 받는다(ADR-0009).
  - **세션 먼저 묻기(#4550)**: 이 레포의 실서버 조립을 넣은 운영 빌드는 시작 파일보다 먼저 이 요청을 보낸다. 빌드(`apps/platform-web/scripts/early-session.ts`)가 작은 스크립트 하나를 `/assets/`에 해시 이름으로 내고 `index.html`에 `<script async>`로 넣는다. 요청 모양은 `@ap/http-adapter`의 `bootstrapRequest(base?)`가 만들어 어댑터가 보내는 것과 같다. 조립은 그 응답을 `HttpAdapterOptions.fetch`로 넘기므로 상태 코드 해석과 화면은 그대로다.
    - 응답은 메모리에만 두고 첫 요청 한 번에만 쓴다. 앱이 먼저 실행되면 앱이 평소대로 묻고 늦은 스크립트는 보내지 않는다. 앱의 첫 요청이 같은 주소의 부트스트랩 `GET`이 아니면 먼저 보낸 요청을 중단하고 평소대로 보낸다.
    - 먼저 보낸 요청이 응답 없이 네트워크에서 실패했을 때만 평소 요청을 한 번 더 보내고 그 결과로 화면을 정한다. 타임아웃과 취소는 먼저 보낸 요청까지 중단하며 다시 보내지 않는다. 타임아웃 30초는 앱이 응답을 넘겨받은 때부터 잰다. 앱이 같은 30초 안에 넘겨받지 않으면 스크립트가 요청을 중단하고 응답을 버리며, 그 뒤에 시작한 앱은 평소 요청을 보낸다.
    - mock 빌드, `dev:real`, 응답을 넘겨받는 코드가 없는 조립에는 스크립트와 태그가 없다. 저장소 밖 조립의 시작 키트도 자기 페이지와 빌드를 쓰므로 해당하지 않는다.
  - **구현 상태(#154)**: `@ap/http-adapter`의 모든 포트 메서드·부트스트랩·`subscribe`·타임아웃·CSRF·Correlation ID와 비동기 조립·`real` 모드가 구현됐다. 서버에 없는 경로(분석 데이터 경로와 코어 서버에 핸들러가 없는 포트 메서드 일곱 — 지원 표는 [코어 서버 포트](../architecture/platform-api/api/platform-port.md) «Method support»)는 계약 경로로 호출해 404 변환(§2.1)이 동작한다. 실서버 대상 적합성 묶음 하네스는 플랫폼 API 통합 테스트에서 실어댑터와 `app.inject`로 구현돼 있다([체크리스트 §4](real-server-checklist.md#4-적합성-묶음으로-확인하기)). 미구현 포트·site grant가 필요한 검사는 skipped이며, 이를 통과로 세지 않는다. 세대 경로(#165), 세션 만료 배너 안 (b)(#150)는 구현하지 않았다.
- **identity 규칙 [제안] — 둘로 나눈다**:
  1. **세션 스냅샷 객체**(`session()` identity): 어댑터는 스냅샷 하나를 들고 `session()`마다 **같은 객체**를 돌려준다. 새 부트스트랩 결과의 `sessionVersion`이 다를 때만 새 객체로 바꾸고, 같으면 스냅샷은 그대로 둔다(Kernel이 identity로 Scope 재검증 여부를 정한다 — 체크리스트 §2).
  2. **전송 자격(`csrfToken`)**: 같은 사용자의 부트스트랩을 받을 때마다 `sessionVersion`과 무관하게 **항상 새 값으로 바꾼다**. 다른 사용자의 답이면 세션이 끝나므로 바꾸지 않는다(§4). 토큰은 세션 내용이 아니라 세션(쿠키) 자체에 묶여 있어서, 만료 뒤 같은 사용자가 재로그인하면 `sessionVersion`은 같아도 토큰은 바뀐다. 스냅샷과 함께 버리면 이후 상태 변경 호출이 전부 403이 되고 새로고침 전까지 복구되지 않는다.
  - 상태 변경 호출이 403(CSRF)을 받으면 어댑터는 재부트스트랩(§4 3단계)으로 토큰을 갱신한다. 그 호출을 자동으로 다시 보내지는 않는다(`Idempotency-Key`가 합의되면 그때 1회 재전송을 검토 — §6).
- `publishedMetrics()`·`defaultRangeTo()`는 **페이지 수명 동안 고정**이고 새로고침해야 갱신된다 [제안]. Kernel은 두 값을 렌더할 때만 읽어서, `onChange` 없이 값을 바꾸면 반영되지 않고 `onChange`를 부르면 결과가 숨겨진다. 하루 넘게 열린 탭의 기준이 낡는 문제는 05 기본 Δ와 함께 Open이고, 결과를 숨기지 않는 세대 경로(#165)로 갱신하는 것이 후보다.

대안(한 줄): 세 값을 각각 `GET`(세 왕복, 부분 실패 상태가 생김 — 기각); HTML에 서버가 JSON을 심기(정적 산출물 + 프록시 배포와 맞지 않음 — [#151] 답에 따라 재검토).

## 4. `subscribe` — 세션·서버 상태 변화 알림

05/01 실시간성(Decided): 클라이언트 폴링 5분 + 계산 세대 기반 재검증. **[제안]**:

> **Candidate — 포트 의미 변경**: 아래는 `subscribe`를 세션·권한 변경 전용으로 좁힌다. 포트 원본(`adapter.ts` `subscribe` 주석 "session or server-side state changed", 체크리스트 §2 `subscribe` 행)은 아직 "서버 상태 변경"을 포함한다. 플랫폼 레벨 결정이므로 합의 전에는 원본이 우선이고, 합의 뒤 원본을 고친다(§9).

1. **5분 폴링**: 어댑터가 `GET /api/v1/platform/session-state` → `{ sessionVersion, generation? }`를 5분마다 읽는다(세션 조회와 권한 판정 반복을 거치는 읽기이며, 비용은 #1667에서 추적한다). 응답의 `sessionVersion`이 스냅샷과 다르면 3단계로 간다.
2. **401 감지**: 401 또는 로그인 리다이렉트(§6)를 감지하면 세션을 재확인한다.
3. 재확인 = `GET /api/v1/platform/bootstrap`. 같은 사용자의 답이고 `sessionVersion`이 바뀌었으면 스냅샷을 바꾸고 `onChange`를 부른다(Kernel이 세션을 다시 읽고 이전 결과를 숨긴다). 그대로면 부르지 않는다(`csrfToken`은 어느 쪽이든 갱신 — §3).
   - **다른 사용자의 답(#4342)**: `session.user.id`가 들고 있는 세션과 다르면 이 문서의 세션은 끝난다. 답의 어떤 값도 반영하지 않고(스냅샷·`sessionVersion`·`csrfToken` 유지, `onChange` 없음) `onSessionLost({ reason: 'account-changed' })`를 한 번 부른다(§6). 한 문서는 한 계정만 쓴다.
   - **[제안] single-flight + 백오프**: 동시에 401이 여러 건 와도 재확인은 하나만 진행하고 나머지는 거기에 합류한다. 401을 받은 호출은 재확인을 기다리지 않고 자기 거절 결과를 바로 돌려준다. 재확인이 실패하거나 제한(429)되면 바로 다시 시도하지 않고 백오프(5초 → 30초 → 5분)한다. 로그인이 필요하다는 답(401·로그인 리다이렉트)에는 백오프하지 않고 바로 세션을 끝낸다(§6). 재확인이 시작되면 예약해 둔 재시도는 없앤다. 구독자가 없을 때 실패한 재확인은 다음 구독이 이어받아 남은 대기 시간 뒤에 다시 묻는다.
4. 폴링 중단 조건(탭 비활성 등)은 05 Open — 운영 설정으로 구현 때 정한다.
5. **[백엔드] 폴링은 세션 유휴 시간을 연장하지 않는다**: 서버 세션이 sliding expiry라면 `session-state` 폴링을 활동으로 세지 않는다. 그렇지 않으면 열어 둔 탭이 5분마다 세션을 살려 #150에서 정할 유휴 만료를 무력화한다. `session-state`는 마지막 사용 시각을 바꾸지 않고 읽는다. `bootstrap`은 다른 요청과 같이 그 시각을 갱신하며, 첫 진입과 재확인 때만 부른다.

**세대(generation)는 `subscribe`로 알리지 않는다** [제안]. `onChange`는 Kernel이 이전 결과를 **숨기는** 신호인데(체크리스트 §2), #165는 세대가 바뀌면 결과를 숨기지 않고 `refreshing`으로 갱신하라고 한다. 둘을 한 신호로 묶으면 5분마다 화면이 깜빡인다. 그래서 `subscribe`는 세션·권한 변경 전용으로 두고, 세대는 #165가 정할 별도 경로로 Kernel에 전한다(포트 추가 여부도 #165).

세대 신호가 어디로 오는지는 **Open([#165]·[#155])** — 후보: (a) 위 `session-state` 응답의 `generation` 필드(폴링 한 번에 둘 다), (b) 모든 envelope 응답 헤더 `X-Platform-Generation`, (c) envelope 필드 추가(06 §19 변경 — 플랫폼 결정). 에이전트 선호는 (a)(+ 원하면 (b)) — envelope 계약을 건드리지 않는다. 세대가 전역 하나인지 site·mart별인지도 #155가 정한다.

대안(한 줄): SSE `GET /api/v1/platform/events` — 05가 정한 재평가 조건(초 단위 갱신·동시 편집 요구) 전에는 쓰지 않는다. 프록시 버퍼링·연결 수 설정도 필요해 후속 선택지로 둔다.

## 5. 취소·타임아웃

- Kernel이 넘긴 `AbortSignal`을 `fetch`에 넘긴다 — `AbortSignal.any([kernelSignal, AbortSignal.timeout(30_000)])` 또는 같은 동작의 수동 연결(Kernel 신호 리스너 + 타이머). `AbortSignal.any`는 Chrome·Edge 116+, Firefox 124+, Safari 17.4+에서만 되고 사내 표준 브라우저는 [#151] Open이다(이 절은 Chromium 116+를 가정). 수동 연결이면 내부 타임아웃을 `AbortError`로 만들지 않는 것을 권한다(§2.2 — 취향일 뿐 필수는 아니다). 취소 판정은 `kernelSignal.aborted`로 한다(#183 — 오류 이름으로 판정하지 않는다). Kernel 신호로 인한 중단은 outcome이 아니다(superseded — §2.1).
- **클라이언트 타임아웃 30초** [제안] — mock의 30초 예산과 같은 값. 어댑터 타임아웃은 envelope 메서드에서 `timeout` + `message: 'client_timeout'`(§2.1 — 짧은 코드), 비 envelope 메서드에서는 reject. 이 30초에는 브라우저 연결 큐 대기도 들어간다 — HTTP/1.1이면 출처당 6연결 제한이라 위젯이 많은 화면은 큐에서 기다리는 시간도 예산을 쓴다. 타이머를 큐 대기와 떼어 둘 수 없으므로 프록시 HTTP/2 여부를 [#151]에 묻는다.
- **시간 값 30/27/25 — 누가 무엇을 갖나** ([ADR-0153](../adr/0153-upstream-target-routing-and-declared-connectors.md) 결정 5). 선언 묶음이 대상을 선언한 `menuQuery`에서 코어 서버가 판정자다.
  - **30초, 요청 예산(코어 서버 HTTP, `HTTP_REQUEST_TIMEOUT_MS`):** 어댑터(클라이언트) 30초와 같은 값으로 가장 바깥 한도다.
  - **27초, 코어의 상류 마감(`MENU_UPSTREAM_TIMEOUT_MS`):** 코어가 가진다. **요청 도착 시각부터** 재므로 Scope resolver 시간이 이 안에 들고, 여러 대상(fan-out)이 마감 하나를 나눠 쓴다. 30초보다 작아야 하며 선언 파일을 켜면 설정 검증이 이를 확인한다. 넘으면 504.
  - **25초 이하, 대상의 판정 제한(leg별 `deadlineMs`):** 코어가 연결기를 부를 때마다 남은 마감에서 2초를 뺀 값을 준다. 대상 쪽 수단으로 걸린다(`postgres`는 읽기 전용 트랜잭션의 `SET LOCAL statement_timeout` + 취소, 풀 대기도 포함). 넘으면 코어가 200 `timeout` envelope를 낸다. 남은 시간이 2초 이하이면 대상을 부르지 않고 같은 판정이다.
  - 대상(사내 DB·API)은 시간 값을 따로 정하지 않는다. 문장 시간 제한은 코어가 건다. 프록시 read timeout(60초)은 [#151] 몫이다.
- **서버 쿼리 타임아웃**: 서버는 자기 예산(예: 25초 — 클라이언트 30초보다 짧게 해서 서버 판정이 먼저 오게)을 넘기면 200 + `timeout` envelope로 답하고 DB 쿼리를 취소한다 [백엔드]. 프록시 read timeout은 둘보다 길게(예: 60초) [#151].
- **`data-file`과 `log-archive` 올리기 시간 제한(#3807·#3933).** 클라이언트는 공통 예산 `DATA_FILE_UPLOAD_TIMEOUT_MS`(최소 240초)를 쓴다. 서버는 `@ap/contract-schemas/data-file-policy`로 같은 상수를 읽고 두 경로의 본문 수신을 225초로 제한한다. 운영 엣지는 두 경로의 프록시 읽기·쓰기 사이 대기를 250초로 제한한다. 다른 요청의 본문은 `HTTP_REQUEST_TIMEOUT_MS`(30초)를 따른다.
- 클라이언트 중단 시 서버는 연결 끊김을 감지하면 쿼리를 취소해도 된다(선택) [백엔드].
- fire-and-forget는 `signal`이 없다 — 어댑터가 짧은 타임아웃(예: 10초)만 건다.
- **[제안] `recordUsage`는 `fetch(..., { keepalive: true })`로 보낸다.** Kernel은 `visibilitychange: hidden`에서 dwell을 보내는데, 탭을 닫거나 이동하면 일반 `fetch`는 취소된다. `keepalive`는 본문 64KB 한도 안에서 헤더(`X-CSRF-Token`)를 쓸 수 있다. `sendBeacon`은 CSRF 헤더를 붙일 수 없어 쓰지 않는다.

대안(한 줄): 엔드포인트마다 다른 타임아웃 — 선언(`EndpointSpec`)에 필드가 필요해 선언 스키마(#1086) 뒤로 미룬다.

## 6. 세션·CSRF

- **같은 출처 배포**를 기본 가정으로 둔다: 정적 산출물과 `/api`를 같은 호스트에서 리버스 프록시로 나눈다 [#151 확인]. 그러면 CORS가 없고 쿠키가 그대로 간다. 어댑터는 상대 경로(`/api/v1/...`)만 쓰고 `credentials: 'same-origin'`.
- 세션: 서버 저장 세션 + **httpOnly·Secure·SameSite=Lax** 쿠키(03 인증 행, FO ADR-0006과 같은 구조). 어댑터는 쿠키를 읽지 않는다. HTTPS가 아니면 `Secure`를 못 쓴다 — [#151] 사내 HTTPS 여부.
- **CSRF**: SameSite=Lax가 기본 방어지만, SameSite는 같은 **사이트**(등록 도메인) 단위라 같은 사이트의 다른 출처(`*.corp.example`의 형제 서브도메인 — 다른 사내 앱이나 그 앱의 XSS)에서 오는 POST에는 쿠키가 실린다. 그래서 **[제안] 서버는 모든 POST에서 `Content-Type: application/json`을 요구한다**(FastAPI 기본 동작과 같다) — JSON 본문과 커스텀 헤더가 교차 출처 preflight를 강제한다. 상태를 바꾸는 호출(`saveAnnotation`·`deleteAnnotation`·`recordUsage`·`reportClientError`·`menuAction`)은 추가로 헤더 토큰 `X-CSRF-Token`을 보낸다 [제안] — 값은 부트스트랩 응답의 `csrfToken`(세션에 묶인 값, 이중 제출 쿠키가 아니라 세션 저장). 서버는 상태 변경 경로에서 토큰이 없거나 다르면 403. 토큰 갱신·403 뒤 처리는 §3 identity 규칙 2. 읽기 `POST`(§1)는 토큰 검사 대상이 아니다 — 응답을 공격자가 읽을 수 없다(같은 출처, CORS 없음). FO ADR-0006/0015는 SameSite=Lax 쿠키와 보안 헤더를 정했고 별도 CSRF 토큰은 명시하지 않는다 — 두 앱이 SSO를 공유하게 되면 정책을 맞춘다 [백엔드].
- 멱등성: `saveAnnotation`에 FO ADR-0015의 선택적 `Idempotency-Key`를 쓸지는 [백엔드] — 이 초안은 요구하지 않는다(재시도하지 않으므로). 근거로 볼 경우: `saveAnnotation`이 클라이언트 30초 타임아웃이나 네트워크 실패를 만나도 서버에는 저장됐을 수 있는데 화면은 실패로 보여, 사용자가 다시 저장하면 중복이 생긴다. 키가 있으면 403(CSRF) 뒤 1회 재전송도 안전해진다(§3).
- **[제안] `/api/**`는 미인증이면 302가 아니라 401을 답한다**(SSO 게이트웨이·OIDC 미들웨어 설정 포함) [#150]·[#151]. 헤더 주입형 리버스 프록시나 일부 OIDC 미들웨어는 만료 세션의 API 호출에 302(IdP 로그인)로 답하는데, `fetch`가 리다이렉트를 따라가면 교차 출처 IdP는 CORS 실패(`network_error`), 같은 출처 로그인 페이지는 200 HTML(`invalid_response`)이 되어 §4의 재확인이 일어나지 않는다. Fetch 호출은 `redirect: 'manual'`을 쓰고 `opaqueredirect`·3xx를 401과 같이 처리한다(§2.1).
- **파일 업로드**: 서버는 미인증 업로드에 JSON 401을 답한다. 브라우저 앞단의 nginx는 세 업로드 경로(`/files`·`/files/data-file`·`/files/log-archive`)에서 상류의 301·302·303·307·308을 JSON 401로 바꾼다. XHR의 최종 URL 변경, 3xx, HTML 성공 응답 검사는 리다이렉트 처리 후에 받은 답을 분류한다. 401이나 로그인 리다이렉트는 `upload_relogin_required`로 응답하고 세션을 재확인한다. 상태 0은 Fetch 부트스트랩으로 세션을 재확인해 종료를 확인하면 `upload_relogin_required`, 그 외에는 `network_error`를 돌려준다. 호출자가 취소하면 업로드의 대기는 즉시 끝나고 공용 세션 재확인은 계속된다.
- **401·세션 만료 동작**: 재부트스트랩이 로그인이 필요하다고 답해 세션 종료가 확인되면 어댑터가 `onSessionLost`를 한 번 호출한다. 확인 시점에 진행 중인 업로드가 있거나 재확인에 업로드 실패가 합류해 있으면 `onSessionLost({ reason: 'upload-interrupted' })`를 호출한다. 진행 중 추적은 업로드가 끝나거나 취소되면 해제한다. 재확인이 실패하거나 제한되면 합류한 사유를 다음 시도까지 보관하고, 재확인에 성공하면 지운다. 이 레포의 실서버 호스트는 기능 API의 401도 `confirmSessionLoss()`에 전달한다. 이 호출은 세션을 바로 끝내지 않고 §4의 재확인을 시작하거나 진행 중인 재확인에 합류한다. 이전 로그인에서 보낸 요청의 늦은 401일 수 있기 때문이다(#4342). 같은 사용자가 이미 다시 로그인했고 `sessionVersion`이 그대로면 화면과 입력을 유지하고, 실패한 조회나 저장은 평소 오류를 보여주며 다시 보내지 않는다. [앱을 내린 뒤](../design/host-entry-contract.md#3-계약) 업로드 중단 사유가 있으면 파일을 다시 골라 올리라는 안내를 보여주고 확인 후 이동한다. 조회 조건 저장 실패 안내가 필요한 경우 같은 확인 창에 표시한다. 공통 로그인 경로와 `return_to` 정책은 [#150] Open이다.
- **계정이 바뀐 세션(#4342)**: 재확인의 답이 다른 사용자면 `onSessionLost({ reason: 'account-changed' })`를 부른다. 이 사유는 기다리던 `upload-interrupted`보다 앞선다. 이 레포의 실서버 호스트는 이 호출 안에서 떠나는 사용자의 상태 주소 세션을 끝내고 그 캐시를 지운 뒤, 열린 양식의 초안을 확보하며 기능 세션을 끝내고, [앱을 내리고](../design/host-entry-contract.md#3-계약), 로그인 대신 현재 주소를 다시 연다. 안내와 `return_to` 저장은 없다. 새 문서는 새 계정의 부트스트랩으로 시작하고, 이전 계정의 초안과 저장값은 새 계정에 보이지 않는다.
- **기능 API가 있는 호스트의 의무(#4342)**: 계정이 바뀌면 그 문서의 세션을 끝낸다. 같은 문서에서 다른 사용자를 발행하지 않는다. 기능 화면의 이어지는 요청이 시작한 계정과 다른 계정으로 나가지 않게 하기 위해서다. Kernel은 기능 API가 없는 다른 어댑터가 `subscribe`로 다른 사용자를 발행하는 것을 계속 지원한다.
- **기능 요청의 계정(#4342)**: 기능 API로 가는 모든 JSON 요청은 그 요청이 속한 화면 세대의 사용자 id를 `X-AP-Session-Actor` 헤더로 보낸다. 값은 부트스트랩의 `session.user.id`이고 서버의 Actor id와 같다. 쿠키는 요청이 나갈 때 브라우저가 붙이므로 둘을 비교할 수 있는 곳은 서버뿐이다. 값이 쿠키 세션의 Actor와 다르면 서버는 처리기를 실행하지 않고 401 `auth.session_invalid`로 답한다([기능 API 인증](../architecture/platform-api/api/auth.md)). 이 401도 위의 재확인을 시작하고, 재확인이 새 계정을 찾으면 세션이 끝나고 호스트가 현재 주소를 다시 연다. 이미 진행 중인 재확인에 합류했는데 그 답이 이전 계정이면 화면은 오류를 보여주고, 다음 거절이나 폴링이 다시 확인한다.
- **재확인 중 요청**: 재확인은 다른 요청을 붙잡지 않는다. 새 조회와 저장은 바로 나가고, 거절된 조회와 저장은 자기 결과로 끝나며 자동으로 다시 보내지 않는다. 화면이 거절 뒤 목록을 새로 읽는 것은 새 요청이다. `PlatformAdapter` 호출은 `X-AP-Session-Actor`를 보내지 않는다.
- **세션이 끝난 뒤의 요청(#4342)**: 사유와 관계없이 세션이 끝나면 `PlatformAdapter`·저장소 포트·기능 API 호출은 아무것도 보내지 않는다. 각 호출은 서버가 401로 거절했을 때와 같은 결과로 끝난다. 끝났는지는 어댑터의 세션 저장소 한 곳이 정한다. 종료가 확인된 순간, `onSessionLost`를 부르기 전에 바뀌므로 호스트가 앱을 내리기 전에 이어진 요청도 나가지 않는다. 어댑터 밖에서 보내는 기능 API 전송은 `ready` 결과의 `isSessionOver()`로 이 답을 보내기 직전마다 읽는다. 기능 화면이 열린 적 없어도 같다. 이미 나간 요청은 취소하지 않는다. 브라우저가 주소만 보고 직접 읽는 본문 이미지와 첨부 링크는 이 답을 묻지 않는다. 서버가 쿠키 세션으로 판정한다.

## 7. Correlation ID

- **헤더 이름 `X-Correlation-Id`** [제안]. FO ADR-0013은 로그 필드 `request_id`(요청마다)·`correlation_id`(작업)를 쓰지만 HTTP 헤더 이름은 정하지 않았다. 사내 프록시·로그 수집기에 표준 헤더(`X-Request-Id` 등)가 있으면 그것을 따른다 [#151].
- 어댑터는 요청마다 id를 만들어 헤더로 보낸다(`req-<epoch16>-<rand>` [제안]). Kernel은 `client-…`를 "서버에 닿지 않은 응답"에 쓰므로 다른 접두사를 써서, 화면 id만 보고 서버 로그를 찾을지 판단할 수 있게 한다. 난수는 `crypto.getRandomValues`로 만든다 — `crypto.randomUUID`는 보안 컨텍스트(HTTPS)에서만 되고 HTTP 가능성은 [#151] Open이다. 서버는 받은 id를 로그 `correlation_id`로 쓰고 **envelope `correlationId`에 그대로 되돌린다**. 헤더가 없으면 서버가 만들어 응답 헤더와 envelope에 싣는다.
- 어댑터보다 먼저 보낸 첫 부트스트랩(§3)의 id는 선택 옵션 `HttpAdapterOptions.bootstrapCorrelationId`로 넘긴다. 첫 읽기에만 쓰여 응답이 없을 때도 화면의 id가 실제로 보낸 id와 같다. 네트워크 실패 뒤 다시 보내는 요청도 같은 id를 쓴다. 이후 읽기는 새 id를 만들고, 옵션이 없으면 첫 읽기도 새 id다.
- **[백엔드] 받은 id 검증**: 형식(예: `^[A-Za-z0-9._-]{1,128}$`)이 맞을 때만 쓰고, 아니면 서버가 새로 만들어 응답 헤더와 envelope에 싣는다 — 로그 주입(개행·제어문자)과 아주 긴 값을 막는다.
- 변환 envelope(§2.1)는 요청 id(또는 응답 헤더 id)를 쓴다 — 실패해도 화면의 id로 서버 로그를 찾을 수 있다.
- 렌더 실패(#101)의 `ClientErrorReport.correlationId`는 Kernel Error Boundary가 만든 `client-…` id이고(Kernel·공통 컴포넌트의 `client-…` id는 모두 `@ap/contracts` `clientCorrelationId()`가 만든다: `crypto.randomUUID`, 보안 컨텍스트 밖에서는 epoch ms + `getRandomValues` 난수 — 같은 ms의 두 실패도 다른 id, #660), `reportClientError` 요청 헤더에도 같은 id를 실어 보낸다 [제안] — 화면 id → 오류 보고 행 → 서버 로그가 한 id로 이어진다.
- 서버 로그 수집처와 검색 방법은 [#151] (가이드 §3.2).

## 8. 버전

- 경로 버전 `/api/v1` [제안]. 호환이 깨지는 변경만 `/api/v2`(필드 추가는 v1 안에서 — 단, 서버가 모르는 키를 거부하므로 **요청** 필드 추가는 서버 먼저 배포).
- 클라이언트 번들과 서버의 엔드포인트 선언 사본이 다를 때: 모르는 엔드포인트 id는 200 + `error`(체크리스트 §3 1단계), 선언과 다른 kind는 Kernel `contract_violation`. 이것만으로도 화면에 드러나지만 원인이 버전 차이인지 알 수 없다.
- 선언 버전 헤더: `POST /api/v1/menu-query`와 `POST /api/v1/menu-action`에만 `X-Platform-Declarations: sha256:<소문자 16진수 64자>`를 싣는다. 값은 이 웹을 빌드할 때 낸 메뉴 선언 스냅샷의 `digest`다([ADR-0156](../adr/0156-core-server-checks-the-bundle-against-a-built-menu-snapshot.md)).
  - 빌드 플러그인(`menuDeclarationSnapshotPlugin`)이 같은 값을 페이지의 `<meta name="ap-declarations">`에 적고 어댑터가 부트스트랩 때 읽는다. 조립이 `declarationsDigest`를 넘기면 그 값을 쓴다. 값이 없거나 형식이 다르면(dev 서버, 이전 빌드) 헤더를 보내지 않는다. Vite가 태그를 페이지의 `<head>` 태그 바로 뒤에 넣고, 어댑터는 그 이름의 첫 태그를 읽는다. 페이지에는 `<head>` 태그를 직접 적어야 한다. Vite가 처리한 페이지(`public/`에서 그대로 복사한 파일 제외)에 이 태그가 정확히 한 번 있지 않으면 빌드가 실패한다.
  - `base`가 다른 출처인 조립은 서버의 CORS 허용 헤더(`Access-Control-Allow-Headers`)에 `X-Platform-Declarations`를 넣는다. 빠지면 브라우저가 메뉴 조회와 동작 요청을 보내지 않는다.
  - 답: 200 + `error`, `message`는 `declarations_stale: web sha256:…, server sha256:…`. 서버가 언제 이렇게 답하는지는 [ADR-0156](../adr/0156-core-server-checks-the-bundle-against-a-built-menu-snapshot.md)이 정한다. 클라이언트는 digest를 비교하지 않는다.
  - 화면은 버전이 다르다고 알리고 새로고침을 안내한다. Kernel은 `reportClientError`로 `name: 'declarations_stale'` 보고를 페이지를 불러온 뒤 한 번만 보낸다. 보고에 digest는 싣지 않는다.
  - 저장 실패를 직접 그리는 메뉴는 이 안내의 원인과 조치 문구를 Kernel `errorGuidance`에서 가져오고 응답의 추적 번호를 함께 보인다.

대안(한 줄): 헤더 버전(`Accept: application/vnd...v1+json`) — 프록시·로그에서 보이지 않아 기각.

### 8.1 서버가 답에 더한 것

저장된 뷰·공유 스냅샷·주소 상태 명령과 파일 올리기의 답에 적용한다(#3246).

| 서버의 답에 있는 것 | 클라이언트 |
| --- | --- |
| 답 객체의 모르는 키 | 받고 그 키를 버린다. 호출자에게 넘기지 않는다. |
| 필수 키 없음, 아는 키의 잘못된 값 | 거부한다. |
| 아는 열거값·판별값(`kind`·`status`·`reason`·`approval`·`schemaVersion` 등)의 새 값 | 거부한다. |
| 사람이 저장한 부분(뷰의 `context`·`target`·`page`·`chartOptions`·`layout`·`panels`·`tables`·`visibility`)의 고정 필드 사이에 있는 모르는 키 | 거부한다. 버리면 저장한 것과 다른 조건으로 조회하고, 다음 저장이 그 키를 지운다. |

메뉴가 이름을 정하는 `page`의 키와 `chartOptions`·`layout` 안의 허용된 JSON은 정의상 열려 있어 모르는 키로 보지 않는다. 기존 값 검사(값 모양, 금지 키)는 그대로 한다.

파일 올리기는 성공과 거부 모두 쓰기 봉투(`fieldErrors` 행, `message`, `data`)까지 이 표를 따른다. 쓰기 봉투의 `version`·`replayed`·`fieldErrors` 타입이 틀리면 [§2.1](#21-어댑터-변환-표--envelope-메서드)의 다른 봉투와 같이 `invalid_envelope`이고, 올리기 답의 `message`나 `data`가 틀리면 `invalid_response`다. 메뉴 쓰기와 공지 쓰기는 봉투 최상위와 `fieldErrors` 행의 모르는 키를 버리고, `data` 안의 키는 그대로 넘긴다.

클라이언트가 무시하면 안 되는 필드는 새 판별값이나 `/api/v2`로 낸다. 새 열거값은 옛 클라이언트에 호환이 깨지는 변경이다.

## 9. 합의 뒤 할 일

- 이 문서를 Decided로 바꾸고, 바뀐 결정을 [05](../overview/roadmap-and-open-questions.md)에 행으로 올린다(대안이 있던 결정은 ADR).
- [체크리스트](real-server-checklist.md) §1 전송 형식 항목을 Decided로.
- [사내 적용 가이드](in-house-rollout.md) §2 #149 행·§3.3 체크박스.
- `packages/sdk/contracts/src/adapter/adapter.ts` `subscribe` 주석 갱신(세션·권한 변경 전용, 세대는 별도 경로 — §4 Candidate가 합의되면), 체크리스트 §2 `subscribe` 행도 Decided로.
- #154(실어댑터)·#155(서버)·#165(세대 신호) 이슈 본문에 결정 링크. 부트스트랩 조립(§3 A/B)은 #154에서 ADR-0009 갱신.

## 10. 사내 백엔드 담당에게 물을 것

정할 것은 본문에 [제안]으로 적었다(fire-and-forget 거부 200 + `accepted` 0/false — §2, `csrfToken` 갱신 — §3, `Cache-Control: no-store` — §1, 서버 `message` 규칙 — §2, 401 대신 302 금지 — §6, POST `Content-Type` — §6, Correlation ID 검증 — §7, `keepalive` — §5). 아래는 그 제안에 대한 **확인**만 남긴다.

1. 경로 접두사 `/api/v1/platform/...`·`/api/v1/menu-query`와 엔드포인트 id를 본문에 두는 것에 동의하는가? 모든 `/api/**` 응답에 `Cache-Control: no-store`를 붙일 수 있는가? (§1)
2. 배열·객체가 있는 읽기를 `POST` 본문으로 받는 것이 FastAPI·사내 프록시·감사 규칙에 문제가 없는가? (§1)
3. 판정된 결과(권한 거부, fire-and-forget의 거부 포함)를 전부 200 + envelope(또는 `accepted` 0/false)로 답하는 것이 가능한가? 사내 표준이 403을 요구하는가? FastAPI 기본 422를 envelope·fire-and-forget 경로에서 원시 dict 판정이나 `RequestValidationError` 핸들러로 바꾸는 데 동의하는가? (§2)
4. 200이 아닌 응답 본문을 FO ADR-0012 모양(`{ code, message }`)으로 둘 것인가? 서버 `message`에 예외 문자열·SQL·스택·개인 값을 싣지 않는 규칙에 동의하는가? (§2)
5. 부트스트랩 한 번에 세션·발행 지표·`defaultRangeTo`·`sessionVersion`·`csrfToken`을 줄 수 있는가? `sessionVersion`을 `Session` 정규화 JSON 해시로 만드는 데 동의하는가? 세션이 갱신(재로그인)될 때 `csrfToken`도 바뀌는가? (§3)
6. 5분마다 `session-state`를 읽는 부하가 괜찮은가(동시 ~100명)? 그 폴링을 세션 유휴 시간 연장에서 뺄 수 있는가(#150 세션 정책과 연결)? 세대 신호를 거기에 실을 수 있는가, 세대는 전역 하나인가 site·mart별인가? (§4, #165·#155·#150)
7. 서버 쿼리 타임아웃 예산(제안 25초)과 DB 쿼리 취소가 가능한가? 클라이언트 30초에 동의하는가? (§5)
8. CSRF를 세션 저장 토큰 + `X-CSRF-Token` 헤더로 할 것인가, 기능과 같은 정책(SameSite만)으로 맞출 것인가? "SameSite만"을 고르면 형제 서브도메인에서 오는 쓰기 위험을 받아들이는 것이다. 세션이 갱신될 때 토큰도 바뀌는가? `saveAnnotation`에 `Idempotency-Key`가 필요한가(타임아웃 뒤 중복 저장 — §6)? (§6)
9. 세션 만료 때 로그인 경로와 `return_to` 규칙(기능 `/auth/login`과 공유?)은? 미인증 `/api/**`가 302가 아니라 401을 답하게 게이트웨이를 설정할 수 있는가? (§6, [#150]·[#151])
10. Correlation ID 헤더 이름 — 사내 표준이 있는가? 받은 id를 형식 검사(`^[A-Za-z0-9._-]{1,128}$`) 뒤 envelope `correlationId`에 그대로 되돌려 줄 수 있는가? (§7, #151)
11. rate limit을 둘 것인가, 둔다면 429 + `Retry-After`인가? (§2)
12. 사내 프록시와 게이트웨이가 요청 헤더 `X-Platform-Declarations`를 지우지 않고 넘기는가? (§8)

## 11. 실조립 브라우저 검증 (#593)

실서버 브라우저 실행 환경과 운영 규칙은 [Real-server contract E2E](../../apps/platform-e2e/AGENTS.md#real-server-contract-e2e-593)를 따르고, 검사 범위·실서버에서 이용할 수 없는 항목·CI 상태는 [실서버 체크리스트 §8](real-server-checklist.md#8-실서버-브라우저-계약-검사-593)을 본다.
