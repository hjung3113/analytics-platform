# 코어 서버는 선언 묶음을 앱 빌드가 낸 메뉴 선언 스냅샷과 대조한다

상태: **Decided (2026-11-13)**
- 결정자: 소유자 위임 advisor — 2026-11-13 [#1900](https://github.com/hjung3113/analytics-platform/issues/1900) 판단(«변경해서 승인»). 소유자가 되돌릴 수 있다.
- Scope: [#1900](https://github.com/hjung3113/analytics-platform/issues/1900) 노드 1900a(대조와 기동 거부), 노드 1900b(묶음 엔드포인트 행을 스냅샷에서 채움, 결정 8). 관련: [ADR-0146](0146-core-server-loads-in-house-declarations-from-deployment-config.md), [ADR-0096](0096-contract-schemas-zod-source-and-reference-implementations.md), [실서버 체크리스트](../integration/real-server-checklist.md) §3 «등록 검증».

## 맥락

- 사내 엔드포인트·동작 선언은 배포 설정의 선언 묶음(`MENU_DECLARATIONS_FILE`, ADR-0146)으로 코어 서버에 들어간다. 묶음의 엔드포인트 행은 메뉴의 `endpoints.ts` 선언을 손으로 옮긴 사본이다.
- mock 서버는 등록 때 메뉴 Registry를 보고 `menuId` 등록, 권한 선언, Scope 요구, 적용 Context를 검사한다(`createMockAdapter`). 코어 서버는 메뉴 Registry를 모르므로 이 검사를 할 수 없었다. 그래서 손 사본이 권한을 약하게 바꾸거나(H5), Scope 요구를 빠뜨리거나(H3), 없는 메뉴를 가리켜도(H1) 기동이 통과했다.
- 서버는 `@ap/*` SDK 런타임을 import하지 않는다(경계 규칙 11). 메뉴 선언은 파일로 넘겨야 한다.

## 결정

1. **앱 조립 빌드가 메뉴 선언 스냅샷을 낸다.** 실서버용 웹을 만드는 빌드(키트 `build:real`, `apps/platform-web`의 비-mock 빌드)가 같은 Registry 입력과 메뉴 `endpoints.ts`에서 `menu-declarations.snapshot.json`을 빌드 출력에 쓴다. 따로 돌리는 수동 명령이나 손 편집 경로는 없다. 만드는 코드는 `@ap/contracts/build`(`@ap/contracts`의 둘째 진입점; 소유자 결정 2026-11-13 [#1923](https://github.com/hjung3113/analytics-platform/issues/1923) «추천대로» — 브라우저가 import하는 루트 API에 빌드 도구를 싣지 않는다)의 순수 방출기 `menuDeclarationSnapshot`과 Vite 플러그인 `menuDeclarationSnapshotPlugin` 하나이고 키트와 견본 앱이 같이 쓴다. 파일 모양은 `@ap/contract-schemas`의 `menuDeclarationSnapshotSchema`(JSON Schema `schemas/menuDeclarationSnapshot.json`)가 원천이다.
2. **스냅샷이 담는 것:** `schemaVersion`(2), SDK 버전, 메뉴(id·소속 `space`·권한·`requiresScope`·적용/참조 Context), 앱 권한 어휘, 엔드포인트(`endpointDeclarationSchema` 그대로), 동작(id·`menuId`·`inputKeys`·권한·`requiresScope`·`concurrency`·`invalidates`), 나머지 전체의 정규 JSON에 대한 `sha256` digest. 행은 id 순, id는 유일하다. #2765부터 `space`는 Registry의 그룹 소속 공간 id이며 전역 그룹은 빈 문자열이다. 버전 1 파일은 다시 생성해야 한다.
3. **서버 규칙:** `MENU_DECLARATIONS_FILE`이 있으면 `MENU_DECLARATIONS_SNAPSHOT_FILE`이 필수이고 끄는 설정은 없다. 파일이 없거나, 못 읽거나, JSON이 아니거나, 스키마에 맞지 않거나, 모르는 `schemaVersion`이거나, digest가 내용과 다르면 기동을 거부한다. 프로그램 조립(`declaredContribution`)도 스냅샷을 받아 같은 규칙을 지킨다.
4. **대조:** 묶음의 엔드포인트·동작은 스냅샷에 있어야 한다(묶음 ⊆ 스냅샷). **반대로 스냅샷의 엔드포인트는 모두 서버가 제공해야 한다**(2026-12-23, [#4459](https://github.com/hjung3113/analytics-platform/issues/4459), 소유자 결정 2026-12-21): 스냅샷에는 서버 모듈이 제공하는 엔드포인트도 들어 있으므로 묶음 파일이 아니라 모듈과 묶음을 합친 등록부와 비교하고, 제공하지 않는 id를 모두 문제 한 줄에 JSON 배열로 적어 기동을 거부한다. 스냅샷의 id와 digest는 `declaredContribution`의 기여에 실려 등록부로 가므로 파일 기동과 프로그램 조립이 같은 검사를 받고, 서로 다른 digest의 기여가 섞이면 기동을 거부한다. 동작은 비교하지 않는다. 묶음으로 동작을 채울 수 없어([ADR-0148](0148-minimal-forwarder-and-identity-token.md) 미룸) 거부를 풀 길이 없기 때문이다. 일부러 제공하지 않는 엔드포인트는 묶음의 선택 필드 `unimplementedEndpoints`(id 목록)에 적으면 기동하고, 요청에는 `endpoint_not_implemented`로 답한다(소유자 결정 2026-12-23). 서버 모듈이 스스로 미구현으로 적은 id도 거부하지 않는다. 스냅샷에 없는 id, 중복, `endpoints`에도 있는 id, 서버가 이미 구현한 id를 목록에 적으면 기동을 거부해 목록이 낡지 않게 한다. 다음 메뉴 소유 필드는 **완전 일치**여야 한다. 엔드포인트는 `menuId`·`paramKeys`·`permission`·`requiresScope`·`context`·`requiredContext`·`requiredAnyContext`·`kinds`·`mergeTimeDomain`, 동작은 `menuId`·`inputKeys`·`permission`·`requiresScope`·`concurrency`·`invalidates`. 목록 필드는 순서를 보지 않는다. 권한에는 강약 순서가 없어 «더 약하지 않음»은 판정할 수 없으므로 같아야 한다. 여기에 mock 등록 규칙을 더한다: `menuId`가 스냅샷 메뉴에 있음, 권한이 스냅샷 어휘·메뉴 권한·커널 권한 중 하나, 메뉴가 Scope를 요구하면 엔드포인트·동작도 요구, 메뉴가 적용하지 않는 Context를 적용하지 않음, 동작의 `invalidates`는 같은 메뉴의 엔드포인트. 어긋남 하나가 문제 한 줄이고, 그 줄은 엔드포인트·동작 id, 필드, 묶음 값, 메뉴 선언 값을 적는다. 묶음 자체의 문제와 한 번에 보고한다.
5. **대조하지 않는 것(배포 소유):** `paramTypes`·`maxEquipment` 외의 `limits`·소유자 표(`endpointOwners`)·`targets`·`scopeCatalog`·권한→capability 행은 배포에서 정한다. `limits.maxEquipment`는 [실서버 체크리스트 §3 5단계](../integration/real-server-checklist.md#3-menuquery-판정-순서)의 병합 규칙을 따른다.
6. **서버의 스키마는 로컬 사본이다.** 서버 menu-dispatch 모듈은 로컬 zod 사본을 쓰고, 시험(`menu-snapshot.test.ts`)이 필드·중첩·필수 집합과 판정 결과를 `@ap/contract-schemas` 원천에 고정한다(`SITE_BOUND_KEYS`와 같은 방식).
7. **공개 시험은 합성 스냅샷만 쓴다**(ADR-0146 결정 6).
8. **묶음 엔드포인트 행은 스냅샷에서 채운다(노드 1900b, As-built).** 엔드포인트 행은 `{ id }`(+`paramTypes`·`limits`)만 써도 된다. 결정 4에 열거한 엔드포인트 필드는 빠졌으면 `menuOwnedEndpoint`가 답하는 스냅샷 값으로 채우고 명시했으면 스냅샷과 완전히 같아야 한다(모든 필드를 적은 기존 묶음은 그대로 유효하다. 적지 않은 선택 필드 `requiredContext`·`requiredAnyContext`·`kinds`도 스냅샷 값을 이어받고, 스냅샷에 없는 필수 Context 목록은 빈 목록으로 본다. 코드로 조립할 때 값을 `undefined`로 적은 필드는 빠뜨린 것이 아니라 다르게 적은 것으로 보고 거부한다). `limits.maxEquipment`는 결정 5의 병합 규칙을 따른다. 채움은 스냅샷을 읽은 뒤, 묶음의 다른 검사(소유자 표·라우팅·`paramTypes`/`paramKeys`·Context)보다 먼저 한 함수(`fillEndpointsFromSnapshot`)에서 하고, 파일 기동(`loadDeclarationBundle`의 스냅샷 단계)과 프로그램 조립(`declaredContribution`)이 같은 함수를 쓴다. 스냅샷에 없는 id의 부분 행은 «not in the menu declarations»로 기동을 거부한다. **동작 행은 채우지 않는다**: 모든 필드를 적고 결정 4의 대조를 받는다(advisor 판단은 엔드포인트 행만 정했다). 이렇게 해 메뉴 선언 변경에 묶음 손 수정이 따라붙지 않고, 새 엔드포인트에 남는 손 작업은 소유자 표 한 행이다.

9. **선언 버전 확인(2026-12-23, [#4459](https://github.com/hjung3113/analytics-platform/issues/4459), 소유자 결정 2026-12-21).** 웹은 자기가 빌드된 스냅샷의 digest를 `X-Platform-Declarations: sha256:<소문자 hex 64자>`로 보낸다. `menu-query`·`menu-action`은 인증(동작은 CSRF까지) 뒤에 이 값이 서버 스냅샷의 digest와 다르고 공통 요청 모양에 맞는 요청을 이 서버의 선언이 거부하면(아래 첫 항목, 소유자 결정 2026-12-23) HTTP 200, outcome `error`, 메시지 `declarations_stale: web <웹 digest>, server <서버 digest>`로 답하고 아무것도 쓰지 않는다. 헤더가 없거나 형식이 틀리거나, digest가 같거나, 서버에 스냅샷이 없으면 답이 바뀌지 않는다. 형식이 틀린 값은 답에도 로그에도 싣지 않는다. 판단은 `stale-declarations.ts`의 함수 하나가 한다.
   - digest가 달라도 서버 선언으로 판정할 수 있는 요청은 그대로 처리한다. 이 답은 본문이 공통 요청 모양에 맞고, 기존 판정 순서에서 **처음** 나온 거부가 이 서버의 선언에서 온 것일 때만 쓴다. 공통 요청 모양은 조회에서는 `context`·`params`가 plain object이고 Context 키와 값이 `menuQueryContextSchema`에 맞는 것, 동작에서는 요청 키와 값 형식이 맞고 `idempotencyKey`가 유효한 것이다. 선언에서 온 거부는 다음과 같다: 모르는 엔드포인트·동작, 받지 않는 param 키, 적용하지 않는 Context 키, 빠진 적용 Context 키, 버전 방식 차이로 남거나 빠진 `expectedVersion`, `inputKeys` 밖 입력 키, 이 선언이 필수로 정한 Context(`requiredContext`·`requiredAnyContext`)의 빈 값. Context 필드 사이의 규칙(짝, `membershipBasis`와 Scope의 동반 조건, 기간 순서)은 공통 요청 모양에 넣지 않는다. 그래서 짝이 깨진 Context도 선언에서 온 거부가 먼저면 이 답을 받고, 값 자체의 거부가 먼저면 원래 답을 받는다. 공통 요청 모양에 맞지 않는 본문(공통 요청 계약에 없는 키, 틀린 값 형식)은 원래 답을 쓴다. `too_large`, 시간 도메인 거부, 처리기 계약 오류는 선언이 달라 생겼더라도 이 답으로 바꾸지 않는다. 잘못된 본문·값, `endpoint_not_implemented`, 권한·Scope 답은 바뀌지 않는다.
   - digest가 다른 인증된 요청은 처리했더라도 두 digest만 담아 서버 `warn` 로그로 남긴다. 프로세스마다 같은 쌍은 한 번, 모두 50쌍까지다. 값은 클라이언트가 정하기 때문이다.

## 신뢰 한계

서버는 두 파일의 출처를 증명하지 못한다. 묶음과 스냅샷 모두 운영자가 놓는 파일이다. 이 검사가 막는 것은 손 사본의 실수와 어긋남이고, 악의적인 운영자는 막지 못한다. digest는 빌드 뒤 스냅샷을 손으로 고친 것을 잡지만, 다시 계산한 digest까지 맞춘 편집은 잡지 못한다.

## Considered Options

- **(A, 채택) 빌드가 낸 스냅샷과 대조.** 메뉴 선언의 원천이 한 곳(메뉴 코드)이고, 서버는 `@ap/*`를 import하지 않는다.
- **(B) 묶음을 통째로 빌드에서 생성.** 기각: 소유자 표·대상·Scope 카탈로그·capability 대응은 배포 소유라 메뉴 선언에서 나오지 않고, 생성된 파일을 나중에 손으로 고쳐도 서버가 알 수 없다.
- **(C) 서버가 메뉴 코드를 직접 읽음.** 기각: 경계 규칙 11과 ADR-0146 결정 1(코드가 아니라 선언).
- **방출기 위치:** 과제는 `@ap/contract-schemas`를 권했지만, 시작 키트는 릴리스 tarball 아홉 개만 설치하고 플랫폼 소스 사본을 가질 수 없다(`sdk-kit.mjs`). contract-schemas는 그 아홉에 없다(#531 Deferred). 그래서 순수 방출기와 플러그인은 두 조립이 모두 설치하는 `@ap/contracts`(루트가 아니라 `@ap/contracts/build`)에 두고, zod 스키마·JSON Schema는 contract-schemas에 둔다. contract-schemas 시험이 방출기 출력을 스키마로 검증한다.

## Deferred (구현 안 함)

- 묶음 동작(`actions`)의 스냅샷 대비 누락 검사. 이유: 묶음으로 동작을 실을 수 없다([ADR-0148](0148-minimal-forwarder-and-identity-token.md)). 다시 여는 조건: 묶음 동작 구현. 배포된 웹과 스냅샷의 일치(`X-Platform-Declarations`)는 결정 9로 해소했다(2026-12-23, #4459).

## 결과

- 사내 배포 절차에 스냅샷 파일 1개와 설정 1개(`MENU_DECLARATIONS_SNAPSHOT_FILE`)가 늘어난다([사내 도입 절차](../integration/in-house-rollout.md)).
- 손 사본이 메뉴 선언과 어긋난 묶음은 기동하지 않는다. 문제 줄이 어느 행의 어느 필드인지 알려 준다.
- 서버가 제공하지 않는 엔드포인트가 스냅샷에 있으면 기동하지 않는다(#4459). 그래서 새 엔드포인트를 쓰는 웹의 스냅샷만 먼저 올리는 «웹 먼저» 배포는 거부된다. 스냅샷과 그 엔드포인트의 묶음 행(또는 그것을 제공하는 서버 이미지)을 함께 올린다. 아직 제공하지 않을 엔드포인트는 `unimplementedEndpoints`에 적고 먼저 올릴 수 있다.
