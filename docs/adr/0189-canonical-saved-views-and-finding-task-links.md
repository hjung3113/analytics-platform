# 저장된 뷰 저장소와 Finding↔Task 연결의 정본 소유를 코어로 모은다

상태: **Decided (2026-12-21)** — 두 결정 모두 **아직 구현 전**.
- 결정자: 사용자 — 2026-12-21, 아래 두 항목 모두 추천안을 채택했다.

현재 조립에는 저장된 뷰 저장소와 Finding↔Task 연결 표현이 두 곳에 남아 있다. 저장된 뷰는 개인 이름 기반 목록 필터를 저장하는 기존 `/saved-views`(`apps/platform-api/src/modules/saved-views/routes.ts`, `core.saved_views`)와 코어 저장된 뷰 명령 표면(`/api/v1/platform/saved-views/commands`, `apps/platform-api/src/modules/platform-saved-views/routes.ts`, `platform.saved_views`, [ADR-0099](0099-server-saved-view-persistence.md))가 함께 살아 있다. Finding↔Task 연결은 `finding.findings.linked_task_id` 컬럼(`apps/platform-api/src/db/schema/finding.ts`)과 코어 `Entity Link`의 `requested_task` 간선(`apps/platform-api/src/modules/findings/record.ts`, `apps/platform-api/src/modules/findings/execution-projection.ts`, [엔티티 링크 계약](../architecture/platform-api/06-entity-linking-contract.md))이 함께 쓰인다.

두 저장소의 정본을 하나로 모으기 위해 아래 두 결정을 기록한다. 세부 저장 계약은 각각 [21.1 저장 단위](../contract/kernel/21-01-save-unit.md)와 [엔티티 링크 계약](../architecture/platform-api/06-entity-linking-contract.md)이 소유한다.

## 결정

두 결정 모두 **아직 구현되지 않았으며**, 전환 자체는 이 ADR에서 수행하지 않는다.

### (a) 저장된 뷰의 단일 저장 정본을 코어에 둔다

- 저장된 뷰의 저장 정본은 코어 저장된 뷰 저장소(`platform.saved_views`) 하나로 모은다.
- #4481에서 기존 표면과 코어 표면의 왕복 동등성(parity)을 고정한 뒤, #4484에서 데이터를 이전한다.
- 기존 REST 표면(`/saved-views`)과 기존 화면은 유지한다.
- 롤백 후 이전 버전 런타임이 이전된 데이터를 읽을 수 있다는 증명이 필수다.
- 선택 화면 통합은 별도 결정으로 미루고, 추진할 때는 자체 시안(`?variant=`)을 거쳐 확정한다.

### (b) Finding↔Task 연결의 정본을 코어 Entity Link에 둔다

- 활성 Finding↔Task 연결의 정본은 코어 `Entity Link`(`core.entity_links`, `requested_task`)에 둔다.
- #4482에서 그림자(shadow) 비교를 먼저 수행해 현재 투영(`linked_task_id`)과의 차이를 확인한다.
- #4485의 전환은 실데이터에서 대표 연결 선정 규칙이 결정적(deterministic)으로 증명된 경우에만 진행한다. 결정적이지 않으면 전환 전에 대표 연결 규칙을 소유자 결정으로 올린다.

## Considered Options

- **(A) 두 저장소·두 연결 표현을 계속 유지**: 두 곳의 규칙·격리·정합성 검사가 계속 갈라지고, 새 기능이 어느 쪽을 기준으로 삼아야 하는지 흐려진다.
- **(B, 채택) 단계적 동등성·그림자 비교 후 코어 정본으로 전환**: 기존 REST 표면·화면과 롤백 가독성을 지키고, Finding↔Task 대표 연결의 결정성을 먼저 확인한 뒤에만 저장 정본을 바꾼다.

## 결과

- 이 ADR을 기록하는 #4477은 문서만 바꾸며 런타임·스키마·UI 변경을 포함하지 않는다. 두 결정 모두 구현 전이다.
- (a)의 후속은 #4481(동등성 고정) → #4484(데이터 이전·롤백 증명, **B급**) → 필요 시 별도 시안을 거친 화면 통합 결정이다.
- (b)의 후속은 #4482(그림자 비교) → 결정성 확인 시 #4485(전환, **B급**; 미증명 시 대표 연결 규칙 소유자 결정 선행)이다.
