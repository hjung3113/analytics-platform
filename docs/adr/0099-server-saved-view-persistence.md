# 저장된 뷰 서버는 객체 ACL만 판정하고, 메뉴·Scope는 실제 데이터 경계가 판정한다

상태: **Decided (2026-10-29)**, 서버 모듈 구현됨(#1105a, §5·§6). HTTP 저장소·브라우저 이전 실행·사람 이름 표시는 코드 구현됨(#1105b, §7). 호스트 검사는 완료됐고 실서버 rendered 저장된 뷰 UI만 미검증이다(`.planning/backlog.md`).
- 결정자: 사용자 — [#1105 결정 댓글](https://github.com/hjung3113/analytics-platform/issues/1105)(2026-10-29): 권한 권위 분리, 공식 승인 `console:access`, 사람 조회 원천, 조직 팀 공유 미구현. 나머지 세부 설계(전송 모양·상한·이전 프로토콜·공식 회수 정책)는 팀장(사용자 위임, 되돌릴 수 있음).
- 관련: [ADR-0092](0092-saved-view-units-tiers-and-groups.md) §3을 **부분 대체**한다(아래 §1; 0092 본문은 역사로 보존). [ADR-0095](0095-dual-backend-fastify-core-fastapi-analytics.md)(Fastify core), [ADR-0097](0097-platform-features-and-role-based-names.md)(서버는 `@ap/contract-schemas`를 런타임 import, `@ap/contracts`는 안 함), [ADR-0098](0098-adapter-preferences-people-notices-ports.md)(사람 정확 조회, 상한 규칙). 계약 본문 `docs/contract/kernel.md` §21. 스키마 원본 `packages/sdk/contract-schemas/src/saved-view-commands.ts`.

## 결정

### 1. 권한 권위는 둘로 나뉜다 (ADR-0092 §3 부분 대체)

- 저장된 뷰 서버는 **객체 ACL만** 판정한다: 누가 이 뷰를 보고·복제하고·고치고·공유하고·승인하고·회수하는가. 메뉴·Scope·room 권한은 판정하지 않는다.
- 뷰를 열거나 복원할 때의 메뉴·Scope 판정은 **실제 데이터 경계**(`menuQuery` 등 데이터 요청)가 한다. 공유는 데이터 권한을 주지 않는다는 0092 §3의 원칙은 그대로다. 바뀐 것은 판정 주체뿐이다.
- 목록·단건은 읽을 때마다 객체 ACL을 다시 판정한다. 권한 밖 항목은 `{ id, denied: true, reason }`만 낸다. 제목·소유자·그룹·본문을 노출하지 않는다(ACL 비누설).
- 클라이언트가 준 역할·grant는 권위가 아니다. 객체 capability(`canView…canRevoke`)는 서버가 세션과 저장된 ACL에서 계산한다.

### 2. 소유·공유·공식 승인

- 소유자는 세션 사용자이며 서버가 발급한다(`ownerId`, 뷰 id, 버전, 시각은 서버 값). 원작자는 공식 등록·회수를 거쳐도 소유를 유지한다.
- 공유 경로는 여러 개일 수 있다: 소유, 사람 지정, 공유 그룹, 공식. 접근은 경로의 합집합이고, 한 경로(예: 그룹 멤버 제거)를 끊어도 다른 유효 경로는 남는다.
- 그룹은 **공유 그룹만** 구현한다(0092 첫 구현 범위). 관리자(`managerIds`)와 플랫폼 관리자가 멤버를 고친다. 멤버십은 객체 접근만 주고 메뉴·Scope 권한은 주지 않는다. 조직 팀(`org-team`) 공유는 구현하지 않는다 — 이유: 믿을 만한 멤버십 원천이 없다. 다시 여는 조건: SSO 동기화 또는 `core.teams` 멤버십 원천이 생길 때(backlog).
- **공식 승인 권한**은 `console:access`(workspace.admin 매핑)에 더해 [ADR-0176](0176-user-analysis-menu-one-definition-two-homes.md)의 공간별 부여를 따른다. 서버가 판정한다.
- 공식 신청은 대기 제안(pending proposal)이다. 일반 열람자에게는 마지막 승인본이 계속 보이고, 대기 제안은 신청자와 승인 권한자에게만 보인다. 승인하면 제안이 승인본이 된다. 거절하면 사유와 함께 남고 재신청할 수 있다.
- **회수**: 소유자 비공개로 돌아가고 승인본 내용은 유지되며 대기 제안은 지운다(`approved → none`, 공개 대상 `private`). 공식 회수 뒤 임의 재등록은 없다.
- **개인 기본**은 사용자·메뉴별 설정이다. 접근을 잃은 기본(공유 해제·회수·그룹 이탈)은 다른 사람에게 복원하거나 노출하지 않고 읽을 때 해제 또는 거부한다.
- 사람 조회는 같은 workspace의 내부 구성원으로 한정하고, 소속(`affiliation`)은 로그인에서 갱신되는 `core.actors.department`에서 읽는다(값 없으면 빈 문자열). 정확한 불투명 id 조회로만 표시 이름을 얻는다. 검색 결과는 표시용이며 권한이 아니다. 새 구성원·소속을 만들어 내지 않는다.

### 3. 전송: 명령 하나, 엄격한 판별 합집합

- `POST /api/v1/platform/saved-views/commands`. 쿠키 세션 + CSRF + 활성 workspace + `Cache-Control: no-store`를 읽기 명령에도 적용한다. 범용 RPC·임의 SQL은 없다.
- 본문은 `{ version: 1, op, … }`의 엄격한 판별 합집합이다. 명령과 입력 키는 [HTTP 전송 계약](../integration/http-adapter-contract.md)과 `@ap/contract-schemas`의 `savedViewCommandSchema`를 따른다. 행위자는 서버가 세션에서 읽는다. 알 수 없는 `op`·`version`·키는 거부한다(위조한 `ownerId`·`visibility`·`id`·`version` 포함).
- 쓰기는 `expectedVersion`을 싣고, 서버는 비교와 갱신을 한 원자 단계로 한다(승인·회수 동시 요청 포함, 판정과 쓰기 사이 ACL 틈 없음). 어긋나면 `conflict`.
- **응답은 ApiResponse로 감싸지 않는다.** 명령마다 포트의 반환 타입 그대로다: 변경 명령은 `Result<T>`, 읽기는 배열·항목·`null`·문자열. 도메인 실패는 200의 `Result`(`conflict`/`forbidden`/`invalid`), 인증·전송 실패는 HTTP 상태다. 변경 명령의 전송 실패는 `unavailable`로, 읽기의 전송 실패는 reject로 어댑터가 옮긴다. 응답 스키마는 `savedViewResponseSchemas[op]`로 명령별로 검증한다. 스키마는 모르는 키를 거부하지만 클라이언트는 [전송 계약 §8.1](../integration/http-adapter-contract.md#81-서버가-답에-더한-것)대로 버린다(#3246).
- 초안 모양은 `validateSavedView`와 같다: 지원 Context 키만(`scopeId`는 저장 불가 키), page·chartOptions·layout은 `isForbiddenSavedViewKey` 이름을 재귀적으로 거부하고 Scope라는 이름의 키는 거부하지 않는다. `panels`는 불투명 슬롯이라 유한 JSON인지만 보고 내용은 보지 않는다. 와이어 스키마는 알 수 없는 키를 거부하므로 SDK보다 엄격하다.
- **전송 상한**(보안·자원 이유): 명령 본문 직렬화 262,144 바이트, 중첩 깊이 32(본문 루트가 0). 이 상한은 SDK 검증은 통과하는 초안을 거부할 수 있다 — 정확한 수용 동치를 주장하지 않는다. 거부는 복구 가능한 `invalid`(변경 명령은 `{ ok: false, reason: 'invalid', detail }`)이며 사용자 입력은 보존된다. 스키마는 재귀 파싱 전에 깊이·크기를 검사한다. 상한은 JSON Schema 산출물로 표현되지 않아 산출물만 쓰는 소비자는 직접 적용한다.

### 4. 브라우저 로컬 이전(`importLocal`)

- 명령: `importToken`(한 번의 이전에 고정된 토큰), `rows`(`legacyKey` + 초안, 최대 200), `defaults`(`key.menuId` + 가리키는 `legacyKey`). 현재 행위자의 키만 가져오며, 공유·그룹·관리자 능력과 원래 소유·공개 대상은 권위로 받지 않는다(초안은 엄격하므로 거부).
- 서버는 행마다 비공개 뷰를 서버 발급 id로 만든다. 결과는 행별이다: `imported`(새 id), `already_imported`(같은 토큰의 재시도, 같은 id), `rejected`(사유). 재시도는 중복·부활을 만들지 않는다. 개인 기본은 커밋된 행에만 매핑한다.
- 클라이언트는 **커밋된 행(id가 있는 결과)만** 승인(ack)한다. **로컬 원본은 승인된 행도 지우지 않는다**(다른 기기·복구에 쓸 수 있고, 영수증은 별도 매니페스트에 둔다). 거부된 행은 로컬에 남겨 복구할 수 있게 하고 보고한다. 같은 토큰을 재사용해 부분 실패 뒤 다시 보낸다.
- 감사: 공식 등록·승인·회수·그룹 멤버 변경·이전은 코어 감사 서비스에 남긴다. 페이로드(뷰 본문)·비밀은 감사 내용에 넣지 않는다.

### 5. 구현 상태 (이번 단계)

| 항목 | 상태 |
| --- | --- |
| 이 ADR의 결정 | Decided |
| `@ap/contract-schemas`의 명령·응답 스키마 | 구현(이번 단계) |
| 서버 모듈·Drizzle·ACL·감사 | 구현(#1105a, `apps/platform-api/src/modules/platform-saved-views`, 마이그레이션 0078) |
| HTTP 저장소(`@ap/http-adapter`)·브라우저 이전·사람 이름 표시 | 구현(#1105b, §7) |
| 조직 팀 공유 | **구현 안 함**(위 이유·재개 조건) |

### 6. 서버 구현에서 정한 세부 (#1105a, 되돌릴 수 있음)

- **저장**: `platform` 스키마. 뷰 행(현재/승인본 `content`, 공식 사본의 변경본 `pending`, `version`, `updated_at_ms`, `visibility_kind`, `approval`), 사람 지정·그룹 공유 관계, 공유 그룹과 멤버(`is_member`·`is_manager`), 사용자·메뉴별 기본, 이전 매핑(`saved_view_imports`, 뷰 FK 없음 — 삭제 뒤에도 남는 tombstone). 모든 쿼리는 workspace로 거른다. id·소유자는 서버 값이며 소유자는 세션 `core.actors.id`(문자열 UUID)다.
- **직렬화**: 모든 변경은 workspace 단위 advisory lock 아래 한 트랜잭션에서 ACL·`expectedVersion` 비교와 쓰기·감사를 한다. 실패·충돌·변화 없는 호출(같은 내용 update, 같은 공개 대상, 실효 변화 없는 그룹 수정)은 행과 감사를 바꾸지 않는다(버전도 오르지 않는다). 읽기는 repeatable read 스냅샷 하나다.
- **접근**: 소유자 ∪ 사람 지정 ∪ 공유 그룹의 멤버·관리자 ∪ 공식 ∪ (승인 권한자의 대기 신청). 읽을 때마다 다시 판정하며 기본(default)도 같다 — 접근을 잃은 기본은 `getDefaultId`가 `null`이고, 회수·공개 대상 변경은 해당 사용자의 기본 행을 지운다. `get`은 존재하나 접근 밖이면 `{id, denied, reason}`, 없거나 UUID가 아니거나 다른 workspace면 `null`이다. `list`는 접근 가능한 항목만 낸다(목록에 denied 항목을 만들지 않는다 — 메뉴·Scope 거부가 서버 몫이 아니기 때문). 소유자·공유 그룹 관리자·Workspace 관리자(`console:access`)는 `visibility.userIds/groupIds` 전체를 보고, 그 밖의 열람자는 공간 승인 권한이 있더라도 본인 몫만 본다.
- **승인**: 공간별 권한과 자기 신청 제한은 [커널 계약 §21.4](../contract/kernel/21-04-server-responsibility.md#214-서버-몫-정책-decided-adr-0099)를 따른다. 첫 신청은 뷰 행의 `approval`, 승인된 공식 사본의 편집은 `pending`에 두고 일반 열람자는 승인본을 본다. 회수는 비공개·`approval none`·메모·`pending` 삭제·소유 유지·승인본 유지.
- **사람**: `core.actors`에는 비활성 열이 없다. 같은 workspace의 `actor_type = 'internal_member'` 행이 현재 디렉터리 구성원이다(system·다른 workspace 제외). 활성 로그인 세션을 활성으로 보지 않는다. 사람 검색·정확 조회와 그룹 멤버 응답의 소속은 로그인에서 갱신되는 `core.actors.department`의 앞뒤 공백을 제거한 값이다. 값이 없거나 공백뿐이면 빈 문자열을 반환한다. 검색은 표시 이름 부분 일치(최대 20건)에 더해 질의가 정확한 id이면 그 한 명을 상한과 무관하게 맨 앞에 둔다. 정확 조회(`POST /people/lookup`)는 UUID 아닌 불투명 문자열·미지의 id를 조용히 뺀다.
- **불투명 입력**: UUID가 아닌 id는 DB에 캐스트하지 않는다(`get`은 `null`, 변경은 `invalid`/`forbidden`). 공유·그룹 대상으로 알 수 없는·다른 workspace·UUID 아닌 값은 존재 여부를 알리지 않고 `invalid`(`unknown person`/`unknown group`), 볼 수 없는 그룹도 같다. NUL·짝 없는 서로게이트는 `invalid`(`detail: 'unicode'`)이고 읽기 질의는 빈 결과다. 이 문자열 판정은 `@ap/contracts`의 `isWellFormedText` 하나이고, 초안·수정의 모든 문자열 값과 키(panels·tables 포함, 배열은 JSON처럼 위치로)에 대해 HTTP 어댑터 가드(저장·수정·가져오기 명령)·`validateSavedView`(mock 저장·수정)·브라우저 가져오기(행마다, 이어 가져오기 포함)가 같이 쓴다. mock 저장소는 이 규칙 전에 저장된 행을 계속 읽고 보존한다. 서버는 실행 중 SDK를 가져오지 않으므로 자기 사본(`safe.ts`)을 두고 `text-drift.test.ts`가 같은 답인지 고정한다(#2991). 상한: 대상 200, 그룹 멤버 500, 이름 100자, 메모 2000자, 검색 20건.
- **그룹**: 만든 사람이 그룹 관리자다. 그룹 관리자와 Workspace 관리자(`console:access`)가 멤버를 고친다. 마지막 관리자는 제거할 수 없다(`last-manager`). 멤버 상한 500과 변화 없음 판정은 제거 뒤 추가를 적용한 최종 집합 기준이다. Workspace 관리자 권한(`console:access`)은 workspace 잠금 뒤 같은 트랜잭션에서 다시 판정한다. 그룹 삭제는 포트에 없다.
- **이전**: 행마다 savepoint로 서버 id를 발급해 `(workspace, actor, importToken, legacyKey)` 매핑(내용 해시 포함)을 남긴다. 같은 재시도는 `already_imported`(삭제 뒤에도 같은 id, 부활 없음), 같은 토큰·행 키에 다른 내용은 `rejected invalid import-token-reuse`, `importToken`의 NUL·짝 없는 서로게이트는 SQL 전에 요청 전체 `invalid unicode`, `legacyKey`나 초안의 같은 값은 그 행만 `rejected invalid unicode`(거부된 행은 매핑을 남기지 않아 고쳐 다시 보낼 수 있다). 기본은 커밋된 본인 소유 행에만, 이미 쓸 수 있는 서버 기본이 없을 때만 매핑하고 응답에는 실제로 적용된(또는 이미 같은) 기본만 담는다. 와이어 스키마가 구조 오류(미지의 키, 중복 `legacyKey`)를 요청 전체 HTTP 422로 거부하므로 행 단위 `invalid`는 서버 판정(유니코드·토큰 재사용)만이다.
- **감사**: 소유자는 공식 승인본도 기존처럼 삭제할 수 있다(소유자 결정, 2026-11-15). 비공개가 아닌 뷰의 삭제는 같은 트랜잭션에서 `saved_view_deleted`(`view_id`, 삭제 시점 `version`, `visibility`만; 본문 없음)를 남긴다. `saved_view_official_{requested,approved,rejected,revoked}`, `saved_view_official_withdrawn`, `saved_view_visibility_changed`, `saved_view_group_{created,updated}`, `saved_view_import_submitted`(`@ap/feature-shared`). 공식본 편집이 새 신청을 만들 때도 새 버전의 `requested`를 같은 트랜잭션에 남긴다. 상세는 id·버전·개수뿐이다. 감사 투영의 subject 허용 목록은 바꾸지 않아 이 이벤트는 플랫폼 감사 조회에 나오지 않는다.
- **HTTP**: 변경 명령의 스키마 위반은 HTTP 422 `validation.malformed_request`(어댑터가 변경 명령은 `invalid`로 옮긴다), 인증 없음 401, CSRF 불일치 403. 사람 정확 조회(`/people/lookup`)는 상태를 바꾸지 않는 읽기 `POST`라서 쿠키 세션·활성 workspace·`no-store`는 같고 CSRF 토큰은 요구하지 않는다(기존 `lookupPeople` 어댑터 호출과 [http-adapter-contract](../integration/http-adapter-contract.md) §1·§6의 읽기 `POST` 규칙). CSRF는 `saved-views/commands`의 모든 명령에만 적용한다. 전역 분당 한도만 적용한다. JSON 파서·`no-store`·오류 처리·세션 조회는 플랫폼 공용 전송 정책을 재사용한다. DB 잠금·명령 시간 초과는 재시도 가능한 HTTP 503 `service.unavailable`로 응답한다.

### 7. 클라이언트 구현에서 정한 세부 (#1105b, 되돌릴 수 있음)

- **HTTP 저장소**: `@ap/http-adapter`가 `bootstrapHttpAdapter`의 ready 결과에 `store`와 `importLocal`을 더한다. 같은 transport·세션·CSRF를 쓰며 `importLocal`은 `SavedViewStore`·`PlatformAdapter`·`@ap/contracts`에 없다. 응답 가드는 손으로 쓴 깊은 검사(런타임 Zod 없음)이고 테스트가 `@ap/contract-schemas`와의 동치(enum·중첩·금지 키·유니코드, 명령과 저장한 부분의 알 수 없는 키)를 확인한다. 답 객체의 알 수 없는 키만 다르다: 스키마는 거부하고 가드는 버린다(#3246). 상한(262,144바이트·깊이 32)은 전송 전에 검사하며, 넘으면 보내지 않고 `invalid`다.
- **받아들인 한계**: 그룹 만들기는 멱등 키가 없다. 타임아웃·응답 유실이면 효과를 알 수 없어 `unavailable`이고 자동 재전송은 없으며, 사용자가 다시 시도하면 중복될 수 있다. 저장 멱등성은 [커널 계약 §21.4](../contract/kernel/21-04-server-responsibility.md#214-서버-몫-정책-decided-adr-0099)를 따른다.
- **브라우저 이전**: 앱(`apps/platform-web/src/real/local-import.ts`)이 옛 버킷 키 `platform:saved-views:v1:[1,actorId,menuId]`와 기본 키를 직접 읽는다(시드·mock 저장소 미사용). 키 튜플에서 소유자·메뉴를 얻어 행의 `ownerId`·kind 파생 메뉴·id `owner|menu|seq`(대기 제안 포함)를 대조하고, 대기 제안이 있으면 그 내용을 비공개 초안으로 투영한다. `legacyKey`는 행 id(200자 이하)다. 매니페스트(`platform:saved-view-import:v1:[1,actorId]`: 토큰·전송 행·기본·행별 영수증)를 `platform:saved-views:v1` Web Lock 아래에서 읽고 쓰며, 토큰이 저장되지 않으면 보내지 않는다. 본문은 200행·262,144바이트·깊이 32로 정해진 순서에 따라 나눠 보낸다(혼자서도 안 들어가는 행은 보내지 않고 영수증에 거부로 남긴다) 서버가 거부할 행(문자열·모양)은 새로 읽을 때 빼고, 이어 가져올 때는 보내기 전에 그 행만 거부 영수증으로 매니페스트에 먼저 쓴다(#2991). 보낸 행의 영수증은 서버의 행별 결과가 만든다(위의 보내지 않은 행의 거부 영수증은 브라우저가 쓴다): `imported`·`already_imported`만 ack, 행 `invalid`와 본문 422는 이 매니페스트에서 다시 보내지 않는 거부, 네트워크·`unavailable`·`forbidden`은 대기다. 보낸 `legacyKey`마다 답이 정확히 하나가 아니면 아무것도 ack하지 않는다. 세션 행위자가 바뀌면 이후 전송을 멈춘다.
- **실행 시점**: 실어댑터 조립마다 한 번(Ready·메뉴·Scope 세대마다 아님). 목록·기본 읽기는 그 한 번(30초 상한)을 기다리고, 실패해도 서버 저장소는 그대로 쓸 수 있으며 브라우저 로컬 ACL로 돌아가지 않는다.
- **사람 이름**: 셸 `SavedViewControl`이 보이는(권한 밖이 아닌) 항목의 소유자·사람 공유 대상·신청자 id를 `adapter.lookupPeople`로 정확 조회한다(청크 200). 이름 순서는 본인 → `lookupPeople` → 그룹 멤버 → 불투명 id이고, 조회 실패는 조용히 넘어간다.

## 결과

- 표 열 묶음의 엄격한 선택 필드와 어댑터·서버 동시 업그레이드는 [ADR-0168](0168-saved-view-table-state.md)이 보충한다.

- 0092 §3의 "열람·복원 때마다 서버가 Scope·room·메뉴 권한을 다시 판정"은 이 ADR §1로 부분 대체된다. 0092의 단위·단계·그룹 불변식은 유지한다.
- `docs/contract/kernel.md` §21은 결정된 정책과 구현된 서버 모듈, 코드 구현되고 호스트 검사를 마친 HTTP 저장소·브라우저 이전 실행(#1105b; 실서버 rendered UI는 미검증)을 구분해 적는다. `real-server-checklist`·`platform-packages` 갱신은 서버 구현 단계가 한다.
- 보충(#2175): `scopeId`는 `context` 안에서 계속 저장 불가 키다. 별도 메타데이터 `savedScopeId`가 내용 버전마다 저장 Scope를 기록하며, 권한·감사·`importLocal` 입력이 아니고 서버는 값을 읽기 전용 메모로만 돌려준다([kernel §21.1](../contract/kernel/21-01-save-unit.md)).
- 되돌리기: 정책 선택(회수 뒤 비공개, 승인 권한, 상한)은 이 ADR을 고쳐 바꾼다. 권한 권위 분리는 사용자 결정이다.
