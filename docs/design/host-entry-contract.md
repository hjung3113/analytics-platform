# Host 조립 계약 — 저장소 밖 조립이 받는 도메인 없는 조립 함수 (#1702)

상태: **Decided** (2026-11-13, 사용자, [#1977](https://github.com/hjung3113/analytics-platform/issues/1977)) — 설계. 결정은 [ADR-0141](../adr/0141-in-house-assembly-in-separate-repository.md)(방향), [ADR-0142](../adr/0142-out-of-repo-menu-package-and-host-module-split.md)(확장 방식), [ADR-0143](../adr/0143-release-units-and-compatibility-train.md)(릴리스 단위)가 소유하고, 이 문서는 그 결정을 따르는 Host 쪽 모양과 다음 노드의 수용 목록을 소유한다. Host 조립 함수는 `packages/host/app-host`(`@ap/app-host`, 노드 1702a)에 구현됐고, 공개 앱 `apps/platform-web`도 이 함수를 쓴다(#1812).

용어: 여기서 «Host»는 조립 함수와 그 릴리스 단위다. 셸·앱만 import하는 `@ap/kernel/host` 진입점([ADR-0076](../adr/0076-kernel-host-entry-narrow-menu-platform.md))과 호스트 모듈([ADR-0053](../adr/0053-host-module-contract-v1.md))과는 다른 것이다.

범위: [#1702](https://github.com/hjung3113/analytics-platform/issues/1702). 서버 쪽 절반은 [#1729](https://github.com/hjung3113/analytics-platform/issues/1729)(§9). 읽은 문서: [SDK 외부 확장 설계](sdk-external-extension.md)(#428 보류, §4.2·§8 기각), [ADR-0009](../adr/0009-production-assembly-injection.md), [ADR-0052](../adr/0052-rich-content-stays-in-the-sdk.md), [ADR-0053](../adr/0053-host-module-contract-v1.md), [ADR-0131](../adr/0131-sdk-consumer-skill-and-intent-table.md), [ADR-0132](../adr/0132-eqv-merges-into-platform.md), [platform-packages.md §3](../integration/platform-packages.md).

## 1. 목적

사내 조립 저장소가 이 저장소를 고치지 않고 플랫폼을 띄우는 입구를 정한다. 입구는 «도메인을 모르는 조립 함수» 하나다. 공개 앱 `apps/platform-web`이 첫 소비자이며 화면은 바뀌지 않는다.

## 2. 현행

- `apps/platform-web/src/menus.ts`는 메뉴 패키지를 정적으로 import하고 `GROUPS`·`SPACES`·`PERMISSIONS`를 직접 선언한 뒤 `createRegistry`를 한 번 부른다. 조립은 이 앱 파일 안에 있다.
- `apps/platform-web/src/main.tsx`는 `@ap/feature-bridge`의 slot(저장된 뷰, Scope 조작, 알림)과 특정 메뉴 패키지의 slot을 직접 import한다. 주입 지점은 어댑터 조립 하나다([ADR-0009](../adr/0009-production-assembly-injection.md), `AP_PLATFORM_ASSEMBLY`). registry는 주입 대상이 아니다.
- `createRegistry`는 공간·그룹·메뉴 id 중복, 경로 중복, 예약 루트, 선언되지 않은 권한, 모듈 접두사 위반을 시작 때 거부한다(`packages/sdk/kernel/src/registry/registry.ts`). `mountModule`은 계약 정수, 필수 기능, 설정 키, 접두사, 화면 대응을 검사한다(`packages/sdk/kernel/src/registry/module.ts`).
- 버전·의존 검사는 계약 정수 하나뿐이다. `ModuleManifest`에는 `module.contract`(`HOST_CONTRACTS = [1]`), `requires`/`optional`(`HostFeature`), `config`만 있다(`packages/sdk/contracts/src/host/host.ts`). 모듈 semver, SDK 버전 범위, 의존 목록, 대체·비활성은 없다.
- 지금 저장소 밖에서 조립되는 것은 없다. 유일한 «외부 모듈» 선례였던 EV는 [ADR-0132](../adr/0132-eqv-merges-into-platform.md)로 workspace 패키지가 됐다.

## 3. 계약

1. **Host는 도메인을 모르는 조립 함수다.** 입력은 조립자가 주입한다: registry에 넣을 선언(업무 시스템(`Space`)·그룹·메뉴·권한), 어댑터 조립, 셸 slot, 축. 출력은 띄울 수 있는 앱이다. 구현은 `@ap/app-host`의 `startAppHost(options): Promise<void>`다. SDK 다섯 패키지에 속하지 않는 릴리스 단위 2의 패키지이고, 앱과 저장소 밖 조립만 import한다.
   - `container`: 마운트할 요소. Host가 그 위에 React root를 만든다.
   - `declarations`: `createRegistry` 입력 전체(`spaces`, `groups`, `menus`, `permissions`, `carrySets`, `platformHomeMenuId`, `reservedRoots`).
   - `createAssembly({ registry, basePath, retireApp })`: 동기 또는 비동기. `basePath`는 `startAppHost`의 `basePath` 옵션(없으면 `'/'`)으로, 조립이 빌드 환경값(`import.meta.env`)을 직접 읽지 않게 Host가 넘긴다(운영 조립 타입 검사는 Vite 타입 없이 돈다). 답은 `HostAssembly`(`adapter`, `topBarTools`, 선택 `savedViews`·`shareSnapshots`·`addressMode`·`addressStates`·`serverPreferences`·`invalidation`; 상태 주소를 쓰는 조립은 `addressMode: 'state'`와 `addressStates`를 함께 넘기고, 모드 기본값과 저장소가 없을 때의 동작은 [Kernel §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)를 따른다), `{ redirect }`(`redirect`를 한 번 부르고 아무것도 그리지 않는다), `{ screen }`(`PlatformProvider` 없이 그 노드만 그린다) 중 하나다.
   - `retireApp()`은 조립이 세션 종료를 확인하고 복귀 주소와 복원 가능한 초안을 확보한 뒤 호출한다. React 렌더나 커밋 밖에서 호출하면 Host는 React 루트를 동기적으로 내리고 화면의 정리 작업을 실행한다. 조립은 그 뒤 로그인 안내를 표시하거나 로그인으로 이동한다. 계정이 바뀌어 끝난 세션은 로그인 대신 현재 주소를 다시 연다([HTTP 어댑터 계약](../integration/http-adapter-contract.md#6-세션csrf) §6). React effect에서 세션 종료를 확인한 조립은 주소·초안 확보부터 화면 정리와 로그인 안내·이동까지 커밋 뒤 마이크로태스크(`queueMicrotask`)에서 실행한다.
   - `basePath`, `spaceIdMigrations`, `equipmentAxes`, `queryHistory`: 조립자가 주입하는 값. `import.meta.env`와 Vite alias는 쓰지 않는다.
   - `mainTabs`(선택, 기본 꺼짐): 본 화면에서 live 탭을 쓴다. 시작할 때 한 번 읽는다([ADR-0190](../adr/0190-tabs-reuse-board-model-with-two-lifetimes.md)).
   - `slots(assembly)`: 앱의 `PlatformSlots`. Host는 `contextBar`, `boardEntry`, `topBarTools` 셋만 기본값으로 깔고 주입된 값이 이긴다. 루트가 그릴 때마다 호출되므로 React hook을 쓸 수 있다(hook 순서는 고정). 저장소 변화에 따라 슬롯이 바뀌는 조립은 거기서 구독해 현재 슬롯을 돌려준다.
   - `pendingScreen`(선택): `createAssembly`가 시작 1초 뒤에도 끝나지 않으면 루트에 이 노드를 그리고, 조립 결과나 `StartupFailure`가 그 자리를 바꾸고, `{ redirect }`면 루트를 비운다. 이 노드의 렌더 오류도 `StartupBoundary`가 받아 `StartupFailure`로 보인다. 없으면 기다리는 동안 루트는 비어 있다. Kernel·i18n이 아직 없으므로 `@ap/ui` 부품과 고정 문구만 쓴다. Host는 소유자가 고른 시안 A의 `StartupPending`(«서버에 연결하는 중입니다», 실패 화면과 같은 자리·폭)을 export하고, 이 저장소의 실서버 조립이 이를 넘긴다(#3559).
   - `onAssembly(assembly, registry)`: 앱의 첫 렌더 전에 한 번(`pendingScreen`은 그보다 먼저 그려졌을 수 있다). `children(assembly)`: `PlatformProvider` 안에 붙일 자식. `redirect(url)`: 기본은 `window.location.replace`.
   - `buildRegistry(declarations)`는 따로 export된 동기 단계다. 거부 선언은 Kernel의 `RegistryError`를 그대로 던진다. `startAppHost` 안에서는 이 던짐과 `createAssembly`의 던짐 모두 고정 문구의 `StartupFailure`로 보인다.
2. **slot은 조립자가 주입하고 SDK가 import하지 않는다.** 저장된 뷰, Scope 조작, 알림은 지금 `@ap/feature-bridge` slot이고 그 패키지는 `@ap/feature-screens`에 의존한다. Host가 이를 품으면 SDK가 기능 패키지를 import하게 되어 [platform-packages.md §3](../integration/platform-packages.md) 규칙 8을 어긴다. 그래서 slot은 선택 주입이고, Host는 `platform/*`와 `@ap/feature-bridge`를 import하지 않는다(구현 노드가 경계 lint로 검사한다).
3. **우선순위·replacement·overlay 규칙이 없다.** 사내 조립이 자기 `menus.ts`를 가지면 싣지 않을 공개 견본 메뉴는 import하지 않는다. 같은 id를 두 번 등록하면 지금의 `createRegistry` 거부가 그대로 막는다. 플랫폼 기능 패키지(`platform/*`)를 사내가 그대로 쓸지는 [ADR-0143](../adr/0143-release-units-and-compatibility-train.md) Deferred에 둔다.
4. **계약 정수 하나가 호환 검사다.** «capability/feature negotiation»은 새 협상을 만들지 않고 `HostFeature`를 넓히는 것으로만 쓴다. 호환은 «같은 열차 N, 롤백용 N-1»이다(ADR-0143).
5. **공개 앱 `apps/platform-web`이 첫 소비자다.** Host 추출 뒤에도 기존 E2E가 통과해야 하고 화면 차이가 없다. UI 시안이 필요 없다.

## 4. 무결성 검사이지 보안이 아니다

Registry 검사와 위 §3의 거부는 실수를 막는다. 같은 JS 프로세스의 확장은 `@ap/kernel/host`, 공유 조회 캐시, 전역 CSS에 닿을 수 있어 보안 경계가 아니다. 문서와 수용 기준은 «탈취 거절»이 아니라 «무결성 검사»로 쓴다. 보안 판정은 서버가 하고 그 시험은 [#1705](https://github.com/hjung3113/analytics-platform/issues/1705)에만 둔다. 권한 선언은 부여가 아니다.

## 5. 단일 사본 검사

조립이 `@ap/*` N을 고정하고 확장이 N-1 peer로 빌드되면 `@ap/kernel`이나 조회 엔진이 두 벌 실려 Provider를 못 찾거나 캐시가 둘이 될 수 있다. 확장은 peer만 쓴다. 조립 빌드는 사본 수를 검사하고, 이는 `pnpm sdk:consumer-check`가 하는 단일 사본 검사를 재사용한다.

## 6. CSS

패키지마다 `styles.css`의 `@source`를 앱 CSS가 순서대로 import한다(`apps/platform-web/src/style.css`). 확장이 자체 Tailwind preflight나 `:root` 토큰을 내면 모든 화면이 바뀐다. 확장의 규칙은 둘이다: 소스 클래스만 내고 토큰을 정의하지 않는다.

## 7. 없어진 메뉴의 저장물

메뉴가 빠진 뒤 그 메뉴의 저장된 뷰, 최근 방문, 보드 칸은 지우지 않고 남긴다(pinned). 이 계약은 «지우지도 던지지도 않는다»까지다. 사이드바의 최근 방문처럼 지금 보이지 않는 곳은 그대로 보이지 않고, 보드가 이미 보여 주는 «사용할 수 없는 패널» 표시는 유지한다. 새 «사용할 수 없음» 표시를 더하는 일은 별도 이슈(UI 시안 필요)로 다룬다. 보드는 더 새 버전을 읽기 전용으로 여는 처리가 있다(`packages/sdk/shell/src/board/boardStore.ts`). 저장된 뷰의 «없는 메뉴» 처리는 아직 확인하지 못했다. 시험 대상이다(§10).

## 8. 소유자 확인 뒤에 한다

`mountModule`의 `features` 기본값은 `['query', 'detailSlot', 'write']`이고 조립자가 생략하면 쓰기가 켜진다. 기본값을 빈 목록으로 바꿀지는 공개 SDK 기본값 변경이라 소유자 확인 뒤에 한다. 이 문서는 바꾸지 않는다.

## 9. 서버 선언 조립

코어 서버의 배포 선언 조립은 [#1729](https://github.com/hjung3113/analytics-platform/issues/1729)에 구현됐다. 선언 묶음·메뉴 선언 스냅샷 대조·Scope 원천·연결기별 기동 조건의 원본은 [실서버 연결 체크리스트](../integration/real-server-checklist.md)다. 사내 배포 준비는 [사내 적용 가이드](../integration/in-house-rollout.md)를 따른다. 실제 사내 대상의 적합성은 합성 시험 통과와 별도로 확인한다.

## 10. 저장소 밖 조립 시험 계획 (다음 노드의 수용 목록)

`pnpm sdk:consumer-check`(저장소 밖 임시 프로젝트에 tarball 설치 → tsc·Vite 빌드·Vitest)를 넓혀 아래를 CI에서 돌린다. 이 시험의 통과가 [ADR-0141](../adr/0141-in-house-assembly-in-separate-repository.md)의 발효 조건이다.

1. **Host 조립 함수 추출.** `apps/platform-web/src/main.tsx`·`app-root.tsx`의 조립을 §3의 Host로 옮긴다. 공개 앱이 첫 소비자이고 기존 E2E가 통과한다.
2. **릴리스 대상 추가.** Host, `@ap/mock-server`, `@ap/http-adapter`, `@ap/server-conformance`를 tarball로 낸다. 무결성은 `SHA256SUMS`.
3. **저장소 밖 조립.** tarball만으로 Host + 공개 합성 메뉴 1 + «사내 역할» 합성 메뉴 1(시험 픽스처 안에만 있는 패키지)을 조립하고 tsc, 빌드, 화면 띄우기를 한다.
4. **왕복 하나.** 사내 역할 메뉴가 다른 축 묶음 1, 자기 page key 필터 1, mock 엔드포인트 1(`Trust`·`MeasureMeta` 포함), 메뉴 뷰 저장·복원 1회를 쓴다. `GlobalContext`는 바꾸지 않는다.
5. **부정 시험.**
   - 중복 메뉴 id.
   - 선언되지 않은 권한.
   - 지원하지 않는 계약 정수.
   - 필수 `HostFeature` 누락.
   - 없어진 메뉴의 저장물은 남는다: 지우지도 던지지도 않는다(§7, stored items of a removed menu are kept (pinned)). 보드의 기존 «사용할 수 없는 패널» 표시는 바꾸지 않고, 새 표시는 이 시험의 범위가 아니다.
   - 모르는 URL 키 보존.
   - `@ap/kernel` 사본이 둘이면 빌드 실패(§5).
   - 플랫폼 패키지의 내부 경로 import. 키트의 `check`가 다음 순서로 돌고, 앞 단계가 실패하면 멈춘다.
     1. `check-imports.mjs`: 스크립트의 import에서 세 가지만 거부한다. `node_modules` 안의 경로, 프로젝트 밖의 경로, 설치된 `@ap/*` 패키지의 `exports`가 내주지 않는 진입(`*` 패턴과 `null` 대상 포함). 판단할 수 없는 것(별칭, 없는 파일, 설치되지 않은 패키지)은 통과시킨다. 스타일 시트는 읽지 않는다.
     2. `tsc`: 값이나 타입을 가져오는 import가 풀리지 않으면 거부한다. 선언되지 않은 진입과 설치되지 않은 패키지가 여기에 든다. 부수 효과 import(`import '…'`)는 풀리면 그 파일까지 타입을 검사하고, 풀리지 않으면 키트의 설정에서는 오류를 내지 않는다. 스타일 시트의 내용은 보지 않는다.
     3. `vitest`: 렌더 시험과 적합성 사례를 돌린다.

     스타일 시트는 플랫폼 패키지의 공개 `styles.css` 진입만 import하는 것이 규칙이다. 빌드는 자기가 읽는 시트에서 패키지가 선언하지 않은 진입을 거부한다. `node_modules` 안을 가리키는 파일 경로는 어느 단계도 잡지 못한다.
   - 네트워크 없는 설치.
   - 산출물에 `.map`과 외부 origin이 없음.
6. **업그레이드 게이트.** 같은 픽스처를 직전 릴리스와 이번 릴리스 tarball로 각각 빌드한다. 조립 코드 변경 0줄이 기준이다. SDK 묶음이나 이 검사가 읽는 파일을 바꾼 PR, main push, 수동 실행에서 돈다(`ci.yml`의 `sdk` 출력).

통과 신호: 위 CI 작업이 초록, 오프라인 설치의 외부 요청 0건, 공개 파일에 대한 patch 0개, 각 검사를 끄면 해당 시험이 실패.

## 11. 하지 않는 것과 이관 대기 결정

하지 않는 것(구현 안 함, 모두 다시 여는 조건과 함께):

| 항목 | 이유 | 다시 여는 조건 |
| --- | --- | --- |
| `GlobalContext` 변경, 도메인 Context 구현 | 결정 5·6은 ADR만 필요하고 구현은 [#1703](https://github.com/hjung3113/analytics-platform/issues/1703)(진행 중인 #1666 뒤) | #1666 병합 |
| 시맨틱 계약 구현 | [#1704](https://github.com/hjung3113/analytics-platform/issues/1704), ADR-0082 보충 초안만 | #1666·#1672 뒤 |
| P1·P2 전부([#1707](https://github.com/hjung3113/analytics-platform/issues/1707)–[#1714](https://github.com/hjung3113/analytics-platform/issues/1714)) | 소비자가 없거나 보류된 원본 위에 있다. `on-hold`와 다시 여는 조건은 각 이슈 보강 절 | 각 이슈의 보강 절 |
| SBOM, provenance | [ADR-0143](../adr/0143-release-units-and-compatibility-train.md) Deferred | #151 답 |
| 서버 조립 구현 | §9 | #1729 결정 뒤 |
| 공개 메뉴 대체·비활성 | [ADR-0142](../adr/0142-out-of-repo-menu-package-and-host-module-split.md) | 조립자와 대상 소유자가 다른 조립 |

소유자가 «추천대로»로 답한 결정과 옮긴 곳(결정 12·13은 이 문서가 소유한다):

| # | 결정 | 추천 | 옮길 곳 |
| --- | --- | --- | --- |
| 4 | 사내 메뉴 권한 부여 경로(P5) | 서버 설정 표(P5-b), #1087·#1667과 함께. 정하기 전에는 파일럿을 mock 통과로만 센다 | [ADR-0146](../adr/0146-core-server-loads-in-house-declarations-from-deployment-config.md) 결정 3, [ADR-0147](../adr/0147-scope-grants-come-from-an-injected-resolver.md) |
| 5 | 도메인 Context 확장 방식 | Kernel `ContextKey`를 늘리지 않는다. [ADR-0059](../adr/0059-app-injected-equipment-axes-and-condition.md)의 주입 축을 네임스페이스 축으로 일반화, URL `v=1` 유지, 기존 고정 키는 읽기 호환 | [ADR-0149](../adr/0149-domain-context-extends-through-namespaced-axes.md) |
| 6 | 메뉴 간 전달 규칙 | 기존 키는 현행 유지. 새 도메인 축만 양쪽이 같은 정의를 선언했을 때 전달 | [ADR-0149](../adr/0149-domain-context-extends-through-namespaced-axes.md) 결정 4 |
| 7 | 분석 서버 위치 | 골격·합성 핸들러·적합성은 공개, 실제 핸들러는 사내. [ADR-0095](../adr/0095-dual-backend-fastify-core-fastapi-analytics.md)에 한 줄 보충 | [ADR-0148](../adr/0148-minimal-forwarder-and-identity-token.md) 결정 3, [ADR-0095](../adr/0095-dual-backend-fastify-core-fastapi-analytics.md) 보충 |
| 8 | 공개 저장소의 기존 도메인 어휘([#232](https://github.com/hjung3113/analytics-platform/issues/232)) | 지금 있는 것을 허용 목록으로 동결하고 검사는 «목록 밖 신규 금지» | [ADR-0151](../adr/0151-public-domain-vocabulary-is-frozen-by-an-allowlist.md) |
| 9 | 사내 조립 저장소의 외부 클라우드 코딩 에이전트 사용 | 사내 규정 확인 전에는 쓰지 않는 것을 기본값으로 | 시작 키트 README([#1790](https://github.com/hjung3113/analytics-platform/issues/1790)) |
| 10 | «외부 AI·임베딩 호출 금지»를 플랫폼 규칙으로 | ADR 한 건으로 올리고 사내 프로필에서 외부 공급자 설정을 거부하는 시작 검사로 지킨다 | [ADR-0150](../adr/0150-no-external-ai-or-embedding-calls-in-the-in-house-profile.md) |
| 12 | P1·P2 처리 | `on-hold` + 다시 여는 조건 | #1707–#1714 |
| 13 | v0.36.0 범위 | §10과 [ADR-0143](../adr/0143-release-units-and-compatibility-train.md) | 이 문서 |

#428은 소유자가 2026-11-11 닫았다(not planned, `질문 #1702`): [설계 §4.2·§8](sdk-external-extension.md)이 모두 기각이라 ADR-0141 아래에서 낼 것이 없고, 저장소 밖 조립 시험 노드(§10)가 대체한다. 다시 여는 조건: 저장소 밖 패키지가 정적 조립으로 풀 수 없는 확장 지점을 실제로 요구할 때.
