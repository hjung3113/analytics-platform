# Log Lifecycle — v0.30.0 최소 슬라이스 설계 (As-built, 사이드바 계층 g2만 부분)

> **Status: As-built (v0.30.0 슬라이스 노드 a–h), ADR 0116–0118 Decided, 소유자 13개 질문 답 반영.** 구현된 것: API 토큰 a(#1442)·b(#1443), 개발 건·이벤트·Round c(#1444)와 수동 검증 첨부 c2(#1451)·Entity Link c3(#1466), 검증 실행 요청 큐 d(#1445, 참조 작업자는 «합성 fixture»), Gate 결정 e(#1446), 화면 f(#1447, #1809 수정 A), 사이드바 계층 g(#1448 SDK 조각)·g2(#1449), 통합 h(#1450, 토큰 → claim → 결과 → Gate 계약 E2E). **부분 구현은 g2 하나다:** `node` 없는 개발 건·Round 딥링크에서 현재 노드를 찾는 기능은 SDK seam 결정 전 미구현이다(§7, [백로그](../../../../.planning/backlog.md)). 노드 f 화면의 데스크톱 시각 확인은 호스트 몫이다(§12). 이 슬라이스가 만들지 않은 것은 §1 «하지 않는 것»과 §9가 그대로 갖는다. 계약 원본은 [log-lifecycle API](../../../architecture/platform-api/api/log-lifecycle.md). 노드별 표기는 §7을 따른다. 릴리스 묶음(v0.30.0 = #1108 + #1330 P0 + #1419 + #1420, 이후 v0.31.0 = #1198 + #1344)은 소유자 2026-11-07 확정이다. 근거는 [#1330](https://github.com/hjung3113/analytics-platform/issues/1330)(Epic)·[#1346](https://github.com/hjung3113/analytics-platform/issues/1346)(우선순위)·[#1420](https://github.com/hjung3113/analytics-platform/issues/1420)(검증 실행 요청 큐)·[#1419](https://github.com/hjung3113/analytics-platform/issues/1419)(API 토큰)이고, 실제 코드와 Decided ADR이 이 문서보다 우선한다. 결정마다 «소유자 2026-11-07»로 표시한다.
>
> 사내 스크립트 Validator·사내 LLM은 별도 개발 중이다. 인터페이스·출력·권한은 실사 전이므로 **연동 완료로 쓰지 않는다.** 이 슬라이스는 플랫폼 쪽 틀(요청 등록·가져가기·결과 저장·사람 기록)만 만든다.

## 후속 설계와 화면 결정

| 범위 | 소유 문서 | 상태 |
| --- | --- | --- |
| #1809 결과 중심 Round workbench | [화면·URL·Gate 계약](#121-결과-중심-round-workbench-1809) | Decided · 수정 A, 소유자 2026-11-12 |
| #1807 분리 작업자 입력 바이트 전달 | [ADR-0152](../../../adr/0152-worker-input-delivery-source-owner-step.md), [API 상세·Open decisions](../../../architecture/platform-api/api/log-lifecycle.md#작업자-입력-전달-1807) | Candidate · 미구현, 공급자 미선택 |
| #1815 진단 보존·상세·근거표·선택 첨부 | [손실 매트릭스·Slice A/B·노드·Open decisions](diagnostic-report-parity.md), [API 읽기 투영](../../../architecture/platform-api/api/log-lifecycle.md#진단-읽기-투영-1815) | A1 summary 투영·A2 상태 읽기·A3 두 상태 축 구현. B1 시도 진단 쓰기·읽기 As-built. B2 시도 진단과 개발 건 결과 안의 진단 영역 구현. B3 첨부는 미구현 |
| #1808 사람 등록 항목·Round/항목별 토론 | [논리 모델·권한·노드·Open decisions](validation-issues-discussion.md) | 저장(N1)·API(N2)·Round 화면(N3) 구현. H3 상태·담당 서버 계약(#1917)도 구현. 상태 변경 화면·심각도와 N4–N6은 미구현 |
| #3421 VF 검토 | [데이터 모델과 화면](#14-vf-검토), [API](../../../architecture/platform-api/api/log-lifecycle.md#vf-review) | ADR Decided · 서버·화면 구현 v0.56.0(#3422–#3428), 지식 초안 활성화는 Open |
| #3933 받은 로그와 개발 건 작업 공간 | [데이터 모델·단계 파생·화면](#15-받은-로그와-개발-건-작업-공간-3933), [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md), [API](../../../architecture/platform-api/api/log-lifecycle.md#received-round-logs-3933) | Decided · 설계·API 문서는 있고 구현은 #3933의 노드들이 한다(아래 §15의 «구현 상태») |
| #3933 로그 검증 항목 모델·판단 재사용·자동 분류 | [결정 분류와 추천](#결정-분류와-추천), [설비사 확인 대기](#설비사-확인-대기), [안정 키와 차수 상태](#안정-키와-차수-상태), [판단 규칙과 자동 분류](#판단-규칙과-자동-분류), [API](../../../architecture/platform-api/api/log-lifecycle.md#vf-review-item-model-3933) | [ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md)·[ADR-0186](../../../adr/0186-decision-reuse-rules-and-auto-classification.md) Decided · 설계·API 문서는 있고 구현은 #3933의 노드들이 한다. 그 전까지 §14의 구현된 규칙대로 동작한다 |

아래 v0.30.0의 비범위는 이 후보 설계로 구현 상태가 바뀌지 않는다. #1809의 Round 탐색 구현과 충돌하는 화면 노드는 각 문서의 그래프를 따른다.

## 1. 이 슬라이스가 하는 것

v0.30.0 묶음(소유자 2026-11-07): **#1108**([ADR-0118](../../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)) + **#1330 P0 최소** + **#1419 API 토큰**([ADR-0116](../../../adr/0116-platform-api-tokens-personal-and-service.md)) + **#1420 검증 실행 요청 큐**([ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)). 이 문서는 이 중 #1330 P0 + #1420을 담는 `log-lifecycle` 모듈을 정한다.

사용자가 얻는 것:

1. 모델별 개발 단계와 현재 검증 상태를 한 표에서 본다(`logModels`).
2. 개발 건을 만들고 단계를 옮기면 추가 전용 이력이 남는다.
3. 개발 건에 Round를 열고 순서 있는 샘플 목록(위치·해시)을 고정한 뒤 검증 실행 요청을 등록한다.
4. 외부 작업자가 유휴 시간에 요청을 가져가 규칙별 결과를 올리면 Round 화면에서 본다.
5. 사람이 결과를 보고 단계 진입을 승인·거절하거나 예외로 통과시킨다(근거 스냅샷과 함께).

하지 않는 것(이 슬라이스 밖, §9에 다시 여는 조건): Validator·LLM 호출 어댑터와 자동 의견 생성(의견 저장은 [ADR-0117 개정 2](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)), Gate 정책 자동 계산(필수 Rule의 명세 커버리지·stale), 결함(Defect)·재검증 연결, 레거시 이관, 대시보드(`logCross`)·`logRules`·`logMyWork` 확장, 로그 탐색(#1344), 테스트 데이터셋(#1345).

## 2. 책임 경계와 용어

#1330 §2의 권위 표를 그대로 따른다. 여기서 요약하면:

- 플랫폼(`log-lifecycle`)은 **개발 건·이력·Round·요청·결과 참조·사람 결정**을 소유한다. 원본 로그, Validator 실행 로직·규칙 판정 알고리즘, Knowledge 정식 Item은 소유하지 않는다.
- 원본은 **위치(locator)와 해시만** 보관하고, 실패 지점 확인용 **짧은 로그 발췌**는 상한·열람 권한·보관 기한 아래 별도 저장한다(소유자 2026-11-07). 원본 전체 열람은 그쪽 권한을 다시 따른다. 원본이 없으면 `unresolved`로 보이고 가짜 근거로 대체하지 않는다.
- **판정 축 분리.** 스크립트 판정(`rule_result`)·AI 의견·사람 검토·Gate 결정·Knowledge 발행은 서로 다른 상태 축이다. AI 의견은 시도의 항목에 붙는 별도 행(**의견**, [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) 개정 2)이고, 어떤 쓰기 경로도 AI 의견으로 스크립트 판정을 바꿀 수 없다는 불변식은 지금 정한다([ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) 결정 6).
- **모델 명세 원본(stale 문구 정리, #1346 P0-4).** #1330의 «SW별 독립 Spec 원본» 문구는 폐기된 것으로 본다. 현행 결정은 [GLOSSARY](../../../../GLOSSARY.md)의 **모델 명세 Revision**(원본) + SW별 **변경점**(SW X부터 적용, 변경 없으면 행 없음)이고, 그 결과가 **실효 명세**다. Round는 검증 시점의 실효 명세를 `spec_pin`(모델 명세 Revision ID + 적용된 변경점 집합의 digest)으로 고정해 재현성을 얻는다. `spec_pin`은 #1196 구현이 제공하는 값을 읽어 저장할 뿐 이 모듈이 계산하지 않는다.
- **모델 식별.** `model_id`·`software_id`는 `log-knowledge`의 안정 ID를 쓴다. Log Format 버전은 SW 버전이 아니다(자동 동일시 금지; 레거시 이관 때 명시 매핑). 스키마 사이 FK는 두지 않고(모듈 경계: [02 §](../../../../apps/platform-api/docs/02-domain-module-boundaries.md)) 쓰기 때 `log-knowledge`가 내놓는 읽기 포트로 존재·활성을 확인한다.

## 3. 데이터 모델 (v0.30.0 최소; 실제 컬럼·제약은 마이그레이션과 API 문서가 갖는다)

스키마 `log_lifecycle`. 테이블은 이 슬라이스가 쓰는 것만 둔다. #1330 §3의 아홉 개념과의 대응:

| #1330 개념 | v0.30.0 | 비고 |
| --- | --- | --- |
| DevelopmentProject | `development_project` | |
| DevelopmentEvent | `development_event` | 추가 전용 |
| ValidationRound | `validation_round` | 계획 revision·RuleSet은 보고만 받음 |
| SampleSetRef | `validation_round.sample_set`(jsonb) | 별도 테이블 아님. Round를 열 때부터 불변 |
| ExecutionRequest | `execution_request` | #1420의 큐 항목 |
| ValidationRunRef | `execution_attempt` | 시도(attempt)마다 한 행 |
| FindingLink | `rule_result`(근거 위치 포함) | Defect 연결은 **미구현** |
| GateDecision | `gate_decision` | 정책 자동 계산 없음, 사람 결정 기록 |
| LlmSuggestionRef | **없음** | P2, 불변식만 지금 확정 |
| (#3933) 받은 로그 | `log_lifecycle.round_log_file` + 첨부(부모 종류 `validation_round_log`) | [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md), 아래 `round_log_file`과 §15 |

### development_project

`id`, `workspace_id`, `model_id`, `software_id?`, `kind`(`new`·`redevelopment`), `stage`, `owner_actor_id`, `target_date?`, `row_version`, 생성·수정 시각.

- `stage` 닫힌 집합 후보: `registered → kickoff → alpha → beta → completed`, 어느 단계에서든 `cancelled`. 등록 마법사의 «시작»이 개발 건 생성 직후 `registered → kickoff`(착수)로 옮겨 첫 차수가 착수 단계로 열리게 하며, «개발 건 관리» 서랍은 «착수로 이동»을 두지 않는다(등록 시작과 착수가 별도 수동 단계처럼 보이지 않게 하기 위함). 되돌림은 `reopen` 한 동작(사유 필수)만, 이력에 남긴다([improvement-items 상태 흐름](../improvement-items.md)과 같은 형태). **레거시 7단계·4진행 상태의 이름과 매핑은 이관 슬라이스 몫이고, 여기서 이름을 정하지 않는다**(Open Decision D1).
- 한 모델에 열린(`completed`·`cancelled` 아닌) 개발 건은 하나만(`unique (workspace_id, model_id) where stage not in (...)`). 재개발은 새 개발 건(`kind='redevelopment'`)다. 레거시 «공정+설비사+모델» 키를 PK로 쓰지 않는다.
- `software_id`는 비어도 등록된다. SW별 Gate 승인(`beta`→`completed`)은 `software_id`가 있어야 한다.

### development_event (추가 전용)

`project_id`, `seq`, `kind`(`created`·`stage_changed`·`owner_changed`·`target_changed`·`cancelled`·`reopened`·`gate_decided`), `before`, `after`(jsonb), `reason`, `actor_id`, `at`. DB 트리거로 UPDATE·DELETE를 막는다(`improvement_item_guard`와 같은 방식). 프로젝트 변경은 같은 트랜잭션에서 이벤트와 감사 로그를 쓴다.

### validation_round

`id`, `project_id`, `seq`(개발 건 안 번호), `stage`(열린 시점 단계), `status`(`open`·`closed`), `sample_set`(jsonb), `sample_manifest_digest`, `spec_pin?`, `note?`, 생성자·시각.

- `sample_set` = `{ files: [{ fileRef, order, sha256 }], sourceOwner }`. `fileRef`는 외부 위치 문자열(불투명 값; 경로 정규화·길이 상한·허용 스킴은 [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)). 순서는 사용자가 확정하고 시간순 재정렬이나 합치기를 하지 않는다. `sample_manifest_digest`는 순서·해시를 포함한 정규 직렬화의 SHA-256이다.
- **Round를 연 순간부터 샘플·`spec_pin`은 불변**이다(As-built: 삽입 뒤 불변, 샘플 편집 동작 없음). 바꾸려면 새 Round를 연다(과거 시도는 불변 보존). 이 규칙은 DB 트리거와 서비스가 같이 지킨다.
- 수동 검증 기록(#1330 P0 «수동 검증 첨부»)은 Core 첨부(Attachments)와 등록 entity link로 Round에 붙이고 새 테이블을 두지 않는다. **As-built(#1451 c2)**: 첨부에 부모 종류(`parent_kind`, 닫힌 집합 `voc`·`validation_round`·`validation_issue`)와 종류별 읽기 판정 seam(`AttachmentParentReader`, 등록 없는 종류는 거부)을 두었다. 쓰기 = `roundEvidenceAttach`(`lifecycle.round.manage`, 열린 Round만), 읽기 = Round와 같은 가시성(`platform:view`, 같은 워크스페이스). 계약: [api/log-lifecycle.md](../../../architecture/platform-api/api/log-lifecycle.md) §Manual validation attachment. **Entity Link As-built(c3 [#1466](https://github.com/hjung3113/analytics-platform/issues/1466), [ADR-0123](../../../adr/0123-entity-links-extend-to-targets-without-managed-system.md))**: 첨부마다 `manual_validation_attachment → validation_round (evidence_of)` 링크 한 건을 `roundEvidenceAttach`와 같은 트랜잭션에 쓴다(링크 쓰기 실패 = 첨부도 롤백). Managed System이 없는 끝이라 `managed_system_id`는 NULL이고, 두 끝의 소유 모듈 읽기 권한(Round = `platform:view` + 같은 워크스페이스, 첨부 = 부모 종류 reader)으로 판단한다. 일반 `POST /entity-links`·목록·인벤토리에는 나오지 않는다(명령 전용). Gate(#1446)는 log-lifecycle 배럴의 `readRoundEvidenceLinks`로 Round와 같은 가시성의 링크를 읽는다. 개발 건 끝(`log_project`)은 같은 규칙이 허용하나 쓰는 쌍이 없어 등록하지 않았다.
- **사람 등록 항목 파일 As-built(#3807 b, [ADR-0182](../../../adr/0182-person-attached-log-evidence-files.md))**: 부모 종류 `validation_issue`는 사람 등록 항목에 붙인 로그 파일이다. 붙이기·삭제 기록은 `log_lifecycle.validation_issue_attachment_event`(추가 전용, 파일마다 `attached` 1건·`deleted` 최대 1건, `deleted`일 때만 사유 1–500자)에 남는다. 읽기 = 그 항목을 읽을 수 있는 사람, 바이트를 돌려주는 읽기(내려받기·미리보기)마다 첨부 모듈의 읽기 관문 `admitRead`가 본문 없는 열람 감사(`attachment_read`)를 남긴다. 활동 읽기에서 `deleted` 기록이 있는 파일은 붙임·삭제 두 항목 모두 이름 없이(`fileName: null`, 이름에 개인정보가 있을 수 있음) 보이고, `deleted` 항목은 삭제 사유를 싣는다. 컬럼·제약·권한은 [04 문서 0156](../../../../apps/platform-api/docs/04-database-and-migrations.md)이 갖는다.
- **받은 로그(#3933, [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md), e1a 서버 구현 완료)**: 사람이 올린 `.gz`·`.zip` 로그는 올리기 프로필 `log-archive`의 첨부로 보관하고 부모 종류는 `validation_round_log`이다. 아래 `round_log_file`이 파일 목록을 소유한다.

### round_log_file (추가 전용, #3933)

`workspace_id`, `round_id`(같은 Workspace의 `validation_round`로 합성 FK), `entry_order`(Round 안 1..n), `attachment_id`, `entry_name`(zip이면 항목 이름, gz면 올린 파일 이름), `content_sha256`(풀어낸 본문), `line_count`, `inflated_bytes`(풀어낸 크기). 파일 참조는 `attachmentId#entryName`이고 올린 사람과 시각은 첨부에 보관한다.

- 차수 로그 파일의 기본 키는 `(workspace_id, round_id, entry_order)`다. 저장할 때 첨부가 같은 Workspace의 해당 Round에 연결되어 있고 파일 참조·순서·해시가 고정 샘플 목록과 일치하는지 확인한다. Round를 열 때 한 트랜잭션으로 샘플 목록(`sample_set`)·이 표·감사를 같이 만든다. `sample_set.files[i]`와 이 표의 행은 일대일이고 `sha256`은 `content_sha256`과 같다. 샘플 목록의 불변 규칙(LLC-05)이 그대로 이 표를 지킨다: 행은 고치거나 지우지 않는다.
- e1b에서 구현할 관리자 삭제는 첨부를 보관 상태로 바꾸고 이 표의 행은 남긴다. 근거 위치가 가리키는 해시·줄 수는 유지되고 열람은 «삭제됨»으로 보인다.
- e1b에서 구현할 파일별 결과 읽기는 가장 최근 성공 시도의 `rule_result_evidence`에서 결과를 정한다(규칙은 [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md) 결정 10).

### execution_request

`id`, `workspace_id`, `round_id`, `priority`(0–2), `immediate`(bool, 소유자 2026-11-07), `state`, `request_digest`, `engine_profile_ref?`, `requested_by_actor_id`, `idempotency_key`, `attempt_count`, `max_attempts`, `not_before?`, 현재 lease(`claimed_by_actor_id?`, `lease_expires_at?`, `last_heartbeat_at?`), 생성·종료 시각.

- Round 요청의 프로파일은 Workspace의 `queue_settings.engine_profiles`에서 고른다. `default_engine_profile`은 목록의 항목 또는 null이며, 두 필드는 관리자 API에서 바꾼다. 목록 항목과 기본값은 [카탈로그 등록 규칙](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md#개정-5-2026-12-10-3952)을 따른다. 빈 목록과 null이 초기값이다.
- `engine_profile_ref`가 있는 요청은 claim 본문 `engineProfiles`에 그 프로파일을 밝힌 작업자만 가져가고, 프로파일을 밝히지 않은 claim은 `engine_profile_ref`가 없는 요청만 가져간다([ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) 개정 3, #3521).
- `immediate=true`는 실행 시간대 밖에서도 claim에 내준다([ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) 결정 8: 요청자 권한 안에서, 감사, 사용자당 동시 5건).
- `state`: `queued → claimed → succeeded | failed | cancelled`, 그리고 lease 만료·시도 소진 시 `expired`. 상태 전이 표와 lease 규칙은 [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)이 소유한다.
- `round_id`는 **필수**다. #1420 본문은 «처음엔 요청·결과만, Round는 #1330 때»라 했지만 둘이 같은 릴리스에 들어가고, 샘플 위치·해시·모델·SW는 이미 Round가 불변으로 들고 있어 요청에 따로 두면 모양이 둘이 된다. 소유자 2026-11-07이 Round 필수를 확정했다.

### execution_attempt

`id`, `request_id`, `attempt_no`, `worker_actor_id`(토큰의 Actor), `started_at`, `ended_at?`, `outcome`(`running`·`succeeded`·`failed`·`lease_expired`), `executor_version?`, `executor_digest?`, `rule_set_revision?`, `input_manifest_digest`, `result_digest?`, `verdict?`.

- `verdict`는 **서버가 `rule_result`에서 계산**한다(`pass`·`fail`·`incomplete`): `FAIL`이 하나라도 있으면 `fail`; `results`가 비었거나 `required`인 규칙에 `ERROR`·`NOT_CHECKED`·`SKIPPED`가 있거나 전달 샘플이 요청 매니페스트와 digest가 다르면 `incomplete`; 그 외 `pass`. 작업자가 보낸 요약은 저장하되 판정에 쓰지 않는다. 미지원·미검증이 `pass`에 섞이지 않게 하는 장치다.
- `input_manifest_digest`는 작업자가 실제 쓴 샘플 매니페스트의 digest로, 요청의 `sample_manifest_digest`와 다르면 결과를 받되 `incomplete`로 표시한다.

### rule_result

`attempt_id`, `rule_id`(외부 규칙 식별자), `result`(`PASS`·`FAIL`·`WARN`·`NOT_CHECKED`·`SKIPPED`·`NOT_APPLICABLE`·`ERROR`), `required`, `expected?`, `observed?`(짧은 요약 문자열, 상한 500자), `evidence`(jsonb 배열, 최대 20개; 항목 = 공통 근거 위치 `EvidenceRef`(`fileRef`, `line`, `fileSha256`)에 `hasExcerpt`를 더한 것. `EvidenceRef`는 이 문서의 이 자리가 한 곳에서 정의하고, 로그 탐색 등 다른 설계는 링크한다). 로그 발췌 본문은 별도 테이블 `rule_result_excerpt`(`rule_result_id`, `evidence_index`, `excerpt`, `deleted_at?`)에 둔다.

- **짧은 로그 발췌는 저장을 허용한다**(소유자 2026-11-07; 추천 «위치·해시만»과 다름). 상한·열람(`lifecycle.excerpt.read`, `sourceOwner` 범위 = 원본 Source ACL)·보관(Round 종료 후 90일, 관리자 즉시 삭제)·입력 검사는 [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md) 결정 7이 소유한다. `observed`·`expected` 필드와 감사 로그·알림에는 발췌 본문을 쓰지 않는다.
- `evidence.fileRef`는 해당 Round `sample_set`에 있는 것만 받는다(없으면 `validation.failed`).
- 결함(Defect)·재검증 연결은 만들지 않는다. 같은 `rule_id`·`fileRef`·`line`을 Round 사이에 비교하는 보기는 이 테이블로 나중에 가능하다.

### gate_decision (추가 전용) — **As-built(#1446 e)**

`id`, `round_id`, `target_stage`, `decision`(`approved`·`rejected`·`exception`), `basis`(jsonb: 결정 시점의 `execution_attempt` ID들과 각 `verdict`·`rule_set_revision`·`input_manifest_digest`·`spec_pin`), `reason`, `exception`(`decision='exception'`일 때 `{ riskAcceptedBy, scope, until? }`), `actor_id`, `at`.

- 서버 규칙: `approved`는 가장 최근 `succeeded` 시도의 `verdict='pass'`가 있을 때만; 없으면 `exception`(사유·위험 수용자 필수)으로만 통과한다. `fail`·`incomplete`·시도 없음은 `exception`이 아니면 `approved`가 거절된다. **검증 판정과 업무 승인은 별도 행**이고, 승인이 스크립트 판정을 바꾸지 않는다.
- 승인한 결정은 `development_project.stage`를 같은 트랜잭션에서 옮긴다. 이벤트 `gate_decided`도 같이 쓴다.
- **As-built(#1446 e, 마이그레이션 0113)**: 위 필드에 `from_stage`(결정 때 단계)·`self_approved`(저장; 결정자 = 최근 검증 실행 요청의 요청자, 요청이 없으면 Round를 연 사람)를 더했다. `basis`는 `version`, `attempts[]`(성공한 모든 시도: 시도 ID·`attemptNo`·`verdict`·`rule_set_revision`·`input_manifest_digest`·종료 시각), `decisiveAttemptId`·`decisiveVerdict`(가장 최근 성공 시도), `specPin`, `sampleManifestDigest`, 요청 digest, `evidenceLinks[]`(수동 검증 첨부의 ID와 연결 시각만)이다. 모든 결정이 개발 건 버전을 올리고(동시 결정은 한 건만 이김), `rejected`는 단계를 옮기지 않는다. 예외는 기계 판정이 `pass`가 아닐 때만 쓴다(`pass` 위의 예외는 거절). Gate는 사람 결정이다: 토큰·`system` 행위자는 결정할 수 없다. 사유·예외 범위는 Round를 읽을 수 있는 누구나 본다(감사 로그에는 없다). 계약: [api/log-lifecycle.md §Gate decision](../../../architecture/platform-api/api/log-lifecycle.md#gate-decision-node-e-1446).
- 이 슬라이스는 stale/needs_revalidation을 계산하지 않는다. 대신 비교에 필요한 digest(`spec_pin`, `rule_set_revision`, `input_manifest_digest`)를 `basis`에 고정해 두므로 나중에 계산이 추가되어도 과거 행을 고치지 않는다(§9).

## 4. 서버 모듈 경계

`apps/platform-api/src/modules/log-lifecycle/` — 새 인증·업무 권한 서비스를 만들지 않고 기존 Fastify 진입점·Menu Dispatch 엔진·Core 감사를 쓴다. 구성은 `log-knowledge`를 따른다.

```text
log-lifecycle/
  deps.ts                       # 의존 주입: db, clock, knowledgeLookup(읽기 포트), attachments, entityLinks, audit
  domain/                       # 상태 전이 표, verdict·Gate 규칙, 매니페스트 digest, 실행 시간대 (순수 함수)
  repositories/                 # 개발 건·이벤트·Round, 요청·시도·규칙 결과, gate_decision, 계층 읽기
  lifecycle-endpoints.ts        # 읽기(menu-query): models·projectDetail·rounds·roundDetail …
  project-actions.ts            # 개발 건 쓰기(menu-action)
  round-actions.ts              # Round 열기·닫기·수동 검증 첨부
  request-endpoints.ts / request-actions.ts   # 검증 실행 요청 읽기·등록·취소, 큐 설정, 발췌
  gate-actions.ts / gate-availability.ts      # Gate 결정과 결정 가능 여부 읽기
  queue-service.ts / worker-routes.ts         # 토큰 호출 전용 REST: claim·heartbeat·result·fail (ADR-0117)
  hierarchy-read.ts             # 사이드바 계층 읽기(#1449)
  index.ts                      # 배럴: 다른 모듈이 쓰는 포트
```

- **쓰기·읽기 분리.** 사람의 화면 호출은 기존 방식(`menu-query`·`menu-action`, `idempotencyKey`·`expectedVersion`, 응답 봉투)이다. 작업자 호출은 토큰 인증 REST 4개이고 [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)이 계약을 가진다. 둘은 같은 서비스·저장소를 쓰고 인증 진입만 다르다.
- **교차 모듈.** `log-knowledge` 읽기 포트(`getModel`·`getSoftware`·`getEffectiveSpecPin`), `workspace-settings`(실행 시간대), Attachments. 다른 모듈 DB에 쓰지 않는다. Validator·LLM으로 나가는 호출은 **없다**(작업자가 가져간다).
- **감사.** 모든 쓰기는 `core.audit_log`에 쓴다. 토큰 호출의 감사 Actor는 토큰의 Actor(`system` 포함)이고 토큰 ID를 세부에 둔다([ADR-0116](../../../adr/0116-platform-api-tokens-personal-and-service.md)).
- **작업자 모의(mock) 조각.** 통합 테스트와 dev 시드를 위한 참조 작업자(claim → heartbeat → 결과 제출 스크립트)를 `tooling` 아래에 둔다. 실제 사내 Validator 연동 증거로 쓰지 않으며 문서·PR에 «합성 fixture»로 적는다(#1330 §8 마지막 항목).
- **계약 산출물.** 작업자 REST의 요청·응답 스키마는 `@ap/contract-schemas`에 `v0`(잠정)로 낸다. 메뉴 엔드포인트는 기존 `endpoints.json` 규칙을 따른다.

### 권한 (capability)

| capability | 무엇 | 부여 |
| --- | --- | --- |
| `platform:view`(메뉴 권한) | 개발 건·Round·요청·결과 읽기 | 로그인 사용자 전체 |
| `lifecycle.project.manage` | 개발 건 생성·단계 이동·담당 변경·취소·reopen | Workspace 범위 |
| `lifecycle.round.manage` | Round 열기·닫기·샘플 지정·요청 등록·취소 | Workspace 범위 |
| `lifecycle.gate.decide` | Gate 결정(승인·거절·예외) | Workspace 범위, **sensitive, 세션 전용**(토큰 불가) |
| `validation.worker` | claim·heartbeat·결과 제출, 자기가 lease를 쥔 요청의 Round 받은 로그 읽기([ADR-0117 개정 4](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md#개정-4-2026-12-09-3933)) | **토큰 범위로만** 존재; 사람 세션에는 부여하지 않음 |
| `lifecycle.excerpt.read` | 로그 발췌 본문 열람 | `sourceOwner` 범위로 부여, 열람마다 감사 |

`log-dev`는 Managed System이 아니므로 `managed_system_id` 없이 Workspace 범위로 부여한다([ADR-0107](../../../adr/0107-log-knowledge-catalog-authority-keys-and-edit-rights.md) 결정 3 보충과 같은 이유). 자기 승인(요청자=결정자)은 막지 않고 이력에 표시한다(소유자 2026-11-07, 질문 9).

## 5. API 목록 (v0.30.0)

구현된 읽기·쓰기의 정확한 목록과 파라미터는 [log-lifecycle API](../../../architecture/platform-api/api/log-lifecycle.md)가 갖는다. 아래 표는 설계 시점의 윤곽이다.

### 읽기 — `POST /api/v1/menu-query`

| Endpoint id | 용도 | 비고 |
| --- | --- | --- |
| `logLifecycle.models` | 모델 목록 + 열린 개발 건의 `stage`·최근 Round 검증 상태·대기 요청 수 | `log-knowledge` 모델을 기준 행으로, 표 필터 모델([ADR-0105](../../../adr/0105-one-table-filter-model.md)): `stage`·`validation`·`processes`·`vendorId`·`active` |
| `logLifecycle.projectDetail` | 개발 건 머리 정보 + 단계 + 열린 Round 요약 | 안정 ID `projectId` |
| `logLifecycle.projectEvents` | 이력(`page`·`pageSize`) | 열람 가능한 이력 기준 순번과 합계. `AuditTimeline`에서 사용 |
| `logLifecycle.rounds` | 개발 건의 Round 목록 | |
| `logLifecycle.roundDetail` | Round + 샘플 목록 + 요청·시도 요약 + Gate 결정 이력 | `roundId` |
| `logLifecycle.roundEvidence` | Round에 붙은 수동 검증 첨부 목록(#1451) | `roundId`, `platform:view` |
| `logLifecycle.ruleResults` | 시도의 규칙 결과(서버 페이지·정렬·필터), 발췌는 `hasExcerpt`만 | `PlatformDataTable` |
| `logLifecycle.excerpt` | 발췌 본문 한 건 | `lifecycle.excerpt.read` 필요, 열람 감사 |
| `logLifecycle.requests` | 검증 실행 요청 목록 | 필터: `state`·`priority`·`modelId`·기간 |

공통 규칙(page·pageSize·sorting·filters·`{ rows, total }`·알 수 없는 파라미터 거절)은 `log-knowledge` 계약과 같다. 소유 메뉴 id는 `log-models`(개발 건·Round)와 `log-validation-requests`(요청 큐). 둘 다 `requiresScope: false`.

### 쓰기 — `POST /api/v1/menu-action`

| Action | `input` | 동시성 |
| --- | --- | --- |
| `logLifecycle.projectCreate` | `modelId`, `softwareId?`, `kind`, `ownerActorId`, `targetDate?` | none |
| `logLifecycle.projectSetStage` | `id`, `toStage`, `reason?` | version |
| `logLifecycle.projectReopen` | `id`, `reason` | version |
| `logLifecycle.projectUpdate` | `id`, `ownerActorId?`, `targetDate?`, `softwareId?` | version |
| `logLifecycle.roundOpen` | `projectId`, `sampleSet` 또는 `logUploads`(`{ attachmentIds }`, 미연결 `log-archive` 업로드 ID 목록, #3933) 중 하나, `note?`, `expectedStage?`, `expectedRoundSeq?` (`spec_pin`은 서버가 열 때 `log-knowledge` 읽기 포트로 고정, #1444) | none |
| `logLifecycle.roundClose` | `id` | version |
| `logLifecycle.roundEvidenceAttach` | `roundId`, `attachmentIds` (수동 검증 첨부, #1451) | none (idempotencyKey) |
| `logLifecycle.requestCreate` | `roundId`, `priority`, `immediate?`, `engineProfileRef?` (생략 시 기본값, null이면 프로파일 없음) | none (idempotencyKey) |
| `logLifecycle.requestCancel` | `id`, `reason?` (실행 중인 요청은 필수) | version |
| `logLifecycle.requestRestore` | `id` (대기 중에 취소된 요청) | 취소 응답의 version |
| `logLifecycle.queueSettingsUpdate` | 관리자 큐 설정. `engineProfiles?`, `defaultEngineProfile?` | none (idempotencyKey) |
| `logLifecycle.gateDecide` | `roundId`, `targetStage`, `decision`, `reason`, `exception?` | version(프로젝트) |

### 작업자 — 토큰 호출 REST (`v0`, 계약은 [ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md))

```text
POST /api/v1/validation-queue/claim { engineProfiles? } → 200 { request, attempt, leaseExpiresAt } | 204 | 422
POST /api/v1/validation-queue/requests/:id/heartbeat → 200 { leaseExpiresAt } | 409 lease_lost
POST /api/v1/validation-queue/requests/:id/result    → 200 | 200 (같은 digest 재전송) | 409 conflict
POST /api/v1/validation-queue/requests/:id/fail      → 200
```

## 6. 화면 IA

### 6.1 Requirements

- 개발 담당자: 내 모델이 어느 단계에서 어떤 검증 상태인지 한눈에, 다음 행동(Round 열기·요청 등록)으로 바로 간다.
- 검토자: Round의 결과를 규칙별로 보고 실패 위치로 가고(파일·줄은 외부 원본 링크 또는 `unresolved`), Gate 결정을 근거와 함께 남긴다.
- 운영자: 요청 큐의 대기·진행·만료를 보고 막힌 요청을 취소하거나 우선순위를 바꾼다.

### 6.2 IA — 메뉴 배치(정적 Registry, 객체는 안정 ID)

```text
log-dev
├─ 로그 개발 프로세스 (logModels)
│  ├─ 개발 작업           log-start-board          /log-dev/log-start-board
│  └─ 모델 목록           log-models               /log-dev/log-models
├─ 대기열 (logCross)
│  ├─ 검수 대기           log-my-queue             /log-dev/log-my-queue
│  ├─ 검증 요청           log-validation-requests  /log-dev/log-validation-requests
│  └─ 결함 목록           log-defects              /log-dev/log-defects
├─ 기준 (logRules)         검증 규칙 · 테스트 데이터셋
├─ 지식 허브 (logKnowledge)
└─ 로그 분석 (logAnalysis) 로그 탐색
```

개발 건·차수 상세는 모델 목록 아래의 숨은 상세 주소다. 검수 대기는 항목 결정 권한이 있을 때 사이드바에 표시한다.
기존 메뉴의 ID, 표준 주소, `/log/…` 별칭과 상세 경로는 유지한다. 그룹과 화면 이름의 결정은 [ADR-0065 개정](../../../adr/0065-log-dev-and-improvement-spaces-work-queue-first.md#개정-2026-12-13-3933-개발-작업과-두-목록)을 따른다.

토큰 관리 화면([ADR-0116](../../../adr/0116-platform-api-tokens-personal-and-service.md))은 내 활동의 개인 토큰(`/tokens`)과 운영 콘솔 권한 그룹의 서비스 토큰(`/operations/service-tokens`) 두 메뉴다(탭 없음, 소유자 2026-11-07).

### 6.3 Conceptual Contract (화면별 최소)

**모델 목록 (`PlatformDataTable`, 필터 표)**
- 열: 모델, 설비사, 공정, 개발 단계, 검증 상태(`검증 전`·`요청 대기`·`실행 중`·`통과`·`실패`·`불완전`·`Gate 승인됨`), 대기 요청, 갱신.
- 검증 상태는 **가장 최근 Round의 가장 최근 시도 `verdict`와 요청 `state`에서 파생**한 표시값이고 Gate 승인과 구분해 별도 열(`Gate`)로 둔다. `incomplete`·`미지원`을 `통과`로 보이지 않는다.
- 개발 건이 없는 모델도 행으로 보인다(`개발 건 없음`) — 행 동작: 「개발 건 만들기」(권한 있을 때).
- 필터 표(위 열)와 **사이드바 설비사→공정→모델→SW 계층 탐색**을 함께 쓴다. [ADR-0118](../../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)의 메뉴 `navTree` + SDK `HierarchyNav`(모델은 `mode: tree`, 소유자 2026-11-07 컨펌)로 네 단계와 노드 종류·목적지를 선언한다. 모델 노드는 안정 객체 ID로 등록된 메뉴·개발 건 상세를 연다. **As-built(#1449, 부분 구현)**: 노드 조회(`listChildren`·`resolveAncestors`·검색)는 메뉴의 `Source`가 `logLifecycle.hierarchy` 선언 엔드포인트로 조립한다. 설비사·공정과 `vendorId`·`processId`·`modelId` 전체 모델 필터 주소는 조상을 복원한다. 모델·SW의 개발 건 링크는 객체 ID 경로 `node`(`v/<vendor>/p/<process|none>/m/<model>[/s/<sw>]`)를 담고, 프로젝트 내 Round 이동에서도 보존해 현재 노드를 표시한다. `node` 없는 개발 건·Round 딥링크에서 현재 노드를 찾는 기능만 **미구현**이다. 동기 `currentNodeId`가 경로 조회 결과를 받을 SDK seam은 [백로그](../../../../.planning/backlog.md)의 확장 결정 뒤 재개한다. 본문 `HierarchyExplorer`·`HierarchyBreadcrumb`은 보류이며 필터 표와 지식 허브 «모델 탐색» 표는 유지한다.

**개발 건 상세 (Management 상세)**
- [개발 건 작업 공간](#15-받은-로그와-개발-건-작업-공간-3933)에 모델·SW·설비사·담당·개발 단계, 자료와 차수 선택을 위에 고정하고 선택한 작업 단계를 표시한다. 본문 이력은 `AuditTimeline`을 사용한다.
- 개발 건 관리에서 담당·SW·목표일을 수정하고 서버가 허용한 단계 중 «착수로 이동»을 제외한 단계 이동·취소·재개를 연다(착수 진입은 등록 시작이 맡는다).

**차수 상세**
- 개발 건 주소 `/log-dev/log-model-project/:projectId?round=:roundId&stage=validate&view=verify`에서 해당 차수의 결과를 연다. `/log/models/:projectId`는 같은 화면의 별칭이다. 이전 주소 `/log-dev/log-model-round/:projectId/:roundId`와 `/log/models/:projectId/rounds/:roundId`는 같은 개발 건과 차수를 열고 브라우저 이력의 현재 항목을 교체한다. 북마크나 공유 주소로 열어도 요청·시도·상세 선택과 검증된 돌아가기 주소를 복원한다.
- 구역: 샘플 목록(순서·파일 참조·해시, 요청 후 읽기 전용), 고정된 명세(`spec_pin`, 없으면 `미고정`), 요청·시도 표(상태·lease 만료 시각·시도 번호), 규칙 결과 표(결과·필수·기대/관측·근거 위치), Gate 결정 이력 + 「Gate 결정」 패널(세션 전용, 서버가 결정 가능 여부와 이유를 `DataTrustIndicator` 문구로 보여줌).
- 로그 발췌: 규칙 결과 행에 발췌 있음 표시만 보이고, 「발췌 보기」를 눌러야 본문이 열린다(권한 없으면 숨김 대신 «권한 없음» 사유 표시, 삭제됐으면 원인을 단정하지 않고 «발췌 상태 알 수 없음», R3).
- 근거 위치 링크: 외부 도구가 있으면 그쪽으로, 없으면 `원본 확인 불가`. 해시 불일치는 경고 배지.
- 모든 빈 상태는 이유를 말한다(`요청 없음`, `작업자가 아직 가져가지 않음(실행 시간대: 평일 22:00–06:00)`).

**검증 요청 (`log-validation-requests`)**
- 열: 요청, 모델·SW, 차수, 우선순위·「즉시」 표시, 상태, 대기 시간, 마지막 하트비트, 시도 횟수, 요청자.
- 「요청 등록」 서랍에는 차수, 우선순위, 실행 프로파일, 「즉시 실행」이 있다. 차수 상세에서 열면 해당 차수로 고정한다. 샘플은 그 차수에서 가져온다. 「즉시 실행」을 선택하면 실행 시간대 밖에도 작업자가 요청을 가져갈 수 있다. 한도와 현재 실행 시간대를 함께 표시한다.
- 실행 프로파일은 기본 프로파일이 먼저 선택된다. 처음 읽은 목록이 비면 선택 칸을 숨긴다. «프로파일 없음»을 포함해 선택지가 4개 이하면 [Components §13 규칙 6](../../../contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183)에 따라 라디오 카드로 표시하고, 5개부터는 선택 상자를 쓴다. 서랍이 열린 동안 목록을 다시 읽어도 입력 방식과 선택값을 유지한다. 라디오 카드의 이름과 선택 상자 아래의 선택값은 줄을 바꿔 전체를 표시한다. 선택값을 쓸 수 없으면 이름과 사유를 표시하고 다른 프로파일이나 «프로파일 없음»을 고르게 한다. 등록 당시의 실행 프로파일은 요청 목록과 상세에서 확인한다.
- 행 서랍(`DetailDrawer`): 시도 이력, 결과 요약, 취소.

### 6.4 Wireframe 수준

1440×900과 1280 폭만 다룬다(데스크톱 범위). 전체 높이를 채우는 표 + 오른쪽 서랍 구조이고 새 컴포넌트는 만들지 않는다 — `PlatformDataTable`·`DetailDrawer`·`AuditTimeline`·`DataTrustIndicator`와 기존 단계 스테퍼 후보를 찾는다(없으면 Open Decision D5). **시각이 바뀌는 구현 전에 `?variant=` 시안을 아티팩트로 컨펌**받는다(루트 AGENTS «UI는 프로토타입 컨펌 뒤 구현»). 컨펌된 안은 §12.1의 수정 A다.

### 6.5 URL

`/log/models/:projectId/rounds/:roundId`처럼 **안정 ID만** 주소에 둔다. 표 필터·정렬·열린 서랍은 기존 화면 상태·복원 계약을 따르고, 원본 로그 위치·토큰·샘플 목록을 주소에 직렬화하지 않는다.

## 7. 구현 노드 분할과 상태

티어는 `tier.sh`·PROFILE §Size and path 기준(`apps/platform-api`·`platform-web`·`packages/sdk/*` 비테스트 소스는 full, 문서·메뉴 샘플은 light). 한 노드 = 한 PR 기본.

| 노드 | 내용 | 기대 티어 | 선행 |
| --- | --- | --- | --- |
| 0 | ADR 0116·0117·0118 확정(소유자 답) + 이 문서 Candidate→As-built 전환 계획 | light | 소유자 답 |
| a | **API 토큰 코어**([ADR-0116](../../../adr/0116-platform-api-tokens-personal-and-service.md)): 테이블·발급·폐기·인증 훅·scope ∩ 권한 판정·감사·고위험 거절. **As-built** #1442(PR #1456): `core.api_tokens`(0101), 토큰은 `menu-query`·`menu-action`과 검증 작업자 REST 4개(claim·heartbeat·result·fail, ADR-0117)를 호출할 수 있고 Gate 결정 같은 세션 전용 동작은 거절된다, 계약은 [auth.md](../../../architecture/platform-api/api/auth.md)·[05](../../../architecture/platform-api/05-permission-policy.md) | full, `impl-complex` (권한 경계) | 0 |
| b | **As-built** #1443: 확인된 A안(표 + 발급 서랍), 개인 `/tokens`(내 활동)·`/operations/service-tokens`(운영 콘솔 권한), 복수 권한 묶음·일회 표시·폐기. 화면은 `packages/feature/screens/src/features/api-tokens/`, 묶음은 `packages/feature/shared/src/enums/api-token-bundles.ts`. 서비스 목록은 기본 서비스 토큰만, 「개인 토큰 포함」으로 전체(ADR-0116 3a); review-ux·일관성 점검·impeccable·mock/real E2E 통과. | full, `ux=required` | a |
| c | `log-lifecycle` 스키마·마이그레이션·개발 건·이벤트·Round 쓰기·읽기 — **As-built**(#1444; 수동 검증 첨부는 c2 #1451, 구현됨) | full, `impl-complex`(상태·순서 로직) | 0 (a와 독립) |
| d **As-built** #1445 | 검증 실행 요청 큐([ADR-0117](../../../adr/0117-validation-request-queue-claim-lease-heartbeat.md)): `execution_request`·`attempt`·`rule_result`, claim/lease/heartbeat/멱등 결과, 실행 시간대, verdict 계산, 참조 작업자 모의 | full, `impl-complex` | a, c |
| e **As-built** #1446 | Gate 결정 + 근거 스냅샷 + 단계 연동 | full, `impl-complex`(권한·승인 경계) | c, d |
| f **As-built** #1447 | 모델 표·개발 건/차수 상세·검증 실행 요청. #1809 수정 A의 결과 우선 배치와 Gate 상세 슬롯은 §12.1을 따른다. `PlatformDataTable`·`DetailDrawer`·`AuditTimeline`을 재사용한다. 사이드바 계층은 g2 #1449가 연결한다; | full, `ux=required`, 시각 부분은 `impl-complex-sol` high | c(읽기), d·e(쓰기), 시안 컨펌 |
| g | **#1108 SDK 조각**([ADR-0118](../../../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)): `navTree` + `HierarchyNav`, 합성 source·실제 AppShell 테스트 — **As-built**(#1448, 호스트 검증 대기; 본문 조각 보류) | full, `impl-complex`(공개 API `sdk:api`) | 시안 컨펌(소비자는 확정) |
| g2 **As-built(부분)** #1449 | `log-models` tree 선언·4단계 source·서버/합성 조회·노드 목적지 연결. 계층 링크의 개발 건·Round는 객체 경로 `node`로, 모델 목록은 `vendorId`·`processId`·`modelId`로 현재 노드를 복원한다. `node` 없는 개발 건·Round 딥링크만 SDK seam 결정 전 미구현([백로그](../../../../.planning/backlog.md)) | full, `ux=required` | g, c |
| h **As-built** #1450 | 통합: 계약 E2E 한 건(서비스 토큰 발급 → 등록 → claim·heartbeat·결과 → verdict → Round 읽기 → 세션 Gate → 단계·이벤트·감사), 소유 문서 갱신, `.planning` 줄. 아래 §13 | full | a–f |

병렬: a∥c, g는 독립(파일이 겹치지 않음). 도메인 스키마를 바꾸는 노드(c·d·e)는 마이그레이션 노드의 규칙(전체 백엔드 `test:integration`)을 따른다([traps](../../../../.agents/conductor/addenda/traps.md)).

## 8. 반례와 대응 (v0.30.0 범위만)

| 위험 | 대응 |
| --- | --- |
| 일부 규칙만 실행됐는데 `pass` | `required` 규칙의 `NOT_CHECKED`·`ERROR`·`SKIPPED`는 `incomplete`; 서버 계산 |
| 작업자가 다른 샘플로 실행 | `input_manifest_digest` ≠ 요청 digest이면 `incomplete` + 경고 |
| 같은 결과 재전송·동시 제출 | `result_digest` 멱등: 같은 digest는 같은 응답, 다른 digest는 `409 conflict.stale_write` |
| 작업자 사망·네트워크 단절 | lease 만료 → `queued` 복귀(시도 소진 시 `expired`); 늦게 온 결과는 `lease_lost` |
| 유휴 시간 밖 claim | 서버가 `204`(내줄 요청 없음)로 응답; 우회 불가 |
| 사람이 거짓 통과 | `fail`·`incomplete`·시도 없음의 통과는 `exception`(사유·수용자 필수)으로만, 기록은 일반 승인과 구분 |
| 발췌로 비밀·개인정보 유출 | 상한, 비밀 패턴 거절, 분리 저장·기본 숨김, `sourceOwner` 범위 열람 권한·열람 감사, 90일 삭제, 감사·알림·검색에 본문 금지 |
| 「즉시」 남용으로 낮 시간 부하 | 요청자 권한 안에서만, 사용자당 동시 5건, 감사, 관리자 집계 |
| 토큰으로 Gate 승인 | 고위험 동작은 세션 전용(ADR-0116); 서버 거절 테스트 필수 |
| 샘플 변경 후 이전 PASS 재사용 | Round는 열린 순간부터 샘플 불변; 변경은 새 Round |
| 원본 Validator가 없는데 «연동됨» 표시 | 연동 표시 자체가 없다. 참조 작업자는 «합성 fixture»로만 표기 |

## 9. 미구현 목록 (다시 여는 조건)

| 항목 | 이유 | 다시 여는 조건 |
| --- | --- | --- |
| Validator·LLM 호출 어댑터 | 사내 인터페이스 실사 전 | 실제 CLI/API/출력/권한 실사 완료(#1330 §9-1) |
| LLM 자동 의견 생성·초안 연결(`LlmSuggestionRef`; 의견 저장 자체는 ADR-0117 개정 2) | P2, 사내 모델 능력 측정 전 | 측정 완료 + #1198 초안 경로 |
| Gate stale/needs_revalidation(재검증 필요) 계산 | 노드 e는 digest만 `basis`에 고정(구현 안 함) | 두 번째 Round 비교가 필요한 시점 |
| Defect·재검증·Task/VOC 연결 | P3 | FindingLink의 실제 소비자 |
| 레거시 이관(키 매핑·7단계 매핑) | 소유자 결정: 이번 릴리스 제외 가정 | 이관 슬라이스 착수 |
| `logCross`·`logRules`·`logMyWork` 확장 | #1346 P1–P2 | 이 슬라이스 병합 후 |
| Round 상태 `staged`(열기 전에 며칠에 걸쳐 올리기, #3933) | 지금은 미연결 업로드(24시간)와 «열린 뒤 파일은 다음 차수»로 충분하다 | 사용자가 며칠에 걸쳐 올리다 열어야 한다는 보고가 있을 때 |
| 받은 로그 항목의 미리보기·줄 참조(#3933 노드 j) | [서버 읽기](../../../architecture/platform-api/api/log-lifecycle.md#received-round-logs-3933) 구현. 차수의 파일·줄 참조로 행 창을 읽고 열람 감사 기록 | 차수 화면에서 미리보기를 연결할 때 |
| 설비사 질문 시트 왕복(설비사가 돌려준 엑셀을 붙여 넣어 확인 대기를 닫음) | 설비사 답은 사람이 결정으로 기록한다. 지금은 질문 목록 내보내기까지다([설비사 확인 대기](#설비사-확인-대기)) | #3933 머지 |
| 같은 원인 묶음 판단 | 다음 릴리스. 항목은 안정 키 단위로 결정한다 | #3933 머지 |
| 사람이 찾고 작업자가 놓친 결함 → 검사 초안 | 다음 릴리스 | #3933 머지 |
| 배포 전 항목의 안정 키 채움 | 키는 작업자가 제출할 때 보내고 스냅샷은 불변이라 채울 수 없다 | 없음(불가능). 옛 항목은 «—»로 보인다 |
| 옛 거절 결정을 관행·오탐으로 가르기 | 어느 쪽인지 적힌 근거가 없다. 사람이 새 결정 버전으로 분류를 다시 정할 수 있다 | 옛 거절 행의 분류 근거가 남는 경로가 생길 때 |
| 작업자가 설비사 확인을 추천 | 추천 분류는 결함·관행·오탐 셋이고 설비사에게 물을지는 사람이 정한다 | 설비사 질문 초안이 필요해질 때 |
| 직전 차수의 결정을 한 번에 적용 | 차수 이력은 보여 주고 결정은 사람이 하거나 판단 규칙으로 남는다 | 차수별 반복 결정이 판단 규칙·자동 분류로도 줄지 않을 때 |
| 자동·판단 규칙 결정 여러 행을 한 번에 정정 | 정정은 행 하나·사유 하나다. 묶음 조작은 [규칙 12](../../../contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183)의 `BatchActionBar`가 생길 때 | `BatchActionBar` 구현 뒤 |
| `vf_review_item.review_kind` 열과 그 덮는 색인 제거 | 작업자가 추천을 보내면 서버가 분류를 정한다. 읽는이가 모두 옮은 뒤 계약 단계로 없앤다 | 작업자가 두 차수 연속 추천을 보낼 때 |

## 10. Open Decisions (이 문서)

| ID | 결정 | 추천 | 이유 |
| --- | --- | --- | --- |
| D1 | `stage` 닫힌 집합 이름과 레거시 7단계 매핑 시점 | 새 이름 5개 + 취소, 매핑은 이관 슬라이스(레거시 이관 제외: 소유자 2026-11-07) | 레거시 원문을 모르는 채 이름을 정하면 이관 때 어긋남 |
| D2 | Gate 결정이 v0.30.0에 들어가는가 | **결정됨**: 들어간다(소유자 2026-11-07) | |
| D3 | 자기 승인 | **결정됨**: 막지 않고 이력에 표시(소유자 2026-11-07) | |
| D4 | 우선순위 단계 수(비소유자 결정 아님, 시작값) | 3단계(0–2) | #1420 «우선순위» 요구만 충족 |
| D5 | 단계 스테퍼 컴포넌트 | 기존 후보 조사 후 없으면 메뉴 로컬로 시작 | 소비자 2–3곳 확인 전 공통화하지 않음(§24) |
| D6 | 수동 검증 첨부 = 첨부 + entity link | **결정됨**(소유자 2026-11-07); 첨부 부모 종류 등록은 **구현됨**(#1451 c2). 확인 결과: 첨부는 `voc.voc_attachments`(voc_id/comment_id)만 쓰고 권한이 VOC 읽기에 묶여 있어 종류 레지스트리가 없었다 → 종류 열 + 종류별 reader를 추가 | Entity Link 등록은 **구현됨**(c3 #1466, ADR-0123 — 소유자 2026-11-08 option B: 공통 Entity Link를 Managed System 없는 대상까지 넓힘). |
| D7 | `observed` 500자·근거 20개·발췌 2,000자·시도당 256KB·보관 90일·「즉시」 동시 5건 | 이 값으로 시작 | 측정 전 시작값, 실제 Validator 출력 확인 후 조정 |

## 11. 노드 d As-built 메모 (#1445)

- 구현 위치와 계약: [log-lifecycle API §Validation request queue](../../../architecture/platform-api/api/log-lifecycle.md). 설계와 달라진 점: 발췌 열람 권한 `lifecycle.excerpt.read`는 «sourceOwner 범위»를 권한 모듈이 표현하지 못해 `log_lifecycle.excerpt_reader` 표로 둔다(관리자가 부여·철회). `validation.worker`는 capability가 아니라 서비스 토큰 전용 scope(`TOKEN_ONLY_SCOPES`)다. 큐 설정(실행 시간대·lease·«즉시» 한도·발췌 보관일)은 `workspace_settings`가 아니라 `log_lifecycle.queue_settings`에 둔다. 요청 우선순위는 숫자가 클수록 먼저 가져간다. 하트비트는 감사하지 않는다. lease가 끝나 `queued`로 돌아갔지만 아무도 가져가지 않은 시도의 하트비트는 같은 시도에 lease를 되돌려 준다(결정 4). 만료된 lease의 복귀는 claim 호출이 처리한다(주기 작업 없음).
- 발췌 삭제(결정 7)는 구현했다: Round 종료 + `excerptRetentionDays` 뒤 본문을 물리 삭제하는 일일 작업 `lifecycle.excerpt_purge`와 관리자 즉시 삭제 `logLifecycle.excerptDelete`(Round·시도 범위, 사유 필수, 감사에 본문 없음). 아직 없음(다시 여는 조건): `queued` 요청의 우선순위 변경, Round를 닫을 때 대기 요청 자동 취소(지금은 가져가지 않고 사람이 취소).



## 12. 노드 f As-built (#1447, #1809)

- 소유자 2026-11-12 확정 수정 A. 내부 단계 값은 그대로 두고 화면은 등록·착수·알파·베타·완료의 5단계, 취소는 별도 배지로 표시한다. 용어는 «개발 건». 등록 마법사의 «시작»이 생성 직후 착수(`kickoff`)로 옮기므로 «개발 건 관리» 서랍에는 «착수로 이동»을 표시하지 않는다(등록 시작과 착수가 별도 수동 단계로 보이지 않게 하기 위함). Gate는 헤더 상태와 우측 상세 슬롯으로 제공하고 검증 판정과 구분한다.
- 모델 표(`/log/models`), 숨은 개발 건 상세(`/log/models/:projectId`)와 차수 호환 주소(`/log/models/:projectId/rounds/:roundId`), 검증 실행 요청(`/log/validation-requests`). 화면은 `packages/feature/screens/src/features/log-lifecycle/`, 메뉴 조립은 `menus/log-dev/log-models/`. 조회·쓰기는 기존 Kernel menu-query/action 훅을 주입하고, 이동은 feature host seam을 통해 `linkTo`로 연결한다. 모델 표는 `includeClosedProjects: true`로 열린 개발 건을 우선하고 없으면 최근 종료·취소 건을 표시한다(A2). 기존 API의 기본값은 열린 개발 건만으로 유지하며, 종료·취소 행에서도 새 개발 건을 만들 수 있다.
- 모델 검색·단계/검증/설비사/공정/활성 필터·정렬·페이지, 요청 상태/우선순위/모델/기간 필터·선택, 규칙 결과/필수/정렬·선택 시도와 상세 탭을 주소에서 복원한다. 샘플 위치·해시·발췌·사유는 URL에 넣지 않는다.
- **보호 조회(#4164).** 모델과 시작 보드는 새 응답을 기다리는 동안 이전 행과 집계를 감추고 검색과 필터를 유지한다. 시작 보드·내 작업·결함 목록에서 연 VF 상세는 선택한 항목의 새 응답으로 제목·근거·결정 동작을 다시 표시한다. 개발 건 등록은 조회 중에도 초안을 유지한다. 등록이 이어지려면 응답에서 받은 개발 건 ID가 제출한 모델에 속해야 하며, 차수를 열었다면 받은 차수 ID가 그 개발 건에 속해야 한다. 모델 목록 응답으로 확인할 수 없으면 해당 ID로 상세를 조회한다.
- Round의 요청 목록은 `requestsPage`, 규칙 결과는 `rulesPage`(각각 1부터 시작, 생략 = 첫 페이지)를 쓴다. 요청 페이지 변경은 요청·시도 선택과 규칙 페이지를, 요청 선택은 시도·규칙 페이지를, 시도 선택과 규칙 필터·정렬 변경은 규칙 페이지를 한 URL 변경에서 초기화한다. 모델·검증 실행 요청 목록과 이력의 기존 `page`는 유지한다.
- 신규 개발 건, 속성 수정, 서버 허용 단계 이동·재개, 샘플 순서 확정 후 Round 열기/종료, 고정 Round 또는 모델→Round 선택 요청 등록, 시도·결과·취소를 제공한다. 발췌는 명시적 클릭 때만 열며 권한 없음·삭제 상태를 구분한다. 주입된 원본 도구와 샘플 해시가 맞는 근거만 원본 탭으로 연결하고, 그렇지 않으면 원본 확인 불가로 표시한다.
- 서버 보강은 모델·Round·요청 표시용 projection, `roundDetail.gateAvailability`, `queueStatus`, 규칙 결과 서버 정렬뿐이다. 마이그레이션·권한·GRANT 변경 없음. 실제 Validator 연동은 여전히 미구현(§9); mock은 합성 fixture다.
- **실행 프로파일 대기 안내(#3524).** 대기 중인 검증 요청 상세와 회귀 실행 등록 서랍에서 실행 프로파일이 `queueStatus.unclaimedProfiles`에 있으면 최근 요청을 가져간 작업자가 없다는 안내를 표시한다. 프로파일 이름과 작업자 배포를 확인하도록 안내한다. 조회 응답에서 안내할 프로파일을 받지 못하면 기존 상태만 표시한다. [API 응답과 판정 기준](../../../architecture/platform-api/api/log-lifecycle.md)
- **시각 표기(#2587).** 시도 시작·종료, 모델 갱신, 최근 활동, lease 만료, 하트비트, 항목·댓글·연결·정정 시각, Gate 결정 시각, 의견 시각은 실제 시점이다. 그래서 [kernel §6.3](../../../contract/kernel/06-04-time-contract.md#63-시간-계약-decided-다중-사업장-같은-날짜교대일영업일은-open-domain-decision)의 Kernel 표기로 **사용자 시간대**에 보이고 «KST» 꼬리표를 달지 않는다. 표·목록 칸은 `list`, 상세·요약 줄은 `summary`, 항목·댓글·정정·Gate 결정 이력은 `feed`다. 없는 시점은 `—`이고 아직 하트비트가 없는 요청만 «없음»이다. 화면은 호스트 seam `time`을 쓴다. seam을 제공하는 `MenuQueryHost`는 feature-screens에 있고, `menus/log-dev/log-models`의 `LifecyclePage`가 `@ap/kernel` `useTimeNotation()`을 `time`으로 넘긴다. 실행 시간대(`runWindow`)는 시점이 아니라 Workspace IANA 시간대의 벽시계라서 시각을 그대로 두고, 한 줄 요약에서도 항상 `runWindow.timezone`을 함께 쓴다. 그 옆의 서버 시각은 실행 시간대의 시각과 비교하라고 두는 값이다. 그래서 사용자 시간대가 아니라 **실행 시간대의 표준 시간대(IANA 이름)**로 `list` 표기하고 그 이름을 붙인다. 요청 기간 필터(`requestedFrom`·`requestedTo`) 입력은 사용자 시간대이고, 실제 시점 URL 값은 ISO 오프셋 포함(`YYYY-MM-DDTHH:mm±HH:MM`), 오프셋 없는 옛 값은 +09:00이다. 사용자 시간대 변환은 호스트 seam `time.input`이 SDK `instantToLocalField`·`localFieldToInstant`로 하며, 일광 절약 시간 전환으로 없거나 두 번 있는 시각은 이유와 함께 거절하고 URL을 바꾸지 않는다. seam이 없으면 목록 대체 표기와 같은 +09:00이다.

### 12.1. 결과 중심 Round workbench (#1809)

**Decided — 소유자 2026-11-12, 수정 A; 진단 탭 B는 소유자 위임 결정(2026-11-15).** Gate 위치와 저장·링크 상태 변경도 승인한 범위다. 새 SDK API·검증 엔진·결함 저장·토론 저장은 추가하지 않는다. 기존 표·탭·상태 배지·DetailDrawer와 토큰을 재사용한다.

- Round는 모델·SW/개발 건·Round, 최신 실행 상태, 선택한 완료 시도의 서버 판정을 먼저 보여 준다. 모델·SW/개발 건·Round와 실행/판정을 짧게 표시한다. 최신 실패·대기와 과거 완료 판정은 별도 축이다. 기본 완료 시도는 서버 Gate 근거의 결정 시도이며, 선택한 시도의 서버 집계로 실패·미검증·전체 규칙 수를 표시한다. 현재 25행 페이지에서 합산하지 않는다. 검증 실행 요청이 없는 Round의 개발 건 요약은 완료 시도·규칙 결과 없음과 서버 결함 집계의 제공 여부를 표시한다.
- 개발 건 자동 검증 단계는 `실행 정보` / `결과·결함` / `차수 토론` / `원본` / `설정·이력`을 표시한다. 검수 단계는 `로그 검증 항목`에서 시작한다. 결과를 열면 문제 규칙을 우선 표시한다. 이전 차수 주소는 같은 개발 건의 차수 작업 공간으로 이동한다. 샘플 위치·해시·고정 명세·요청·lease·시도 이력과 Round 관리 동작은 설정·이력에 둔다. 메타데이터·해시·시도 이력은 기본 화면에서 숨기고 설정·이력 탭에 둔다. 개발 건의 속성·단계 스테퍼는 개발 건 화면에만 둔다.
- 규칙 표 다음에 서버 `validationIssues`(이 Round에서 등록했거나 이 Round에 연결된, 읽을 수 있는 항목)의 사람 등록 항목 표를 둔다. 헤더의 «사람 등록 항목으로 이동» 버튼은 키보드와 클릭으로 표 영역에 이동하고 포커스를 준다. 헤더 수는 서버가 주는 ACL 적용 Round 전체 수만 쓴다. 서버는 ACL을 적용한 `counts`를 이미 주지만 화면·mock 계약이 아직 쓰지 않으므로(백로그) 헤더에 수를 두지 않고, 수가 없는 표·Gate 근거·Round 열의 상태 설명에 `사람 등록 항목 집계 불가`로 표시하며 0도 만들지 않는다. 표는 cursor 페이지이며, 쓰기 뒤 같은 페이지가 다시 응답하면 새 snapshot이므로 첫 페이지로 돌아간다. 상태 값(H3)이 없으므로 `미해결`이라 부르지 않는다. 항목 상세·토론·등록·연결은 [#1808 N3](validation-issues-discussion.md#6-18151809-경계와-구현-노드)이며 원본 탭이나 규칙 결과를 막지 않는다.
- 모든 규칙 상태는 ID/기대 요약의 상세 열기 버튼을 제공한다. 우측 `DetailDrawer`에 기대·관측 원문, 근거 없음·권한 없음·삭제·오류·조회 중과 의견 없음을 표시한다. 관측 요약에서는 같은 문장 반복을 줄이되 상세 원문은 보존한다. 발췌는 명시적으로 열 때만 읽는다. 시도 진단(B1/B2)은 개발 건의 `결과·결함`에서 규칙 표와 사람 등록 항목 아래에 둔다(#4133, 시안 A). 선택 시도 번호·목록·상세를 보인다. 목록과 상세는 같은 카드 표면·경계의 프레임으로 나란히 둔다. 짧은 목록의 여백은 프레임 안에 남으며, 긴 목록·상세는 같은 행 높이로 늘어나 페이지의 세로 스크롤 하나를 쓴다. 실제 콘텐츠 폭이 64rem 미만이면 기존처럼 위아래로 쌓고 각 프레임은 내용 높이를 따른다. 16열 표는 표 영역 안에서 가로 스크롤한다. 미선택·진단 미제출·규칙 필터 빈 결과도 프레임 안에 표시한다. 추가 첨부(B3)는 Source 산출물 읽기 포트가 생긴 뒤 연다.
- 헤더의 Gate 상태와 `lifecycle:gate-decide` 권한자의 `Gate 결정` 버튼은 같은 우측 슬롯을 쓴다. 처음에는 결정 종류를 고르지 않는다. 결정·사유·예외 입력 초안과 기록 action·결과·동일 요청 재시도는 Round 수명에 속한다. 슬롯 교체·닫기·탭 방문 중에도 진행 중 결과를 받고 재시도가 유지되며 URL에 저장하지 않는다. 입력한 초안이 있으면 다른 차수나 화면으로 떠나거나 새로고침하기 전에 묻는다. 기록 동작의 이름은 `Gate 결정 기록`이다. 읽기 전용 서버 근거는 Gate의 결정 시도에 대한 실패 규칙과 미해결 결함 집계를 보여 주며 verdict를 바꾸지 않는다.
- URL의 `rule`은 규칙 결과 UUID, `issue`는 사람 등록 항목 UUID다. 규칙을 열 때 `request`·`attempt`도 같은 변경으로 고정한다. 개발 건 결과 주소의 `view=verify`는 규칙부터 표시한다. `view=diagnostics`는 같은 결과 탭의 진단 영역으로 이동해 포커스를 준다. `discussion` / `source` / `history`는 각각의 탭을 연다. 결과 범위는 `result`(생략 = 문제만, `all` 또는 결과 값)다. 페이지·필터·정렬을 함께 복원한다. 선택한 규칙 상세는 표 페이지·의견 필터와 독립적으로 UUID를 찾는다. 현재 API에 단건 조회·ID 필터가 없어 선택한 시도의 필터 없는 25행 페이지를 순서대로 읽고, 전체 조회 후에도 없는 UUID만 찾을 수 없다고 표시한다. 요청/시도/요청 페이지 전환은 종속 규칙·항목 선택과 `diagnostic`·`diagnosticRule`을 초기화한다. `diagnostic`은 `<producer>:<itemKey>`이며 첫 `:`에서 나눠 API의 두 문법으로 검증한다. `diagnosticRule`은 규칙 결과 UUID 필터다. 개발 건에서 규칙 Drawer의 진단 열기는 Drawer를 닫고 `view=diagnostics`와 이 필터를 한 번에 설정한다. 규칙 출처의 진단은 `view=verify&rule=`로 돌아간다. 명시한 항목 선택은 이력에 쌓고 없는 항목을 다른 항목으로 대신하지 않는다. `diagnostic`이 없으면 탭 열기·규칙 필터 변경·목록 페이지 변경·시도 변경 시 현재 목록의 첫 행 상세를 자동으로 표시하며 URL은 쓰지 않는다. 목록 권한이 없으면 자동 선택과 상세 읽기를 하지 않는다. 선택할 행이 없을 때만 선택 안내를 표시한다. 진단 읽기는 결과 탭이 열렸을 때 실행하며(목록 뒤 첫 항목 상세 1회), 재진입·재조회는 이전 본문 없이 새 Source ACL 응답만 표시한다. 권한 없음·보관 만료·관리자 삭제는 같은 상태 틀에 형태 메타데이터를 남기고, 삭제된 본문의 근거 위치도 원본 탭으로 연결한다. 진단 수와 설정·이력의 시도 행 바로가기는 제공하지 않는다(감사 없는 수 메타데이터 API가 생기면 재검토). 샘플 위치·본문·발췌·사유·서명 URL은 주소에 넣지 않는다. 검증 실행 요청 상세의 결과 열기는 개발 건 주소에 해당 차수, 요청과 완료 시도 ID를 전달한다. 개발 작업, 검수 대기, 결함의 검수 링크는 같은 개발 건의 검수에서 정확한 항목을 연다. 사람 등록 항목의 차수 링크와 상세 주소 복사도 개발 건 주소를 사용한다.

## 13. 노드 h As-built (#1450)

- 계약 E2E는 `apps/platform-api/src/modules/log-lifecycle/__tests__/contract-chain.integration.test.ts` 한 건(`-t "contract chain"`)이다. 실제 `buildServer`·인증·토큰·Menu Dispatch와 실제 DB로 노드 a·c·d·e 사이의 이음새만 잇는다: 관리자 세션이 `validation.worker` 서비스 토큰을 발급 → 사람이 Round·샘플·검증 실행 요청 등록(`idempotencyKey`) → 참조 작업자(합성 fixture)가 토큰으로 claim·heartbeat·결과 제출 → 서버가 `verdict` 계산 → Round·요청 읽기에 결과 표시 → `lifecycle.gate.decide`를 가진 세션 사용자가 근거 스냅샷과 함께 Gate 결정 → 단계 이동, 추가 전용 이벤트·감사(작업자 호출의 감사 Actor는 토큰의 Actor, 세부에 토큰 ID).
- 같은 테스트가 경계도 고정한다: 같은 토큰은 Gate를 결정할 수 없고(세션 전용) 사람처럼 읽을 수 없으며, 사람 세션은 claim할 수 없고, 폐기한 토큰은 다음 작업자 호출에서 거절되며, 다른 작업자가 잡은 요청의 결과는 `queue.lease_lost`로 거절되고, 같은 결과의 두 번째 제출은 멱등이다. 노드별 규칙은 d·e 테스트가 갖고 여기서 되풀이하지 않는다.
- 브라우저에서 보이는 반쪽은 mock E2E `log-lifecycle screens`(`apps/platform-e2e/tests/log-lifecycle.spec.ts`)가 갖는다. 실서버 브라우저 단계는 두지 않았다.
- 새 마이그레이션·권한·GRANT·화면은 없다. §1 «하지 않는 것»과 §9는 그대로다: 사내 Validator·LLM 어댑터, Gate 정책 자동 계산, 결함 연결은 미구현이고 참조 작업자는 연동 증거가 아니다.

## 14. VF 검토

[ADR-0181](../../../adr/0181-verification-item-decisions.md)의 후속 설계다. 저장·조회·결정 단위는 Round의 **원 검증 실행 요청**이다. 시도는 게시 근거이며 VF 실행 식별자는 원 검증 실행 요청에서 정한다. API 필드와 판정 순서는 [log-lifecycle API](../../../architecture/platform-api/api/log-lifecycle.md#vf-review), 권한은 [05 권한 정책](../../../architecture/platform-api/05-permission-policy.md#vf-review-permissions)이 소유한다.

### 데이터 모델

| 기록 | 소유하는 사실 |
| --- | --- |
| `vf_review_snapshot`과 종속 항목 `vf_review_item` | `(workspace_id, request_id, verdict_revision)`마다 불변인 VF 병합 결과 한 판. 게시한 성공 시도, 선행 revision, 접수 시각과 [입력 매니페스트 및 게시 본문 digest](../../../architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review)를 남긴다. 항목은 같은 판의 `item_id`마다 하나이며 종류, 분류, 결정 가능·보류, 항목 binding과 근거 참조를 고정한다. 재병합은 같은 요청의 현재 판을 따라 이어지는 새 판을 추가한다. |
| `vf_item_decision`과 `vf_item_decision_current` | 결정 행은 `(workspace_id, decision_id)`마다 추가 전용이다. 원 요청·항목·제출 binding, 사람·시각, 결정·사유, 직전 결정 ID, 새 버전, 결정 digest 및 원래 접수 결과를 남긴다. 현재 포인터와 증가하는 버전은 `(workspace_id, request_id, item_id)`마다 하나다. 첫 기록 전은 버전 0이다. 새 결정·포인터 갱신·감사는 한 트랜잭션이다. |
| `vf_followup_request` | 원 검증 실행 요청마다 `queued`·`claimed`를 합쳐 열린 요청이 하나다. 생성 명령 ID·정규화된 입력·요청자·시각·종류(`apply`, `remerge`)·고정 기준 revision과 취소 사람·시각·사유를 남긴다. `apply`는 결정 ID·버전·digest의 집합도 고정한다. 같은 행에서 작업자 Actor·lease·전달 번호와 단일 결과 영수증(정규화 digest·응답·outcome·`unchanged`·`late`)을 관리한다. 재병합 성공은 새 스냅샷 접수 또는 `unchanged`로 기록하며 최초 접수 경로의 응답을 같은 영수증에 저장한다. 새 스냅샷은 같은 Workspace·원 요청의 후속 요청을 FK로 참조한다. |
| `vf_review_item`의 추천·안정 키 | 항목마다 작업자가 보낸 추천 분류·판단 이유·유사 사례 참조·확인 항목별 기대와 관측, 그리고 `검사 ID\|대상`의 안정 키(판 안에서 유일, 없을 수 있다). 판과 함께 불변이고 결정에 묶이지 않는다. 자유 텍스트는 발췌 등급이다([결정 분류와 추천](#결정-분류와-추천)) |
| `vf_item_vendor_check` | 항목의 설비사 확인 대기 사건(질문·답으로 닫은 결정 ID·거둠, 행위자·시각·안정 키). 추가 전용이고 열림은 마지막 사건이 질문인 것이다([설비사 확인 대기](#설비사-확인-대기)) |
| `vf_decision_rule` | 판단 규칙과 철회 사건: 안정 키·분류·범위·사유·만료·결정자·근거 결정 ID. 추가 전용이다([판단 규칙과 자동 분류](#판단-규칙과-자동-분류)) |
| `vf_item_auto_class` | 자동 분류 자격을 얻은 항목마다 한 행: 분류·근거 결정 ID·표본 여부. 표본인 행에는 결정 행이 없다 |

스냅샷 게시, 항목 결정, 후속 요청 생성은 원 검증 실행 요청 단위로 직렬화한다. [API 잠금 순서](../../../architecture/platform-api/api/log-lifecycle.md#human-actions)를 따른다. 관계는 동일 Workspace에서만 성립한다. Gate 결정, 규칙 결과·verdict, 의견과 사람 등록 항목은 각각 기존 기록을 사용한다.

지식 초안은 적용 작업자가 받은 유효 결정 집합의 `confirm`에서만 제안할 수 있게 설계한다. 작업자 쪽 제출 기록에서 재전송을 관리하고, 결정 기록·적용 접수와 별개로 [log-knowledge의 `validatorRef` 초안 경로](../../../architecture/platform-api/api/log-knowledge.md)를 사용한다. 승인·발행은 기존 사람 세션 동작이다. 제출 경로를 켤 조건은 [ADR-0181 결과](../../../adr/0181-verification-item-decisions.md#결과)에 둔다.

### Round 상태와 VF 검토

새 항목 결정, 후속 요청 생성, 후속 요청 claim은 `open` Round에서만 허용한다. 기존 검증 큐의 요청 생성·claim과 Gate의 단계 전환 경계에 맞춘다. 성공 시도의 최초 스냅샷, 수락 조건을 충족한 후속 결과와 재병합 스냅샷은 Round가 닫힌 뒤에도 받는다. 기존 큐의 결과 수락과 시도 뒤 진단 게시처럼 이미 전달된 작업을 마칠 수 있게 한다. 닫힌 Round의 `queued` 요청은 새 작업자에게 전달하지 않으며 시간만 지나서는 만료되지 않는다. 사람의 취소 전까지 열린 요청으로 남는다. 전달 이력이 있는 시도의 heartbeat 회복과 늦은 결과는 아래 상태 규칙을 따른다. 권한을 통과한 조회·재생과 열린 후속 요청의 취소도 허용한다. 발췌 삭제 시계는 기존 Round 보존 규칙을 따른다.

### 상태 전이

후속 요청은 `queued`에서 시작한다. 도메인 전이와 DB guard에 아래 상태 쌍을 함께 적용하고, 두 정의를 drift 시험으로 대조한다. `maxAttempts`는 입력으로 받지 않고 요청 행에 고정값 3으로 저장한다.

| 현재 상태 | 다음 상태 | 조건 |
| --- | --- | --- |
| `queued` | `claimed` | 열린 Round의 새 claim 또는 최신 만료 시도의 인수 전 heartbeat로 lease 회복. 닫힌 Round에서도 기존 시도의 회복은 가능 |
| `queued` | `cancelled` | 권한 있는 사람이 취소 |
| `claimed` | `succeeded`, `failed` | 현재 시도의 결과를 수락. 재병합의 `unchanged`도 성공으로 종료 |
| `claimed` | `queued`, `expired` | lease 만료. `maxAttempts`에 도달하면 `expired`, 그 전에는 `queued` |
| `claimed` | `cancelled` | 권한 있는 사람이 취소하고 lease를 해제 |
| `queued`, `expired` | `succeeded`, `failed` | 인수되지 않은 최신 만료 시도의 늦은 결과를 수락하고 `late: true` 감사 |

`succeeded`, `failed`, `cancelled`에서 나가는 전이는 없다. 재병합은 고정 기준과 현재 revision이 일치할 때 `unchanged`로 성공할 수 있다. 이 경우 판을 추가하지 않고 완료 감사에 `unchanged: true`를 기록한다. 앞선 재병합의 늦은 스냅샷 접수로 현재 판이 바뀌면, 이전 기준을 고정한 후속 재병합의 스냅샷 접수는 거절되고 그 요청은 실패 결과로 끝난다. `failureCode`는 `failed` 결과에 필요한 작업자 식별자다. [API의 사유 코드 형식](../../../architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review)을 만족하는 값의 집합이며 등록되지 않은 값도 받는다. 화면은 미등록 코드에 일반 안내와 식별자를 표시한다.

### 유효성 및 목록 파생

이 절의 네 digest 규칙은 구현됐다. 이미 기록된 대기 시작 시각은 당시 값을 유지한다.


- 항목 binding은 넷이고 결정은 출처(사람·판단 규칙·자동)와 관계없이 판을 바꿔도 이어진다([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) 결정 14). 현재 스냅샷에 같은 `item_id`가 있고 결정 가능하며 항목의 네 binding digest(`claim`, `membership`, `evidence`, `rule`)가 모두 같으면 현재 결정은 유효하다. 다른 항목만 바뀌어 revision이 올라간 경우 유효성을 유지한다. 기록된 revision과 `snapshot` digest는 효력 조건이 아니다. `snapshot` digest는 실행 입력·도구·설정을 고정하는 판 단위 값으로 결정에 저장되고 결정 digest에 들어가지만, 재병합이 다른 값을 가진 판을 게시해도 항목의 네 digest가 같으면 결정은 그대로다. `evidence`에는 `logRefs`가 든다(VF가 확인했다. 작업자가 계산해 보내고 플랫폼은 그 안을 보지 않는다. [ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) 결과 (e)). 추천과 안정 키는 다섯 digest 어디에도 없으므로 바뀌어도 결정을 `stale`로 만들지 않는다. 넷 중 하나라도 다르면 이전 결정을 `stale`로 읽고 CAS 포인터·버전은 유지한다. 그 항목이 결정 가능하면 «근거 변경 · 다시 결정»이다. 현재 판에 대응 항목이 없으면 이전 결정을 «빠진 항목 · 이전 결정»으로 읽는다. 다른 항목 ID로 자동 연결하지 않는다. 빠진 항목에는 결정 폼이 없다.
- «결정 필요»는 현재 판에서 결정 가능하고 유효한 현재 결정이 없는 항목이다. «근거 변경» 필터는 그중 `stale`인 항목을 잡는다. «보류»와 «빠진 항목»은 별개 상태다. 현 판에 항목이 있어도 보류면 결정·적용 집합에서 제외한다. Round 탭과 «검수 대기»는 같은 «결정 필요» 판정을 공유한다. 대기 시작 시각은 이 판정이 마지막으로 참이 된 스냅샷 접수 시각이다. 계속 대기 중이라도 항목의 네 digest 중 하나가 바뀌면 새 시각으로 갱신한다(revision이나 `snapshot` digest만 바뀌면 시각을 유지한다).
- VF-018 V1은 병합 결과의 `ReviewItem`에 항목별 원천 분류 `review_kind`(`defect_candidate` 또는 `review_candidate`)를 추가해야 한다. 도메인 병합이 해당 항목을 명시적으로 결함 후보로 분류한 경우의 `defect_candidate`를 작업자 어댑터가 AP의 `reviewKind: 'defect_candidate'`로 옮긴다. 기타 검토 후보와 미분류 항목(기존 계약에서 필드가 없는 경우 포함)은 `review_candidate`로 제출한다. 분류가 없는 옛 결정 행은 `review_candidate` 항목이면 «로그 검증 결함 큐»와 재확인 요약에서 제외된다(아래 «확인된 결함»). `item_kind`는 구성 단위, `review_state`는 결정 가능 여부다.
- «확인된 결함»은 현재 판에서 결정 가능한 항목에 유효한 현재 결함 결정이 있는 경우다. 분류가 있는 행은 분류가 `defect`이면 항목의 `review_kind`와 상관없이 해당하고, 분류가 없는 옛 행은 결정을 낸 판의 항목이 `defect_candidate`였던 `confirm`(출처가 사람)만 해당한다([결정 분류와 추천](#결정-분류와-추천)). «로그 검증 결함 큐»는 확인된 결함만 내보낸다. 진행 중이거나 닫힌 Round에서 결정 가능한 항목의 `stale` 상태인 이전 결함 결정(같은 조건)은 별도 재확인 요약에 센다. 닫힌 Round 항목은 읽기 전용이다. 사람 등록 항목 링크는 명시적 관계가 있고 그 대상도 조회할 수 있을 때만 나타난다.
- «검수 대기»는 `open` Round에 접근할 수 있고 사람 세션의 항목 결정 권한을 가진 사용자에게 «결정 필요» 항목을 보여 준다. 이 목록은 배정을 두지 않는다. 두 목록의 행·건수·정렬은 요청별 현재 판과 현재 결정에서 파생한다. 이전 원 요청도 그 요청의 현재 판을 읽는다. 요청이 달라도 이름이 같은 항목은 각각의 행이다.
- 적용 집합은 현재 판의 결정 가능한 항목에서 네 binding digest가 모두 일치하는 현재 결정을 모은다. 기록된 revision은 보지 않는다. 세 결정 종류를 모두 포함한다. 제외 이유는 빠진 항목, 보류, `stale`, 설비사 확인 대기(`vendor_wait`), 미결정 순으로 하나다. 네 digest가 달라진 이전 결정은 적용 집합에서 `stale`로 분류하며 항목 표시와 로그 검증 결함 큐의 결정 효력에는 위 binding 규칙을 적용한다. 성공한 적용 중 생성 시각·ID 기준 최신 요청을 기준으로 한다. 이 요청의 고정 집합 digest가 현재 값과 달라지면 전체 결과는 갱신 필요다(판만 바뀐 것으로는 갱신 필요가 아니다). 항목별로는 마지막 성공 적용에 없으면 «미적용», 현재 적용 집합에 같은 결정 ID·버전이 있으면 «적용됨», 마지막 성공 적용에는 있었지만 현재 집합에서 그 결정이 빠지거나 달라졌으면 «적용 뒤 변경»이다.
- 위 가운데 [결정 분류와 추천](#결정-분류와-추천) 이후에 바뀌는 것은 둘이다: «확인된 결함»은 새 행에서 분류가 결함인 결정(사람 행만 가능하고 규칙·자동 행은 세지 않는다)을 `review_kind`와 상관없이 세고 옛 행은 지금 조건을 그대로 쓴다, 적용 집합은 설비사 확인 대기 중인 항목을 뺀다. 나머지(«결정 필요», 두 목록의 가시성)는 그대로다. binding 규칙은 이 절 첫 항목([ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md) 결정 14)이 바꾼다.

### 결정 분류와 추천

[ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md)의 설계다. 필드·오류·예시는 [API](../../../architecture/platform-api/api/log-lifecycle.md#vf-review-item-model-3933)가 소유한다. 구현은 #3933의 노드들이 하고, 그 전까지 화면은 세 종류와 필수 사유로 동작한다.

| 기록 | 소유하는 사실 |
| --- | --- |
| `vf_item_decision.classification` | 결정의 분류(`defect`·`practice`·`false_positive`·`close_unverified`). 옛 행은 비어 있다. `choice`는 분류에서 유도되어 저장되고 digest와 적용 집합에 쓰인다 |
| `vf_item_decision.source` | 결정의 출처(`human`·`rule`·`auto`). 옛 행과 사람 행은 `human`이다([판단 규칙과 자동 분류](#판단-규칙과-자동-분류)) |
| 항목의 `recommendation` | 추천 분류(`defect`·`practice`·`false_positive`), 판단 이유(600자 이하), 유사 사례 참조(3건 이하, 같은 Workspace의 로그 검증 항목 또는 지식 허브 Item), 확인 항목별 기대·관측(10건 이하, 각 120자 이하). 확신도 숫자는 없다 |
| `vf_review_item.stable_key` | 작업자가 보낸 `검사 ID\|대상`(401자 이하). 같은 판 안에서 값이 있으면 유일하다. 없는 항목도 받는다 |
| 항목의 `logRefs` | 근거 로그 참조(10개 이하): 파일 참조·줄 범위·결함 줄인지 관련 줄인지. 파일은 그 항목의 Round 차수 로그 파일이어야 한다 |

- **분류는 넷이고 `choice`는 유도된다.** 결함→`confirm`, 관행·오탐→`reject`, 미확인 종료→`close_unverified`. 사람은 분류를 고르고 화면·감사·두 목록은 분류를 말한다. 이유: VF 계약 0.1.0의 결정 digest와 적용 집합이 그대로 유효해야 한다.
- **옛 결정은 고치지 않는다.** 확인은 결함, 미확인 종료는 미확인 종료로 읽는다. 옛 거절은 «결함 아님 (구분 전)»이고 결함이 아닌 최종 결정으로 취급된다(결함 큐에 없고, 적용 집합에는 들어가고, 일치율에는 없다). 사람이 새 버전으로 다시 정할 수 있다.
- **추천이 없으면** 화면은 «추천 없음»이고 사유는 필수다. 추천이 오면 서버가 `review_kind`를 정한다(결함→`defect_candidate`, 나머지→`review_candidate`). 이 값은 결함 큐 멤버십과 별개다(아래 «확인된 결함»). 작업자가 `reviewKind`만 보내면 그 값을 쓴다. 추천·키·로그 참조 없이 낸 판은 옛 판과 같이 보인다.
- **사유 규칙**(서버가 판정, 화면은 같은 규칙을 미리 보인다): 분류가 추천과 같으면 선택, 다르면 필수, 추천이 없으면 필수, 미확인 종료·설비사 확인 대기를 닫는 결정·자동·규칙 결정을 정정하는 결정·«같은 조건이면 앞으로도»(`reuse`)를 고른 결정은 필수(그 사유가 판단 규칙의 사유이므로 «추천과 같음»이 규칙에 실리지 않게 한다). 선택인 사유를 쓰지 않으면 고정 문구를 저장한다(추천과 같은 사람 결정은 «추천과 같음», 자동 결정은 «자동 분류»). 이유: 결정 digest에 들어가는 `reason`이 VF 계약 0.1.0에서 1–1,000자이고 DB 검사도 같다(리드 판단, VF 세션 확인). 근거는 [입력·수정 계약 규칙 12](../../../contract/components/13-19-06-change-reason.md#변경-사유)다.
- **«확인된 결함»은 분류가 결함인 결정이고 `review_kind`와 상관없다.** 새 행(분류가 있음)은 분류가 `defect`이면 결함 큐·적용 결과의 결함 집합·재확인 요약에 들어간다(결함 분류는 사람 행에만 쓸 수 있다). 분류가 없는 옛 행은 그 결정의 `verdict_revision`에 있던 항목 행의 저장된 `review_kind`로 정한다: `defect_candidate`였던 사람 `confirm`만 들어가고, 재병합으로 항목의 현재 종류가 바뀌어도 건수는 그대로다. 관행·오탐·«결함 아님 (구분 전)»과 규칙·자동 행은 들어가지 않는다(리드 판단). 이유: 추천이 관행·오탐이어서 `review_candidate`가 된 항목을 사람이 결함으로 분류하면 확인된 결함인데, `review_kind`로 거르면 큐에서 사라진다(ADR-0181 결정 ⑤ «확인된 결함만»). 결정 당시의 항목 종류에 묶이므로 이미 낸 건수가 바뀌지 않는다.
- **결함 큐 경계 시험**(구현 노드): (a) 새 행, 추천 = 관행, 사람 결정 = 결함 → 결함 큐·결함 집합·재확인 요약에 들어간다. (b) 분류가 없는 옛 `confirm` → 결정 당시 항목이 `defect_candidate`였으면 재병합으로 종류가 바뀌어도 큐·결함 집합에 남고, `review_candidate`였으면 나중에 `defect_candidate`가 되어도 들어가지 않는다. (c) 추천에서 정해지는 `review_kind`는 큐 멤버십과 독립이다. `reuse`를 보내면서 `reason`을 빼면 `reason / required`.
- **결정 이어짐 시험**(구현 노드): 메타데이터만 바뀐 재병합(다른 항목만 바뀜, `snapshot` digest만 바뀜) 뒤에 결정이 유효하고 적용 집합·«적용됨»에 남으며 마지막 성공 적용의 갱신 필요는 거짓이다. `evidence` digest가 바뀌면(`logRefs`만 바뀐 경우 포함) `stale`이다. `claim`·`membership`·`rule` digest가 각각 바뀌면 `stale`이다. 추천·안정 키만 바뀌면 유효하다. `snapshot` digest만 바뀐 재병합 뒤에도 대기 시작 시각이 그대로다(항목의 네 digest 중 하나가 바뀌면 새 시각). 키 없는 옛 항목은 판이 바뀌기 전과 같은 값을 보인다. 이 결정 전에 저장된 결정은 행·digest·고정 집합이 바뀌지 않는다. 적용 claim의 이어진 결정은 저장된 `ReviewDecision`과 바이트 단위로 같다.
- **일치율**은 검사 ID마다 계산한다. 모집단은 추천이 있는 항목의 최신 유효 결정 가운데 출처 `human`인 결함·관행·오탐다. 미확인 종료·설비사 확인 대기·옛 거절·규칙·자동 행은 세지 않고 보는 사람이 볼 수 없는 Round의 행도 세지 않는다. 묶음 항목은 자기 `checkIds` 각각에 한 번씩 센다(안정 키의 `checkId`는 하나이고 대표 값은 VF가 정한다, 리드 판단). «n건 중 m건 일치»로 보이고 백분율은 n이 5 이상일 때만 보인다(더 적으면 «표본 n건»). 이유: 자동 행을 세면 자동 분류가 자기를 강화하고, 적은 표본의 백분율은 오해한다.
- **근거 펼침.** 결함 줄은 `logRefs`(역할 `defect`)와 연결된 규칙 결과의 근거 위치에서 온다. 서버는 각 참조가 항목의 Round 차수 로그 파일이고 줄 범위가 파일의 줄 수 안인지 확인한다. 화면은 줄 본문, 앞뒤 맥락(같은 파일, 앞뒤 20줄, 파일 끝에서 잘림), 확인 항목별 기대·관측, 직전 차수 같은 키의 결정을 보인다. 펼침마다 받은 로그의 감사 열람 한 줄을 남기고 감사를 쓰지 못하면 읽기가 실패한다. 이유: 줄 번호만 보여 주면 사람이 원본을 따로 열어야 하고, 받은 로그는 열람마다 기록해야 한다.
- **자유 텍스트는 발췌 등급이다.** 판단 이유와 기대·관측은 비밀 패턴과 제어 문자 검사를 받고 로그 발췌를 지우는 같은 보관 작업이 본문을 지운다. 추천 분류·키·참조·일치율은 남는다.
- **화면.** 서랍의 결정 폼은 분류 넷을 고르게 하고 사유 칸은 규칙에 따라 필수·선택을 바꾼다. 추천 블록은 추천 분류·판단 이유·유사 사례 링크·그 검사의 일치율을 보이고 유사 사례는 볼 수 없는 것을 빼고 보인다. 옛 거절 결정에는 «구분 전» 표식을 단고 «결정 바꾸기»로 분류를 다시 정할 수 있다. 항목 목록에는 차수 상태 칸이 있다([안정 키와 차수 상태](#안정-키와-차수-상태)). 화면 모양은 구현 노드가 확정 시안과 캡처로 정한다.

### 설비사 확인 대기

[ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md)의 설계다. «설비사 확인 필요»는 분류가 아니라 결정할 수 있는 항목의 대기 상태다.

- **연다.** 결정 권한이 있는 사람이 항목에 질문(1,000자 이하)을 단다. 항목당 열린 대기는 하나이고 열린 Round에서만 연다. 열려 있으면 «결정 필요»에서 빠지고 `vendor_wait` 건수로 따로 세며 자기 칩을 단다. 이유: 답을 기다리는 동안 다른 항목이 목록 앞에 있어야 한다.
- **닫는다.** 열린 대기가 있는 항목을 결함 또는 관행으로 결정하면 같은 트랜잭션에서 대기가 닫히고 그 결정 ID가 사건에 남는다. 이때 사유는 필수이고 그것이 설비사의 답이다. 오탐·미확인 종료로는 닫히지 않는다. 질문을 건 사람이나 관리자가 거둘 수 있다.
- **적용 집합과 목록.** 대기 중인 항목은 적용 집합에서 제외되고(제외 이유 `vendor_wait`, 순서는 빠진 항목·보류·대기·`stale`·미결정이다) 결함 큐에도 없다. «검수 대기»에는 보이지 않는다. 이유: 최종 분류가 아닌 항목을 적용 결과에 싣으면 안 된다.
- **다음 차수로.** 설비사 답은 Round가 닫힌 뒤에 올 수 있다. 열린 대기는 같은 개발 건의 다음 Round에 같은 안정 키로 들어온 항목에 옮겨 붙고, 닫힌 Round는 읽기 전용으로 남는다. 키가 없는 항목의 대기는 옮겨지지 않는다.
- **내보내기.** «결과 정리»의 두 번째 시트가 열린 대기의 질문 목록이다(안정 키·검사 ID·대상·질문·근거 참조). 돌려받은 시트를 붙여 넣는 왕복은 만들지 않는다([§9](#9-미구현-목록-다시-여는-조건)).

### 안정 키와 차수 상태

[ADR-0185](../../../adr/0185-vf-review-item-classes-recommendation-stable-key.md)의 설계다. 차수는 Round다.

- **키는 작업자가 보내고 정규화 규칙은 도메인이 정한다.** 작업자는 `stableKey { checkId, target }`를 보내고 서버는 받은 대로 `검사 ID|대상`(401자 이하)로 저장한다. 대상 이름을 어떻게 적을지는 VF 도메인의 규칙이고 플랫폼은 정규화하지 않으며 저장된 그대로 정확히 비교한다. 비슷한 이름을 같은 개념으로 보지 않는다. 같은 판에서 같은 키가 두 번 오면 거절한다. 이유: 대상 구성이 달라지면 digest가 달라져 플랫폼이 키를 만들 수 없고, 같은 대상의 표기를 아는 쪽은 도메인이다.
- **차수 상태는 읽을 때 정한다.** 같은 개발 건의 Round를 `seq` 순으로 놓고 각 Round의 마지막 판의 키 집합을 본다. 1차이거나 키가 없으면 «—», 이전 차수 어디에도 없으면 `new`(새로 생김), 직전 차수에 있으면 `continuing`(계속), 직전 차수에 있고 지금 없으면 `resolved`(해결됨), 더 이전 차수에 있었고 직전 차수에 없었으면 `regressed`(재발)이다. 이유: 저장하면 Round 순서·판이 바뀔 때 어긋난다.
- **해결됨은 읽기 전용 가상 행이다.** 직전 차수의 항목 이름·분류·마지막 결정만 보이고 결정 폼이 없다. 결정 필요 건수에는 넣지 않는다.
- **이력은 키의 차수별 결정이다.** 서랍은 같은 키의 결정을 최신 순으로 보이고(50건, 더 있으면 안내) 각 Round의 가시성을 따로 검사해 볼 수 없는 것은 보이지 않는다. 키가 없으면 이 차수의 결정만 보인다.
- **가는 길.** 2차부터 목록의 기본 보기는 차이 보기다([판단 규칙과 자동 분류](#판단-규칙과-자동-분류)). 직전 차수 대비 변화는 받은 로그의 작업 공간이 새로 생김·계속·해결됨·재발 건수로 보인다.

### 판단 규칙과 자동 분류

[ADR-0186](../../../adr/0186-decision-reuse-rules-and-auto-classification.md)의 설계다. 권한은 [05 권한 정책](../../../architecture/platform-api/05-permission-policy.md#vf-review-permissions), 필드·오류는 [API](../../../architecture/platform-api/api/log-lifecycle.md#decision-rules-and-auto-classification-3933)가 소유한다. 두 가지 재사용은 다르다: 판단 규칙은 사람이 명시적으로 남긴 판단을 범위 안에 옮기고, 자동 분류는 쌓인 일치로 시스템이 스스로 쓴다.

| 기록 | 소유하는 사실 |
| --- | --- |
| `vf_item_decision`의 출처 열 | `source`, `rule_id`, `auto_basis`(자격이 된 사람 결정 ID 목록과 연속 횟수). 규칙·자동 행은 사람 행과 같은 CAS·digest·적용 집합·이력에 들어가고 행위자는 Workspace의 시스템 행위자다 |
| `vf_decision_rule` | 안정 키, 분류(`practice`·`false_positive`), 범위 종류(`software_version`·`model`·`vendor`)와 범위 대상, 사유(필수), 만료(필수), 결정자·시각, 근거 결정 ID. 철회는 사건이다 |
| `vf_item_auto_class` | 항목, 분류, 근거 결정 ID, 표본 여부 |
| `queue_settings.auto_class_sample_percent` | 0–100, 기본 10. 관리자 동작 `queueSettingsUpdate`로 바꾸고 감사된다 |

- **판단 규칙 («같은 조건이면 앞으로도»).** 관행·오탐로 결정할 때 결정 폼에서 범위(모델·SW 버전·설비사)와 만료(기본 90일, 최대 365일)를 고르면 결정과 같은 트랜잭션에서 규칙이 생긴다. 이때 사유는 필수이고 규칙의 사유가 된다. 만료는 필수이고 영구 규칙은 없다. 이유: 설비 동작이 바뀐 뒤에도 옛 판단이 적용되는 것을 막는다.
- **적용.** 스냅샷이 접수될 때 원 요청 잠금 아래에서, 키가 정확히 같고 항목의 모델(개발 건 또는 Round의 모델)·SW·설비사가 범위 안이며 만료·철회되지 않은 규칙을 찾아 분류를 시스템 행위자의 결정으로 쓴다. 여럿이 맞으면 가장 좁은 범위(버전 < 모델 < 설비사)가 이긴다. 현재 결정이 사람이면 쓰지 않는다. 열린 설비사 확인이 있는 항목에도 쓰지 않는다: 접수는 열린 대기의 이월을 먼저 하고 규칙 평가는 그 뒤에 하며, 대기는 사람의 결정으로만 닫힌다(리드 판단). 만료는 새 적용만 멈추고 쓴 결정은 «판단 규칙 만료» 표식으로 남는다. 철회는 규칙을 만든 사람이나 관리자가 한다.
- **자동 분류 («다섯 번 모두 일치»).** 단위는 (모델, 안정 키)이고 모델을 가로질러 합치지 않는다. 연속 횟수는 그 단위의 서로 다른 항목에 달린 출처 `human` 최종 결정을 최신 순으로 세어, 각각 그 항목의 추천과 같고 한 분류인 개수이며 최근의 불일치·정정부터 0으로 센다. 연속 5회 이상(상수)이고 새 항목의 추천이 같은 분류이며 맞는 규칙이 없으면 자동 결정을 쓴다. 접수 때 SQL로 계산하고 카운터를 저장하지 않는다(느리다고 측정되면 그때 캐시를 둔다). 이유: 카운터는 어긋날 수 있고 모델이 다르면 같은 대상 이름도 다른 개념이다.
- **결함과 미확인 종료는 시스템이 쓰지 않는다.** SQL과 애플리케이션의 결함 판정식이 둘 다 출처 `human`을 요구한다. 이유: 결함 큐와 결함의 적용 결과는 사람이 확인한 것만 담는다.
- **표본 확인.** 자격이 있는 항목 가운데 `hash(요청 ID, 항목 ID) mod 100 < 비율`인 항목에는 결정을 쓰지 않는다. «결정 필요»에 남고 «표본 확인»으로 표시되며 자동 분류가 미리 고르게 제안된다. 사람이 동의하면 연속 횟수가 자라고 정정하면 0이 된다. 이유: 틀린 추천을 수집할 길이 없으면 자동 분류를 믿을 수 없다. 비율 0이면 표본이 없고 100이면 자동 분류가 없다.
- **정정.** 접힌 «자동 분류» 목록의 행에서 분류와 필수 사유를 고르면 보통 사람 결정으로 새 버전이 생기고 감사에 무엇을 정정했는지 남는다. 묶음 정정은 만들지 않는다.
- **차이 보기.** 2차부터 `vfReviewItems`의 기본은 `view=diff`다. 새로 생김과 재발 행을 보이고(결정 필요 우선) 계속·해결됨은 건수를 보이고 접는다. 1차와 `view=all`은 그대로다. 이유: 사람이 봐야 할 것은 처음 보는 항목과 다시 나타난 항목이다.
- **적용 집합.** 규칙·자동 행은 사람 행과 같이 유효 결정 집합에 들어가고 적용 claim의 `decisions[]`에 행위자 종류(`actorKind`)·출처(`source`)·근거(규칙 ID 또는 자동 분류의 사람 결정 ID 목록과 연속 횟수)가 감사 글이 아니라 계약 필드로 실려 넘어간다. 단 작업자가 claim 본문에 `decisionProvenance: true`를 선언한 경우에만이다. 선언 없는 작업자에게는 VF 0.1의 정확한 결정 모양만 가고, 판단 규칙·자동 행이 든 적용은 넘기지 않고 `queued`로 두며 후속 처리 영역에 «작업자가 판단 규칙·자동 분류의 근거 전달을 지원하지 않습니다»를 보인다(선언한 작업자가 가져갈 수 있고, 사람 행만 든 적용은 어느 작업자에게나 간다). 선언한 VF 작업자는 사람이 아닌 행위자 ID와 `system` 행위자 종류를 받아들이고 출처·근거를 결정 옆에 저장해 보고서에 보인다(VF 저장소 계약, [API](../../../architecture/platform-api/api/log-lifecycle.md#decision-rules-and-auto-classification-3933)).
- **Gate와 격리.** 규칙·자동·표본 코드는 Gate 동작·Gate 규칙 파일 밖에 있고 verdict·규칙 결과·Gate 결정·단계·개발 사건을 쓰지 않는다. Gate 서랍은 «자동 분류 n건 · 표본 확인 m/n · 규칙 적용 r건»을 읽기 전용으로 보인다. 이유: 단계 전환은 사람의 업무 결정이다(ADR-0117 개정 2, ADR-0181 결정 1).
- **감사.** `lifecycle.item.decided` 세부에 출처·규칙 ID·정정 여부가 더해지고 `lifecycle.item.auto_classified`·`lifecycle.item.rule_created`·`lifecycle.item.rule_revoked`가 더해진다(행위자는 시스템, 사유 본문 없음).
- **생산성 측정 화면(차수당 시간·분당 처리량)은 만들지 않는다.** (소유자 결정)

### 화면 동작

검증 작업자가 보낸 제목을 우선 표시한다. 제목이 없으면 기존 항목 라벨을 쓴다. 차수의 검수 표와 표본 화면, 결함 목록, 내 대기열은 각 목록의 비교 범위 안에서 제목을 비교한다. 제목이 겹치면 공통 규칙으로 항목 식별자 등을 붙여 구별한다. 비교할 항목이 달라지면 같은 항목에 붙는 글자도 달라질 수 있다. 제목을 보낼 때는 [VF 스냅샷 API](../../../architecture/platform-api/api/log-lifecycle.md#vf-review-item-model-3933)의 `title` 규칙을 따른다.

**개발 건의 차수 상세 (`log-model-project`).** «결과·결함»에는 규칙, 사람 등록 항목, 진단이 함께 표시된다. 전용 «로그 검증 항목» 탭에서 선택한 검증 실행 요청과 시도의 현재 판을 본다. 그 시도에 게시된 판이 없으면 별도 빈 상태를 표시한다. 탭은 결정 필요 건수가 0이 아닐 때 건수를 표시한다. 헤더는 결정 필요·근거 변경·적용 갱신 필요를 요약하고, Gate 서랍은 결정 필요·보류·적용 상태를 읽기 전용으로 알려 준다. 두 곳에서 «로그 검증 항목» 탭으로 이동할 수 있다. Gate 기록 가능 여부는 기존 Gate 계약에 따른다.

- 표 필터는 전체/결정 필요 선택과 근거 변경·보류·빠진 항목 칩을 제공한다. 건수는 페이지와 필터에 앞서 같은 판에서 계산한다. 현재 결정 열은 항목에 붙여 표시한다. 근거가 변경된 결정은 «이전» 상태를 붙이고 빠진 항목은 중립 상태로 읽는다. 항목 링크는 Round의 `request`·`attempt`와 페이지 키 `vfItem`을 싣는다. 유효한 링크면 «로그 검증 항목» 탭과 해당 서랍을 열고 «결정 필요» 필터를 켠다. 필터 밖 링크 대상도 해당 서랍을 연다. 대상·접근을 확인할 수 없으면 조회 결과에 맞는 오류 또는 빈 상태를 보여 준다.
- 서랍은 항목 분류·현재/이전 결정과 결정자 이름·이력, 로그 검증 근거 참조와 확인된 대응 규칙 링크를 제공한다. 설명과 보류 안내는 API에서 허용한 코드/참조로 표시한다. 보류이면 사유와 재병합 후 다시 볼 수 있다는 안내를 표시한다. 목록과 헤더에 원본 로그 발췌를 싣는 계약은 별도로 결정한다. VF 항목에는 자체 댓글이 없다. 활동에는 최신 결정 50건을 오래된 순으로 표시하고, 그보다 오래된 결정이 있으면 최근 50건만 표시한다는 안내를 보인다. 별도의 활동 조회는 구현하지 않는다. 실제 항목의 결정이 50건을 넘거나 VF에 두 번째 활동 원천이 생기면 다시 검토한다. 토론은 항목에 연결한 사람 등록 항목 하나에서 하며, 서랍에서 그 Round에 새로 만들거나 같은 개발 건의 보이는 항목을 연결한다([API](../../../architecture/platform-api/api/log-lifecycle.md#vf-item-discussion-issue-3809-d)). 현재 결정이 유효하면 요약을 먼저 보여 주고 «결정 바꾸기»에서 폼을 연다. [판단 기록 규칙](../../../contract/components/20-detail-surface.md#의사결정-규칙-decided-adr-0174)에 따라 확인·거절·미확인 종료와 필수 한 줄 사유를 기록한다.
- 선택·사유 초안과 VF 쓰기는 Gate 쓰기처럼 Round 작업 영역에 있는 쓰기 소유자 하나가 맡는다. 이 소유자가 `itemDecide` 동작, 항목별 초안, 미확인·실패 결과와 충돌 상태를 메모리에만 가진다. 한 세대는 세션 세대·Workspace·Round·원 요청·시도·접근 epoch로 정한다. `itemDecide` 동작의 슬롯과 진행 상태도 세대마다 새로 둔다. 끝난 세대에서 보낸 요청은 서버에서 끝날 수 있지만, 새 세대를 잠그거나 그 결과를 반영하거나 «기록 중…»을 표시하지 않는다. 세대 안에서는 규칙 서랍 왕복, 탭 전환, 닫기·재열기와 충돌을 거쳐 초안을 유지한다. 요청·시도가 바뀌면 새 세대가 시작되고, Round를 떠나면(조회가 실패한 다른 Round, 다른 메뉴, 뒤로·앞으로 가기 포함) 소유자가 마운트 해제되어 초안이 사라진다. 보내지 않은 사유가 있으면 화면에서 다른 요청·시도를 열거나, 떠나거나, 새로고침하기 전에 묻는다. Scope 변경과 같은 Round 안의 링크, 뒤로·앞으로 가기는 묻지 않는다. 원래 대상으로 돌아와도 복원하지 않는다. 대상 접근을 잃으면(요약·목록·상세 읽기 거부나 대상 `ok/null`, 쓰기의 HTTP 404·재생 `not_found`) VF 표시를 내리는 같은 전이에서 접근 epoch를 올려 세대를 끝낸다. 초안·쓰기 결과·충돌 상태가 모두 사라지고, 이전 세대에 보낸 쓰기의 늦은 응답은 버리므로 초안이나 충돌을 다시 만들지 않는다. 접근이 돌아와도 이전 상태는 나타나지 않는다. 쓰기 권한만 잃은 `forbidden`은 다시 읽는다. 결과를 확인하지 못한 쓰기의 동일 요청 재확인이 영수증 확인 전에 `forbidden`으로 거부되면, 원 요청은 여전히 미확인이다. 초안을 버리고 다시 읽어 쓰기 권한 상실을 표시하고, 다시 읽은 응답이 `canDecide`를 돌려줄 때까지 재확인을 막는다. 권한이 돌아와도 새 기록은 보내지 않고 같은 요청 재확인만 제공한다. Round 종료(`round_closed`)나 권한 상실로 다시 읽은 서랍이 폼을 숨기면, 거부 사유를 읽기 전용 요약 옆에 남긴다. 충돌 후 조회한 최신 결정과 자기 초안을 함께 보여 준다. 최신 binding/버전을 검토한 뒤 명시적으로 다시 기록하거나 취소한다. 읽기는 패널·상세가 각자 수행한다. 결과를 확인하지 못한 쓰기가 있는 항목은 한 세대 안에서 폼·충돌 표시·충돌만 남은 서랍·충돌 초안 취소 후 경로 모두에서 새 기록을 보내지 않고, 탭 왕복 뒤에도 그 요청의 동일 요청 재확인만 제공한다. 저장에 성공하면 명시적으로 다시 읽는다. 같은 항목 서랍은 열린 채로 보호 상세 읽기만 새로 시작한다. 로딩·실패·읽기 재시도는 서랍 안에 표시하고, 응답이 오면 결정 요약을 표시한다. 접근 철회는 서랍도 내린다.
- 저장에 성공하면 같은 Round 쓰기 소유자 세대 안에서 다음 «결정 필요» 항목을 페이지 단위로 탐색해(끝에서 한 번 순환, 재병합으로 방금 처리한 항목이 다시 대기가 되면 그 항목을 후보에 포함) 서랍을 열고 저장 확인 안내를 표시한다. 순환할 때는 앞서 본 후보를 그대로 열지 않고 첫 대기 페이지를 다시 읽어 최신 응답의 대기 항목만 연다. 최신 응답이 `counts.pending === 0`이면 이미 결정된 항목을 열지 않고 탐색을 끝낸다. 탐색 중 목록·상세가 대기 항목을 보고했는데 탐색이 0건으로 끝나면 그 결과를 완료로 받지 않고 한 번 다시 탐색하며, 다시 0건이면 탐색 전용 재시도를 표시한다. 이 재시도는 앞서 받은 대기 건수를 버리고 목록·상세를 다시 읽은 뒤 새 응답으로 판정한다. 탐색이 실패하면 상세 조회 로딩·실패·항목 없음이나 같은 행 닫기·재열기를 거쳐도 저장 확인과 쓰기를 반복하지 않는 탐색 전용 재시도를 유지한다. 결정 저장의 미확인·오류 재확인은 재조회가 그 항목의 결정 권한(`canDecide`)이 없다고 답하면 권한이 돌아올 때까지 보내지 않고 그 사유를 표시한다. 완료 안내(«이 시도에서 결정할 항목을 모두 처리했습니다», Round 전체가 아니라 선택한 시도 기준)와 «검토 묶음 적용» 진입은 탭 밖 요약을 포함한 같은 시도의 최신 보호 응답들이 모두 `counts.pending === 0`을 확인했을 때만 표시하며, 탭·상세가 새로 읽는 동안(뒤로 가기 복원 포함)에는 저장 확인만 표시하고 더 최신 응답이 대기 항목을 보고하면 완료를 무효화하고 다시 탐색한다.
- «검수 대기»로 돌아가는 길은 탭·서랍·완료 안내에 두지 않는다. Kernel이 채택한 `returnTo`는 [§22 복귀 줄](../../../contract/cross-menu-links.md#22-cross-menu-context-link)에 한 번 표시한다. 이 탭에서 기록된 검수 대기 이동은 «← 검수 대기로 돌아가기», 새 탭처럼 기록이 없는 경우는 «← 이전 화면으로 돌아가기»로 표시한다.
- 후속 처리 영역은 열린 요청 또는 마지막 성공 적용과 갱신 필요 여부, 처리 이력(요청자·시각·상태·작업자 오류 코드)과 결과 참조를 표시한다. 생성·취소 쓰기 슬롯과 미확인 재확인은 항목 결정과 같은 Round 쓰기 소유자 세대에 속한다. 권한을 통과한 사용자가 열린 요청을 필수 한 줄 사유와 함께 취소할 수 있으며, 이미 끝난 요청(`illegal_transition`)을 취소하면 재조회 뒤에도 거절 사유를 남긴다. 생성이 막힌 사유(열린 요청, 적용할 유효 결정 없음, 종료된 Round)는 비활성 버튼 옆에 표시한다. 열린 적용 요청이 `queued`인 채 판단 규칙·자동 행 때문에 선언 없는 작업자에게 넘어가지 않으면 «작업자가 판단 규칙·자동 분류의 근거 전달을 지원하지 않습니다»(`worker_capability`)를 요청 옆에 표시한다. «검수 대기»와 `log-validation-requests`는 항목과 원 요청을 보이므로 이 사유를 싣지 않는다. 권한이 없으면 생성·취소 버튼을 그리지 않는다. «검토 묶음 적용» 확인창은 같은 판의 포함·제외 목록(빠진 항목은 `missing` 필터로 페이지 조회)과 이유를 보여 준다. 빠진 항목 페이지는 확인창과 같은 revision·결정 집합 digest일 때만 표시하고, 다른 판의 페이지가 오면 확인창을 닫고 갱신 안내와 함께 다시 확인하게 한다. 빠진 항목이 있는 적용은 그 목록을 읽는 동안이나 읽기에 실패한 동안 요청을 막고, 실패하면 목록 재시도를 제공한다. 만료된 커서(`cursor_invalid`)는 처음부터 한 번 다시 읽고, 그래도 만료되면 커서를 버려 재시도가 첫 페이지부터 읽게 한다. 적용 집합이 비었으면 화면에서 요청을 막는다. 확인을 연 뒤 revision이나 결정 집합이 달라지거나 `projection_changed`가 돌아오면 확인을 닫고 갱신한 뒤 다시 확인한다. 생성의 미확인·오류 재확인은 재조회가 `canRequestFollowup: false`를 돌려주면 권한이 돌아올 때까지 같은 요청을 보내지 않고 사유를 표시한다. «재병합 요청» 확인창은 일부 결정의 근거가 바뀔 수 있음을 안내한다. 보고서는 승인된 리졸버가 안전한 URL(역슬래시·제어 문자·빈 세그먼트(`//`)·점 세그먼트(`.`·`..`, 퍼센트 인코딩 포함)가 없고 이 앱과 같은 origin·같은 경로로 해석되는 `/` 앱 경로, 또는 `http(s):` 절대 URL)을 돌려줄 때만 링크를 표시하고, 리졸버가 없거나 거절하면 참조 또는 이용 불가 텍스트만 표시한다.

같은 차수·원 요청·시도의 접근이나 후속 처리 상태를 다시 확인하는 동안 이미 열린 VF 후속 요청 취소 확인창과 작성한 사유는 유지한다. 사유를 쓴 확인창은 닫기 전에 묻는다. 최신 응답을 확인할 때까지 취소 제출을 잠근다. 접근 거부나 대상 없음으로 이 영역이 종료되면 확인창을 닫고 사유를 비운다.

**결함 목록 (`log-defects`).** VF 검토에서 사람이 확인한 결함을 조회한다. 확인 사유·확인자·확인 시각·원 Round의 Model/SW·적용 상태를 표시한다. 모델과 확인 시각(전체·최근 7일·최근 30일)으로 거르고 최신순이 기본이다. 모델별 건수와 근거 변경으로 재확인이 필요한 전체 건수·닫힌 Round 건수·해당 항목 링크를 제공한다. 닫힌 Round의 재확인 행은 읽기 전용으로 표시한다. Model·Round 링크는 결과·결함 탭을 열고, 항목 링크는 같은 큐에서 Round 탭과 같은 로그 검증 항목 서랍을 연다. 별도 접근을 확인한 명시적 사람 등록 항목 링크는 기존 사람 등록 항목 서랍을 연다.

**검수 대기 (`log-my-queue`).** 종류·대기 사유·대기 시작 시각·Round별 대기 건수를 표시한다. 대기 시작이 오래된 순이 기본이다. 항목 링크는 같은 큐에서 Round 탭과 같은 로그 검증 항목 서랍을 연다. 결정이 저장되면 목록을 다시 읽어 처리한 항목을 뺀다. 빈 목록에는 결정할 로그 검증 항목이 없고 보류 건은 결정 대상이 아니라는 안내를 보인다. 조회 실패·접근 거부를 빈 목록으로 표시하지 않는다.

검수 대기 목록과 개발 작업 미리보기에서 기존 항목 라벨은 항목 ID를 쓴다. UUID는 앞 8자리에 «…»를 붙이고 같은 목록에서 구별될 때까지 한 자리씩 늘린다. 전체 ID를 표시하면 «…»를 뺀다. 같은 모델 코드와 차수 번호에서 같은 항목 ID가 여러 요청에 나오면 항목 이름과 링크의 접근성 이름에 «요청»과 요청 ID 앞 8자리를 붙인다. 현재 목록에서 요청을 구별할 수 있을 때까지 한 자리씩 늘린다.

두 큐는 서랍 선택을 페이지 메모리에만 두고, 페이지가 유지되는 동안 위 세대 규칙으로 초안과 미확인 쓰기를 관리한다. 서랍을 연 행은 표에서 강조되며, 서랍을 닫거나 행이 표에서 빠지면 강조가 해제된다. 같은 항목을 닫았다 열어도 초안을 유지하고, 미확인 쓰기는 같은 요청으로만 재확인한다. 다른 항목을 열거나 읽기가 거부되거나 `ok/null`을 받으면 세대가 끝난다. 보내지 않은 사유가 있으면 다른 항목을 열기 전에 묻고, 계속 작성하면 항목과 사유를 그대로 둔다. 이미 보낸 결정·사람 등록 항목 만들기·연결 요청의 Kernel 무효화는 상세 세대가 끝난 뒤에도 열린 큐를 다시 읽는다. 결정 저장 뒤에는 다음 항목을 탐색하지 않는다. «링크 복사»는 배포 경로를 포함한 Round의 항목 링크를 복사하고 규칙 링크는 Round의 `rule` 키로 이동한다.

보내지 않은 글은 결정 초안과 따로 페이지 메모리에 둔다. 차수 상세와 두 큐의 «사람 등록 항목으로 토론» 폼에 쓴 제목과 항목 번호는 Scope·사용자·항목별로 두고, 사람 등록 항목의 댓글과 파일 인용은 Scope·항목별로 둔다. 서랍을 닫거나 다른 항목·탭·Scope를 열 때는 묻지 않고 유지한다. 다른 Scope에서는 표시하지도 보내지도 않으며, 원래 Scope에서 그 항목을 다시 열면 토론 폼을 펼친 채 다시 표시한다. 글이 하나라도 남아 있으면 어느 Scope의 글이든 화면을 떠나기 전에 한 번 묻고, 버리면 모두 비운다. 전송에 성공하거나, 글을 지우거나, 항목 읽기가 거부되거나 항목이 없다고 답하거나, 세션이 바뀌면 비운다. 이미 연결된 것으로 읽힌 항목의 토론 폼 글도 비운다. 일시적인 읽기 실패에는 유지한다. 결과를 확인하지 못한 전송의 글은 읽기가 거부되어도 유지하고, 서버가 거절한 전송의 글은 보내지 않은 글로 다룬다. 토론 폼의 전송은 서랍을 닫거나 다른 항목·Scope를 연 뒤에도 응답을 받아, 성공하면 글을 비우고 실패하면 그 항목을 다시 열 때 글과 이유를 함께 표시한다. «연결»이 아직 항목 번호를 찾는 중일 때 서랍을 닫거나 다른 항목·Scope를 열면 보내지 않고 글을 남긴다. 응답이 오기 전에는 다른 항목의 만들기와 연결 버튼도 진행 중 문구를 표시하며 기다린다.

차수 상세와 두 큐, 개발 작업 미리보기에서 항목을 선택하면 첫 읽기 중에도 서랍이 열린다. 읽기 실패 안내와 서버가 허용한 재시도는 서랍 안에 표시한다. 항목을 읽은 뒤에 항목 제목과 링크를 표시한다. 닫기나 Escape로 목록에 초점을 돌릴 수 있다. 첫 읽기가 거부되거나 항목을 찾지 못하면 선택을 해제한다.

결정 권한 상실, 대상 없음, Round 종료, 근거 또는 결정 변경으로 쓰기가 거부되면 Kernel이 열린 큐를 다시 읽는다. 응답 전에 다른 항목을 열어도 서버가 반환한 행과 총계 또는 접근 거부 안내를 표시한다. 권한 상실로 같은 요청 재확인이 거부된 경우에도 큐를 다시 읽으며 원 요청은 미확인 상태로 둔다. 상세 읽기가 허용되면 다시 읽은 상세에 거부 사유와 제출한 사유를 표시한다.

**개발 작업의 검수 대기 미리보기.** 앱이 같은 항목 서랍을 연결한다([ADR-0128](../../../adr/0128-app-joins-menus-for-embedded-bodies.md)). 미리보기에서 항목을 열면 첫 화면에 머무르며, 서랍 선택과 같은 대상의 초안은 페이지 메모리에만 둔다. 저장이 확인되면 대기 목록을 다시 읽고 처리한 행을 뺀다. 닫으면 연 행이나 다음 행에 초점을 돌린다. «링크 복사»는 정식 Round 항목 주소를 쓰고, 규칙이나 연결된 사람 등록 항목으로 이동할 때는 `returnTo`를 쓴다.

- 미리보기의 접근이 거부되면 행과 총계를 지운다. 서랍은 상세 읽기 결과를 따르며, 같은 행이 새 시도로 바뀌면 닫는다. 상세 읽기가 거부되거나 항목 또는 시도가 사라지면 서랍을 닫고 초안을 버린 뒤 목록을 다시 읽는다. 다시 읽은 목록이 같은 대상을 계속 반환하면 검수 미리보기와 총계를 가리고 사유와 다시 읽기를 제공한다. 개발 건 목록은 독립적으로 표시한다.
- 다른 검토자가 먼저 기록하면 최신 결정과 내가 적은 사유를 함께 표시한다. 응답을 받지 못한 뒤 다시 읽었을 때 최신 결정의 행위자 ID가 내 ID와 같으면 «내 ‘확인’ 결정이 이미 기록되어 있습니다.»처럼 표시한다. 쓰기 권한이 사라지거나 차수가 닫히면 다시 읽은 상태와 제출한 사유를 표시한다. 저장 여부를 확인하지 못한 쓰기는 같은 요청으로만 재확인한다.

시안에서 승인한 동작의 근거는 [#3417 v2 Artifact](https://claude.ai/artifact/DdqpXL3fhmL3jvmcinUqXo)다. 캡처의 Round 탭·진입은 `round-a.png`·`round-a-header.png`·`round-a-gate.png`·`round-a-link-filters.png`, 항목 서랍은 `round-a-detail.png`·`round-a-conflict.png`·`round-a-next.png`·`round-a-hold.png`, 적용 확인과 처리 상태는 `round-a-apply-confirm.png`·`round-a-claimed.png`·`round-a-done.png`를 참조한다. 두 목록의 채움·빈 상태는 `defects-list.png`·`defects-empty.png`, `my-queue-list.png`·`my-queue-empty.png`다.

## 15. 받은 로그와 개발 건 작업 공간 (#3933)

**Decided — 소유자 2026-12-09(저장 방식·#3933 시안 C), 리드(나머지, 소유자 승인). [ADR-0184](../../../adr/0184-received-logs-stored-as-archive-attachments.md)가 결정을, [API](../../../architecture/platform-api/api/log-lifecycle.md#received-round-logs-3933)가 필드·오류를 소유하고 이 절은 데이터 모델과 화면이 데이터에서 무엇을 읽는지를 소유한다.** 사람이 «이 모델을 등록하고 검증하려는데 뭘 눌러야 하는지» 알 수 없었던 것이 문제다. 이유는 메뉴가 사람이 하려는 일이 아니라 데이터 종류로 나뉘었고, 받는 파일을 «파일 위치»로 물었기 때문이다. 규칙은 두 가지다: 파일을 받는 모든 자리는 첨부(끌어 놓기)이고 경로를 묻지 않는다. 개발 건 작업 공간은 현재 할 일에 해당하는 단계의 본문을 먼저 연다. 동작과 검증 상태는 해당 단계에서 보여 준다.

### 구현 상태

아래 표에서 «만들지 않음»·«설계»로 적은 부분 밖은 구현됐다.

| 부분 | 상태 |
| --- | --- |
| 올리기 프로필 `log-archive`, 압축 검사, `round_log_file`, `roundOpen.logUploads`, `roundLogInspect`, 권한·감사를 거친 압축 내려받기 | 서버 구현 완료(e1a) |
| `roundLogFiles`·관리자 삭제 | 서버 구현 완료. 파일별 검증 결과를 읽을 때 계산하고, 삭제한 압축의 항목은 목록과 내려받기에서 제외. 삭제 화면은 없다([백로그](../../../../.planning/backlog.md)) |
| 개발 건 자료(부모 종류 `development_project`) | 서버 구현 완료([목록·첨부·삭제 API](../../../architecture/platform-api/api/log-lifecycle.md#development-project-materials-3933)) |
| 작업자 종류·이름, lease 결합 파일 읽기, `roundWorkspace` 읽기 | 서버 구현 완료(f, g1a). 받은 로그가 있는 Round의 검증 실행 요청을 등록할 수 있다. 작업 공간 읽기는 검증 실행 시간대, 결정이 필요한 항목 건수와 파일별 첫 실패 위치를 제공한다. [작업 공간 읽기](../../../architecture/platform-api/api/log-lifecycle.md#workspace-read) |
| 개발 건 작업 공간 화면 | 구현 완료(v0.62, 시안 A). 상단에 모델 정보·설비 자료·차수 선택·다섯 단계를 고정한다. 선택한 차수의 파일과 새 차수 업로드는 별도 보기로 제공한다. |
| 결과 정리 | 차수별 결과와 보낸 기록·받는 사람·XLSX·메일 요약을 제공한다. 열린 차수에서 권한이 있는 사용자는 기존 종료 확인을 열 수 있다. |
| 단계 패널 | 현재 할 일의 단계가 기본이다. 자동 검증·검수·Gate·결과 정리는 선택한 차수의 근거를 표시한다. |
| 개발 작업과 모델 선택 | 구현 완료(#3933 시안 A). 기존 모델 선택과 카탈로그 등록, 진행 중인 개발 건과 검수 대기 목록. |
| 개발 건 등록 | 구현 완료(i, #3933 시안 C). 모델 목록의 «개발 건 만들기»에서 연다. 화면 제목은 «개발 건 등록». |
| 설비사 확인 대기, 안정 키와 «차수 상태» 칸 | 설계([§14](#14-vf-검토), ADR-0185·0186). 만들지 않았다 |
| Round 상태 `staged` | 만들지 않음(§9) |

### 데이터 모델

| 기록 | 소유하는 사실 |
| --- | --- |
| `log_lifecycle.round_log_file`(§3) | Round 하나의 차수 로그 파일 목록. 첨부, 항목 이름·순서, 풀어낸 본문의 해시·줄 수·바이트 수. 추가 전용 |
| `validation_round.sample_set` | 그대로. 받은 로그로 연 Round는 `fileRef`가 `attachmentId#entryName`, `sourceOwner`가 `platform-attachment`, `sha256`이 풀어낸 본문의 해시다 |
| 첨부 `voc.voc_attachments`의 부모 종류 `validation_round_log` | 차수 로그 파일의 압축 바이트. 내려받기는 Round 가시성 + 열람마다 감사(`admitRead`). 삭제한 압축은 기존 바이트 삭제 작업으로 정리 |
| `log_lifecycle.round_log_file_deletion` | 삭제한 압축당 한 건. Round와 첨부 ID, 행위자, 시각, 사유를 보관. 추가 전용 |
| 첨부 부모 종류 `development_project` | 개발 건의 **자료**(명세서·설비 자료 등). 기본 올리기 프로필. 읽기는 개발 건 가시성 |
| `execution_attempt.worker_kind`·`worker_name` | claim 때 작업자가 밝힌 종류·이름. 표시 전용이고 어느 판정도 읽지 않는다 |
| `development_event.kind`의 `result_sent` | «N차 보냄 기록»을 남긴 사건. 받는 사람·요약 참조만 담는다(닫힌 목록의 가산 변경) |

### 단계는 저장하지 않고 데이터에서 정한다

개발 건 화면의 다섯 단계는 로그 → 자동 검증 → 검수 → Gate → 결과 정리다. 완료 표시와 기본 단계는 응답에서 정한다.

| 단계 | 완료 | 본문 |
|---|---|---|
| 로그 | 선택한 차수에 삭제되지 않은 받은 파일이 있다 | 선택한 차수의 파일·해시·줄 수·첫 실패 위치 및 차수 상세 링크. 새 업로드를 고르면 파일 선택과 지난 차수 파일 링크 |
| 자동 검증 | 선택한 차수에 성공한 실행 시도가 있다 | 실행 상태와 마지막 완료 판정, 작업자 정보, 실패 근거, 요청 또는 재요청 |
| 검수 | 스냅샷의 미결정 항목이 0건이다 | 기존 검수 본문과 남은 항목 수 |
| Gate | 선택한 차수에 Gate 결정이 있다 | 차수 번호가 있는 Gate 근거, 권한에 따른 결정 입력 및 이력 |
| 결과 정리 | 선택한 차수에 `result_sent` 사건이 있다 | 받는 사람 기록, XLSX, 메일 요약, 권한이 있는 열린 차수의 종료 확인 |

- 열린 차수가 없으면 로그가 기본이다. 열린 차수는 자료나 받은 파일이 없어도 요청 → 대기·진행 또는 실패·만료 후 재요청 → 검수 → Gate → 결과 정리 순으로 안내한다. 실행 완료에는 검증 실패 판정도 포함한다. 검수와 Gate가 모두 남으면 권한과 서버의 Gate 가능 여부를 반영한다. Gate가 기록됐고 대기·진행 중인 요청이 없으면 성공한 시도가 없는 예외 결정도 결과 정리로 이어진다. 취소된 개발 건의 기본 단계는 로그다.
- 자동 검증이 대기·실행 중이면 본문에 상태 배지와 요청·시도 시각, 해당 안내 한 줄을 표시한다. 실패·만료 후에는 재요청 사유를 보여 준다. 권한 또는 개발 건 상태로 막힌 행동은 사유를 표시한다.
- «단계»의 «자동 검증»에는 완료 시도 판정과 같은 시도에서 서버가 집계한 필수 오류·미검증·건너뜀 건수를 표시한다. 0건과 «확인 불가»를 구분한다. 확인된 양수에 집계 대상 요청·시도 ID가 있으면 두 ID를 주소에 지정해 해당 시도의 필수 규칙 결과를 열고 포커스를 준다. 주소를 다시 열 때도 같은 시도의 접근을 확인하며, 접근을 잃거나 시도가 없으면 기존 거절 또는 부재 상태를 표시한다. 최근 대기·실행이나 본문에서 선택한 다른 시도로 집계가 바뀌지 않는다. 다시 읽는 중이거나 접근이 철회되면 이전 값을 표시하지 않는다.
- 지금 보고 있는 단계의 선택 배경과 작업이 진행 중인 단계의 원형 표식을 구분한다. 닫힌 차수에는 현재 단계 원형 표식을 두지 않는다.

### 화면

**개발 건 작업 공간**(개발 건 상세 화면).

- 작업 공간과 이력 탭 옆의 «개발 건 관리»에서 수정·이동·취소·재개를 연다. 작업 공간 요약에는 모델 이름·코드·SW, 개발 단계 배지, 설비사·담당, «설비 자료 N개», 차수 선택, 공통 `Stepper`가 있다. 자료를 펼치면 목록과 기존 권한에 따른 올리기·내려받기·삭제가 보인다.
- `registered`이고 열린 차수가 없으면 로그 본문에 «착수 시작»을 표시한다. 개발 건 관리 권한으로 `projectSetStage`를 현재 버전과 함께 호출한다(사유 «등록 시작»). 볼 수 있는 열린 차수가 이미 있으면 «N차 Gate 열기» 또는 «N차 열기»로 그 차수에 연결한다.
- 선택기는 «N차 열림»과 «N차 종료»를 표시한다. 직접 주소의 `round`, 보이는 열린 차수, 최신 보이는 차수 순으로 해석한다. 닫힌 차수를 보면 안내와 보이는 열린 차수로 가는 링크를 표시한다. 닫힌 차수의 검증 요청·검수 결정·Gate 결정·종료는 막는다. 보냄 기록은 기존 차수 관리 권한과 서버 허용 여부를 따르며 선택한 차수에 쓴다.
- 열린 차수가 없고 업로드가 가능한 개발 건에서는 선택기에 «N차 로그 올리기»가 나타난다. 번호는 `project.nextRoundSeq`가 있을 때만 쓴다. 업로드 본문은 지난 파일 표 대신 지난 차수 파일 링크를 보여 준다. `round`가 있으면 로그 단계에서 해당 차수의 파일을 본다. 결과 정리의 차수 종료는 기존 확인과 쓰기를 사용한다. 이후 업로드는 선택기에서 따로 시작한다.
- 받은 로그를 저장한 사이 다른 요청이 차수를 열면 작업 공간을 다시 조회하고 저장된 묶음을 유지한다. 열린 차수를 별도로 종료한 뒤 업로드를 선택해 «계속»으로 이어 간다. 번호를 표시한 업로드에서는 파일을 선택할 때의 번호로 차수를 연다. 그 사이 번호가 바뀌면 저장된 묶음을 유지하고 새 차수를 직접 고른 뒤에 이어 간다. 차수 열기 응답이 불확실하면 최초 입력과 멱등 키로 재확인한다. 영수증 뒤에는 작업 공간을 다시 읽고 영수증의 차수가 보이면 선택한다.
- 차수와 단계 바꾸기는 관련 주소 키를 같은 이동에서 정리한다. 기존 `stage=materials`는 자료를 펼친다. `stage=logs|validate|review|send`는 해당 단계를 열고, `view=gate`는 선택 차수의 Gate를 연다. 알 수 없는 단계는 기본 단계로 돌아간다. 차수별 보기·요청·시도·원본 위치 등은 같은 주소에서 복원한다. `round` 없이 차수별 키가 있으면 기본 차수를 주소에 넣는다. 보이지 않는 차수는 관련 키와 함께 지우고 차수를 찾을 수 없다고 알린다. 형식이 잘못된 값에는 주소 값 경고와 초기화 동작을 표시한다.
- 로그 주소의 차수가 보이지 않거나 형식 경고를 초기화하면 볼 수 있는 차수의 파일을 연다. 볼 수 있는 차수가 없으면 조회 상태에서 경고를 표시하고, 업로드는 선택기에서 직접 고른다.
- 같은 차수의 단계와 근거 사이를 오가도 Gate·VF 결정과 Round 댓글, 항목 등록 초안을 묻지 않고 유지한다. Gate·VF 결정 초안은 요청·시도 하나에 속하므로, 단계 이동이나 «설정·이력»의 선택으로 다른 요청·시도를 열어 쓴 글이 사라질 때는 먼저 묻는다. 결과에서 연 Gate의 초안은 주소의 `request`·`attempt`에 속하므로, 같은 차수 안의 링크나 뒤로·앞으로 가기로 이 값이 바뀔 때도 묻는다. VF 결정은 같은 차수 안의 링크나 뒤로·앞으로 가기로 다른 요청·시도가 열리면 묻지 않고 사라진다. 두 글이 함께 사라져도 한 번만 묻는다. 보내지 않은 글이 있으면 다른 차수나 화면으로 떠나거나 새로고침하기 전에 묻는다. 요청 취소와 개발 건 수정처럼 닫으면 글이 사라지는 폼은 닫기 전에도 묻는다. 차수·개발 건·세션이 바뀌거나 해당 조회 또는 권한을 잃거나 서버가 해당 쓰기를 거부하면 초안을 비운다. 화면을 떠난 뒤 도착한 쓰기 응답은 저장 상태를 갱신하고 재조회를 요청할 수 있지만, 주소를 바꾸거나 상세 창을 열고 닫거나 포커스를 옮기지 않는다. 열린 차수의 작업 공간과 차수 상세를 다시 읽는 중이거나 조회에 실패하면 Gate와 차수 종료의 진행 상태와 같은 요청 재확인을 유지한다. 다시 읽어 권한과 열린 차수를 확인하면 새 Gate 결정과 차수 종료를 보낼 수 있다. 작업 공간에서 차수가 닫히면 Gate와 차수 종료 초안을 비운다. 닫힌 최신 차수는 서버가 허용하면 «결과·결함»의 «Gate 결정»에서 `stage=review&view=gate`로 열어 결정을 기록할 수 있다. 같은 요청·시도의 결과와 이 Gate를 브라우저 이력으로 오가면 초안과 같은 요청 재확인을 유지한다.
- <a name="보호-조회와-접근-재확인"></a>보호된 읽기는 접근을 다시 확인하거나 네트워크 복구를 기다리는 동안 이전 응답과 그 응답에서 가져온 제목·세부값을 가린다. 같은 대상을 다시 읽으면 새 응답이 도착한 뒤 표시한다. 접근이 돌아오면 아래 초안·쓰기 재개 규칙을 적용한다. 대상이 사라지거나 읽기가 거부되면 해당 작업 상태를 지운다. 새 조회를 시작하고 늦은 응답을 처리하는 규칙은 [Kernel §17](../../../contract/kernel/17-permission-aware-ux.md)을 따른다.
- 접근을 다시 확인하는 동안 이미 시작한 파일 올리기나 규칙 결과 연결은 완료될 수 있지만, 새 쓰기와 이어지는 다음 단계(저장 완료된 설비 자료의 연결, 저장된 규칙 결과 연결의 근거 위치 연결)는 확인이 끝날 때까지 보내지 않는다. 확인 중 입력과 제출·재시도는 잠기고 서랍 닫기는 그대로 동작한다. 개발 건에 속한 값(개발 건 관리 초안, 설비 자료 삭제 사유, 대기 중인 설비 자료 연결)은 같은 읽을 수 있는 개발 건 안에서 다른 차수를 골라도 묻지 않고 유지되며, 개발 건·세션·Scope가 바뀌거나 개발 건 접근·권한을 잃으면 버린다. 차수에 속한 값(차수 «설정·이력»의 요청 등록·차수 종료 확인, 로그 발췌 선택, 대기 중인 근거 위치 연결)은 차수가 바뀌거나 닫히거나 개발 건·세션·Scope가 바뀌거나 접근·권한을 잃으면 버린다. 확인이 끝나 접근과 권한이 유지되면 잠금을 풀거나 대기하던 다음 쓰기를 이어서 보낸다. 대기 단계를 버렸을 때 사용자가 화면을 계속 볼 수 있으면 이미 저장된 부분(저장된 파일 또는 연결된 규칙 결과), 건너뛴 단계, 실제 사유(권한 상실, 차수 종료 등)를 기존 상태와 경고 표시로 알린다. 설비 자료 연결의 재시도와 결과 전달은 올리기가 속한 권한 세대 안에서만 유지되며, 권한을 잃으면 읽기 전용 안내만 남길 수 있다. 재확인 뒤 복원된 로그 발췌 서랍을 닫으면 원래 파일 행으로 초점이 돌아간다.
- 결과 정리의 «N차 보냄 기록»으로 받는 사람을 기록한다. 기록이 있으면 «N차 보낸 기록»과 «N차 보냄 다시 기록»을 표시한다. 이력에서도 기록한 차수 번호를 표시한다. 이 동작은 실제 메일을 발송하지 않는다.

**개발 작업**은 표준 로그 개발 공간의 첫 화면이다. «기존 모델로 시작»은 모델 선택을, «새 모델 등록»은 카탈로그의 모델 등록을 연다. 빠진 권한은 파란 안내 상자 한 줄에 모아 표시한다. 개발 건 관리, 카탈로그 모델 추가, 차수 관리, 로그 검증 항목 결정 권한을 확인한다. 카탈로그 안내는 개발 건 관리 권한이 있을 때만 표시한다. 안내는 사용자가 가진 권한만으로 정한다. 카탈로그나 검수 대기 메뉴가 없는 조립에서는 해당 진입점만 빠지고 권한 안내는 그대로다. 개발 건 등록·로그 업로드·검수 권한이 모두 없고 모델 목록을 열 수 있을 때 모델 목록에서 조회할 수 있다고 안내한다.

| 목록 | 데이터와 순서 | 행에서 할 수 있는 작업 |
| --- | --- | --- |
| 진행 중인 개발 건 | `models`에서 열린 개발 건을 최근 프로젝트 활동순(`projectActivity` 내림차순, 동점과 활동 없음은 모델 코드·ID순)으로 최대 네 건 조회한다. 활동은 개발 건 자체, 차수, 실행 요청과 시도, VF 항목 결정, Gate 결정, 받은 로그, 설비 자료, 등록 항목과 댓글, 결과 보냄 중 조회자가 볼 수 있는 가장 최근 변경 시각이며, 읽기와 모델 기본 정보의 `updatedAt`은 쓰지 않는다. 모델명·코드, 설비사, 개발 단계, 최근 보이는 차수와 열림 여부, 자동 검증, Gate, 작업을 표시한다. 보이는 차수의 검증 판정이 `none`이면 «검증 결과 없음»으로 표시한다. 검색은 모델명·코드로 서버에 보낸다. 모델 목록을 열 수 있으면 조회 전용 사용자에게도 «전체 보기»를 표시한다. | 모델은 개발 건, 열린 차수는 차수 상세로 이어진다. 차수 화면을 열 수 있고 Gate 결정 권한이 있으면 «Gate 근거»가 `view=gate`를 연다. 근거를 열 수 없으면 사유를 알리고, 차수 화면을 열 수 있으면 «차수 결과»로 이어 준다. «첫 로그 올리기»와 «다음 로그 올리기»는 해당 개발 건의 로그 단계(`stage=logs`)를 선택한다. 번호는 서버에서 받은 경우에만 표시한다. Gate 결정과 자동 검증 판정은 구분한다. |
| 검수 대기 | `logLifecycle.vfMyQueue`에서 대기 시작이 오래된 항목을 최대 네 건 조회한다. [항목 제목(없으면 기존 항목 라벨)](#화면-동작)·후보 종류·첫 검사 ID와 나머지 수, 모델 코드·SW, 차수, 대기 사유와 시각을 표시한다. 검사 ID는 보호된 행의 `checkIds`를 순서대로 사용하고 모두 툴팁과 접근 가능한 이름으로 제공한다. | 원 요청과 항목 ID로 행을 구분한다. 항목 링크는 첫 화면에서 [항목 서랍](#화면-동작)을 연다. 서랍 연결이 없는 조립에서는 미리보기, 차수 항목 링크와 «전체 보기»를 유지한다. 모델별 추가 조회는 없다. |

두 목록은 독립적으로 읽고 결과를 표시한다. 로딩 중에는 표 헤더가 보인다. 조회가 실패하거나 거절되면 해당 목록에서 사유를 알려 주고, 재시도가 가능한 실패에는 다시 읽기를 제공한다. 서버 총계가 화면에 표시한 행 수보다 크면 «5건 중 4건»처럼 표시하고, 그 외에는 «N건»으로 표시한다. 로딩 중이거나 총계가 없으면 건수를 표시하지 않는다. 총계가 없는 응답은 «더 보기»를 제공한다. 검색하지 않은 두 목록이 모두 비었다고 확인되면 합친 안내를 보인다. 검색 결과가 비면 조건 지우기와 권한에 맞는 등록 안내를 제공한다. 작성 중인 검증 요청은 이동 전에 초안을 버릴지 묻는다.

**개발 건 등록**(영어 «New project», 내부 설계 용어 «등록 마법사»). 모델 정보·자료 → 첫 차수 로그 → 시작 순서로 진행한다. «개발 작업»과 모델 목록에서 연다. 기존 모델을 고르거나, 카탈로그 관리 권한이 있으면 새 모델을 추가해 이어간다. 선택한 모델의 개발 종류·담당자·SW 버전·목표일과 자료를 입력한다. 받은 로그는 묶음 전체를 확인한 뒤 다음 단계로 넘어간다. 시작 화면 요약에서 개발 종류와 목표일을 확인한다. 목표일을 입력하지 않았으면 «미지정»으로 표시한다.

«시작하면 할 일»에서 실행할 단계와 상태를 확인한다. 시작 버튼을 누르면 `projectCreate(kickoff: { reason })`로 등록과 착수를 한 트랜잭션에서 처리한다. 사유는 «등록 시작»이다. 이어서 자료가 있으면 `projectMaterialAttach`, 로그가 있으면 `roundOpen(logUploads, expectedStage: 'kickoff')`, 차수를 열었으면 `requestCreate`(기본 우선순위·엔진 프로필)를 호출한다. 첫 차수는 착수 단계로 기록된다. 차수를 열기 전에 개발 단계가 바뀌면 차수 열기를 거절하고 작업 공간 링크를 표시한다. «로그 없이 등록»도 착수 단계까지 진행한다. 등록을 마치면 개발 건 작업 공간으로 이동한다. 첫 할 일은 [작업 공간의 단계 규칙](#단계는-저장하지-않고-데이터에서-정한다)에 따라 정한다.

마법사가 열린 동안 응답으로 확인된 단계는 건너뛴다. 재시도할 수 있는 오류는 실패한 단계부터 다시 시도한다. 단계 변경으로 차수 열기가 거절되면 표시된 작업 공간 링크로 이동한다. 결과를 확인하지 못한 요청은 같은 멱등 키로 재확인한다. 중간에 그만두면 작업 공간에서 자료 연결이나 차수 열기 등 남은 단계를 이어갈 수 있다. 기존에 `registered`로 남았거나 그 단계로 재개된 건은 열린 차수가 없을 때 작업 공간의 «착수 시작»으로 착수한다(`lifecycle:project-manage`). 현재 개발 단계에서 열린 차수가 있으면 서버가 `toStage: open_round_exists`로 다음 단계 이동(등록 → 착수, 착수 → 알파, 알파 → 베타)을 거절한다. 해당 차수를 볼 수 있는 사용자는 작업 공간에서 차수를 열 수 있으며 Gate 권한이 있는 담당자는 해당 차수의 Gate에서 다음 단계로 옮길 수 있다. 열린 차수가 있어도 개발 건을 취소하거나 재개할 수 있다.

모델에 진행 중인 개발 건이 있으면 첫 단계부터 모든 단계에 작업 공간 링크를 표시하고 새 등록을 막는다. 등록 요청이 진행 중인 개발 건을 이유로 거절된 경우에도 작업 공간으로 연결한다. 등록 결과를 확인하지 못해 같은 키로 다시 시도하는 동안에는 조회에서 개발 건이 확인되어도 재시도를 허용한다.

세션 메모리 초안에는 입력값과 첨부 ID만 보관한다. 같은 사용자와 Scope에서 세션이 갱신되면 모델을 다시 조회한 뒤 첫 단계에서 입력을 되살린다. 사용자나 Scope가 바뀌면 초안을 비운다.

모델 목록에서 마법사를 열거나, 취소하거나, 등록을 마쳐 작업 공간으로 이동하면 도착 화면 제목에 포커스가 간다. 마법사 안에서는 단계가 바뀌어도 사용할 수 있는 입력이나 버튼에 포커스를 유지한다. 기존 요소가 숨거나 비활성화되거나 사라지면 단계 제목에 포커스가 간다.

파일을 고르거나 올리는 중, 또는 검사에서 거절되면 해당 행에 사유와 지우기·바꾸기를 표시한다. 올릴 수 있는 나머지 파일은 계속 올리고, 사용할 수 있는 저장 파일은 순서대로 유지한다. 새로 올린 묶음과 복원하거나 편집한 묶음을 같은 방식으로 검사한다. 이름이 없는 복원 파일은 위치로 표시하고, 바꾼 파일만 올린다. 폴더를 읽는 등 바로 검사할 수 없으면 초안을 그대로 두고 다시 시도할 수 있게 안내한다. 마법사와 작업 공간은 파일별 거절 이유에 같은 문구를 사용한다.
