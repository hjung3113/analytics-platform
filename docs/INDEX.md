# 문서 인덱스

이 레포는 `context_recognized_parser`(별도 레포)가 적재한 데이터를 소비하는 분석 플랫폼의 설계와 프론트엔드 플랫폼 코드를 담는다. 코드는 루트 pnpm workspace(`packages/sdk/*` 플랫폼 패키지·`packages/host/*` 호스트·어댑터, `menus/*/*` 견본 메뉴와 `platform/*` 플랫폼 기능 메뉴, `apps/platform-web` 조립 앱, 서버는 mock 또는 `@ap/http-adapter` 실어댑터)이고, VOC·설문·Task·Finding 기능은 `apps/platform-api`·`packages/feature/*`와 `docs/{product,design,user-guide}/features`·`docs/architecture/platform-api`에 있다(서브모듈 아님, ADR-0066·ADR-0090·ADR-0097).

| 알고 싶은 것 | 어디 |
| --- | --- |
| 남은 일, 다음 할 일, 결정 대기 | [`.planning/README.md`](../.planning/README.md) |
| 작업 규칙 | 루트 [AGENTS.md](../AGENTS.md), 이 폴더 [AGENTS.md](AGENTS.md)(문서 소유권·상태 표기) |
| 저장소 구조와 기능 연결 | [저장소 구조](integration/repository-layout.md) |
| 결정과 그 이유 | [ADR 목록](adr/README.md), ADR 없는 계약 결정은 [05](overview/roadmap-and-open-questions.md) |
| 도메인 용어 | [GLOSSARY](../GLOSSARY.md) |
| 시각 규칙 | [DESIGN](../DESIGN.md) |
| 이슈 관리·에이전트 운영 메모 | [이슈 트래커](agents/issue-tracker.md), [운영 메모](agents/operations.md) |

## 역할별 진입점

| 역할 | 먼저 볼 문서 | 같이 볼 문서 |
| --- | --- | --- |
| 실제 플랫폼 코드 학습 | [Developer Academy](guides/developer-academy.md) | [codebase-tutor 스킬](../.agents/skills/codebase-tutor/SKILL.md) |
| 신규 합류자 | [00 개요](overview/overview.md) → [17 플랫폼 요구사항](product/platform-requirements.md) → [06 플랫폼 계약](contract/platform-ui-contract.md) | 자기 역할 행 |
| 기획(PM) — 도메인 | [02 도메인 catalog](product/domain-menus.md) | [GLOSSARY](../GLOSSARY.md), [05](overview/roadmap-and-open-questions.md), [기존 업무 시스템 배경](product/existing-systems.md) |
| 백엔드·인프라 | [01 아키텍처·데이터 계약](architecture/architecture-and-data-contract.md) | [03 백엔드](architecture/backend-stack.md), [실서버 연결 체크리스트](integration/real-server-checklist.md) |
| 플랫폼·프론트엔드 | [06 플랫폼 계약](contract/platform-ui-contract.md) | [04 프론트 기술 스택](architecture/frontend-ui-ux.md), [07 셸](design/app-shell.md) |
| 사내 적용(백엔드·인프라·사내 메뉴 개발자) | [사내 적용 가이드](integration/in-house-rollout.md) | [실서버 연결 체크리스트](integration/real-server-checklist.md), [전송 형식](integration/http-adapter-contract.md) |
| 시간·기간·지연 완료 계약 변경 | [06 시간 계약](contract/kernel.md#ctx-time) | [01 R/H 정책 원본](architecture/architecture-and-data-contract.md#late-arrival-policy) |

새 메뉴는 06 계약부터 읽고 Platform Done(§29)을 먼저 확인한다. 읽기 전용 분석 메뉴를 만드는 절차는 [메뉴 개발 흐름](design/menu-dev-flow.md)과 그 길잡이 [`menu-dev` 스킬](../.agents/skills/menu-dev/SKILL.md)이다(다른 화면은 흐름 §1).

## 작업별 읽기 경로

코드를 만지는 작업은 아래 순서로 따라간다. 각 폴더 `AGENTS.md`가 그 폴더의 역할·금지 사항·검증 방법과 다음에 볼 파일을 알려 준다.

| 작업 | 1. 계약 | 2. 폴더 지침 | 3. 코드 |
| --- | --- | --- | --- |
| 패널 빌려주기·원본 메뉴에서 열기 | [Kernel §5](contract/kernel.md#패널-빌려주기-s2-2490) · [메뉴 간 Context 링크 §22](contract/cross-menu-links.md#22-cross-menu-context-link) · [작업 영역 §12.8](contract/layout.md) | [kernel](../packages/sdk/kernel/AGENTS.md) · [contracts](../packages/sdk/contracts/AGENTS.md) · [components](../packages/sdk/components/AGENTS.md) · [menus](../menus/AGENTS.md) | `packages/sdk/kernel/src/registry/LentPanel.tsx` · `menus/mars/configuration/src/index.ts` |
| 패널 추가(종류로 만들기·범주)·패널 설정 서랍·따라가기/붙잡기 | [Chart §16 종류별 상호작용](contract/chart.md#종류별-상호작용) · [PanelSettingsDrawer](contract/components.md#panelsettingsdrawer-decided-2762) · [작업 영역 §12.8](contract/layout.md) · [Kernel §21](contract/kernel.md#21-saved-view-contract) · [ADR-0176](adr/0176-user-analysis-menu-one-definition-two-homes.md) | [components](../packages/sdk/components/AGENTS.md) · [kernel](../packages/sdk/kernel/AGENTS.md) · [menus](../menus/AGENTS.md) | `packages/sdk/components/src/workspace/PanelAdd.tsx` · `packages/sdk/components/src/workspace/PanelSettingsDrawer.tsx` · `menus/mars/hw-time/src/pages/analysis/heldPanels.ts` |
| 코어 서버 시간 도메인 판정 | [Kernel §6.3](contract/kernel.md#ctx-time) · [실서버 체크리스트 §3 7단계](integration/real-server-checklist.md#3-menuquery-판정-순서) · [ADR-0172](adr/0172-site-wide-time-domain-guarantee.md) | [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/menu-dispatch/time-domain.ts` · `apps/platform-api/src/menu-declarations.ts` |
| 코어 서버 배포판 실행·이미지 반입·업그레이드·롤백 | [배포판 실행 안내](../ops/platform-api/docs/release/run-guide.md) · [ADR-0177](adr/0177-core-server-release-unit-image-tarballs.md) · [백업·복구·업그레이드](../ops/platform-api/docs/release/backup-restore-upgrade.md) | [운영 도구](../ops/platform-api/README.md) | ops/platform-api/scripts/release/ |
| 메뉴 화면 추가·수정 | [메뉴 개발 흐름](design/menu-dev-flow.md)(단계·메뉴 명세 형식, `pnpm menu:status`) · [06](contract/platform-ui-contract.md) §5 Menu Extension·§29 Platform Done · [첫 메뉴 화면 만들기](guides/first-menu-screen.md) → 해당 화면 설계(`08`·`09`·`11`–`13`, 메뉴 하나의 설계는 그 메뉴 폴더 `docs/`) | [menus](../menus/AGENTS.md)·[platform](../platform/AGENTS.md) → [페이지 작성 가이드](../apps/platform-web/README.md#페이지-작성-가이드-consumer-규칙) | `menus/<space>/<group>/src/index.ts`(선언, 플랫폼 기능은 `platform/<feature>/`) → `src/pages/` → 필요한 부품은 [components](../packages/sdk/components/AGENTS.md) |
| HW Time 계층·행렬·분석 차트 | [메뉴 응답 계약](../menus/mars/hw-time/src/endpoints.ts) · [차트 §16](contract/chart.md#16-analysis-chart-contract) · [저장된 뷰 §21](contract/kernel.md#21-saved-view-contract) · [HW Time 단계별 패널 ADR-0165](adr/0165-workspace-per-step-panels-add-and-pin.md) | [menus](../menus/AGENTS.md) → [hw-time](../menus/mars/hw-time/AGENTS.md) · [components](../packages/sdk/components/AGENTS.md) · [mock-server](../packages/host/mock-server/AGENTS.md) | `menus/mars/hw-time/src/pages/analysis/` · `menus/mars/hw-time/src/mock/overview.ts` |
| Kernel 동작(Registry·전역 Context·URL·Scope·조회 수명주기) | 06 §4–6 | [packages](../packages/AGENTS.md) → [kernel](../packages/sdk/kernel/AGENTS.md) → 타입이 바뀌면 [contracts](../packages/sdk/contracts/AGENTS.md) | `packages/sdk/kernel/src/registry/registry.ts`·`packages/sdk/kernel/src/platform/platform.tsx`·`packages/sdk/kernel/src/query/query.ts` → 테스트 → 앱 `url-contract.test.ts` |
| 서버 계약·어댑터(실서버 전환 포함) | [사내 적용 가이드](integration/in-house-rollout.md)(순서) → [실서버 연결 체크리스트](integration/real-server-checklist.md)(규칙) → [전송 형식](integration/http-adapter-contract.md)(HTTP 경계), [ADR-0019](adr/0019-menu-query-endpoint-declaration.md), [ADR-0096](adr/0096-contract-schemas-zod-source-and-reference-implementations.md)(원본·참조 구현 범위), [ADR-0095](adr/0095-dual-backend-fastify-core-fastapi-analytics.md)(서버 분담), 06 §18–19 | [contract-schemas](../packages/sdk/contract-schemas/AGENTS.md)(스키마·산출물 형식) → [contracts](../packages/sdk/contracts/AGENTS.md)(공유 타입) → [mock-server](../packages/host/mock-server/AGENTS.md) → [server-conformance](../packages/host/server-conformance/AGENTS.md) → [apps/platform-web](../apps/platform-web/AGENTS.md)(주입·dev 도구) | `packages/sdk/contracts/src/adapter/adapter.ts`·`menu-query.ts` → `packages/host/mock-server/src/adapter.ts` |
| 현재 조건 공유·짧은 공유 링크 (#1869) | [Kernel §11](contract/kernel.md#11-global-context-bar) · [Cross-menu §22](contract/cross-menu-links.md#22-cross-menu-context-link) · [권한 경계 ADR-0179](adr/0179-share-snapshot-port.md) · [공유 스냅샷 API](architecture/platform-api/api/share-snapshots.md) | [kernel](../packages/sdk/kernel/AGENTS.md) · [shell](../packages/sdk/shell/AGENTS.md) · [contracts](../packages/sdk/contracts/AGENTS.md) · [contract-schemas](../packages/sdk/contract-schemas/AGENTS.md) · [app-host](../packages/host/app-host/AGENTS.md) · [http-adapter](../packages/host/http-adapter/AGENTS.md) · [mock-server](../packages/host/mock-server/AGENTS.md) · [server-conformance](../packages/host/server-conformance/AGENTS.md) · [platform-api](../apps/platform-api/AGENTS.md) | `packages/sdk/shell/src/context/ShareControl.tsx` · `packages/sdk/kernel/src/platform/useShareArrival.ts` · `apps/platform-api/src/modules/platform-share-snapshots/` |
| 메뉴 주소창 상태 주소·주소 복사 (#3366) | [Kernel §6.4](contract/kernel.md#64-url-계약-decided-필드명enum-문자열은-candidate) · [Kernel §11](contract/kernel.md#11-global-context-bar) · [주소 상태 API](architecture/platform-api/api/address-states.md) · [Host 조립 계약](design/host-entry-contract.md#3-계약) · [ADR-0180](adr/0180-address-bar-state-id.md) | [kernel](../packages/sdk/kernel/AGENTS.md) · [app-host](../packages/host/app-host/AGENTS.md) · [http-adapter](../packages/host/http-adapter/AGENTS.md) · [platform-api](../apps/platform-api/AGENTS.md) | `packages/sdk/kernel/src/context/address-state-location.ts` · `apps/platform-api/src/modules/platform-address-states/` |
| 서버 권한·선언 capability | [권한 정책](architecture/platform-api/05-permission-policy.md)(판정·감사·선언 메타 원본), [ADR-0157](adr/0157-bundle-declares-menu-capabilities.md)(선택 이유), [ADR-0163](adr/0163-permission-groups-replace-role-levels-as-templates.md)·[권한 그룹 API](architecture/platform-api/api/permissions.md#permission-groups-adr-0163-2408)(권한 그룹), [부서 규칙 정책](architecture/platform-api/05-permission-policy.md#department-rule-policy)·[부서 규칙 API](architecture/platform-api/api/permissions.md#department-rules)·[부서 규칙 화면](product/features/09-permission-access.md#department-rules), [사내 적용 가이드](integration/in-house-rollout.md#선언-capability-메뉴-권한-단위)(전환·은퇴 순서) | [platform-api](../apps/platform-api/AGENTS.md) → [permissions](../apps/platform-api/src/modules/permissions/AGENTS.md) | `apps/platform-api/src/modules/permissions/capability-registry.ts`·`routes.ts`·`department-rule-service.ts` |
| 내 메뉴·공식 신청 검토·시스템 승인자 (#2764·#2765) | [Kernel §21](contract/kernel.md#21-saved-view-contract) · [검토 컴포넌트 §13](contract/components.md#13-shared-component-layers) · [공간 부여 API](architecture/platform-api/api/permissions.md#saved-view-approval-space-grants) · [스냅샷 ADR-0156](adr/0156-core-server-checks-the-bundle-against-a-built-menu-snapshot.md) | [shell](../packages/sdk/shell/AGENTS.md) · [kernel](../packages/sdk/kernel/AGENTS.md) · [components](../packages/sdk/components/AGENTS.md) · [contract-schemas](../packages/sdk/contract-schemas/AGENTS.md) · [platform-api](../apps/platform-api/AGENTS.md) | `packages/sdk/shell/src/frame/MyMenusSection.tsx` · `packages/sdk/shell/src/saved-view/SavedViewControl.tsx` · `packages/sdk/contract-schemas/src/saved-view-commands.ts` · `apps/platform-api/src/modules/platform-saved-views/service.ts` |
| 저장된 뷰·표 열 묶음 | [Kernel §21](contract/kernel.md#21-saved-view-contract) → [Components §15](contract/components.md#사용자가-편집하는-열-묶음) → [전송 형식](integration/http-adapter-contract.md) | [kernel](../packages/sdk/kernel/AGENTS.md) · [contracts](../packages/sdk/contracts/AGENTS.md) · [components](../packages/sdk/components/AGENTS.md) · [http-adapter](../packages/host/http-adapter/AGENTS.md) | `packages/sdk/kernel/src/saved-view/` · `packages/sdk/contracts/src/links/table-view-state.ts` · `packages/sdk/components/src/table/SavedTableState.tsx` |
| 공통 컴포넌트·차트·상태 화면 | 06 §13·§15·§16·§18–19·§24, [작업 영역 §12.8](contract/layout.md) | [packages](../packages/AGENTS.md) → [components](../packages/sdk/components/AGENTS.md) → primitive가 필요하면 [ui](../packages/sdk/ui/AGENTS.md) | `packages/sdk/components/src/` → 소비 화면(`menus/*/*/src/pages`) |
| 셸(레일·사이드바·페이지 머리·Context 바·조회 조건 줄·상세 슬롯·라우트 상태·공간) | [07 셸](design/app-shell.md), 06 §7–9, [작업 영역 조건 줄 §12.2](contract/layout.md#122-analysis-workspace), [ADR-0160](adr/0160-folded-analysis-workspace-query-bar.md) | [shell](../packages/sdk/shell/AGENTS.md) → 슬롯·Registry는 [kernel](../packages/sdk/kernel/AGENTS.md), 페이지 조건 호스트는 [components](../packages/sdk/components/AGENTS.md) | `packages/sdk/shell/src/` → 앱 `src/main.tsx`(조립) |
| 저장소 밖 조립 개발·반입·환류 (#1790·#1701·#1706, Candidate) | [시작 키트 안내](guides/standalone-start-kit.md), [승인 릴리스 반입 묶음](integration/approved-release-bundle.md), [환류 절차](integration/upstream-feedback-procedure.md) | [ADR-0141](adr/0141-in-house-assembly-in-separate-repository.md)·[0143](adr/0143-release-units-and-compatibility-train.md) | `.github/ISSUE_TEMPLATE/platform-feedback.yml` |
| 합성 분석 데이터셋·대량 workload (#3204) | [대량 실행·측정](integration/synthetic-workload.md), [엔진에 싣기·#1704·#2918 쓰임](integration/synthetic-dataset-engines.md) | [server-conformance](../packages/host/server-conformance/AGENTS.md#synthetic-datasets-datasets-3204) | `packages/host/server-conformance/src/datasets/` · `tooling/scripts/synthetic-workload.mjs` · `apps/platform-api/src/test-support/synthetic-datasets-pg.ts` |
| 외부 확장(모듈 엔드포인트 권한 #492, 새 시스템·메뉴 기여 #428, 닫힘) | [Host 조립 계약](design/host-entry-contract.md)(#1702), [ADR-0141](adr/0141-in-house-assembly-in-separate-repository.md)·[0142](adr/0142-out-of-repo-menu-package-and-host-module-split.md)·[0143](adr/0143-release-units-and-compatibility-train.md)·[0146](adr/0146-core-server-loads-in-house-declarations-from-deployment-config.md)–[0151](adr/0151-public-domain-vocabulary-is-frozen-by-an-allowlist.md), [설계](design/sdk-external-extension.md), [ADR-0053](adr/0053-host-module-contract-v1.md), [ADR-0072](adr/0072-open-menu-vocabulary-app-declared-branded-ids.md), [ADR-0056](adr/0056-sdk-release-github-release-tarballs.md) | [kernel](../packages/sdk/kernel/AGENTS.md), [contracts](../packages/sdk/contracts/AGENTS.md) | #428 보류(다시 여는 조건은 설계 머리), #492는 kernel §5 한 문장 |
| 디자인 토큰·시각 규칙 | [DESIGN](../DESIGN.md), [ADR-0043](adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)(원본 소유는 플랫폼, 토큰·유틸·primitive 코드는 #441에서 이전, [ADR-0046](adr/0046-design-system-source-moves-to-platform-whole-package.md)), [ADR-0011](adr/0011-design-direction-feedbackops-shell.md) → [FO ADR-0058](adr/history/feedbackops/0058-tailwind-v4-css-first-theme.md), [06 §23](contract/components.md#23-design-tokens) | [ui](../packages/sdk/ui/AGENTS.md) | `packages/sdk/ui/src/styles/` |
| 로그 탐색·저장 조사 (#1473) | [설계](design/features/log-explorer/README.md), [조회·쓰기 API](architecture/platform-api/api/log-explorer.md), [미구현 연결](../.planning/backlog.md) | [메뉴 Consumer](../menus/AGENTS.md) | `menus/log-dev/log-analysis/src/` |
| 로그 라이프사이클(개발 건·Round·검증 실행 요청 큐·Gate·API 토큰, v0.30.0) | [설계](design/features/log-lifecycle/README.md), [API](architecture/platform-api/api/log-lifecycle.md), [토큰](architecture/platform-api/api/auth.md), [ADR-0116](adr/0116-platform-api-tokens-personal-and-service.md), [ADR-0117](adr/0117-validation-request-queue-claim-lease-heartbeat.md), [ADR-0118](adr/0118-dynamic-hierarchy-navigation-sdk-piece.md), [ADR-0184](adr/0184-received-logs-stored-as-archive-attachments.md)(받은 로그, 구현 전) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-lifecycle/` · `packages/feature/screens/src/features/log-lifecycle/` · `menus/log-dev/log-models/src/` |
| 로그 지식 허브 카탈로그·모델·Item | [설계와 결정 색인](design/features/log-knowledge-hub/README.md), [조회·쓰기 API 원본](architecture/platform-api/api/log-knowledge.md); 공통 동작은 [체크리스트 §3](integration/real-server-checklist.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `menus/log-dev/log-knowledge/src/` · `apps/platform-api/src/modules/log-knowledge/` |
| 로그 지식 통합 검색(방향 관계·ACL-aware 색인, #1199) | [설계](design/features/log-knowledge-search/README.md)·[측정 결과](design/features/log-knowledge-search/results.md)·[API](architecture/platform-api/api/log-knowledge.md)·[메뉴 화면 계약](../menus/log-dev/log-knowledge/docs/search.md), [ADR-0124](adr/0124-knowledge-search-evaluates-acl-at-query-time-and-reads-display-live.md), [ADR-0125](adr/0125-event-order-search-uses-structured-event-relation-records.md); 선행 [log-knowledge-hub](design/features/log-knowledge-hub/README.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | 구현됨(S-a–S-g; 수용 매트릭스 설계 §11, 미구현 §9) |
| 작업자 입력 전달 (#1807, Candidate) | [API 상세·Open decisions](architecture/platform-api/api/log-lifecycle.md#작업자-입력-전달-1807), [ADR-0152](adr/0152-worker-input-delivery-source-owner-step.md) | [docs](AGENTS.md) | 공급자·경로 미확정, 미구현 |
| 검증 진단 리포트 보존 (#1815, Decided 구조) | [손실 매트릭스·Slice A/B·구현 그래프](design/features/log-lifecycle/diagnostic-report-parity.md), [API 읽기 투영](architecture/platform-api/api/log-lifecycle.md#진단-읽기-투영-1815) | [docs](AGENTS.md) | A1 summary 투영·A2 상태 읽기·B1 시도 진단 쓰기·읽기는 As-built(backend). A3 summary 표시·B2 진단 탭 구현, B3 첨부는 미구현 |
| 사람 등록 항목·토론 (#1808, Candidate) | [논리 모델·권한·구현 그래프](design/features/log-lifecycle/validation-issues-discussion.md), [API 상태·읽기](architecture/platform-api/api/log-lifecycle.md#issue-states-1808-h3), [ADR-0182](adr/0182-person-attached-log-evidence-files.md) | [docs](AGENTS.md) | 저장 N1·API N2·Round 등록/연결/토론 N3와 H3 상태·담당 서버 계약은 구현. 항목 상세(상태·담당 변경·서식 댓글·항목 첨부, v0.61.0)도 구현. 심각도·재검증/전달·진단 연결은 미구현 |
| 쓰기 폼·제자리 편집·되돌리기·저장하지 않은 변경(입력·수정 계약, #3764) | [Components §13 입력·수정 계약](contract/components.md#입력수정-계약-decided-adr-0183-3764) · [ADR-0183](adr/0183-input-edit-contract.md) · [DESIGN 입력 폼](../DESIGN.md) | [ui](../packages/sdk/ui/AGENTS.md) · [components](../packages/sdk/components/AGENTS.md) · [kernel](../packages/sdk/kernel/AGENTS.md) | `packages/sdk/ui/src/forms/FormSurface.tsx` |
| VF 검토(화면 «로그 검증», #3421, ADR Decided, v0.56.0 구현) | [설계 §14](design/features/log-lifecycle/README.md#14-vf-검토), [API](architecture/platform-api/api/log-lifecycle.md#vf-review), [권한](architecture/platform-api/05-permission-policy.md#vf-review-permissions), [ADR-0181](adr/0181-verification-item-decisions.md), [ADR-0185](adr/0185-vf-review-item-classes-recommendation-stable-key.md), [ADR-0186](adr/0186-decision-reuse-rules-and-auto-classification.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `menus/log-dev/log-models/src/` · `menus/log-dev/log-cross/src/` · `menus/log-dev/log-my-work/src/` · `apps/platform-api/src/modules/log-lifecycle/` |
| 로그 검증 규칙 조회·연결(`logRules`, v0.31.0 설계) | [설계](design/features/log-rules/README.md), [ADR-0122](adr/0122-rule-catalog-is-a-token-submitted-read-only-snapshot.md); 선행 [log-lifecycle](design/features/log-lifecycle/README.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-rules/` · `menus/log-dev/log-rules/src/` |
| 로그 탐색 워크벤치(원본·시퀀스·증거 추적·넘기기, v0.31.0 As-built) | [설계](design/features/log-explorer/README.md), [API](architecture/platform-api/api/log-explorer.md), [ADR-0119](adr/0119-log-explorer-source-read-port-and-evidence-refs.md), [ADR-0121](adr/0121-ordered-interval-track-sdk-piece.md), [ADR-0128](adr/0128-app-joins-menus-for-embedded-bodies.md); 선행 [log-lifecycle](design/features/log-lifecycle/README.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-explorer/` · `menus/log-dev/log-analysis/src/` |
| 로그 테스트 데이터셋·Golden Baseline(회귀 추적, v0.31.0 설계) | [설계](design/features/log-test-datasets/README.md), [API](architecture/platform-api/api/log-datasets.md), [ADR-0120](adr/0120-regression-runs-reuse-validation-queue-dataset-identity-separate-from-round.md); 선행 [log-lifecycle](design/features/log-lifecycle/README.md) | [menus](../menus/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `apps/platform-api/src/modules/log-datasets/` |
| 설비 시각화(EV) 흡수 (#1607) | [ADR-0132](adr/0132-eqv-merges-into-platform.md), [EV 흡수 점검표](design/features/equipment-visualization/history/absorption-checklist.md), [EV 설계 문서 색인](design/features/equipment-visualization/INDEX.md), [EV ADR 이력](adr/history/eqv/README.md) | [packages/eqv](../packages/eqv/AGENTS.md) | 패키지·Studio 이관은 #1607 노드 이슈로 진행 |
| 개선 아이템(만들기·효과 확인·분석 ⋯ 진입) | [설계](design/features/improvement-items.md), [API·DB 원본](architecture/platform-api/api/improvement-items.md), 슬롯 [layout §8](contract/layout.md#8-shell-slots) | [platform](../platform/AGENTS.md), [platform-api](../apps/platform-api/AGENTS.md) | `platform/improvement-items/src/`, `apps/platform-api/src/modules/improvement-items/` |
| 플랫폼 계약 자동 검사(E2E) | 06 §6·§11·§17·§19·§22 | [apps/platform-e2e](../apps/platform-e2e/AGENTS.md) | `apps/platform-e2e/tests/contract-*.spec.ts` → `contract-helpers.ts`·`support.ts` → 보고 `contract-reporter.ts`. 실서버는 [체크리스트 §8](integration/real-server-checklist.md#8-실서버-브라우저-계약-검사-593) → `apps/platform-e2e/tests-real/*.real.spec.ts` · `playwright.real.config.ts` · `playwright.real-down.config.ts` |
| 모노레포 구조·빌드·CI·접두사 변경 | [패키지 경계](integration/platform-packages.md), [저장소 구조](integration/repository-layout.md) | [tooling](../tooling/AGENTS.md) → [packages](../packages/AGENTS.md) | 루트 `package.json`·`pnpm-workspace.yaml`·`turbo.json` → `.github/workflows/ci.yml` |
| SDK 공개 API 변경·배포물·외부 소비자 CI | [공개 API 하나를 더하는 순서](guides/sdk-public-api-change.md) · [ADR-0056](adr/0056-sdk-release-github-release-tarballs.md) · [ADR-0143](adr/0143-release-units-and-compatibility-train.md) | [tooling](../tooling/AGENTS.md#sdk-tools) → [SDK 변경 기록](../packages/sdk/AGENTS.md) | [CI의 Platform static](../.github/workflows/ci.yml) · [릴리스 자산 워크플로](../.github/workflows/release-assets.yml) → [SDK 변경 판정](../.github/scripts/classify-changes.mjs) |
| SDK 부품 미리 보기·Storybook 예제 추가 | [Storybook 운영·원본 §6](integration/platform-packages.md#6-경계-강제와-도구) · [디자인 규칙](../DESIGN.md) | [tooling](../tooling/AGENTS.md) · [SDK components](../packages/sdk/components/AGENTS.md) · [SDK ui](../packages/sdk/ui/AGENTS.md) | [Storybook 앱](../tooling/storybook/package.json) · [기초/문서 범위](../tooling/storybook/src/foundations/coverage.mdx) |
| 메뉴 작업의 SDK 부품 찾기(스킬·의도어 표) | [설계](design/devkit-sdk-consumer-skill.md), [ADR-0131](adr/0131-sdk-consumer-skill-and-intent-table.md) | [`.agents/README.md`](../.agents/README.md) | [`.agents/skills/ap-sdk-consumer/`](../.agents/skills/ap-sdk-consumer/SKILL.md) |
| 설계 문서·결정 갱신 | 해당 소유 문서 → [ADR 목록](adr/README.md) 또는 [05](overview/roadmap-and-open-questions.md) | [docs](AGENTS.md) | 바꾼 뒤 `pnpm docs:links` |
| 적재 워커 상태·가공 상태 조회·운영 콘솔 모니터링 | [01 가공 상태 보고](architecture/architecture-and-data-contract.md#processing-status-report), 06 §19, [상태 기록 스키마](integration/ingest-status-schema.md) | [docs](AGENTS.md) | 파서 저장소 `context_recognized_parser` |
| 기능 화면 연결·운영 화면 탑재 | [저장소 구조](integration/repository-layout.md), [딥링크 계약](integration/platform-inbound-links.md), [ADR-0081](adr/0081-feedbackops-operator-screens-platform-frame.md), [ADR-0066](adr/0066-feedbackops-merges-into-platform.md) | [feature-bridge](../packages/feature/bridge/AGENTS.md), [메뉴](../menus/AGENTS.md), [플랫폼 기능 메뉴](../platform/AGENTS.md), [앱 조립](../apps/platform-web/AGENTS.md), [Survey](../packages/feature/screens/src/features/surveys/AGENTS.md), [Admin](../packages/feature/screens/src/features/admin/AGENTS.md), [기능 도메인](agents/feature-implementation.md) | `packages/feature/bridge/src/feature/` · `packages/feature/screens/src/operator-screens/` · `platform/` |

## 번호 약칭 → 파일

본문의 "06 §6.4", "docs/16 §4" 같은 약칭은 옛 번호 파일명이다. 파일명에서 번호를 뗐으니 아래 표로 찾는다(10번은 없다).

| 약칭 | 파일 |
| --- | --- |
| 00 | [overview/overview.md](overview/overview.md) |
| 01 | [architecture/architecture-and-data-contract.md](architecture/architecture-and-data-contract.md) |
| 02 | [product/domain-menus.md](product/domain-menus.md) |
| 03 | [architecture/backend-stack.md](architecture/backend-stack.md) |
| 04 | [architecture/frontend-ui-ux.md](architecture/frontend-ui-ux.md) |
| 05 | [overview/roadmap-and-open-questions.md](overview/roadmap-and-open-questions.md) |
| 06 | [contract/platform-ui-contract.md](contract/platform-ui-contract.md)(색인, 「절 → 문서」 대응표) → 갈래별 문서 [kernel](contract/kernel.md)(§4–6·§9–11·§17·§21)·[components](contract/components.md)(§13–15·§18–20·§23)·[chart](contract/chart.md)(§16)·[layout](contract/layout.md)(§7·§8·§12·§25)·[cross-menu-links](contract/cross-menu-links.md)(§22) |
| 07 | [design/app-shell.md](design/app-shell.md) |
| 08 | [../platform/home/docs/operations-overview.md](../platform/home/docs/operations-overview.md) |
| 09 | [../menus/mars/equipment/docs/equipment-master.md](../menus/mars/equipment/docs/equipment-master.md) |
| 11 | [../menus/mars/analytics/docs/productivity-overview.md](../menus/mars/analytics/docs/productivity-overview.md) |
| 12 | [../menus/mars/analytics/docs/cycle-time-drilldown.md](../menus/mars/analytics/docs/cycle-time-drilldown.md) |
| 13 | [../menus/bravo/metrics/docs/metric-catalog.md](../menus/bravo/metrics/docs/metric-catalog.md) |
| 14 | [design/drilldown-platform.md](design/drilldown-platform.md) |
| 15 | [design/multi-workspace-ui.md](design/multi-workspace-ui.md) |
| 16 | [design/analysis-board.md](design/analysis-board.md) |
| 17 | [product/platform-requirements.md](product/platform-requirements.md) |
| 18 | [design/user-analysis-menu-direction.md](design/user-analysis-menu-direction.md) |

## 문서 목록

설계 문서(`docs/`):

- [00 개요](overview/overview.md) — 목적·범위, YAGNI 제외 목록.
- [01 아키텍처·데이터 계약](architecture/architecture-and-data-contract.md) — view/mart 구조, 파서-플랫폼 데이터 계약, mart 재계산·집계 가능성·마스터 소유권, 폴링·파서 DB 접근·지연 완료 R/H 원본.
- [02 도메인 catalog](product/domain-menus.md) — 플랫폼 코어 기능과 도메인 메뉴 그룹.
- [기존 업무 시스템 배경](product/existing-systems.md) — MARS·CLAS·BRAVO의 형태, 소유(DB·서버·화면), 지표 체계, 생겨난 흐름과 플랫폼 작업에 주는 의미.
- [03 백엔드](architecture/backend-stack.md) — 백엔드·DB·인증 기술 스택, 재현성·시간 계약.
- [04 프론트 기술 스택](architecture/frontend-ui-ux.md) — 라이브러리 결정과 코드 현황, 그리드·차트·데이터 도구 검토, 페이지별 UI 패턴.
- [05 결정 상태](overview/roadmap-and-open-questions.md) — ADR 없는 계약 결정 목록, MVP 지원 환경, 메뉴 활용률 계측 정책.
- [기대 동작표](product/expected-behavior/README.md) — 전수 점검의 대상, 점검 방법, 공통 기대, 통과·결함·심각도 기준, 검증 분담(ADR-0136).
- [17 플랫폼 요구사항](product/platform-requirements.md) — 플랫폼이 제공해야 하는 기능 전체(된 것·만들 것)를 사용자·운영자·개발자 언어로 모은 요구 목록과 상태. 소개 사이트(#468)의 근거. Candidate.
- [18 사용자 분석 메뉴 방향](design/user-analysis-menu-direction.md) — 패널 조합 → 저장 → 공유로 가는 제품 방향, 하지 않는 것, 0~5단계와 미결 항목(#2906, ADR-0176).
- [06 플랫폼 UI 계약](contract/platform-ui-contract.md)(색인; 절은 갈래별 문서에 있고 §번호는 그대로) — Platform Kernel, Menu Registry, Context Capability, Shell Slot, Page Archetype, 공통 컴포넌트 승격 기준, Data Trust·권한·상태 UX, navigation IA. **전역 계약의 원본.**
- [07 App Shell](design/app-shell.md) — 셸 구조(ADR-0011·0013·0015로 Decided)와 IA.
- [메뉴 개발 흐름](design/menu-dev-flow.md) — 메뉴 하나를 질문에서 모양 마무리까지 만드는 단계, 단계마다 사람이 정할 것과 기계 몫, 메뉴 명세 형식([뼈대](templates/menu-spec.md), 실례 [HW Time](../menus/mars/hw-time/docs/hw-time.md)), 검사 위치. Decided.
- [첫 메뉴 화면 만들기](guides/first-menu-screen.md) — `menu-dev` 흐름을 시작하고, 화면을 띄워 보고, 연습한 그룹을 지우는 법(#1603, #3772). 서버 실행은 [배포판 실행 안내](../ops/platform-api/docs/release/run-guide.md)(#1606).
- [공개 API 하나를 더하는 순서](guides/sdk-public-api-change.md) — SDK 패키지 공개 내보내기 추가 → 빌드 → `pnpm sdk:api --report` → 변경 조각 → 검사까지 따라 하는 글(#1603).
- [가이드 문서 지도](design/guide-doc-map.md) — 독자별 첫 문서·다음 문서·할 수 있게 되는 것과 빈 곳 목록, 보류 항목(#1603). Decided.
- 견본 메뉴 화면의 계약 메모(사내에서 새로 만들 메뉴라 계약에 닿는 부분만 둔다): [08 운영 개요](../platform/home/docs/operations-overview.md), [09 설비 마스터](../menus/mars/equipment/docs/equipment-master.md), [11 생산성 개요](../menus/mars/analytics/docs/productivity-overview.md), [12 사이클타임 드릴다운](../menus/mars/analytics/docs/cycle-time-drilldown.md)(대표 드릴다운 왕복 계약), [13 지표 카탈로그](../menus/bravo/metrics/docs/metric-catalog.md). 드릴다운 플랫폼 기능: [14 드릴다운 — 플랫폼 기능과 레이아웃](design/drilldown-platform.md)(#225, ADR-0025). 업무 시스템별 공간과 기능 협업 진입: [15 멀티 워크스페이스](design/multi-workspace-ui.md)(#249, ADR-0026). 여러 화면을 한 화면에 나란히 보는 작업대: [16 분석 보드](design/analysis-board.md)(#421, 1차 동작·칸 머리·선택 표시 Decided; 보류 범위는 §10, ADR-0049·ADR-0051).

통합 계약(`docs/integration/`):

- [저장소 구조](integration/repository-layout.md) — 폴더 구조, 기능 디렉터리 구조와 연결.
- [패키지 경계](integration/platform-packages.md) — 패키지 의존 방향, 메뉴 템플릿, 결정(2026-09-26, 세부 타입 이름은 Candidate).
- [실서버 연결 체크리스트](integration/real-server-checklist.md) — `PlatformAdapter` 메서드별 의미, `menuQuery` 판정 순서·등록 검증, 적합성 묶음 실행. Candidate.
- [전송 형식](integration/http-adapter-contract.md) — 메서드별 HTTP 경로·요청/응답, 상태 코드와 `outcome`, 세션·CSRF, 백엔드 담당 질문. 상태 Candidate(사내 백엔드 합의 대기); 실어댑터·코어 서버가 이 형식으로 구현돼 있다(#620–#623, PR #632·#636). `[제안]` 표식 행은 아직 제안.
- [사내 적용 가이드](integration/in-house-rollout.md) — mock → 실어댑터·실서버 전환 순서, 담당자별 확인 질문, 사내 메뉴 개발 가이드, 완료 기준.
- [적재 워커 상태 기록 스키마](integration/ingest-status-schema.md) — 가공 상태 원천의 기록 구조와 평가 규칙. Decided(2026-10-26, #37 — 이름만 Candidate).
- [FeedbackOps 합류 설계](integration/history/feedbackops-merge-design.md) — **과거 기록**(ADR-0097이 `피드백 운영` 업무 시스템과 제품명을 폐기했다). 전역 기능·피드백 운영 업무 시스템 배치, 서버 출발점, 단계, Open. 방향 Decided([ADR-0066](adr/0066-feedbackops-merges-into-platform.md)).
- [플랫폼 인바운드 링크 계약](integration/platform-inbound-links.md) — **과거 기록 + 현행 inbound 계약**(독립 앱 복귀 방향은 #597에서 은퇴). 양방향 딥링크 1단계(확장은 #81).
- [프레임워크 통합 계획](integration/history/framework-unification-plan.md) — **과거 기록**. 기능·equipment-visualization 프레임워크 조각을 플랫폼 프레임워크로 합치던 지도. 목표는 [ADR-0043](adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)이 우선한다.
- [SDK 포괄 목록](integration/history/sdk-coverage-inventory.md) — 세 프레임워크(AP·FeedbackOps·EV)의 기능을 SDK가 모두 덮는지 코드로 대조한 목록과 통합 계획 지도 정정(2026-10-19 기준). **과거 기록**. 저장소·릴리스 구조 결정은 [ADR-0044](adr/0044-sdk-source-in-platform-repo-released-separately.md)(Decided).
- [SDK 소비 조건·변경 기록](../packages/sdk/CHANGELOG.md) — SDK 버전별 공개 API·이전 방법, 소비 조건과 과거 git 태그 시험. 현행 배포·설치는 [ADR-0056](adr/0056-sdk-release-github-release-tarballs.md)의 Release tarball 계약을 따른다.
- [SDK TopN·Lane 차트 API·사용 예·변경 기록](../packages/sdk/components/docs/charts.md) — #576, ADR-0064.
- [플랫폼 탑재 설계](integration/history/platform-hosting-design.md) — 다른 저장소 업무 모듈(EV·기능)의 호스트 → 모듈 계약, 두 호스트 실행, 패키지 배치, 기능 탑재안. Proposed(선행 조사, ADR-0038·0039 초안). 독립 호스트는 SDK 범위 밖(ADR-0043).

루트 문서: [DESIGN](../DESIGN.md)(공유 디자인 시스템 위의 플랫폼 시각 확장 — 06의 최소 기준·상태·접근성 의무는 바꾸지 않는다), [GLOSSARY](../GLOSSARY.md)(현행 도메인 용어와 관계).

조사·근거 기록(authoritative 아님):

- [URL·시간·상태 계약 grilling](reviews/2026-09-18-url-time-status-contract-grilling.md) — 06 §6.1·§6.3·§6.4·§19의 세부 판정 근거와 반례.
- [modern-web-guidance 스캔·가이드 대조](reviews/2026-11-15-modern-web-guidance-scan.md) — 레거시 스캔 결과·가이드 24개 대조와 처리 이슈(#2214), 대조하지 못한 가이드 10개.
- [디자인 시스템 시각 리뷰](reviews/2026-11-23-design-system-visual-review.md) — «너무 평평해 보인다» 진단, 토큰·차트·접힌 상태·Hex 비교·선택 → 다음 분석 권고와 처리 이슈(#2722–#2748), ADR-0175.
- [노코드 사용자 분석 메뉴 리뷰](reviews/2026-11-23-nocode-user-menu-review.md) — 분석 화면을 내 메뉴로 저장·공유·공식화하는 흐름과 데이터셋에서 만드는 흐름, 설계 결정 D1–D8, 단계 로드맵(#1761).
- [플랫폼 구축 리서치 종합](research/platform-build-2026-09-22/SYNTHESIS.md) — #165(폴링·계산 세대)·#155(서버) 착수 때 설계 입력.
- [반도체 도메인 외부 조사](research/semiconductor-domain-2026-09-24/README.md) — SEMI 표준·제품 자료를 우리 용어에 대 본 조사(Operation 이름·CFG 형식은 아직 Open).
- [플랫폼의 가치 — 사용자·운영자 입장](research/2026-10-19-platform-value-users-operators.md) — 소개 사이트 재구성(#468) 입력: 사용자·운영자 기능 요구(U1–U8·O1–O6), 개선 고리, 비교표(Candidate).
- [앱 전환기·시스템별 내비 패턴](research/2026-10-18-app-switcher-patterns.md) — #423 입력.
- [분석 보드 화면 패턴](research/2026-10-19-analysis-board-patterns.md), [보드 다듬기 사례](research/2026-10-20-board-polish-patterns.md) — #421·#536 입력.
- [차트 종류와 상호작용](research/2026-10-20-chart-kinds-patterns.md), [차트 카탈로그 페이지](research/2026-10-21-chart-catalog-page-patterns.md), [차트 드릴·묶음 축](research/2026-10-21-chart-drill-grouped-axis.md) — 차트 계약·#541 입력.
- [조회 바 패턴](research/2026-10-21-query-bar-patterns.md), [깊은 드릴·고밀도 작업공간](research/2026-10-23-dense-drill-workspace-patterns.md) — MARS 이관 화면·#690 입력.
- [백업·복원 리허설 측정](research/2026-11-03-backup-restore-rehearsal.md) — #1266 증거.

## 상태 표기

문서는 Decided / Candidate / Open / Deferred를 구분한다. 규칙은 [docs/AGENTS.md](AGENTS.md). `.agents/`의 스킬·명령·외부 레퍼런스는 tooling 자산이며 제품 설계를 확정하지 않는다([`.agents/README.md`](../.agents/README.md)).

## Platform feature domains

For feature-domain implementation, read [the implementation guide](agents/feature-implementation.md) and [root vocabulary](../GLOSSARY.md), then the owning contract.

| Task | Source |
| --- | --- |
| Product intent, domain model and fields | [Product requirements](product/features/README.md) and [purpose](product/features/purpose.md) |
| Core server, per-domain API and release operations | [Architecture and contracts](architecture/platform-api/README.md), [API](architecture/platform-api/api/), [release/OIDC](../ops/platform-api/docs/release/oidc-and-images.md) |
| Feature screen contracts and token reference | [Screen contracts](design/features/README.md); root DESIGN owns visual direction |
| Operator task instructions | [Manual](user-guide/features/manual.md) |
| Local development and code ownership | [Development entry](integration/feature-development.md), [code index](integration/feature-code-index.md) |
| Preserved decisions, prototypes and old screenshots | [History index](integration/feature-history.md) |
