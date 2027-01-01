# docs/research — 조사·근거 기록

날짜가 붙은 조사와 근거 기록이다. 권위 문서이거나 읽기 경로는 아니다([INDEX](../INDEX.md)). 결정은 그 문서가 링크하는 ADR·계약이 원본이고, 여기는 ADR·설계·계약이 링크할 때만 연다. `archive/`는 조사가 끝나 현행 결정이 ADR·계약으로 옮겨진 기록이다(#4007).

## 현행

- MCC 전체 재설계: [화면과 사용 경험](2026-12-28-mcc-whole-ux.md) · [상태, 규칙, 성능 구조](2026-12-28-mcc-whole-structure.md) · [조건부 강조 검토](2026-12-28-conditional-highlight-review.md) — 고른 것은 [설계](../design/mcc-timeline-analysis.md)와 [조건부 강조](../design/conditional-highlight.md)가 소유한다.
- 메뉴 기준 플랫폼 기능: [객체, 역할, 권한](2026-12-28-platform-by-menu-structure.md) · [화면과 사용 경험](2026-12-28-platform-by-menu-ux.md) · [분석 기록의 자리](2026-12-28-platform-by-menu-analysis-notes.md) — 고른 것은 [설계](../design/platform-functions-by-menu.md)가 소유한다.
- [플랫폼 구축 리서치 종합](platform-build-2026-09-22/SYNTHESIS.md) — 폴링·계산 세대(#165)·서버(#155) 착수 때 설계 입력.
- [반도체 도메인 외부 조사](semiconductor-domain-2026-09-24/README.md) — SEMI 표준·제품 자료를 우리 용어에 대 본 조사.
- [생성형 카탈로그 미뤄둔 설계](2026-11-10-devkit-generated-catalog-deferred-design.md) — 생성형 SDK Catalog를 다시 열 때의 출발점([스킬 설계](../design/devkit-sdk-consumer-skill.md)가 소유).
- [백업·복원 리허설 측정](2026-11-03-backup-restore-rehearsal.md) — #1266 증거.
- [차트 종류와 상호작용 패턴](2026-10-20-chart-kinds-patterns.md) — 차트 계약 §16의 출처 비교.
- [조회 바 패턴](2026-10-21-query-bar-patterns.md) — 조회 조건 줄·Draft → Apply의 출처 비교.
- [깊은 드릴·고밀도 작업공간 패턴](2026-10-23-dense-drill-workspace-patterns.md) — #690 프로토타입 전 조사.
- [백로그에서 옮긴 2026-09-22 제안](2026-09-22-platform-backlog-proposals.md) — `.planning/backlog.md`에 섞여 있던 검토하지 않은 제안과 다른 저장소 조사. 채택 결정이 아니다.

## archive/

- [앱 전환기·시스템별 내비 패턴](archive/2026-10-18-app-switcher-patterns.md) — #423 입력. 결정은 [ADR-0042](../adr/0042-system-switcher-and-system-owned-rail.md).
- [분석 보드 화면 패턴](archive/2026-10-19-analysis-board-patterns.md) — #421 입력. 결정은 [분석 보드 설계](../design/history/analysis-board.md)·[ADR-0051](../adr/0051-analysis-board-pane-header-signal-chips-numbered-selection.md).
- [보드 다듬기 사례](archive/2026-10-20-board-polish-patterns.md) — #536의 패턴 근거.
- [플랫폼의 가치 — 사용자·운영자 입장](archive/2026-10-19-platform-value-users-operators.md) — 소개 사이트 재구성(#468) 입력.
- [차트 카탈로그 페이지 표현](archive/2026-10-21-chart-catalog-page-patterns.md) — 결정은 [ADR-0062](../adr/0062-chart-catalog-focus-layout.md).
- [차트 드릴·묶음 축](archive/2026-10-21-chart-drill-grouped-axis.md) — #541 입력. 결정은 [ADR-0063](../adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md).
- [DevKit 이슈 대조와 카탈로그 PoC](archive/2026-11-09-devkit-issue-audit-and-catalog-poc.md) — 설계는 [SDK 소비자 스킬 설계](../design/devkit-sdk-consumer-skill.md)가 소유.
- [SDK 소비자 스킬 사용 전후 비교](archive/2026-11-10-sdk-consumer-skill-comparison.md) — 다시 여는 조건은 [ADR-0131](../adr/0131-sdk-consumer-skill-and-intent-table.md)이 소유.

## reviews/

`../reviews/`의 기록도 여기서 찾는다. 같은 규칙이다: 설계 출처가 아니고, 링크한 문서가 있을 때만 연다.

- [URL·시각 상태 계약 그릴링](../reviews/2026-09-18-url-time-status-contract-grilling.md) — [Kernel 계약](../contract/kernel.md)이 근거·반례로 가리킨다.
- [디자인 시스템 시각 리뷰](../reviews/2026-11-23-design-system-visual-review.md) — 화면별 시정 건(#2722–#2748 이슈 표).
- `archive/`: [모던 웹 가이드 대조](../reviews/archive/2026-11-15-modern-web-guidance-scan.md)(#2214), [노코드 사용자 메뉴 리뷰](../reviews/archive/2026-11-23-nocode-user-menu-review.md)(결정은 [ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md)).
