# 문서 인덱스

이 레포는 `context_recognized_parser`(별도 레포)가 적재한 데이터를 소비하는 분석 플랫폼의 설계와 프론트엔드 플랫폼 코드를 담는다. 코드는 루트 pnpm workspace(`packages/sdk/*` 플랫폼 패키지·`packages/host/*` 호스트·어댑터, `menus/*/*` 견본 메뉴와 `platform/*` 플랫폼 기능 메뉴, `apps/platform-web` 조립 앱, 서버는 mock 또는 `@ap/http-adapter` 실어댑터)이고, VOC·설문·Task·Finding 기능은 `apps/platform-api`·`packages/feature/*`와 `docs/{product,design,user-guide}/features`·`docs/architecture/platform-api`에 있다(서브모듈 아님, ADR-0066·ADR-0090·ADR-0097).

| 알고 싶은 것 | 어디 |
| --- | --- |
| 남은 일, 다음 할 일, 결정 대기 | [`.planning/README.md`](../.planning/README.md) |
| 작업 규칙 | 루트 [AGENTS.md](../AGENTS.md), 이 폴더 [AGENTS.md](AGENTS.md)(문서 소유권·상태 표기) |
| 저장소 구조와 기능 연결 | [저장소 구조](integration/repository-layout.md) |
| 결정과 그 이유 | [ADR 주제별 색인](adr/by-topic.md), ADR 없는 계약 결정은 [05](overview/roadmap-and-open-questions.md) |
| 도메인 용어 | [GLOSSARY](../GLOSSARY.md) |
| 시각 규칙 | [공통 규칙과 영역별 가이드](../DESIGN.md), [디자인 결정과 측정 기록](design/design-system-history.md) |
| 이슈 관리·에이전트 운영 메모 | [이슈 트래커](agents/issue-tracker.md), [운영 메모](agents/operations.md) |

## 역할별 진입점

신규 합류자는 [00 개요](overview/overview.md) → [17 플랫폼 요구사항](product/platform-requirements.md) → [06 플랫폼 계약](contract/platform-ui-contract.md). 사내 적용(백엔드·인프라·사내 메뉴 개발자)은 [사내 적용 가이드](integration/in-house-rollout.md)와 [기존 업무 시스템 배경](product/existing-systems.md). 시간·기간·지연 완료 계약은 [Kernel §6.3](contract/kernel/06-04-time-contract.md#ctx-time), 원칙 원본은 [01 R/H 정책](architecture/architecture-and-data-contract.md#late-arrival-policy).

## 작업별 읽기 경로

코드를 만지는 작업은 아래 순서대로 읽는다. 계약 → 그 폴더 `AGENTS.md` → 코드. 더 필요한 계약 절·ADR·설계는 첫 열 문서가 링크한다.

| 작업 | 1. 계약 | 2. 폴더 지침 | 3. 코드 |
| --- | --- | --- | --- |
| 패널 빌려주기·원본 메뉴에서 열기 | [Kernel §5 패널 빌려주기](contract/kernel/05-01-panel-declaration.md#패널-빌려주기-s2) | [kernel](../packages/sdk/kernel/AGENTS.md) | `packages/sdk/kernel/src/registry/LentPanel.tsx` |
| 패널 추가·패널 설정 서랍·따라가기/선택 유지 | [차트 §16 종류별 상호작용](contract/chart/16-05-interaction-by-chart-type.md#종류별-상호작용) | [components](../packages/sdk/components/AGENTS.md) | `packages/sdk/components/src/workspace/PanelSettingsDrawer.tsx` |
| 코어 서버 시간 도메인 판정 | [Kernel §6.3](contract/kernel/06-04-time-contract.md#ctx-time) | [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/menu-dispatch/time-domain.ts` |
| 코어 서버 배포판 실행·업그레이드·롤백 | [배포판 실행 안내](../ops/platform-api/docs/release/run-guide.md) | [운영 도구](../ops/platform-api/README.md) | `ops/platform-api/scripts/release` |
| 메뉴 화면 추가·수정 | [06 플랫폼 계약](contract/platform-ui-contract.md)(§5·§29) | [menus](../menus/AGENTS.md) | `menus/<space>/<group>/src/index.ts` |
| HW Time 계층·행렬·분석 차트 | [차트 §16](contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) | [hw-time](../menus/mars/hw-time/AGENTS.md) | `menus/mars/hw-time/src/pages/analysis` |
| MCC 시간선·시간 조각 조회 | [MCC 메뉴 명세](../menus/mars/mcc/docs/mcc.md) | [menus](../menus/AGENTS.md) | `menus/mars/mcc/src/endpoints.ts` |
| Kernel 동작(Registry·Context·URL·Scope·조회) | [Kernel §4–6](contract/kernel.md) | [kernel](../packages/sdk/kernel/AGENTS.md) | `packages/sdk/kernel/src/platform/platform.tsx` |
| 서버 계약·어댑터(실서버 전환 포함) | [실서버 연결 체크리스트](integration/real-server-checklist.md) | [http-adapter](../packages/host/http-adapter/AGENTS.md) | `packages/host/http-adapter/src` |
| 현재 조건 공유·짧은 공유 링크 | [Cross-menu §22](contract/cross-menu-links.md#22-cross-menu-context-link) | [kernel](../packages/sdk/kernel/AGENTS.md) | `packages/sdk/contracts/src/links` |
| 메뉴 주소창 상태 주소·주소 복사 | [Kernel §6.4 URL 계약](contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate) | [app-host](../packages/host/app-host/AGENTS.md) | `packages/sdk/kernel/src/context/address-state-location.ts` |
| 서버 권한·선언 capability | [권한 정책](architecture/platform-api/05-permission-policy.md) | [permissions](../apps/platform-api/src/modules/permissions/AGENTS.md) | `apps/platform-api/src/modules/permissions` |
| 내 메뉴·공식 신청 검토 | [Kernel §21 저장된 뷰](contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract) | [shell](../packages/sdk/shell/AGENTS.md) | `packages/sdk/shell/src/saved-view/SavedViewControl.tsx` |
| 저장된 뷰·표 열 묶음 | [Kernel §21 저장된 뷰](contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract) | [contracts](../packages/sdk/contracts/AGENTS.md) | `packages/sdk/kernel/src/saved-view` |
| 공통 컴포넌트·차트·상태 화면 | [Components §13](contract/components/13-01-page-condition-layer.md#13-shared-component-layers) | [components](../packages/sdk/components/AGENTS.md) | `packages/sdk/components/src` |
| 셸(레일·사이드바·페이지 머리·조건 줄) | [07 셸](design/app-shell.md) | [shell](../packages/sdk/shell/AGENTS.md) | `packages/sdk/shell/src` |
| 저장소 밖 조립 개발·반입·환류 | [시작 키트 안내](guides/standalone-start-kit.md) | [kernel](../packages/sdk/kernel/AGENTS.md) | `.github/ISSUE_TEMPLATE/platform-feedback.yml` |
| 합성 분석 데이터셋·대량 workload | [대량 실행·측정](integration/synthetic-workload.md) | [server-conformance](../packages/host/server-conformance/AGENTS.md) | `packages/host/server-conformance/src/datasets` |
| 외부 확장(모듈 권한·새 시스템·메뉴 기여) | [Host 조립 계약](design/host-entry-contract.md) | [kernel](../packages/sdk/kernel/AGENTS.md) | `.github/ISSUE_TEMPLATE/platform-feedback.yml` |
| 디자인 토큰·시각 규칙 | [Components §23](contract/components/23-design-tokens.md#23-design-tokens) | [ui](../packages/sdk/ui/AGENTS.md) | `packages/sdk/ui/src/styles` |
| 로그 탐색·저장 조사·워크벤치 | [로그 탐색 설계](design/features/log-explorer/README.md) | [menus](../menus/AGENTS.md) | `menus/log-dev/log-analysis/src` |
| 로그 라이프사이클(개발 건·Round·검증 큐·API 토큰) | [로그 라이프사이클 설계](design/features/log-lifecycle/README.md) | [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-lifecycle` |
| 로그 지식 허브 카탈로그·모델·Item | [로그 지식 허브 설계와 결정 색인](design/features/log-knowledge-hub/README.md) | [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-knowledge` |
| 로그 지식 통합 검색 | [통합 검색 설계](design/features/log-knowledge-search/README.md) | [menus](../menus/AGENTS.md) | `menus/log-dev/log-knowledge/src` |
| 작업자 입력 전달·검증 진단 리포트·사람 등록 항목 | [API 상세·Open decisions](architecture/platform-api/api/log-lifecycle.md) | [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-lifecycle`(미구현 범위는 설계 `design/features/log-lifecycle/`) |
| 쓰기 폼·제자리 편집·되돌리기 | [Components §13 입력·수정 계약](contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183) | [ui](../packages/sdk/ui/AGENTS.md) | `packages/sdk/ui/src/forms/FormSurface.tsx` |
| VF 검토(화면 «로그 검증»)·로그 검증 규칙·테스트 데이터셋 | [설계 §14 VF 검토](design/features/log-lifecycle/README.md#14-vf-검토) | [menus](../menus/AGENTS.md) | `menus/log-dev/log-models/src` |
| 설비 시각화(EV) 흡수 | [ADR-0132](adr/0132-eqv-merges-into-platform.md) | [packages/eqv](../packages/eqv/AGENTS.md) | `packages/eqv` |
| 개선 아이템 | [개선 아이템 설계](design/features/improvement-items.md) | [platform](../platform/AGENTS.md) | `platform/improvement-items/src` |
| 기능 화면 연결·운영 화면 탑재 | [기능 구현 가이드](agents/feature-implementation.md) | [feature-bridge](../packages/feature/bridge/AGENTS.md) | `packages/feature/bridge/src/feature` |
| 플랫폼 계약 자동 검사(E2E) | [Kernel §6](contract/kernel.md)(§11·§17·§19·§22도 같은 계약) | [apps/platform-e2e](../apps/platform-e2e/AGENTS.md) | `apps/platform-e2e/tests/contract-chart.spec.ts` |
| 모노레포 구조·빌드·CI | [패키지 경계](integration/platform-packages.md) | [tooling](../tooling/AGENTS.md) | `package.json` |
| SDK 공개 API 변경·배포·외부 소비자 CI | [공개 API 하나를 더하는 순서](guides/sdk-public-api-change.md) | [tooling §SDK tools](../tooling/AGENTS.md#sdk-tools) | `.github/scripts/classify-changes.mjs` |
| SDK 부품 미리 보기·Storybook 예제 추가 | [Storybook 운영 §6](integration/platform-packages.md#6-경계-강제와-도구) | [SDK components](../packages/sdk/components/AGENTS.md) | `tooling/storybook/src/foundations/coverage.mdx` |
| 메뉴 작업의 SDK 부품 찾기(스킬) | [SDK Consumer 스킬 설계](design/devkit-sdk-consumer-skill.md) | [.agents](../.agents/README.md) | `.agents/skills/ap-sdk-consumer/SKILL.md` |
| 설계 문서·결정 갱신 | [ADR 주제별 색인](adr/by-topic.md), ADR 없는 결정은 [05](overview/roadmap-and-open-questions.md) | [docs](AGENTS.md) | `.github/scripts/check-doc-links.mjs` |
| 적재 워커·가공 상태·운영 콘솔 모니터링 | [01 가공 상태 보고](architecture/architecture-and-data-contract.md#processing-status-report) | [docs](AGENTS.md) | 파서 저장소 `context_recognized_parser`(별도 레포) |

## 번호 약칭 → 파일

본문의 "06 §6.4" 같은 약칭은 옛 번호 파일명이고 아래 표로 찾는다(10번은 없다).

| 약칭 | 파일 |
| --- | --- |
| 00 | [overview/overview.md](overview/overview.md) |
| 01 | [architecture/architecture-and-data-contract.md](architecture/architecture-and-data-contract.md) |
| 02 | [product/domain-menus.md](product/domain-menus.md) |
| 03 | [architecture/backend-stack.md](architecture/backend-stack.md) |
| 04 | [architecture/frontend-ui-ux.md](architecture/frontend-ui-ux.md) |
| 05 | [overview/roadmap-and-open-questions.md](overview/roadmap-and-open-questions.md) |
| 06 | [contract/platform-ui-contract.md](contract/platform-ui-contract.md)(색인, 「절 → 문서» 대응표) → 갈래별 색인 [kernel](contract/kernel.md)(§4–6·§9–11·§17·§21)·[components](contract/components.md)(§13–15·§18–20·§23)·[chart](contract/chart.md)(§16)·[layout](contract/layout.md)(§7·§8·§12·§25)·[cross-menu-links](contract/cross-menu-links.md)(§22). 색인표의 § → 파일(`contract/<name>/NN-<slug>.md`)에서 해당 절만 읽는다 |
| 07 | [design/app-shell.md](design/app-shell.md) |
| 08 | [../platform/home/docs/operations-overview.md](../platform/home/docs/operations-overview.md) |
| 09 | [../menus/mars/equipment/docs/equipment-master.md](../menus/mars/equipment/docs/equipment-master.md) |
| 11 | [../menus/mars/analytics/docs/productivity-overview.md](../menus/mars/analytics/docs/productivity-overview.md) |
| 12 | [../menus/mars/analytics/docs/cycle-time-drilldown.md](../menus/mars/analytics/docs/cycle-time-drilldown.md) |
| 13 | [../menus/bravo/metrics/docs/metric-catalog.md](../menus/bravo/metrics/docs/metric-catalog.md) |
| 14 | [design/drilldown-platform.md](design/drilldown-platform.md) |
| 15 | [design/multi-workspace-ui.md](design/multi-workspace-ui.md) |
| 16 | [design/history/analysis-board.md](design/history/analysis-board.md) (과거 기록 — 현행은 [탭 배치](contract/layout/07-tab-layouts.md)·[옆 화면](contract/layout/07-side-screen.md)) |
| 17 | [product/platform-requirements.md](product/platform-requirements.md) |
| 18 | [design/user-analysis-menu-direction.md](design/user-analysis-menu-direction.md) |
| 19 | [design/platform-functions-by-menu.md](design/platform-functions-by-menu.md) (Deferred) |
| 20 | [design/mcc-timeline-analysis.md](design/mcc-timeline-analysis.md) |
| 21 | [design/conditional-highlight.md](design/conditional-highlight.md) |

## 상태 표기

문서는 Decided / Candidate / Open / Deferred를 구분한다. 규칙은 [docs/AGENTS.md](AGENTS.md). `.agents/`의 스킬과 작업 흐름 설정은 tooling 자산이며 제품 설계를 확정하지 않는다([`.agents/README.md`](../.agents/README.md)). 조사·리뷰 기록(`docs/research/`, `docs/reviews/`)은 권위 문서가 아니라 읽기 경로에 두지 않는다(#4007).
