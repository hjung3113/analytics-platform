# Developer Academy — 실제 플랫폼 코드로 공부하기

## 시작하기

목표는 모든 코드를 외우는 것이 아니라 **기능을 추적하고, 변경의 범위를 판단하고, 장애 위치를 좁히는 것**이다. SQL·ETL·객체지향 설계 경험은 활용하고, React·TypeScript·웹 실행 흐름은 실제 기능을 읽으면서 익힌다.

저장소 루트에서 Claude Code, OpenCode 또는 공유 스킬을 읽을 수 있는 에이전트를 열고 다음처럼 요청한다.

> codebase-tutor 스킬을 읽고 Developer Academy 레벨 1을 시작해 줘. 한 번에 하나의 질문만 하고 실제 코드 근거로 설명해 줘. 코드는 수정하지 마.

공유 스킬: [codebase-tutor](../../.agents/skills/codebase-tutor/SKILL.md). 스킬이 자동 탐지되지 않으면 이 파일을 직접 읽도록 한다. 학습 세션은 읽기 전용이다. 실습·설치·실행·파일 저장은 따로 요청한다.

## 1. 플랫폼 지도

[저장소 구조](../integration/repository-layout.md)와 [패키지 경계](../integration/platform-packages.md)를 먼저 읽는다. 아래는 코드와 계약을 읽기 위한 지도이지 하나의 실제 호출 스택은 아니다.

| 계층 | 실제 경로 | 책임 |
| --- | --- | --- |
| App | [apps/platform-web](../../apps/platform-web/README.md) | 메뉴와 adapter를 조립하고 앱을 시작 |
| Menu consumer | [menus](../../menus/AGENTS.md), [platform](../../platform/AGENTS.md) | 업무/플랫폼 기능의 화면, 조회 및 패널 선언 |
| Shell / UI / Components | [sdk](../../packages/sdk/AGENTS.md) | 앱 프레임, 공통 컴포넌트 및 차트 |
| Kernel | [kernel](../../packages/sdk/kernel/AGENTS.md) | Registry, Context, Scope, URL 및 조회 수명주기 |
| Contracts | [contracts](../../packages/sdk/contracts/README.md) | 타입 및 공개 계약 |
| Host | [http-adapter](../../packages/host/http-adapter/AGENTS.md), [mock-server](../../packages/host/mock-server/AGENTS.md) | 실 HTTP 전송 또는 모의 응답 |
| Core server | [apps/platform-api](../../apps/platform-api/README.md) | Fastify/TypeScript 서버, 공통 기능·API 및 DB 경계 |
| Tests | [apps/platform-e2e](../../apps/platform-e2e/AGENTS.md), 각 패키지 테스트 | 동작·계약 검증 |

Fastify는 현재 저장소의 코어 서버다. 분석용 FastAPI 실서버 경계는 별도로 [백엔드 설계](../architecture/backend-stack.md)와 [실서버 연결 체크리스트](../integration/real-server-checklist.md)를 읽는다. mock 구현으로 실제 사내 SQL이나 배포 구조를 단정하지 않는다.

```mermaid
flowchart TD
  A["App / Registry"] --> M["Menu consumer"]
  M --> C["SDK Components"]
  M --> K["Kernel query / Context"]
  K --> P["PlatformAdapter contract"]
  P --> Mock["Mock adapter"]
  P --> Http["HTTP adapter"]
  Http --> Server["Real API boundary"]
  Server --> DB["DB / analysis source (verify deployment)"]
```

## 2. 커리큘럼

한 레벨의 목표를 실제로 설명하거나 새 사례에 적용한 뒤 다음 레벨로 간다. 언어 문법을 별도 교재 전체로 공부하지 않는다.

| 레벨 | 학습 주제 | 실습 / 통과 기준 |
| --- | --- | --- |
| 1 | 모노레포, App·Menu·SDK·Host 책임 | HW Time 메뉴 등록에서 페이지까지 경로를 직접 찾고 역할 구분 |
| 2 | TS 타입, import/export, JSX, Props | 페이지에 입력되는 값과 반환되는 UI 설명, 작은 표시 변경 위치 찾기 |
| 3 | React 상태, hook, effect, 렌더링 | 필터 변경 전후 상태·URL·파생 값과 재렌더링 예측 |
| 4 | 비동기, 조회 계약, Context, adapter | 한 endpoint의 입력·응답·오류·취소/새로고침 흐름 추적 |
| 5 | 공통 UI·차트·패널 | 한 메뉴의 옵션 변경과 여러 메뉴에 영향을 주는 SDK 변경 구분 |
| 6 | 디버깅·테스트 | mock의 빈 결과, 오류, 권한 거절을 구별하고 원인 경계 및 검증 계획 설명 |
| 7 | 변경 영향·설계 | 기능 요청을 허용/금지 경로, 유지할 계약, 회귀 테스트로 명세 |

## 3. 첫 코드 투어: HW Time

주제: **메뉴를 열면 어떤 코드가 화면을 만들고, 어디서 조회가 발생하는가?**

아래 경로와 심볼은 이 가이드 작성 시 확인한 출발점이다. 학습할 때 현재 커밋의 파일과 심볼을 다시 확인한다.

| 순서 | 파일 / 심볼 | 확인할 내용 |
| --- | --- | --- |
| 1 | [main.tsx](../../apps/platform-web/src/main.tsx) · `startAppHost` | 앱의 조립 및 시작; mock/real 선택 경계 |
| 2 | [menus.ts](../../apps/platform-web/src/menus.ts) · `startupDeclarations` | app이 메뉴 패키지 선언을 모아 전달 |
| 3 | [hw-time/src/index.ts](../../menus/mars/hw-time/src/index.ts) · `manifests` | route, permission, Context, 패널, lazy component 선언 |
| 4 | [HwTimePage.tsx](../../menus/mars/hw-time/src/HwTimePage.tsx) · `HwTimePage` | PlatformPage로 감싸고 AnalysisWorkspace 렌더링 |
| 5 | [AnalysisWorkspace.tsx](../../menus/mars/hw-time/src/pages/analysis/AnalysisWorkspace.tsx) · `MatrixSources` | 실제 `useMenuQuery(hwTimeOverview.matrix, ...)` 호출; enabled 조건 |
| 6 | [endpoints.ts](../../menus/mars/hw-time/src/endpoints.ts) · `hwTimeOverview` | 조회 계약의 입력과 결과 타입 |
| 7 | [query.ts](../../packages/sdk/kernel/src/query/query.ts) · `useMenuQuery`, `QueryState` | 조회 상태·identity·새로고침 및 오류 처리를 추적할 출발점 |
| 8 | [adapter.ts](../../packages/host/http-adapter/src/adapter.ts) · `createHttpAdapter` 및 [mock/overview.ts](../../menus/mars/hw-time/src/mock/overview.ts) | 실 HTTP와 mock의 경계. 실제 endpoint 매핑과 mock 등록 관계를 찾아야 연결이 확인됨 |

이 표는 정적 읽기 순서이며 한 요청이 1–8을 모두 직접 호출한다는 뜻은 아니다. 특히 runtime Registry, query engine, adapter 연결은 현재 코드에서 추적하고 별도로 확인한다.

### 예측 질문 (학습자 답변 후 해설)

- App이 하는 일과 HW Time consumer가 하는 일은 무엇이 다른가?
- HW Time의 조회 응답에 새 필드를 추가하는 일과 차트의 표시 형식만 변경하는 일의 영향 범위는 어떻게 다른가?
- 필터를 바꿨는데 결과가 그대로라면 무엇을 어떤 순서로 확인할 것인가?
- 모든 메뉴에서 조회 상태가 달라지는 변경이라면 어느 패키지 및 계약을 읽어야 하는가?

첫 질문부터 답한다. 에이전트는 답을 먼저 주지 않고 실제 코드에 연결되는 힌트부터 준다.

### 작은 실습: 필터 상태에서 조회까지

[useHwTimeFilter.ts](../../menus/mars/hw-time/src/shared/useHwTimeFilter.ts)의 `HW_TIME_FILTER_KEYS`, `HW_TIME_FILTER_NONE`과 AnalysisWorkspace의 `Hierarchy`를 읽는다. 빈 선택과 키 생략이 같은지 예측한다. `setTypeChecked`의 실제 정의와 소비 지점, 관련 테스트를 찾는다. 이 값이 화면 상태와 실제 요청에 어떻게 적용되는지 설명한다. 숨겨진 page key가 있으면 주소창만 보고 결론 내리지 않는다.

테스트 읽기 시작점: [useHwTimeFilter.test.tsx](../../menus/mars/hw-time/src/shared/useHwTimeFilter.test.tsx), [OverviewPage.requests.test.tsx](../../menus/mars/hw-time/src/pages/analysis/OverviewPage.requests.test.tsx), [MatrixRefresh.test.tsx](../../menus/mars/hw-time/src/pages/analysis/__tests__/MatrixRefresh.test.tsx). 파일을 읽는 것과 테스트를 실제 실행해 성공하는 것은 다르다.

사용자가 별도로 실행을 허용하면 루트 README의 mock 개발 절차를 따른다. 브라우저 Network/React DevTools로 결과를 관찰하되 mock은 실제 HTTP를 보내지 않을 수 있음을 구분한다. real 모드나 운영 DB는 사용하지 않는다.

## 4. 도구 사용

| 도구 | 학습 용도 | 대체 |
| --- | --- | --- |
| [Codebase Memory MCP](https://github.com/DeusData/codebase-memory-mcp) | 로컬 코드 관계 탐색·시각화 후보 | IDE 참조 찾기, `rg`, Mermaid |
| [PocketFlow Codebase Tutorial](https://github.com/The-Pocket/PocketFlow-Tutorial-Codebase-Knowledge) | 제한된 범위의 코드 기반 교재 생성 후보 | tutor가 현재 소스를 읽고 수동 교재 작성 |
| 브라우저 / React DevTools | 허용된 mock에서 실제 상태·동작 관찰 | 테스트와 정적 코드 추적 (런타임 미확인으로 표시) |
| [Git](https://git-scm.com/) | 변경 이력, commit/diff 비교 | 현재 코드 기준으로만 분석 |

도구는 필수가 아니다. 설치 전 upstream 버전, 라이선스, 인덱싱 범위, 외부 API/모델로 보내는 데이터, 생성 파일의 저장 위치를 확인한다. 비공개 코드나 로그·환경변수·secret은 외부 모델에 제공하지 않는다. 교재/그래프는 생성 커밋을 기록하고 새 커밋에 대해 오래된 결과라 표시한다. 정적 그래프는 런타임 dispatch와 hook의 동작을 놓칠 수 있다.

## 5. 학습 기록 (로컬용 템플릿)

공개 저장소에 개인 학습 기록을 자동 저장하지 않는다. 사용자가 지정한 로컬 파일이나 대화에만 기록한다.

```text
Commit:
Lesson / concept:
내 설명:
근거 (path:symbol / lines):
내 예측과 확인 결과:
미확인 / 잘못 이해한 것:
숙련도: 0 미학습 / 1 식별 / 2 근거 설명 / 3 새 사례 적용
다음 질문:
```

## 6. 코딩 에이전트에게 넘기는 변경 경계

```text
목표:
재현 조건 / 현재 동작:
기대 동작:
수정 허용 범위 (path + symbol, 근거):
수정 금지 범위:
유지할 API / Context / URL / permission / SDK 계약:
예상 영향 범위 (확인 / 추정 구분):
검증할 테스트와 mock 시나리오:
중단 조건 (범위 초과, 계약 변경, 실제 DB 필요 등):
```

예: HW Time의 표시 형식만 바꾸고 싶다면 먼저 consumer의 실제 표시 함수와 테스트를 찾는다. 공통 SDK 변경이 필요하다는 결론이 나오면 임의로 확장하지 않고 사용자에게 근거와 대안을 보여 준다. 실제 구현은 [AGENTS.md](../../AGENTS.md)의 이슈·PR·UI 검토 규칙을 적용한다.
