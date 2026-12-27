### 21.4 서버 몫 (정책 Decided, ADR-0099)

저장소는 `SavedViewStore` 포트(앱이 `PlatformProvider`에 주입, QueryHistory와 같은 방식; 없으면 기능과 UI가 없다)다. mock 빌드는 브라우저 로컬 시뮬레이션이고, 실서버 조립은 `@ap/http-adapter`의 HTTP 저장소(같은 transport·세션·CSRF)를 주입한다.

- **결정됨([ADR-0099](../../adr/0099-server-saved-view-persistence.md))**: 객체 ACL만 서버가 판정, 회수 뒤 소유자 비공개(승인본 유지), 대기 제안과 승인본 분리, 공유 그룹 관리자, 낙관적 동시성(`expectedVersion` 원자), 감사에 페이로드 없음, 브라우저 로컬 이전의 멱등·부분 실패 복구, 사람 조회는 같은 workspace의 내부 구성원으로 한정하며 소속(`affiliation`)은 ADR-0099 §6의 사람 디렉터리 규칙을 따른다. 전송 계약은 `@ap/contract-schemas`의 명령·응답 스키마다. 시안의 임의 재등록은 계약이 아니다.
- **구현됨**: `POST /api/v1/platform/saved-views/commands`·`POST /api/v1/platform/people/lookup`(Fastify, `platform` 스키마 저장, 감사, 이전 멱등). 세부는 ADR-0099 §6.
- **공식 신청과 판정**

  | 동작 | 권한 | 조건과 결과 |
  | --- | --- | --- |
  | 공식 신청 (`requestOfficial`) | 뷰 소유자 | 승인 대기로 전환하고 공개 대상을 유지한다. |
  | 승인 (`decide`) | 공식 승인 권한 | 대기 중인 신청을 승인하고 뷰를 공식 등록한다. 메모는 선택이다. |
  | 반려 (`decide`) | 공식 승인 권한 | 대기 중인 신청에 공백을 제외한 반려 이유가 필요하다. 공식 뷰의 대기 수정은 승인본에 반영하지 않는다. |
  | 승인 회수 (`revoke`) | 공식 승인 권한 | 공식 등록을 해제해 비공개로 돌아가며, 승인본은 유지하고 제안은 지운다. |
  | 신청 회수 (`withdraw`) | 신청한 뷰 소유자 (`canWithdraw`) | 승인 대기 중에 가능하다(`APPROVAL_TRANSITIONS.withdraw`: `pending` → `none` \| `approved`). 첫 신청은 공개 대상을 유지한 채 `none`으로 돌아가고, 공식 뷰 변경 신청은 제안을 지워 승인본을 유지한다. |

  공식 승인 권한은 Workspace 관리 권한(`console:access`) 또는 해당 공간의 활성 `saved_view.approve` 부여로 결정한다([ADR-0176](../../adr/0176-user-analysis-menu-one-definition-two-homes.md)). 서버는 메뉴 선언 스냅샷에서 공간을 찾고, 명령의 잠금 뒤 같은 트랜잭션에서 권한을 확인한다. 조건 세트·전역 메뉴·스냅샷에서 공간을 찾을 수 없는 메뉴는 관리자만 처리한다. 공간 승인자는 본인 신청을 승인하거나 반려할 수 없다. 공간 부여는 운영자가 직접 하며 권한 신청 대상에서 제외한다.

  관리자가 아닌 행위자의 `decide`·`revoke` 명령에서 대상이 없거나 접근할 수 없으면 두 경우 모두 `detail` 없이 `forbidden`을 반환한다. 다른 공간에만 승인 권한이 있는 행위자에게도 같은 규칙을 적용한다.

  공식 뷰 변경 신청이 대기 중이면 소유자와 승인 권한자는 제안을 보고 일반 열람자는 기존 승인본을 본다. 첫 신청이 대기 중이면 기존 공개 대상은 같은 뷰를 `pending` 상태로 읽는다. 신청 회수도 `expectedVersion`을 비교하고 뷰 ID와 새 버전을 감사에 남긴다. `withdraw`는 선택적 포트 메서드이며 미지원 저장소에서는 신청 회수 기능을 제공하지 않는다.
- **HTTP 저장소·브라우저 이전·이름 조회** (실서버 UI 검증 범위·사유·재개 조건은 [backlog](../../../.planning/backlog.md)): `@ap/http-adapter`의 HTTP 저장소는 저장된 뷰 명령을 모두 엄격한 `version 1` 본문(행위자 키 없음)과 현재 CSRF(읽기 포함)로 보내고, 응답은 명령별 깊은 가드로 검사한다. 이전 서버의 삭제·저장 재전송 조건은 [HTTP 전송 계약](../../integration/http-adapter-contract.md)을 따른다. 키의 `userId`가 현재 행위자와 다르면 네트워크 없이 빈 값·`null`·`forbidden`을 낸다. 변경 명령의 전송·응답 오류는 `unavailable`, 문서화된 422는 `invalid`, 도메인 `Result`는 그대로다. `importLocal`은 포트가 아니라 `bootstrapHttpAdapter` ready 결과의 별도 함수다. 앱 `src/real/local-import.ts`는 현재 행위자의 옛 브라우저 로컬 버킷을 직접 읽어(시드·mock 저장소 미사용, 없거나 읽을 수 없으면 0행) 비공개 초안으로만 올린다. 공유·승인·그룹·원래 소유자는 권위로 올리지 않는다. 행위자별 이전 매니페스트(토큰·전송 행·행별 영수증)를 `platform:saved-views:v1` Web Lock 아래에서 저장하고 서버의 행별 결과만 영수증이 된다. 로컬 원본은 어떤 결과에서도 지우지 않는다. 이전은 실어댑터 조립마다 한 번(30초 상한) 돌고 목록·기본 읽기가 그것을 기다린다. 사람 이름은 셸이 보이는 항목의 소유자·공유 대상·신청자 id를 `lookupPeople`(청크 200)로 정확 조회해 얻는다.
- **저장 멱등성**: `save`에 선택 `idempotencyKey`(UUIDv4)를 보내면 서버가 같은 트랜잭션에 `{ id }` 영수증을 남긴다. 24시간 안에 같은 정규화 초안(앞뒤 공백을 제거한 이름)으로 재시도하면 중복 뷰를 만들지 않고 현재 상태의 기존 뷰를 다시 읽어 돌려준다. 그사이 삭제됐거나 접근할 수 없으면 `invalid`/`not-found`, 다른 초안이나 다른 명령에 키를 재사용하면 `invalid`/`idempotency-key-reused`를 돌려준다. 거부된 저장은 영수증을 남기지 않는다.
- **받아들인 한계**: 그룹 만들기는 멱등 키가 없어 응답을 못 받은 타임아웃 뒤 효과를 알 수 없고, 사용자가 다시 시도하면 중복될 수 있다. 매니페스트가 만들어진 뒤 새로 생긴 로컬 행, 바뀐 원본, 로컬 공유 그룹·조직 팀 그룹, 외부·데모 id는 올리지 않고 브라우저에 남긴다(복구 화면은 backlog).
- **구현 안 함**: 조직 팀 공유(재개 조건은 backlog).

Saved View가 권한을 우회하지 않도록 열기·복원 때 데이터 경계가 Scope를 다시 검증한다. 구현 승인 범위는 ADR-0092·ADR-0099가 정한다(`../overview/roadmap-and-open-questions.md`의 가설은 구현 승인이 아니다).
