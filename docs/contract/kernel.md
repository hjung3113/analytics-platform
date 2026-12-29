# Kernel 기능

> Scope: Menu Registry·전역 Context·URL 계약·권한·Scope·Audit 등 Kernel이 소유하는 책임과 규칙.  
> 포함 절: §4, §5, §6, §9, §10, §11, §17, §21  
> 색인과 「절 → 문서」 대응표: [06. Platform UI Contract](platform-ui-contract.md)  
> 상태 표기(Decided / Candidate / Open / Deferred): [문서 소유권과 결정 상태](platform-ui-contract.md#문서-소유권과-결정-상태)

절마다 파일 하나다. 절이 20 KB를 넘으면 주제 제목에서 나눴고, 이어지는 파일도 주제별 이름과 색인 행을 가진다. 아래 표에서 절의 파일을 찾는다.

| § | 제목 | 파일 |
| --- | --- | --- |
| §4 | 4. Platform Kernel Responsibilities | [04-platform-kernel-responsibilities.md](kernel/04-platform-kernel-responsibilities.md) |
| §5 | 5. Menu Extension Contract | [05-00-menu-extension-contract.md](kernel/05-00-menu-extension-contract.md) |
| §5 (1) | 패널 선언 (Candidate) | [05-01-panel-declaration.md](kernel/05-01-panel-declaration.md) |
| §5 (2) | 페이지 조건 레이어 (Candidate; 필드명 Candidate) | [05-02-page-condition-layer.md](kernel/05-02-page-condition-layer.md) |
| §5 (3) | 금지 | [05-03-prohibited.md](kernel/05-03-prohibited.md) |
| §5 (4) | 동적 사이드바 계층 (Decided) | [05-04-dynamic-sidebar-hierarchy.md](kernel/05-04-dynamic-sidebar-hierarchy.md) |
| §5 (5) | 화면 상태 구독 | [05-05-screen-subscriptions.md](kernel/05-05-screen-subscriptions.md) |
| §5 (6) | 조각·열 묶음 조회 | [05-06-chunked-and-columnar-queries.md](kernel/05-06-chunked-and-columnar-queries.md) |
| §5 (7) | 사이드바 하위 항목 (Candidate) | [05-07-sidebar-nav-views.md](kernel/05-07-sidebar-nav-views.md) |
| §6 | 6. Context Capability Contract | [06-00-context-capability-contract.md](kernel/06-00-context-capability-contract.md) |
| §6 (1) | 규칙 | [06-01-rules.md](kernel/06-01-rules.md) |
| §6.1 | 6.1 식별자와 URL 소유 상태 (Decided) | [06-02-identifier-and-url-ownership.md](kernel/06-02-identifier-and-url-ownership.md) |
| §6.2 | 6.2 Scope와 권한 (Decided / Open) | [06-03-scope-and-permission.md](kernel/06-03-scope-and-permission.md) |
| §6.3 | 6.3 시간 계약 (Decided; 다중 사업장 같은 날짜·교대일/영업일은 Open domain decision) | [06-04-time-contract.md](kernel/06-04-time-contract.md) |
| §6.4 | 6.4 URL 계약 (Decided; 필드명·enum 문자열은 Candidate) | [06-05-url-contract.md](kernel/06-05-url-contract.md) |
|  | 6.4 URL 계약 — 대상 편집 | [06-05-target-editing.md](kernel/06-05-target-editing.md) |
|  | 6.4 URL 계약 — 분석으로 돌아가기 | [06-05-return-to-analysis.md](kernel/06-05-return-to-analysis.md) |
|  | 6.4 URL 계약 — 뒤로가기 복원 범위와 셸 내비게이션 | [06-05-navigation-and-restore.md](kernel/06-05-navigation-and-restore.md) |
|  | 6.4 URL 계약 — 탭에 남는 작업 | [06-05-tab-work.md](kernel/06-05-tab-work.md) |
|  | 6.4 URL 계약 — 최근 본 화면 | [06-05-recent-screens.md](kernel/06-05-recent-screens.md) |
|  | 6.4 URL 계약 — 플랫폼 표현 키 | [06-05-presentation-keys.md](kernel/06-05-presentation-keys.md) |
| §6.5 | 6.5 분석 Context의 범위 — 칸 (Decided, ADR-0049) | [06-06-analysis-context-cell.md](kernel/06-06-analysis-context-cell.md) |
| §9 | 9. Information Architecture | [09-information-architecture.md](kernel/09-information-architecture.md) |
| §10 | 10. Command Palette as Platform Navigation | [10-command-palette.md](kernel/10-command-palette.md) |
| §11 | 11. Global Context Bar | [11-00-global-context-bar.md](kernel/11-00-global-context-bar.md) |
| §11 (1) | 일괄 적용 조회(Decided, ADR-0061) | [11-01-apply-mode-query.md](kernel/11-01-apply-mode-query.md) |
| §11 (2) | 최근 조회 조건(현재 견본 구현, 저장 위치 Open — 오픈 이슈 #554) | [11-02-recent-conditions.md](kernel/11-02-recent-conditions.md) |
| §11 (3) | Context 변경 규칙 | [11-03-context-change-rules.md](kernel/11-03-context-change-rules.md) |
| §17 | 17. Permission-aware UX Contract | [17-permission-aware-ux.md](kernel/17-permission-aware-ux.md) |
| §21 | 21. Saved View Contract | [21-00-saved-view-contract.md](kernel/21-00-saved-view-contract.md) |
| §21.1 | 21.1 저장 단위 (Decided) | [21-01-save-unit.md](kernel/21-01-save-unit.md) |
| §21.2 | 21.2 소유·공유 (Decided) | [21-02-ownership-sharing.md](kernel/21-02-ownership-sharing.md) |
| §21.3 | 21.3 선택기·저장·주소 (Decided) | [21-03-selector-save-address.md](kernel/21-03-selector-save-address.md) |
| §21.4 | 21.4 서버 몫 (정책 Decided, ADR-0099) | [21-04-server-responsibility.md](kernel/21-04-server-responsibility.md) |
