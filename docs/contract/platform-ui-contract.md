# 06. Platform UI Contract

> Status: 절마다 Decided / Candidate / Open / Deferred로 표기한다(문서 전체 상태 없음).  
> Scope: Analytics Platform UI / Platform Shell / Extension Contract  
> Related: `../overview/overview.md`, `../product/domain-menus.md`, `../architecture/frontend-ui-ux.md`, `../overview/roadmap-and-open-questions.md`

## 문서 소유권과 결정 상태

이 문서는 플랫폼 전역 UX / Scope / Context / URL / Menu Extension / Shell Slot / navigation IA의 단일 authoritative source다. `../product/domain-menus.md`는 도메인 capability catalog, `../architecture/frontend-ui-ux.md`는 구현 후보·리서치·화면 패턴, `../overview/roadmap-and-open-questions.md`는 결정 상태·미결 질문 및 Deferred 구현 가설, `../design/app-shell.md`는 이 계약을 소비하는 셸 설계다. 외부 디자인 참고자료와 에이전트 스킬은 제품 계약의 근거가 아니다.

- **Decided**: 플랫폼 책임 경계와 명시적인 계약 규칙. 구현 완료를 뜻하지 않는다.
- **Candidate**: 별도로 Decided라고 명시하지 않은 배치·토큰·페이지 예시와 기술 선택. 아래에 명시한 셸 치수·테이블 밀도 결정은 제외한다. 독립 초안끼리 일치해도 승인으로 간주하지 않는다.
- **Open**: Scope 부모·자식 상속, 최초 기본 Δ, timeDomain assertion 공급 근거, 다중 Site의 같은 날짜·교대일/영업일 등 각 절에 명시한 미결 입력. URL 메커니즘과 Site→room_name→StGroup→Equipment 관계의 Decided 상태 및 공개 필드명·enum의 Candidate 상태와 구별한다.
- **Deferred**: 각 절이 Deferred로 적은 후속 구현 범위(예: Overview·Catalog 공통 layout 승격, §12.6). 이 설계가 기능 제공 시점을 확정하지 않는다.

§5~6, §8~9, §11, §17, §19의 책임·행동 규칙은 Decided다. §7 셸 구조·치수는 2026-10-04 [ADR-0011](../adr/0011-design-direction-feedbackops-shell.md)로 기능 화면 AppFrame 구조(레일 52px·사이드바 240px(접으면 레일만, #2727)·상단 바 없음·페이지 머리 50px)로 Decided됐다. 치수 값의 단일 원본은 `packages/sdk/ui/src/styles/tokens.css`의 레이아웃 토큰이다(FeedbackOps `a8d768b8`에서 이전). §15 테이블 밀도(보통 크기 기준 32px, 크기별 값은 §15 Table size)는 2026-09-21 `DESIGN.md` canonical 값으로 Decided다. §23 토큰 값의 원본은 ADR-0011로 Decided이며, 나머지 §23 정책은 아직 Candidate다. §25는 데스크톱 웹 전용 MVP 범위가 Decided(2026-09-27)이고 그 밖의 반응형 정책은 Candidate다. 여기 적지 않은 절(§12–§16, §18, §20–§22 등)의 상태는 각 절 제목과 본문이 적는다. 구현 순서와 남은 일은 [`.planning/README.md`](../../.planning/README.md)가 관리하며 이 문서의 계약 상태와 별개다.

구현 순서·배치 시점은 Deferred이며, 이 문서의 계약은 각 기능이 구현될 때 따라야 할 조건이다. 와이어프레임에 표현됐다는 이유만으로 해당 기능의 구현이 승인되지는 않는다. 구체 셸 배치·사용자 작업·상태 시나리오는 `../design/app-shell.md`가 관리한다.

## 절 → 문서

§ 번호는 분할 문서 안에서도 그대로다. 본문의 「06 §N」 약칭은 아래 표로 파일을 찾는다.

| § | 제목 | 문서 |
| --- | --- | --- |
| §1 | 문서 목적 | [01-purpose.md](platform-ui-contract/01-purpose.md#1-문서-목적) |
| §2 | Product Design Direction | [02-product-design-direction.md](platform-ui-contract/02-product-design-direction.md#2-product-design-direction) |
| §3 | Platform UI Architecture | [03-platform-ui-architecture.md](platform-ui-contract/03-platform-ui-architecture.md#3-platform-ui-architecture) |
| §4 | Platform Kernel Responsibilities | [04-platform-kernel-responsibilities.md](kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities) |
| §5 | Menu Extension Contract | [05-00-menu-extension-contract.md](kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) |
| §6 | Context Capability Contract | [06-00-context-capability-contract.md](kernel/06-00-context-capability-contract.md#6-context-capability-contract) |
| §7 | Application Shell | [07-application-shell.md](layout/07-application-shell.md#7-application-shell) |
| §8 | Shell Slots | [08-00-shell-slots.md](layout/08-00-shell-slots.md#8-shell-slots) |
| §9 | Information Architecture | [09-information-architecture.md](kernel/09-information-architecture.md#9-information-architecture) |
| §10 | Command Palette as Platform Navigation | [10-command-palette.md](kernel/10-command-palette.md#10-command-palette-as-platform-navigation) |
| §11 | Global Context Bar | [11-00-global-context-bar.md](kernel/11-00-global-context-bar.md#11-global-context-bar) |
| §12 | Canonical Page Archetypes | [12-00-page-archetypes.md](layout/12-00-page-archetypes.md#12-canonical-page-archetypes) |
| §13 | Shared Component Layers | [13-01-page-condition-layer.md](components/13-01-page-condition-layer.md#13-shared-component-layers) |
| §14 | Platform Component Promotion Rule | [14-platform-component.md](components/14-platform-component.md#14-platform-component-promotion-rule) |
| §15 | Platform Data Table Contract | [15-01-static-table-selection.md](components/15-01-static-table-selection.md#15-platform-data-table-contract) |
| §16 | Analysis Chart Contract | [16-00-analysis-chart-contract.md](chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) |
| §17 | Permission-aware UX Contract | [17-permission-aware-ux.md](kernel/17-permission-aware-ux.md#17-permission-aware-ux-contract) |
| §18 | Data Trust Contract | [18-data-trust.md](components/18-data-trust.md#18-data-trust-contract) |
| §19 | Loading / Empty / Error Taxonomy | [19-01-rules.md](components/19-01-rules.md#19-loading--empty--error-taxonomy) |
| §20 | Detail Surface Contract | [20-detail-surface.md](components/20-detail-surface.md#20-detail-surface-contract) |
| §21 | Saved View Contract | [21-00-saved-view-contract.md](kernel/21-00-saved-view-contract.md#21-saved-view-contract) |
| §22 | Cross-menu Context Link | [cross-menu-links.md](cross-menu-links.md#22-cross-menu-context-link) |
| §23 | Design Tokens | [23-design-tokens.md](components/23-design-tokens.md#23-design-tokens) |
| §24 | Visual Anti-patterns | [24-visual-anti-patterns.md](platform-ui-contract/24-visual-anti-patterns.md#24-visual-anti-patterns) |
| §25 | Responsive Strategy | [25-responsive-strategy.md](layout/25-responsive-strategy.md#25-responsive-strategy) |
| §26 | Accessibility Baseline | [26-accessibility-baseline.md](platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline) |
| §27 | Performance UX Baseline | [27-performance-ux-baseline.md](platform-ui-contract/27-performance-ux-baseline.md#27-performance-ux-baseline) |
| §28 | Platform Governance | [28-platform-governance.md](platform-ui-contract/28-platform-governance.md#28-platform-governance) |
| §29 | Platform-first Definition of Done | [29-definition-of-done.md](platform-ui-contract/29-definition-of-done.md#29-platform-first-definition-of-done) |
| §30 | Final Design Target | [30-final-design-target.md](platform-ui-contract/30-final-design-target.md#30-final-design-target) |

절마다 파일 하나다. 절이 20 KB를 넘으면 다음 단계 제목에서 나눴고, 제목 없이 긴 본문은 문단 사이에서 나눴다(«계속»). 아래 표에서 절의 파일을 찾는다.

| § | 제목 | 파일 |
| --- | --- | --- |
| §1 | 1. 문서 목적 | [01-purpose.md](platform-ui-contract/01-purpose.md) |
| §2 | 2. Product Design Direction | [02-product-design-direction.md](platform-ui-contract/02-product-design-direction.md) |
| §3 | 3. Platform UI Architecture | [03-platform-ui-architecture.md](platform-ui-contract/03-platform-ui-architecture.md) |
| §24 | 24. Visual Anti-patterns | [24-visual-anti-patterns.md](platform-ui-contract/24-visual-anti-patterns.md) |
| §26 | 26. Accessibility Baseline | [26-accessibility-baseline.md](platform-ui-contract/26-accessibility-baseline.md) |
| §27 | 27. Performance UX Baseline | [27-performance-ux-baseline.md](platform-ui-contract/27-performance-ux-baseline.md) |
| §28 | 28. Platform Governance | [28-platform-governance.md](platform-ui-contract/28-platform-governance.md) |
| §29 | 29. Platform-first Definition of Done | [29-definition-of-done.md](platform-ui-contract/29-definition-of-done.md) |
| §30 | 30. Final Design Target | [30-final-design-target.md](platform-ui-contract/30-final-design-target.md) |
