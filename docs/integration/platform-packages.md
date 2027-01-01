# 플랫폼 모노레포 패키지 경계 (Decided 2026-09-26 — 세부 필드명은 Candidate)

> 상태: [05 Decided "다음 구현 범위: 프론트엔드 플랫폼 틀 + 메뉴 개발 환경"](../overview/roadmap-and-open-questions.md)의 첫 단계로 패키지 경계와 의존 방향을 정한다. §8의 5개 항목은 2026-09-26 사용자가 제안안대로 **Decided**. `PlatformAdapter`·`MenuMeta`·`evaluateSelection` 같은 필드·타입 이름은 구현하면서 바뀔 수 있는 Candidate다.
>
> §2·§7은 비어 있다 — 모노레포 추출 순서와 기록은 git 이력(PR #16–#32).
>
> 근거: [06 §3 아키텍처](../contract/platform-ui-contract/03-platform-ui-architecture.md#3-platform-ui-architecture), [§4 Kernel 책임](../contract/kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities), [§5 Menu Extension Contract](../contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), [§13 컴포넌트 층](../contract/components/13-01-page-condition-layer.md#13-shared-component-layers).

## 1. 목표와 범위

- `platform-app`에 모여 있는 Kernel·UI·공통 컴포넌트·셸을 패키지로 나눈다. 메뉴는 **패키지 경계 밖에서** 선언만으로 얹히게 한다(06 §3: "플랫폼 기능은 개별 메뉴 import 관계를 알지 못해야 한다").
- 새 메뉴를 만들 때 쓸 템플릿(생성기)의 모양을 정한다.
- 서버는 mock을 유지한다(05 Decided). mock은 교체 가능한 어댑터 뒤로 숨긴다.
- **범위 밖:** 시각 회귀(후속 PR). 업무 시스템 층의 현행 규칙은 [Kernel §9.1](../contract/kernel/09-information-architecture.md#91-업무-시스템-decided)을 따른다. 기능 화면과 공용 코드는 `packages/feature/`에, 백엔드는 `apps/platform-api/`에 둔다. 모두 루트 pnpm workspace에 속한다. 플랫폼 코드는 UI primitive를 `@ap/ui`를 통해 소비한다.

## 3. 패키지 구성

> 의존 방향은 SDK ← 제품 한 방향이다([ADR-0043](../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)). `src/ui`는 `@ap/ui`에 의존한다([ADR-0046](../adr/0046-design-system-source-moves-to-platform-whole-package.md)).


루트에 pnpm workspace를 두고 세 갈래로 나눈다: `packages/`(플랫폼: SDK 다섯은 `packages/sdk/`, Host·어댑터 릴리스 단위 2의 넷은 `packages/host/`, 기능 코드(`screens`·`shared`·`bridge`)는 `packages/feature/`, EV 패키지 여섯은 `packages/eqv/*` — 흡수한 EV 패키지를 workspace로 두기 위함, ADR-0132), Consumer 두 루트(업무 시스템 메뉴 `menus/<system>/<group>/`, 플랫폼 기능 `platform/<feature>/`), `apps/`(조립 지점). 이름 접두사는 Candidate `@ap/`.

| 패키지 | 06 갈래 | 내용(현재 파일 기준) | React | 의존 가능 |
| --- | --- | --- | --- | --- |
| `@ap/contracts` | Kernel 계약 | 순수 URL codec(`safeReturnTo`는 Registry가 필요해 Kernel에 남는다), manifest **메타데이터** 타입(`MenuMeta`: `MenuEntry`에서 `icon`·`component`를 뺀 선언부, `ContextKey`, `Capability`, `PageType`, 브랜드 id `GroupId`·`SpaceId`·`MenuPermission`과 그 생성자 `groupId`·`spaceId`·`menuPermission`, Kernel 고유 권한 `KERNEL_PERMISSIONS`·`Permission`; 그룹·공간·메뉴 권한의 값 목록은 앱이 선언한다, [ADR-0072](../adr/0072-open-menu-vocabulary-app-declared-branded-ids.md)), 응답·Trust envelope(`ApiResponse`, `Trust`, `Assessment`, `Outcome`), `AuditEvent`, `Text`(i18n 문자열 쌍), `PlatformAdapter` 포트와 그 입출력 타입(§4), 메뉴 조회 선언 `EndpointSpec`·`defineEndpoint`·`projectContext`·`MenuQuery`(§5), 서버 페이징 모양 `PageQuery`·`PageResult`·`sortAndPage`, wall-clock 기간 계산 `periodHours`·`bucketStart`. 워크스페이스 export는 `src`를 가리킨다. `publishConfig.exports`는 `check:pack`이 쓰는 배포 진입점 목록이며, 작업 공간 전용 시험 진입점 `./testing/saved-view-panels`는 여기에 없고 `sdk-pack`·`sdk:api`도 그 하나만 건너뛴다(#2760). SDK 배포 tarball은 `sdk-pack`이 생성한 manifest로 `dist`의 Node ESM `.js`·`.d.ts`를 연다. 소비자는 `AbortSignal`을 제공해야 한다(DOM lib 또는 `@types/node`); `check:pack`은 별도 계약용 tarball의 내용과 저장소 밖 소비자의 Bundler·NodeNext 타입 검사 및 Node import를 확인한다. | 없음(타입 포함) | 없음 |
| `@ap/contract-schemas` | (계약 산출물, SDK 아님) | 와이어 계약(`Outcome`·`Assessment`·`Trust`·`ApiResponse`·`MenuQuery`·엔드포인트 선언)의 Zod 스키마 원본(`zod/v4`)과 JSON Schema 2020-12 내보내기 `schemas/*.json`, 메뉴 엔드포인트 선언 스냅샷 `endpoints.json`(ADR-0096, #1086). 손으로 쓴 `@ap/contracts` 타입과의 같음은 타입 테스트(`tsc`)가 지킨다. `tooling/sdk/sdk-exports.mjs`의 `SDK_PACKAGES`에 없고 tarball이 아니라 `pnpm sdk:schemas`가 만드는 Release 자산 `contract-schemas-<ver>.tgz`로 낸다. 산출물 형식은 [패키지 규칙](../../packages/sdk/contract-schemas/AGENTS.md#artifact-format-rules)이 소유한다 | 없음 | 런타임은 `zod`만(`@ap/*`·React 금지는 lint, `zod`만은 manifest와 리뷰). 테스트 파일만 `contracts`. 런타임 진입 `.`은 `pnpm --filter @ap/contract-schemas build`(`tsconfig.runtime.json`)가 `dist/`에 내는 JS+선언이고 원본 `.ts`는 `./source`로 남는다. 소비자는 코어 서버 `@ap/platform-api` 하나(`build`·`typecheck`·`test`는 turbo가 이 빌드를 먼저 돌린다) |
| `@ap/ui` | 공통 컴포넌트(UI Primitive) | `styles/*.css`(FeedbackOps `a8d768b8`에서 이전한 tokens·semantic·theme·compat + 플랫폼 확장 `platform-tokens.css`), `ui/components/shadcn/*`·`Button`·`cn`(같은 시점 이전 구현, ADR-0046), `StatusBadge`(`Tone`), `DetailPanelSlot`(셸 상세 슬롯 등록 primitive: Provider·등록/host hook, 06 §13·ADR-0013) | 있음 | 외부 라이브러리, 그리고 움직임·테마 설정 값 검증과 사람 이름 대체·구분 규칙에 쓰는 `contracts`(경로를 정한 lint 예외. 기능 패키지 import 금지, ADR-0046) |
| `@ap/kernel` | Kernel 기능 | 진입점 둘(ADR-0076): root는 메뉴 표면 — `PlatformProvider`/`usePlatform`(`MenuPlatform`)/`PlatformLink`; `@ap/kernel/host`는 셸·공통 컴포넌트·앱 전용 — `useHostPlatform`(`HostPlatform`, 전체 값)·`PaneScreenProvider`·`useModuleHost` 등(메뉴·모듈 import는 lint가 막는다). 이하 root, `usePlatformQuery`, 메뉴 조회 `useMenuQuery`(렌더 시점; 선택 `{ keepPrevious }`는 페이지 입력만 바뀔 때 이전 결과를 갱신 중으로 남긴다, ADR-0114; 결과의 선택 필드 `resultParams`·`showingPrevious`는 옵션을 켠 조회에만 있고 꺼지면 `undefined` — 보이는 결과의 params와 이전 선택의 결과 여부)·`useMenuFetch`(표 `loadPage`·내보내기 같은 호출형), i18n Provider, Registry 런타임(`createRegistry`, `matchRoute`, `pathFor`, `safeReturnTo`), React binding 타입 `MenuEntry = MenuMeta & { icon: LucideIcon; component?: LazyExoticComponent<…> }`, 어댑터 주입(`PlatformProvider adapter={…}`)과 세션 revision, 슬롯 등록, 조회 수명주기(내부 엔진 `@tanstack/react-query` 5.62.7 정확 고정 — 공유 키 중복 제거·5분 메모리 SWR, 클라이언트·타입은 공개 API에 나가지 않고 lint `denyQueryEngine`이 메뉴·메뉴 mock·components·shell·앱 프리셋의 import를 막는다(kernel·`@ap/feature-bridge` 허용), [ADR-0086](../adr/0086-kernel-query-engine-tanstack.md)) | 있음 | `contracts` |
| `@ap/components` | 공통 컴포넌트(Platform Component) + 차트 계약 + 레이아웃 | `PlatformPage`, `PlatformDataTable`, `DetailDrawer`, `AuditTimeline`, `DataTrustIndicator`, `StateView`, `StatCard`, `RadioGroup`, `AnalysisChartFrame`, `EChart`, 호스트 전용 진입점 `./dock`(제어형 `DockLayout`·레이아웃 스키마·순수 명령·플랫폼 separator, ADR-0067; 엔진 `dockview-react`는 lazy 청크 안에서만 쓰고 공개 API에 엔진 타입이 없다), 호스트 전용 진입점 `./host`(차트 엔진, 차트 조작 목록과 키 규칙) | 있음 | `contracts`, `kernel`, `ui` |
| `@ap/shell` | Kernel 기능(App Shell) | `AppShell`, `AppRail`, `AppSidebar`, `ScopeSelector`, `CommandPalette`, `GlobalContextBar`, `RouteOutlet`(미등록·계약 오류·권한 없음·미구현 상태) | 있음 | `contracts`, `kernel`, `components`, `ui` |
| `@ap/app-host` | Host 조립 함수 (릴리스 단위 2, SDK 다섯 아님) | 도메인을 모르는 조립 함수 `startAppHost`·동기 단계 `buildRegistry`와 `AppRoot`·`StartupFailure`/`startOrFail`·`EndpointInvalidationBridge`([Host 조립 계약](../design/host-entry-contract.md) §3). registry 선언·어댑터 조립·slot·축·`basePath`는 조립자가 주입한다. `tooling/sdk/sdk-exports.mjs`의 `SDK_PACKAGES`에 없다(셸 위층이라 다섯에 들 수 없다, ADR-0056). `styles.css`가 `@source`를 등록한다 | 있음 | `contracts`, `kernel`(+`kernel/host`), `components`, `ui`, `shell`. import하는 쪽: `apps/*`와 저장소 밖 조립뿐 |
| `@ap/feature-bridge` | (소비자 쪽 런타임, SDK 아님) | 기능 다리의 세션 런타임([ADR-0071](../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md)·[0081](../adr/0081-feedbackops-operator-screens-platform-frame.md), #759): `featureQueryClient`(QueryClient는 이 하나)·`useFeatureSession`(세션 세대)·`FeatureBridge`·`FeatureScreenPage`(운영 화면 페이지 골격과 거절 값 검사)·`hostLinks`와 경로 → 메뉴 링크 맵, `feature-api`(`setFeatureApi`/`featureApi`), Kernel 슬롯 값 `notifications-slot`·`voc-compose-slot`·`home-todo-slot`(슬롯이 lazy로 여는 `src/pages/`의 화면 둘 포함). 화면은 재export하지 않는다. 테스트 전용 서브패스 `@ap/feature-bridge/testing`(`createFeatureMenuHarness`, 다리 메뉴의 레지스트리·`mountAt` 하니스; root가 재export하지 않아 프로덕션 번들에 `@testing-library/react`가 실리지 않는다)이 있다. `tooling/sdk/sdk-exports.mjs`의 `SDK_PACKAGES`에 없고 배포하지 않는다 | 있음 | `contracts`, `kernel`, `components`, `ui` + 기능 진입 `@ap/feature-screens/global-screens/core`(lazy `src/pages/`는 선언된 화면·`global-screens/saved-views` 진입점도). import하는 쪽: 다리 메뉴(root, `@ap/menu-my-activity`와 기능 메뉴 `platform/{dashboard,voc,findings,tasks,integration,surveys,feature-admin}`)와 앱(root는 앱 파일 어디서나, `/feature-api`·`/*-slot` 서브패스는 `main.tsx`만, `/testing`은 다리 메뉴의 `*.test.*`·`test-support.*`만). 커널·components·shell·ui·contracts와 다른 메뉴는 lint가 막는다 |
| `@ap/mock-server` | (개발용) | `world`·`server`·`jobs`와 이들만 보는 단위 테스트(`explicit-empty`, `time-domain`). `PlatformAdapter` mock 구현(설정·사람·공지 포트의 사용자별 인메모리 저장 포함) `createMockAdapter({ endpoints, registry, auditEvents? })`(감사 시드는 ADR-0048), 메뉴 조회 엔진 `serveEndpoint`(선언 사본으로 요청 모양·권한·Scope·한도 판정)와 핸들러 정의 `defineMockEndpoint`. 메뉴별 핸들러는 메뉴 패키지가 소유한다 | 없음 | `contracts` |
| `@ap/http-adapter` | (운영) | 실서버 클라이언트: `bootstrapHttpAdapter(options)`가 `GET /api/v1/platform/bootstrap`을 읽고 `ready`(`PlatformAdapter`)·`login`·`unavailable`·`throttled`(429, `Retry-After` 초 포함)을 돌려준다(reject 없음). 포트 메서드를 [전송 형식](http-adapter-contract.md) §1대로 HTTP로 옮기고 §2 변환·§4 `subscribe` 폴링·§5 취소/타임아웃·§6 CSRF·§7 Correlation ID를 지킨다. React·DOM 컴포넌트 없음(`fetch`·`AbortSignal`·`crypto`만). 앱은 운영 조립 `apps/platform-web/src/real/**`에서만 import한다(경계 lint). 예외: 플랫폼 API 테스트가 적합성 하네스로 쓴다([ADR-0073](../adr/0073-feedbackops-backend-tests-may-import-conformance-and-http-adapter.md)) | 없음 | `contracts` |
| `@ap/server-conformance` | (검사) | 서버 경계 적합성 묶음(#145, #152): 엔드포인트 선언과 표본 요청으로 `PlatformAdapter`가 메뉴 조회 계약과 포트 메서드 계약(세션·Scope·목적지·감사·콘솔 조회·주석·활용률·오류 보고)을 지키는지 판정. mock과 사내 실어댑터에 같은 잣대 | 없음 | `contracts`(+ vitest) |
| `@ap/menu-<group>` | Consumer | Registry의 그룹마다 하나. 업무 시스템 메뉴는 `menus/<system>/<group>/`(`equipment`, `master-data`, `analytics`, `hw-time`, `metrics` 등), 플랫폼 기능은 `platform/<feature>/`(`home`(overview), `my-activity`, `notice-voc`, `admin`, 기능 화면 `dashboard`·`voc`·`findings`·`tasks`·`integration`·`surveys`·`feature-admin`)이다. 화면이 아직 없는 계획 메뉴(공정·레시피 마스터, Wafer Journey 등)도 `component` 없는 manifest로 자기 그룹 패키지가 소유한다(셸이 미구현 화면으로 표시). `@ap/menu-home/launcher`는 앱 `src/menus.ts`만 가져오는 비공개 홈 표시 설정 진입점이다(루트는 manifest만, 화면은 lazy 유지). `@ap/menu-improvement-items/home-todo-slot`은 앱 `src/main.tsx`만 가져와 기존 Kernel `homeTodo` 슬롯에 기능 다리 기여와 함께 조립하는 홈 담당 카드 진입점이다(#1328 e2). 각 패키지가 `manifests`(여러 메뉴 가능)와 화면·도메인 컴포넌트, 조회 선언 `src/endpoints.ts`, 서버 쪽 핸들러 `src/mock/`(서브패스 `./mock`, 앱 mock 조립 `src/dev/mock-assembly.tsx`만 import — 운영 빌드에는 없음, ADR-0009)을 가진다 예외: `@ap/menu-topview-studio`(`menus/tools/topview-studio`, Top View 작성 › 레이아웃, #1654)는 EV 자신의 메뉴라서 `@eqv/core`·`@eqv/renderer`·`@eqv/editor`·`@eqv/ui`를 import한다(아래 `@eqv/*` 의존 규칙). | 있음 | `contracts`, `kernel`, `components`, `ui` (`src/mock/**`는 `contracts`·`mock-server`·자기 `endpoints.ts`만) |
| `apps/platform-web` | 조립 지점 | `main.tsx`, IA 설정(`SPACES`·`GROUPS`), 메뉴 등록, 어댑터 주입, dev 도구(역할 전환·응답 시나리오) | 있음 | 전부 |
| `apps/platform-e2e` | (검사) | 조립된 앱을 브라우저로 띄워 플랫폼 계약을 검사하는 Playwright 블랙박스 테스트와 항목별 보고(#44) | 없음 | 없음(`@ap/*` import 금지, 브라우저로만 관찰) |
| `@eqv/*` (`packages/eqv/*`: `core`, `renderer`, `editor`, `replay`, `ui`, `views`) | Consumer(EV 도메인) | 설비 시각화 도메인 모델·Top View 렌더러·Replay·Studio 편집기·EV 화면. 흡수한 EV 패키지를 workspace로 두기 위해 `packages/` 아래 한 단계 더 둔다([ADR-0132](../adr/0132-eqv-merges-into-platform.md)). 자산·fixture는 `packages/eqv/assets`·`packages/eqv/fixtures` | 패키지별(`core`는 없음) | `core`·`renderer`: `@ap/*` 없음. `editor`·`replay`·`ui`·`views`: `@ap/ui`만 |
| `tooling/*` | 개발 환경 | 공유 tsconfig, lint 설정(경계·계약 규칙), 메뉴 생성기, SDK Storybook(`tooling/storybook`, §6) | — | — |

`@eqv/*` 의존 규칙([ADR-0132](../adr/0132-eqv-merges-into-platform.md), 옛 EV 규칙은 [EV ADR-0001](../adr/history/eqv/0001-standalone-packages-thin-platform-consumer.md)·[EV ADR-0012](../adr/history/eqv/0012-platform-first-sdk-host.md)): `core`와 `renderer`는 `@ap/*`를 import하지 않아 플랫폼 없이 빌드·시험된다. `editor`·`replay`·`ui`·`views`는 `@ap/ui`만 import한다. 어느 쪽도 `@ap/kernel`·`@ap/shell`·`@ap/components`는 import하지 않는다. **이 두 패키지만 메뉴 중에서 `@eqv/*`를 import한다:** `@ap/menu-topview-studio`(`menus/tools/topview-studio`, #1654)와 `@ap/menu-topview`(`menus/tools/topview`, Top View·Focus 뷰어, #1659)는 EV 자신의 메뉴로 정확히 `@eqv/core`·`@eqv/renderer`·`@eqv/replay`·`@eqv/views`·`@eqv/editor`·`@eqv/ui` 여섯 진입점만 쓴다(`tooling/eslint`의 `eqvMenu` 프리셋, `allowEqv` 정확 일치라 `@eqv/ui/styles.css` 같은 하위 경로는 금지, `src/mock/**`는 `@eqv/core`도 금지). 다른 메뉴는 전부 계속 금지다. `@eqv/ui`는 `Panel`·`ViewerZoomControls`와 `--eqv-*` 테마만 쓰고 나머지 화면 부품(`StateMessage`·`LoadingBlock`·`DataTrustIndicator`)은 `@ap/components`·`@ap/ui`다. 이유: 도메인 모델과 렌더러가 플랫폼 버전에 묶이지 않아야 같은 패키지를 Studio와 플랫폼 화면이 함께 쓴다.

`@ap/menu-log-analysis` (`menus/log-dev/log-analysis`, #1473) owns the logAnalysis group’s explorer and hidden investigation view. Its `logExplorer.*` reads/actions use the existing menu transport; its `/mock` contributes synthetic reads and versioned writes only to the dev assembly. Its exact `./view` subpath (`RoundSourceView`) is the Round detail tab body (#1475): `apps/platform-web/src/main.tsx` alone imports it and hands it to `@ap/menu-log-models` through that menu's exact `./round-source-slot` subpath (`setRoundSourceView`), so the two menus never import each other ([ADR-0128](../adr/0128-app-joins-menus-for-embedded-bodies.md)).

### 플랫폼 기능 Consumer 루트 (Decided 2026-10-28)

[ADR-0097](../adr/0097-platform-features-and-role-based-names.md)이 정한 목표 배치에서 `platform/<feature>/`는 **Consumer 층**이며 SDK가 아니다. 기능 메뉴는 한 단계, 업무 시스템 메뉴 `menus/<system>/<group>/`는 두 단계다. 플랫폼 기능의 공간 소속은 앱의 `GROUPS` 선언에서만 읽으며 폴더에서 추정하지 않는다. 생성기는 `space: null` 그룹을 항상 `platform/<group>/`에 만들고, 공간이 있는 그룹은 `--platform`을 줄 때만 거기에 만든다(없으면 `menus/<space>/<group>/`). `--remove`는 메타데이터로 두 루트 어느 쪽이든 찾는다. `repo-invariants`는 두 루트의 그룹 소유·메뉴 id·경로 모양·패키지 이름 중복을 함께 검사하고, `menus/` 폴더의 공간은 `GROUPS`와 일치하는지 보며 `platform/`은 폴더 이름을 공간으로 읽지 않는다. 용어는 [GLOSSARY](../../GLOSSARY.md)가 소유한다. 폴더 이동은 #1098에서 끝났다(b: 기능 코드, r: 패키지 이름, c: Consumer 폴더). 런타임 그룹 id(`foDashboard` 등)·메뉴 id·경로와 앱 배치는 그대로이며 #1099가 정한다. 패키지 이름은 `@ap/menu-dashboard`·`-voc`·`-findings`·`-tasks`·`-integration`·`-surveys`·`-feature-admin`처럼 폴더 기준 역할 이름이다.

```text
SDK (contracts → ui/kernel → components → shell)
                  ▲
                  │ consume; SDK never imports consumers
       platform/<feature>/    menus/<system>/<group>/
                  ▲                   ▲
                  └── apps/platform-web ┘
```

규칙 8의 목표 경계는 접두어가 아닌 명시적인 기능 패키지 집합으로 판정한다. `@ap/*`로 이름을 바꿔도 SDK가 기능 서버·화면·공유·UI·다리를 import할 수 없으며 기존 다리의 정확한 공개 진입점 예외만 유지한다. 코어 서버의 새 포트는 `@ap/contract-schemas` 런타임 import를 허용하되 Kernel·셸·메뉴는 허용하지 않는다(ADR-0073 규칙 11 부분 대체). `@ap/feature-shared` 소스는 빌드에서 통째로 지워지는 형태(`import type`·`export type … from`·`import('…').T`)로만 `@ap/contracts`의 타입을 가져온다. 값 import와 다른 SDK 패키지는 타입이라도 막고, `@ap/contracts`는 `devDependencies`에 둔다(#4478). 패키지 이름·두 경계 lint·turbo 가드는 #1098 r에서 함께 전환했다. 정적·동적·import-type·require 검사는 같은 identity 집합을 소비하며 root 또는 slash 하위 경로만 일치한다. `@ap/feature-bridge`는 별도 소비자 어댑터로 기존 정확한 슬롯 예외만 유지한다.

### 의존 방향

`@ap/ui`가 primitive를 소유하며 플랫폼 패키지와 앱은 그 공개 export를 사용한다. `src/ui`는 `@ap/ui`에 의존하고 호환 re-export를 제공하지 않는다(ADR-0046).

```text
                 contracts
        ┌──────────┼──────────────┐
        ▼          ▼              ▼
       ui        kernel        mock-server
        │   ┌──────┤              │
        ▼   ▼      │              │
     components    │              │
        │          │              │
        ▼          ▼              │
      shell     menu-*  ◀─ src/mock ┘
        │          │  ▲
        │          │  └─ fo-bridge ─▶ @ap/feature-screens/global-screens(/core)
        └────┬─────┘
             ▼
     apps/platform-web
```

`@ap/app-host`는 `shell` 위, 앱 아래에 있다(`shell → app-host → apps`). 위 그림의 `apps/platform-web` 위에 놓이는 같은 층으로 읽는다.
규칙:

1. 화살표 반대 방향 import 금지. 특히 `kernel`·`components`·`shell`은 `menu-*`와 `mock-server`를 import하지 않는다.
2. `menu-*`끼리 import 금지. `fo-bridge`는 다리 메뉴와 앱만 import하고 메뉴를 import하지 않는다. 교차 메뉴 이동은 `linkTo(menuId, ...)`만 쓴다(06 §22).
3. `menu-*`에서 `mock-server` import는 그 메뉴의 `src/mock/**`에서만 허용한다.
4. 각 패키지는 `package.json` `exports`로 공개 진입점만 연다. `@ap/components/src/...` 같은 깊은 경로 import 금지. 호스트 전용 진입점 `@ap/components/dock`은 셸·앱 프리셋만 import할 수 있고(메뉴·모듈 프리셋은 lint가 막는다), `dockview`·`dockview-react`·`dockview-core`는 `@ap/components` 밖에서 import할 수 없다(`tooling/eslint`, ADR-0067). `@ap/shell`에서 `@ap/components/host`는 개인 설정 폴더 `src/settings/`만 import할 수 있다.
5. `contracts`는 React·브라우저 API에 타입 수준으로도 의존하지 않는다(향후 백엔드와 공유할 수 있게). 아이콘·화면 컴포넌트처럼 React 타입이 필요한 manifest 필드는 `kernel`의 `MenuEntry`가 소유한다.
6. 규칙 1–3은 테스트 파일에도 적용한다. 층을 넘는 검증은 그 위층(메뉴 또는 앱)의 통합 테스트로 둔다.
7. **모듈 패키지**(자체 UI 제품이 다른 저장소에서 플랫폼에 올리는 화면 묶음. SDK로 만드는 사내 메뉴는 아래 규칙 11, [ADR-0053](../adr/0053-host-module-contract-v1.md))는 `@ap/contracts`와 `@ap/ui`(+ `@ap/ui` CSS 하위 경로·`@ap/ui/theme`·`@ap/ui/theme-tokens.json`)만 import한다. `@ap/kernel`·`@ap/shell`·`@ap/components`·`menu-*`·`mock-server`는 import하지 않는다. `tooling/eslint`의 `hostModule` 프리셋이 강제하며, 이 저장소의 실제 패키지에는 적용하지 않고, 고정 모듈 fixture(`packages/sdk/shell/src/__fixtures__/module-fixture/`, 패키지가 아닌 디렉터리 — `hostModuleDir`가 그 디렉터리를 경계로 강제하고 `tooling/eslint` 회귀 테스트가 고정)에만 쓴다. 고정 fixture는 앱에 마운트하지 않는다. 외부 모듈은 앱이 `mountModule`로 마운트하고 메뉴 목록에는 레지스트리 호출에서만 합친다(일반 계약, 유효). **현재 조립**: 마운트된 외부 모듈은 없다. EV의 뷰어는 모듈이 아니라 일반 메뉴 패키지 `@ap/menu-topview`(`menus/tools/topview`)이며, `@eqv/*`는 workspace 패키지 `packages/eqv/*`다([ADR-0132](../adr/0132-eqv-merges-into-platform.md), 옛 절차는 [EV ADR-0014](../adr/history/eqv/0014-eqv-release-tarballs.md), 통합 문서 [INTEGRATION](../design/features/equipment-visualization/INTEGRATION.md)). 모듈은 자기 패키지 루트 안의 상대 import만 쓴다(패키지 이름 접두사와 무관). 열린 어휘(`<moduleId>:` 권한·그룹)와 등록 `mountModule`은 Kernel이 소유한다. 모듈 id는 플랫폼 권한 네임스페이스(`KERNEL_PERMISSIONS`와 앱이 선언한 메뉴 권한의 `:` 앞)를 쓸 수 없고, 화면 id는 메뉴 id `<moduleId>:<screenId>`로 등록된다.
8. 어떤 플랫폼 패키지도 명시적 기능 패키지 집합(`tooling/eslint/src/feature-packages.js`의 다섯 identity)을 import하지 않는다(ADR-0046, #441 — 디자인 시스템은 `@ap/ui`로 옮겨 왔고 `src/ui`가 `@ap/ui`에 의존한다). primitive는 모든 플랫폼 코드에서 `@ap/ui`를 통해 쓴다(ADR-0011). **예외는 다리 하나다**(ADR-0071, ADR-0081): `@ap/feature-bridge`는 `@ap/feature-screens/global-screens/core`만 import하고(프리셋 `featureBridgePreset`, 슬롯이 lazy로 여는 `src/pages/`만 선언된 화면·`global-screens/saved-views` 진입점도), 다리 메뉴(`@ap/menu-my-activity`와 위 기능 메뉴)는 정확한 기능 진입(`global-screens`·`global-screens/core`, 이후 `operator-screens/<entry>`)과 `@ap/feature-bridge` root를 import한다(프리셋 `featureBridgeMenuPreset`; 테스트 전용 `@ap/feature-bridge/testing`은 다리 메뉴의 테스트·`test-support` 파일만, `@ap/kernel/testing`은 `featureBridgePreset` 프리셋에서 `src/testing.tsx` 한 파일만 더 import한다). 다른 기능 패키지 경로와 다른 메뉴·층은 그대로 막힌다. 영구 로드 코드(루트·슬롯)가 화면 배럴을 들이지 않는 것과 진입점의 import 그래프(라우터·로그인 셸·`@/lib/api` 배럴 없음, 네트워크 호출은 `client.ts` 하나)는 `packages/feature/bridge/src/__tests__/feature-entry-graph.node.test.ts`가 고정한다.
   - 다리의 `src/feature/FeatureBridge.tsx`는 [§22 복귀 안내](../contract/22-equipment-selection-notices.md)를 Kernel의 주소 상태 허용 규칙과 함께 적용하기 위해 `@ap/kernel/host`를 import할 수 있다.
9. **실어댑터** `http-adapter`는 `contracts`만 import한다(React 없음). 이를 이 저장소 안에서 import할 수 있는 곳은 앱의 운영 조립 `apps/platform-web/src/real/**`(와 그 테스트)뿐이고, `main.tsx`·`src/dev/**`·그 밖의 앱 파일·다른 패키지·메뉴는 `tooling/eslint`가 막는다(#154). 저장소 밖 조립은 릴리스 tarball의 `@ap/http-adapter`를 자기 운영 조립에서 import한다([Host 조립 계약](../design/host-entry-contract.md) §3, §10). 플랫폼 밖 예외는 플랫폼 API 테스트 코드 하나다([ADR-0073](../adr/0073-feedbackops-backend-tests-may-import-conformance-and-http-adapter.md), #674) — 기능 런타임 코드는 `tooling/architecture/check-boundaries.mjs` 규칙 11이 막는다.
10. **`contract-schemas`**는 런타임에 `zod`만 쓴다(`@ap/*`·React import는 `tooling/eslint`의 `contractSchemas` 프리셋이 막고, `zod` 밖의 외부 의존은 manifest와 리뷰가 지킨다). 테스트 파일만 `@ap/contracts`(와 `vocab.json`)를 읽어 손으로 쓴 타입과 비교한다. 코어 서버 `@ap/platform-api`는 새 포트 와이어 검증에 직접 import할 수 있다(ADR-0097). SDK 배포 대상은 늘리지 않는다.
    - **서버용 잎(subpath)**: 코어 서버는 `@ap/contracts`를 런타임에 import하지 못하므로, 계약 함수를 그대로 써야 할 때는 `@ap/contract-schemas`가 계약 원본을 컴파일해 내보내는 서버용 subpath를 import하고 규칙의 복사본을 두지 않는다. 이 경계는 `@ap/contracts`의 런타임 의존이나 SDK 배포 대상을 늘리지 않는다. 현재 잎 목록·import 제약·빌드 규칙: [`packages/sdk/contract-schemas/AGENTS.md`](../../packages/sdk/contract-schemas/AGENTS.md#editing-schemas).
11. **저장소 밖 메뉴 패키지**(Decided 2026-11-11, [ADR-0142](../adr/0142-out-of-repo-menu-package-and-host-module-split.md))는 사내 조립 저장소([ADR-0141](../adr/0141-in-house-assembly-in-separate-repository.md))가 가지는, SDK로 만드는 메뉴 패키지다. 자체 UI 제품이 올리는 규칙 7의 모듈 패키지와 다른 범주이며, 둘은 용도로 나눈다. 규칙은 이 저장소의 `menus/*/*`와 같고 저장소 밖이라는 점만 더한다.
   - **import 범위:** `@ap/contracts`, `@ap/kernel`, `@ap/components`, `@ap/ui`만 쓴다(위 `@ap/menu-<group>` 행의 «의존 가능»과 같다). 규칙 1·2·8이 그대로 적용되어 `@ap/shell`, 다른 `menu-*`, 기능 패키지, `platform/*`, `@ap/feature-bridge`는 import하지 않는다. `@ap/mock-server`는 그 패키지의 `src/mock/**`에서만 쓴다(규칙 3).
   - **`MenuMeta` 범위:** 패키지는 자기 `MenuMeta`와 조회 선언만 낸다. 업무 시스템(`Space`)·그룹의 배치와 권한 어휘 선언은 조립자의 몫이고 패키지가 정하지 않는다([ADR-0072](../adr/0072-open-menu-vocabulary-app-declared-branded-ids.md)). 메뉴 권한 선언은 부여가 아니다: 실서버에서 누구에게 주어지는지는 서버가 정한다([SDK 외부 확장 설계](../design/sdk-external-extension.md) §5의 P5, [#1087](https://github.com/hjung3113/analytics-platform/issues/1087)). 같은 id를 두 번 등록하면 `createRegistry`가 거부한다.
   - **lint 프리셋 배포:** 규칙 1–3·8을 강제하는 경계 lint 프리셋(`tooling/eslint`)이 소비자 쪽에서 돌아야 한다. 배포 방법은 아직 정하지 않았다([ADR-0142](../adr/0142-out-of-repo-menu-package-and-host-module-split.md) Deferred, 조립 시험 노드가 정한다). `pnpm gen:menu`는 지금 저장소 안에서만 돈다.
   - **CSS:** 소스 클래스만 내고 토큰을 정의하지 않는다([Host 조립 계약](../design/host-entry-contract.md) §6).
   - **버전:** 형제 `@ap/*`는 정확 버전 peer로 쓰고 같은 릴리스 열차만 지원한다([ADR-0143](../adr/0143-release-units-and-compatibility-train.md)).
12. **Host 조립 패키지** `@ap/app-host`([ADR-0141](../adr/0141-in-house-assembly-in-separate-repository.md), #1702)는 `@ap/contracts`, `@ap/kernel`(+`@ap/kernel/host`), `@ap/components`, `@ap/ui`, `@ap/shell`만 import한다(`tooling/eslint`의 `appHost` 허용 목록 프리셋). `@ap/feature-bridge`, `@ap/menu-*`, `@eqv/*`, `@ap/mock-server`, `@ap/http-adapter`와 `platform/*`는 조립자가 주입하는 쪽이라 import하지 않는다. `@ap/app-host`를 import하는 곳은 `apps/*`와 저장소 밖 조립뿐이며 다른 패키지는 lint가 막는다.

## 4. Kernel 포트: `PlatformAdapter`

포트 타입과 입출력 DTO는 `@ap/contracts`에 둔다. `mock-server`(허용 의존: `contracts`뿐)가 이를 구현하고, Kernel은 소비만 한다. 포트가 Kernel에 있으면 구현체가 Kernel을 import해야 해 §3 규칙과 충돌한다. 포트는 함수 시그니처뿐이라 React·DOM 의존이 없다. 멤버 목록의 원본은 `packages/sdk/contracts/src/adapter/adapter.ts`, 메서드별 규칙은 [실서버 연결 체크리스트](real-server-checklist.md) §2, HTTP 매핑은 [전송 형식 초안](http-adapter-contract.md) §1이다. 필드명은 Candidate다.

- **포트에 두는 것과 메뉴 엔드포인트로 두는 것(2026-10-01, 메뉴 조회 포트 #100):** 포트 메서드는 ① Kernel·셸이 직접 부르고 메뉴 어휘가 없거나(세션·Scope·Context 선택지·활용률·오류 보고·주석) ② 권한·감사처럼 Kernel 책임 저장소를 읽는 것(`accessDirectory`·`auditTrail`·`entityAudit`)만이다. 메뉴의 데이터 조회는 메서드를 늘리지 않고 범용 `menuQuery` 하나로 보낸다 — 메뉴가 `src/endpoints.ts`에 선언하고 서버는 요청이 아니라 자기 선언 사본으로 판정한다(06 §5 "조회 엔드포인트"). 이 기준으로 VOC 두 메서드(`myVocHistory`·`mySurveyHistory`)는 #131에서 포트에서 빠져 `@ap/menu-notice-voc` 엔드포인트가 됐다. 결정 기록은 [ADR-0019](../adr/0019-menu-query-endpoint-declaration.md). 실서버가 지킬 것과 적합성 묶음 실행 방법은 [실서버 연결 체크리스트](real-server-checklist.md).
- **쓰기는 동작 선언 + 범용 `menuAction` 하나(2026-10-20, [ADR-0054](../adr/0054-write-port-declared-actions-idempotency-version.md), #501):** 메뉴의 서버 쓰기도 포트 메서드를 늘리지 않는다. 메뉴가 `ActionSpec`을 선언하고(`packages/sdk/contracts/src/adapter/action.ts`) 서버는 자기 선언 사본으로 판정한다. 판정 순서·등록 검증·적합성은 [실서버 연결 체크리스트](real-server-checklist.md) §3·§4. 주석 저장·삭제는 이번에 옮기지 않았다(ADR-0054 결과).
- **엔드포인트 선언의 한도(`limits`, #175):** `maxHours`(적용 기간 상한), `maxRows`(결과 전체 행 상한), `maxEquipment`(고른 설비 수와 해석 설비 수의 상한, #4057). 기준·판정 순서·등록 검증은 [실서버 연결 체크리스트](real-server-checklist.md) §3, 적합성 검사는 §4.
- **세션형 데이터는 동기 스냅샷 + `subscribe`:** 셸이 로딩 공백 없이 그려지도록 `session()`·`publishedMetrics()`는 동기로 둔다. 실서버 어댑터는 Provider를 마운트하기 전에 세션을 받아 둔다(부트스트랩). 요청마다 달라지는 검증(`validateScope`, `evaluateSelection`)만 비동기다.

- **사용자 설정·사람 조회·공지 포트(2026-10-28, [ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md), #1103):** `readPreferences`·`patchPreferences`·`importPreferences`(세션 사용자의 서버 설정, 키 패치·1회 원자 가져오기), `lookupPeople`(정확한 id → `GroupMember[]`), `listNotices`·`saveNotice`·`deleteNotice`(플랫폼 공지 관리 — ADR-0066의 공통 어댑터 책임이라 위 "메뉴 어휘 없음" 기준의 명시된 예외, Home 배너는 `home.notices` 메뉴 조회로 남는다)가 필수 어댑터 멤버다. 입출력 DTO는 `@ap/contracts`(`service-ports.ts`)의 손으로 쓴 타입이고 런타임 스키마·JSON Schema 산출물은 `@ap/contract-schemas`가 가진다(서버가 직접 import, [ADR-0097](../adr/0097-platform-features-and-role-based-names.md)). `defaultRangeTo()`는 `string | null`이다(기준점 없음). mock·HTTP 어댑터·적합성이 구현하고 서버 모듈은 #1104–#1106이 만든다. **선택** 멤버는 `uploadFile?`(범용 파일 올리기, #1741·[ADR-0140](../adr/0140-generic-file-upload-port.md))와 `fileDownloadHref?`(저장된 파일의 내려받기 링크, #3808, HTTP 어댑터만 구현)다. 없는 어댑터는 그대로 동작하고, 있으면 mock·HTTP 어댑터·적합성이 같은 규칙으로 구현한다.
- 역할 전환과 응답 시나리오 시뮬레이터(`setRole`, `setScenario`)는 **실서버에 없는 개발 기능**이다. `Platform` 컨텍스트에서 빼고 `apps/platform-web`의 dev 도구가 레일 아래 `topBarTools` 슬롯에 붙인다. 운영 빌드에는 포함하지 않는다 — mock 조립(`src/dev/mock-assembly.tsx`)이 `topBarTools`로 넘기고, 운영 빌드는 그 조립을 쓰지 않으며 빌드 단계 그래프 검사가 막는다(#153, ADR-0009).
- **무효화 계약 보존:** 현재 `usePlatformQuery`는 결과 identity에 `role`·`scenario`를 넣어, 전환 즉시 이전 결과를 숨기고 재조회한다. 분리 후에는 dev 도구가 mock 어댑터의 상태를 바꾸고 어댑터가 `subscribe` 리스너를 호출한다. Kernel은 알림을 받으면 ① `session()`을 다시 읽고 ② 세션 객체가 바뀌었으면 현재 Scope를 재검증하고 ③ revision을 올린다(시나리오처럼 세션이 그대로인 변경은 ③만). `usePlatformQuery`의 identity는 `[revision, user 식별자, 전역 Context, page 입력]`이 되어 지금과 같은 시점에 이전 결과를 숨긴다. 실서버에서는 재로그인·권한 변경 알림이 같은 경로를 탄다. 검증: 역할·시나리오 전환 직후 이전 결과가 한 프레임도 보이지 않을 것(`kernel/adapter.test.tsx`).
- listAxisOptions·searchEquipment·resolveSelection은 필수 어댑터 멤버다. 외부 어댑터도 구현해야 한다. 의미·오류·페이징·Kernel 훅/화면 캐시 원본은 [06 §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)다. contextOptions·evaluateSelection은 deprecated 호환 포트로 남는다.
- `matchesCondition` 같은 조건 판정은 서버 책임이다. 셸은 조건·방·Selection이 바뀔 때 `evaluateSelection`을 다시 호출하고 결과(후보, 조건 결과 개수, 조건 밖 선택)만 표시한다. 이전 요청 결과를 새 결과로 보이지 않는 요청 수명주기는 `usePlatformQuery`와 같은 규칙을 따른다.

## 5. 메뉴 패키지 계약과 템플릿

메뉴 패키지 하나의 모양(생성기 `pnpm gen:menu <group>`이 만드는 것; 플랫폼 기능은 `menus/<space>/<group>/` 대신 `platform/<group>/`이고 안은 같다):

```text
menus/<space>/<group>/
  package.json          # name: @ap/menu-<group>, exports: "." (+ 클래스를 쓰면 "./styles.css")
  tsconfig.json         # @ap/tsconfig/base.json extends
  eslint.config.js      # @ap/eslint-config menu 프리셋 한 줄
  vitest.config.ts      # node 환경
  .gen-menu.json        # 생성기 입력값 — --remove가 이 값으로 파일을 재렌더링해 대조한다
  src/
    index.ts            # export const manifests: MenuEntry[] (manifest만, 화면·데이터 재export 금지 — lazy 유지)
    styles.css          # Tailwind 클래스를 쓰는 패키지만: @source "./"; 앱 src/style.css가 import
    endpoints.ts        # 조회 선언(defineEndpoint: 권한·적용 Context·kind·한도) + 클라이언트 타입·표시 상수. 화면과 서버가 함께 쓰는 순수 코덱도 여기
    mock/index.ts       # 서버 쪽 핸들러(defineMockEndpoint) — package.json "./mock", 앱 mock 조립 src/dev/mock-assembly.tsx만 import(운영 빌드 제외, #153). 실서버로 갈 때 HTTP 쪽이 이 자리를 맡는다
    mock/index.test.ts  # 인라인 MenuMeta로 createMockAdapter 등록 규칙과 menuQuery 스모크
    pages/<Page>.tsx    # PlatformPage 위에 archetype 하나, 조회는 useMenuQuery/useMenuFetch만
    manifest.test.ts    # createRegistry fixture 검증 1개 + 엔드포인트 소유(id 접두사·menuId) 검사
    components/         # 이후 Domain Component(06 §13)가 가는 곳 — 생성기 출력이 아니다
```

생성기는 한 번에 스켈레톤 하나를 만든다 — manifest 1개, archetype은 manifest의 `pageType`(다섯 중 선택), `endpoints.ts`·`mock/`(표본 엔드포인트 1개)·테스트 — 그리고 앱의 마커 영역에 연결 다섯 줄(`menus.ts` import·spread, `style.css` `@import`, `src/dev/mock-assembly.tsx`의 `/mock` import·`MOCK_ENDPOINTS` spread, #153)과 앱 `package.json` 의존 1줄을 추가한다(#126). 앱의 `GROUPS`는 편집하지 않는다(사람이 먼저 행을 추가한다. 그룹 id 목록은 앱의 선언이고 `@ap/contracts`는 고치지 않는다, ADR-0072).

`manifests`의 각 항목은 `kernel`의 `MenuEntry`(= `contracts`의 `MenuMeta` + `icon` + `component`, 06 §5 선언)이고, 화면은 `component: lazy(() => import('./pages/X'))`로 지연 로드한다. 앱이 그 메뉴 주소로 시작할 때 화면 코드를 세션 확인과 함께 받으려면 같은 `import`를 `preload: () => [loadScreen()]`처럼 배열로도 선언한다([§5](../contract/kernel/05-00-menu-extension-contract.md)). 패널 작업 공간과 차트로 시작하는 화면은 `@ap/components`의 `...preloadWorkspaceEngines()`를 배열에 더한다. 앱은 다음처럼 조립한다.

```ts
// apps/platform-web
const registry = createRegistry({ spaces: SPACES, groups: GROUPS, menus: [...home.manifests, ...equipment.manifests, ...], platformHomeMenuId: 'home' });
```

`createRegistry`가 검증할 것(현재 코드는 일부를 런타임에만 암묵적으로 가정):

- 메뉴 `id` 중복 없음, `parent`가 존재하는 메뉴를 가리킴
- **route 충돌 없음:** 다른 메뉴의 정규 경로를 가로채는 패턴은 거부하며, 허용되는 별칭 중첩은 정적 세그먼트 우선으로 맞춘다. 상세 계약은 [06 §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate).
- 그룹마다 `primary` 정확히 하나(06 §5)
- `pageKeys`가 전역 Context 키와 겹치지 않음(06 §6.1)
- **공간:** 검증 규칙은 [06 §9.1](../contract/kernel/09-information-architecture.md#91-업무-시스템-decided)과 [`packages/sdk/kernel/src/registry/registry.ts`](../../packages/sdk/kernel/src/registry/registry.ts)가 소유한다. 전역 유틸리티 그룹은 `space: null`이고, 그 외에는 등록된 공간만 허용한다.

생성기는 manifest 뼈대, `pageType`별 06 §12 슬롯 뼈대(화면 슬롯은 12.6), 조회 선언·mock 핸들러, 테스트를 만들고 앱 등록 목록에 연결한다. 메뉴 템플릿이 Sidebar·Breadcrumb·권한 숨김을 직접 구현하지 못하게 하는 것은 06 §5 "금지" 목록을 lint로 옮겨 막는다(§6).

## 6. 경계 강제와 도구

| 항목 | 제안 | 비고 |
| --- | --- | --- |
| 패키지 관리 | pnpm workspace + Turborepo | 버전의 원본은 루트 `packageManager`·`turbo.json` |
| 내부 패키지 빌드 | 빌드 없이 TS 소스를 `exports`로 노출, 앱의 Vite가 번들 | 패키지별 `tsc --noEmit`으로 타입 경계 검사 |
| 경계 검사 | ESLint `no-restricted-imports` + 계약 규칙 — `tooling/eslint`(`@ap/eslint-config`)의 레이어별 프리셋을 각 패키지 `eslint.config.js`가 한 줄로 가져다 쓴다 | §3 규칙 1–4를 패키지별 설정으로. 규칙·프리셋 원본은 `tooling/eslint/src/` |
| 계약 lint | URL 직접 조립 금지(`?`/`&` 문자열 조합 대신 `linkTo`/`buildQuery`), `window.location` 직접 쓰기 금지, 메뉴 코드에서 `localStorage` 금지 | 인터뷰 기록의 "URL 직접 조립 금지 lint" |
| 테스트 | Vitest를 패키지별로. 층을 넘는 테스트는 위층(메뉴 또는 앱)의 통합 테스트로 둔다(§3 규칙 6) | `pnpm --filter <패키지> test`로 좁혀 돌린다 |
| CI | `.github/workflows/ci.yml`이 루트 lint/typecheck/build와 test를 병렬 Job으로 실행하고 기능 static 추가 게이트·격리 통합을 필수 workspace 상태에 합친다. `Platform static`은 non-docs-only PR(검증된 이벤트 head detached worktree)과 main push·dispatch(체크아웃된 SHA)에서 설치 전에 Node 내장만으로 단일 프로세스 `Architecture gate (verified head)`(`tooling/architecture/check-gate.mjs`; head 출처를 확인하고 정책 파일이 새로 허용하는 항목을 job summary에 적으며 종료 코드 `0/1/2`만 반환)를 실행하고, 설치 후에는 독립된 guard 검사들을 `.github/scripts/side-by-side.mjs`로 병렬 실행한 뒤 시간 민감·untracked 충돌 검사(`late-timers-setup.test.mjs`·`perf/*.test.mjs`)를 순차 실행하고, 이어서 테스트 수 ratchet(`test-count.mjs`)을 별도 단계로 실행한 뒤 `pnpm lint`와 `Server boundary fixtures`(`check-boundaries.test.mjs`·`owners.test.mjs`·`gen-menu.test.mjs`, `ARCH_SELF_TESTS != 'false'`일 때)를 병렬 실행한다. `Additional feature static gates`(`gate.sh static-extra`)는 `Platform typecheck` job이 타입 검사 뒤에 실행하며, 타입 검사가 실패해도 돈다(#4917). 백업·복구·업그레이드 스크립트 시험 12개(`ops/platform-api/scripts/backup/*.test.mjs`)는 `@ap/platform-api-ops#test`로 옮겨 `Platform test` shard 4에서 Turbo 캐시와 `passed-tasks` 해시 목록을 탄다(#5083). 각 테스트 파일은 `installation-files.json`에 명시된 설치 파일을 전용 임시 디렉터리로 복사해 실행과 읽기에 사용한다. 목록의 운영 가이드 두 개는 Markdown만 변경해도 이 시험을 실행한다. 게이트 자체 시험(`check-gate.test.mjs`와 `Server boundary fixtures`)은 push·dispatch에서 항상, PR에서는 `changes` job의 `arch` 출력이 `false`가 아닐 때만 돈다. 실제 경계 검사(`check-boundaries.mjs`, 규칙 1–17)는 non-docs-only PR마다 돈다. 네 root graph는 각 manifest의 작업과 `@ap/ui#typecheck`를 포함해야 한다(`check-platform-turbo-scope.mjs`, `--self-test`). ops `feature:*`는 정확한 네 leaf 필터로만 집계하고 root 작업명으로 turbo를 다시 실행하지 않는다. Platform static은 mock build → lazy 검사 → SDK API → 운영 graph/강제 mock 실패 guard → DB-free `build:real-prod` 성공 검사 순서로 실행한다. SDK 릴리스 tarball·외부 소비자·부정 검사와 시작 키트 자산 생성·unpack·오프라인 검사(`sdk-kit.mjs`, #1790)는 main push에서 Docker를 쓸 수 있는 `Static report`, dispatch와 `sdk`가 `false`가 아닌 PR에서 `Platform static`의 SDK API 다음에 실행한다. PR과 dispatch의 결과는 필수 workspace 상태에 합치고, main push의 실패는 실행 전체와 실패 요약에 나타난다. 별도 `SDK upgrade gate`는 같은 이벤트에서 직전 릴리스와의 왕복을 검사하며, main push·dispatch의 시작 키트 브라우저 검사가 이 job의 현재 SDK tarball을 함께 사용한다. 이 job의 결과와 push·dispatch의 조건부 upgrade self-test 결과는 필수 E2E 상태에 합친다. 앱 번들에 들어가는 파일을 바꾼 PR(`changes` job의 `bundle` 출력이 `false`가 아닐 때)은 마지막에 타입 검사 없이 real 번들만 만들어(`check:start-size`) 시작 스크립트의 크기를 검사하고(#4665), 그 번들에 소스맵이나 허용하지 않은 바깥 주소가 없는지 본다(`web-image-output-check.mjs --dir`, #5083). 변경 파일 Biome(`FEATURE_BIOME_SCOPE` 범위)·경계(`tooling/architecture/check-boundaries.mjs`)는 비캐시 ops lint leaf가, platform-api·feature-shared·feature-ui·feature-screens는 패키지 ESLint leaf가 수행한다. PR base SHA/push before SHA와 전체 이력을 제공하고 기준이 없으면 실패한다. 정적 추가 검사는 integration runner guard·migration drift·FE typecheck이며 backend 통합/conformance는 폐기 가능한 Postgres16+pgvector에서 실행한다. 백엔드 통합은 문서만 바꾼 PR(`code=false`)과, PR 변경 범위 또는 마지막 green main과 push SHA 사이에 서버 입력 변경이 없을 때만 생략한다. 기준이나 범위를 알 수 없으면 실행하며 수동 실행에서도 항상 실행한다(#5083). 다른 검사의 docs-only 생략, classifier fail-safe, full=true cold/all, main push만 `.turbo/cache` 저장(`Platform typecheck`·`Platform test`는 캐시 파일 대신 통과한 `test`·`typecheck` 작업 해시 목록 JSON만 main 캐시와 같은 저장소 PR 3일 아티팩트로 넘겨 같은 작업·해시를 건너뛴다, #5083), E2E selector와 필수 check 이름은 유지한다. | 자세한 명령과 중간 Biome/ESLint 경계는 [repository-layout](repository-layout.md#설치와-검증). ESLint 전환 #1102는 a(platform-api·feature-shared·feature-ui)와 b(feature-screens) 모두 완료 |

**FE→BE 경로 검사 (#5083).** 정방향 프록시 검사와 역방향 등록 검사는 `@ap/platform-web#test`의 Platform test shard 1에서 실행한다. 이 작업의 Turbo 입력에 기능 화면 소스와 API 라우트 소스가 모두 포함된다. 서버 통합 입력을 계산할 때 워크스페이스 그래프의 ESLint 프리셋 devDependency는 건너뛴다. 프리셋은 lint에서만 불러온다.

**lint 도구 — ESLint (Decided, §8 #4):** 경계 규칙과 URL 조립 금지 같은 커스텀 AST 규칙이 필요해 ESLint를 택했다(Biome 플러그인 GritQL은 이런 규칙에 제한적). `tooling/eslint`(`@ap/eslint-config`)의 층별 preset으로 구현했다. 문법 기반이라 변수에 담아 조립한 URL, computed 속성(`window['localStorage']`), optional chaining 호출 같은 우회는 잡지 않는다 — 규칙이 허용한다는 뜻이 아니다.

**기능 패키지 lint (#1102 a·b):** `@ap/platform-api`·`@ap/feature-shared`·`src/ui`·`@ap/feature-screens`는 패키지 `lint`(`eslint . --max-warnings 0`)가 전체 소스(테스트·설정 포함, `dist`·`coverage` 같은 산출물 제외)를 검사한다. 루트 `pnpm lint`가 turbo로 이 leaf를 돈다. 프리셋은 `tooling/eslint/src/feature.js`의 `featureServerPreset`·`featureSharedPreset`·`featureUiPreset`와 screens용 `featureScreensPreset`(`featureUiPreset`와 같은 정확성·React·Hooks·접근성 규칙에 옛 Oxlint 패스가 검사하던 `no-restyle`·`require-static-classes`를 더하고 `src/ui` import도 컴포넌트로 읽는다. 또 브라우저 `crypto.randomUUID()` 호출을 막는다(`ap/no-browser-random-uuid`, #2017): 보안 컨텍스트가 아닌 HTTP에는 `crypto.randomUUID`가 없어 쓰기가 나가지 못한다. 전역 수신자(`crypto`·`globalThis.crypto`·`window.crypto`)의 호출만 보고하므로 기능 검사(`crypto.randomUUID === undefined`)와 노드 객체(`nodeCrypto.randomUUID()`)는 그대로 허용된다. 키는 `mintIdempotencyKey()`, 다른 id는 `randomUuidV4()`(`@/lib/api/idempotency`)를 쓴다. 컴포넌트를 정의하는 `featureUiPreset` 패키지만 이 둘을 끈다. 기능 전용, SDK·앱·메뉴·다리 프리셋은 읽지 않는다)이고 각 패키지 루트 `eslint.config.js`가 한 줄로 가져온다. SDK/브라우저 import 허용 목록은 적용하지 않으며 서버·공유 경계는 기존 AST 검사(`tooling/architecture/check-boundaries.mjs`)가 계속 원본이다. 그 검사는 정확한 패키지 루트 `eslint.config.js`(네 패키지)만 devDependency `@ap/eslint-config`를 import하도록 허용한다(런타임 파일·중첩 파일·부분 경로·다른 `@ap/*`는 계속 금지). 남은 Biome 범위는 기능 문서 루트(`FEATURE_DOCS`), `ops/platform-api`, `tooling/architecture`(`FEATURE_BIOME_SCOPE`)뿐이고 Oxlint 디자인 패스는 없어졌다(`ops` `lint:design`·`.oxlintrc.json` 삭제, 규칙은 위 프리셋이 ESLint로 검사). `packages/feature/screens`의 `lint`는 `src`뿐 아니라 패키지 전체의 TS/TSX/JS 소스·테스트·설정 파일을 검사한다. `react`·`jsx-a11y` 플러그인의 ESLint 피어 범위는 9까지라 `@eslint/compat`의 `fixupPluginRules`로 감싸 ESLint 10에서 돌린다(`tooling/eslint/src/feature.test.ts`가 선택 규칙의 실행을 고정, 루트 피어 정책은 바꾸지 않음). `featureServerPreset`만 타입 정보로 `@typescript-eslint/no-floating-promises`를 검사한다(#1972): `src`의 테스트가 아닌 소스만, 패키지 `tsconfig.json`의 project service로 읽는다. 그래서 `@ap/platform-api` lint는 타입 없는 실행보다 약 2.5배 걸린다. 없는 경로에 텍스트를 넣어 검사하는 테스트만 `featureServerUntypedPreset`을 쓴다.

**union의 switch 분기 검사 (#4032 L2a):** 루트 `pnpm lint`는 워크스페이스 ESLint 프리셋의 `src` 프로덕션 TypeScript에서 `switch`의 union 멤버에 대응하는 `case`를 요구한다. `default`가 있는 경우에도 빠진 멤버를 보고하며, 런타임 입력을 처리할 `default`는 둘 수 있다. 이 규칙은 저장된 파일에서 `switch` 키워드나 등록된 예외가 있을 때 프로젝트 타입 정보를 읽는다. [축소 전용 목록](../../tooling/eslint/src/switch-exhaustiveness-exceptions.js)은 다른 작업이 소유한 파일의 저장소 상대 경로와 사유를 기록한다. 등록된 파일의 누락은 파일 단위로 유예한다. 누락이 하나도 없거나 경로가 사라지면 lint가 만료된 예외를 보고한다. 해당 작업이 병합되면 빠진 분기를 채우고 그 PR에서 목록과 CI 시험의 기준에서 해당 경로를 함께 지운다.

옛 Biome·Oxlint 규칙이 ESLint의 어디로 갔는지와 엔진 차이는 [대응표](../../tooling/eslint/docs/biome-to-eslint.md)에 있다.

**SDK Storybook (#2828):** `tooling/storybook`(`@ap/storybook`, 개발 전용)은 SDK를 메뉴처럼 공개 진입점으로만 읽는다(`storybook` 프리셋의 메뉴 경계와 Kernel 시험 진입점). 표준 시험 파일은 메뉴 시험과 동일한 공개 시험 진입점 `@ap/kernel/testing`, `@ap/components/testing`, `@ap/components/testing/engines`를 읽을 수 있다. 상태 모음의 `CommandPaletteHostPreview.tsx` 한 파일은 셸 팔레트와 이탈 확인을 재현하기 위해 공개 진입점 `@ap/shell`과 `@ap/kernel/host`도 읽는다. 실행은 `pnpm --filter @ap/storybook storybook`(:6006), 정적 빌드는 `pnpm --filter @ap/storybook build-storybook`. PR CI는 기타 패키지 시험 샤드에서 Storybook의 Vitest 시험을 실행한다. 정적 빌드에는 별도 명령을 사용하며, main push(경로 필터)와 수동 실행 때 `pages.yml`이 `site/published-intro.json`이 가리키는 소개 사이트 보관본 옆 `/storybook/`으로 배포한다(다시 게시하는 방법은 [`site/AGENTS.md`](../../site/AGENTS.md)의 Publishing 절). **원본은 하나다:** 기초 페이지는 `theme-tokens.json`·`tokens.css`·`platform-tokens.css`·`index.css`의 `t-*` 역할과 `DESIGN.md`를 빌드 때 읽어 그리고(`.storybook/design-sources.ts`), Props 표는 SDK 소스의 TS 타입에서, 사용 지침은 `DESIGN.md`·`docs/contract/components.md` 문장을 찾아 인용한다. 규칙·값을 story에 옮겨 적지 않는다. 인용한 문장이 원문에서 사라지면 문서 페이지가 빨간 경고로 보인다.

## 8. 결정 (Decided, 2026-09-26)

| # | 항목 | 결정 | 이유 |
| --- | --- | --- | --- |
| 1 | 패키지 구성·의존 방향 | §3 그대로 | 현재 폴더 구조와 거의 일치해 이동 비용이 적고, `contracts` 분리로 향후 백엔드와 계약 공유 가능 |
| 2 | 메뉴 패키지 단위 | **그룹 단위** (`menu-analytics`에 생산성 개요·사이클타임·실행 상세) | 같은 그룹 안 목록→상세 import가 자연스럽고, 사이드바 그룹(06 §9)·소유 단위와 일치. 커지면 그때 분할 |
| 3 | 프로토타입 처리 | `archive/platform-app` → `apps/platform-web`으로 **`git mv`**(`archive/`는 #1787에서 삭제) | 이력·리뷰 보고서 연결 유지, 코드 두 벌 방지 |
| 4 | lint 도구 | **ESLint** | 경계·URL 조립 금지 같은 커스텀 규칙이 목적. `platform-api`·`feature-shared`·`feature-ui`는 ESLint 전체 소스 lint(#1102 a 완료), `feature-screens`도 같은 방식으로 전환했다(#1102 b 완료). 루트 lint의 ops leaf는 경계와 문서·ops 범위의 변경 파일 Biome allowlist만 수행한다. 하나의 workspace다 |
| 5 | 이름 | 접두사 `@ap/`, 메뉴 폴더 `menus/<space>/<group>/`, 플랫폼 기능 폴더 `platform/<feature>/` | 업무 시스템 메뉴의 공간 소속은 폴더가 원본이며 선언과 일치하는지 검사([ADR-0031](../adr/0031-menu-folders-by-space.md)). 플랫폼 기능의 공간은 `GROUPS`만 정한다([ADR-0097](../adr/0097-platform-features-and-role-based-names.md)) |

**`@ap/`는 임시 접두사다.** 회사 시스템 이름이 정해지면 일괄 변경한다. 변경 비용을 낮게 유지하려고 다음을 지킨다.

- 접두사는 `package.json` 이름·의존성, import 문, lint 경계 설정과 생성기 설정의 상수 한 곳에만 쓴다. 생성기 상수는 `tooling/gen-menu/src/prefix.ts`에 있다.
- localStorage 키·이벤트 이름 등 런타임 문자열에 접두사를 넣지 않는다.
- 변경 절차: 문자열 일괄 치환 → `pnpm install`(lockfile 재생성) → typecheck·test·build.

기능 다리는 `@/` 별칭과 패키지 밖 상대 경로를 사용하지 않는다. nav count 읽기와 캐시 키는 `/global-screens/core`, 저장된 보기 API·검색 변환은 lazy `/global-screens/saved-views`로 가져온다. 경계 lint는 정적·동적 별칭 import와 상대 경로 탈출을 거부하고, 진입 그래프 검사도 별칭과 탈출 경로를 검사한다. 다리가 도달하는 feature-screens 소스는 패키지 내부 상대 import를 써서 소비자의 tsconfig 별칭 설정 없이도 타입 검사를 할 수 있다.
