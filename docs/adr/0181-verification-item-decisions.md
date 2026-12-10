# 플랫폼은 VF 검토 항목 결정의 정본을 보관하고, 작업자는 검토 묶음 적용과 재병합을 수행한다

상태: **Decided (2026-12-03, v0.56.0)**. 결정 ①–⑦은 사용자가 정했고(2026-12-01) v0.56.0에 출시됐다(#3422–#3428). 남은 결정은 아래 Open을 따른다.
- 결정자: 사용자 — ① 검증 프레임워크(VF) ADR-0005 채택: AP 검증 요청에서 시작한 VF 실행의 사람 결정은 AP가 보관한다. VF는 pull 작업자(listening socket 없음)이고 `user-verdicts.json`은 AP 결정에서 파생한 한 방향 export다. ② 화면 «3개 모두 추가», #3417 v2 승인. ③ 지식 승격 «설계만 지금, 활성화는 사내 확인 후». ④ 이름 «VF 접두 이름»(VF 검토 스냅샷·VF 검토 항목·VF 검토 항목 결정·VF 후속 처리 요청, «검토 묶음 적용» 유지). ⑤ 결함 큐 «확인된 결함만». ⑥ 내 검증 대기 «내가 결정할 수 있는 것». ⑦ 권한 «분리»(2026-12-01). | 플랫폼 — 결정 1–6의 구조(별도 테이블, 동작 선언과 판정 순서, 작업자 경로, 후속 처리 요청의 종류·생성 주체·멱등 키)를 [ADR-0054](0054-write-port-declared-actions-idempotency-version.md)·[ADR-0116](0116-platform-api-tokens-personal-and-service.md)·[ADR-0117](0117-validation-request-queue-claim-lease-heartbeat.md)·[ADR-0159](0159-attempt-diagnostic-separate-worker-write-and-source-acl-read.md)에서 유도했다. 되돌릴 수 있음.

개정: 결정 1·2·5·6은 [ADR-0185](0185-vf-review-item-classes-recommendation-stable-key.md)가 바꾼다(2026-12-09, #3933): 분류는 결함·관행·오탐·미확인 종료 넷으로 읽히고(`choice`는 그대로 유도된다), 사유는 추천과 다를 때만 필수이며, 작업자는 추천·안정 키·로그 참조를 스냅샷에 싣는다(`review_kind`는 선택이 된다). 같은 ADR의 결정 14가 결정 5의 binding 규칙과 결정 6의 갱신 필요 조건을 바꾼다: 항목의 네 digest(`claim`·`membership`·`evidence`·`rule`)가 같으면 결정은 판을 바꿔도 이어지고, 갱신 필요는 유효 집합이 바뀔 때만이다. 결정 1의 «사람의 기록»은 [ADR-0186](0186-decision-reuse-rules-and-auto-classification.md)가 출처가 사람인 행에만 적용되도록 좁힌다. 아래 본문은 결정 당시의 글이다.

VF는 검증 작업자로 검증 요청을 가져가 실행하고, 병합한 결과를 항목 단위로 사람에게 확인받는다. 플랫폼에는 검증 요청 큐·시도·의견(ADR-0117)과 Gate 결정(`apps/platform-api/src/modules/log-lifecycle/gate-actions.ts`)이 있지만 항목별 사람 결정, 그 결정을 적용하라는 의뢰, 재병합 의뢰는 없다. 외부 코드가 서버 기능을 더하는 경로가 없고([ADR-0142](0142-out-of-repo-menu-package-and-host-module-split.md)) 사내에 새 서버를 두지 않으므로([ADR-0153](0153-upstream-target-routing-and-declared-connectors.md)) 결정 접수는 플랫폼 서버가 맡는다. 요구의 원천은 VF 저장소의 `docs/adr/0005-analytics-platform-review-authority.md`와 `contracts/README.md`(CAS와 conflict 판정)다. 필드·오류 코드·상한은 [log-lifecycle API](../architecture/platform-api/api/log-lifecycle.md#vf-review)가 소유한다.

## 결정

1. **VF 검토 항목 결정은 Gate 결정과 별도 테이블이다.** Gate 결정은 개발 건의 단계 전환에 관한 Round 단위 업무 결정이며 개발 건 행 버전으로 직렬화한다. VF 검토 항목 결정은 항목 하나에 대한 사람의 `confirm`·`reject`·`close_unverified` 기록이다. 개발 단계·규칙 결과·AP verdict·Gate와 작업자 의견(ADR-0117 개정 2)은 각각 자신의 기록과 판정 규칙을 갖는다. 세션 전용 `lifecycle.item.decide`, 사람 인증, 고정 Round 소유 규칙, 토큰 거절 감사는 [05 권한 정책](../architecture/platform-api/05-permission-policy.md#vf-review-permissions)을 따른다.
2. **결정 행은 추가 전용이며 항목별 현재 결정 버전을 둔다.** 사람의 한 줄 사유가 필수다. 이 동작은 [ADR-0174](0174-decision-rules-opt-in.md)의 [판단 기록 규칙](../contract/components/20-detail-surface.md#20-detail-surface-contract)을 선택한다. 결정·현재 버전 갱신·`lifecycle.item.decided` 감사는 한 트랜잭션이다. 결정 기록·스냅샷 접수·후속 요청 생성은 원 검증 요청 잠금으로 직렬화한다. 포트의 `(actor, 키)` 잠금만으로는 두 사람이 같은 항목을 결정하는 경합을 막을 수 없다. 논리 레코드 및 API 필드는 [설계](../design/features/log-lifecycle/README.md#14-vf-검토)와 [API](../architecture/platform-api/api/log-lifecycle.md#human-actions)가 각각 소유한다.
3. **`decision_id`는 동작의 멱등 키다.** `logLifecycle.itemDecide`는 Kernel이 발급한 `idempotencyKey`를 Workspace의 결정 ID로 사용한다. 권한과 대상 접근이 확인된 호출에서 결정 테이블이 접수 결과의 정본이다. 공통 포트의 24시간 기록은 최초 응답의 사본이다. 포트에 기록이 없으면 서버 핸들러가 원 요청보다 먼저 Workspace 결정 ID를 잠그고 정본을 확인한다. 같은 Actor와 정규화된 제출에는 최초 `data`를 돌려준다. [재생과 두 ID 재사용 코드의 대응](../architecture/platform-api/api/log-lifecycle.md#human-actions)은 API가 소유한다.
4. **첫 충돌 사유는 VF 순서대로 정한다.** 재생 뒤 `decision_id_reused` → `item_not_decidable` → `binding_stale` → `supersedes_mismatch` 순서다. `concurrency: 'none'`으로 선언하고 `input.expectedVersion`을 항목별 CAS에 쓴다. 현행 `ActionResponse`의 `invalid` 필드 코드와 공통 포트의 `error/idempotency_key_reuse`를 사용한다. 화면은 명시적으로 다시 읽어 현재 결정·버전·revision을 얻는다. 사유별 대응과 부수 효과의 경계는 [API 충돌 표](../architecture/platform-api/api/log-lifecycle.md#human-actions)가 소유한다.
5. **검증 작업자가 VF 검토 스냅샷을 제출하고 플랫폼이 불변으로 보관한다.** Round에 속한 원 검증 요청의 성공 시도에만 연결한다. Round가 없는 회귀 실행 항목은 [ADR-0117 개정 1](0117-validation-request-queue-claim-lease-heartbeat.md)의 별도 요청 주체다. 회귀 실행에 VF 검토가 필요해지고 대상 접근 규칙이 정해질 때 이 제한을 다시 검토한다. 시도 뒤 쓰기는 [ADR-0159](0159-attempt-diagnostic-separate-worker-write-and-source-acl-read.md)의 선례를 따른다. 최초 판 뒤에는 해당 원 요청의 `remerge` 작업자가 [공통 결과 수락 규칙](../architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review)을 통과한 경우 현재 판을 잇는 새 판을 제출하거나, 바뀐 것이 없으면 `unchanged`로 끝낸다. 스냅샷 접수와 결과 제출은 같은 시도의 영수증 슬롯을 공유한다. 최초 응답 저장과 후속 요청 종료는 한 트랜잭션이다. VF 근거 참조, 제출 상한, 키, lease 및 오류는 [작업자 REST](../architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review)가 소유한다. binding으로 결정의 현재 효력을 판단하는 규칙은 [설계](../design/features/log-lifecycle/README.md#유효성-및-목록-파생)를 따른다.
6. **검토 묶음 적용과 재병합은 별도 VF 후속 처리 요청이다.** 별도 큐는 [ADR-0117](0117-validation-request-queue-claim-lease-heartbeat.md)의 pull·claim·lease·heartbeat·멱등 결과를 따른다. 사람의 생성·취소에는 항목 결정과 분리한 `lifecycle.followup.request`를 쓴다. 한 원 검증 요청마다 열린 요청은 하나다. 적용은 사람이 본 판과 유효한 결정 집합을 고정하고, 재병합은 현재 기준 판을 고정한다. 적용 작업자는 결과 export·보고서 참조를 제출한다. 재병합 작업자는 새 판을 제출하거나, 바뀐 것이 없으면 `unchanged`로 끝낸다. 적용 뒤 판·유효한 집합이 바뀌면 조회에서 갱신 필요로 표시한다. [API](../architecture/platform-api/api/log-lifecycle.md#vf-review)가 명령·집합 digest·작업자 입출력을 소유한다.
7. **화면은 기존 패키지의 메뉴로 둔다.** `log-model-round`의 전용 탭, `log-defects`(당시 «결함 큐» → 2026-12-07 #3688 «로그 검증 결함 큐»), `log-my-queue`(당시 «내 검증 대기» → 2026-12-07 #3688 «내 로그 검증 대기»)에 둔다. [승인된 시안과 화면 동작](../design/features/log-lifecycle/README.md#화면-동작)은 설계가 소유한다. 두 목록은 각각 확인된 결함과 내가 결정할 수 있는 항목을 보여 주는 읽기 모델이다. 결함 큐의 판정식은 [설계](../design/features/log-lifecycle/README.md#유효성-및-목록-파생)를 따른다. 내 검증 대기에는 배정을 사용하지 않는다. [ADR-0065](0065-log-dev-and-improvement-spaces-work-queue-first.md)의 배정 기준은 이 목록에 한해 결정 가능 기준으로 바꾼다. 화면 구현 때 `log-my-queue`의 한·영 manifest 설명을 갱신한다. ADR-0065 메뉴 표는 결정 7을 가리킨다.
8. **지식 초안은 설계만 한다.** 작업자가 `confirm` 결정에서만 `validatorRef` 초안을 만드는 경로([log-knowledge API](../architecture/platform-api/api/log-knowledge.md))를 설계에 두고 활성화하지 않는다. 승인·발행은 지금처럼 세션 전용이다.

## Considered Options

- **(A) Gate 결정을 항목까지 넓힘:** 개발 건 행 버전 하나로 직렬화되어 항목 결정마다 Gate와 충돌하고, 단계 이동·근거 스냅샷 규칙이 항목에 맞지 않는다.
- **(B) 의견 테이블에 사람 쓰기 경로 추가:** 의견은 작업자 토큰 전용이고 어떤 판정도 바꾸지 않는 축이다(ADR-0117 개정 2 결정 1·3). 현재 결정·CAS·binding 재검사가 없다.
- **(C) 플랫폼은 결정을 받아 두기만 하고 작업자가 판정:** conflict가 제출 시점에 나오지 않고 고칠 수 있는 결정 저장소가 둘이 된다(VF ADR-0005가 기각).
- **(D, 채택) VF 검토 항목 결정 테이블 + 작업자가 제출하는 VF 검토 스냅샷 + 별도 VF 후속 처리 요청.**
- **(E) 후속 처리 요청을 `execution_request`의 세 번째 주체로:** 결과 제출이 규칙 결과와 verdict를 요구하고 Round 요청 화면·회귀 비교가 모두 이 표를 읽어 예외가 번진다.
- **(F) 재병합을 작업자가 스스로 시작:** 사람이 확인한 결정을 `stale`로 만드는 일의 주체가 감사에 남지 않는다.

## 결과

- 후속 문서로 [log-lifecycle 설계](../design/features/log-lifecycle/README.md#14-vf-검토), [log-lifecycle API](../architecture/platform-api/api/log-lifecycle.md#vf-review), [05 권한 정책](../architecture/platform-api/05-permission-policy.md#vf-review-permissions), [용어집](../../GLOSSARY.md#vf-검토-용어)을 둔다. 표·필드·동작·capability·충돌 코드 이름은 각 소유 문서에 있다. `CAPABILITY_META` 반영은 #3423/#3424에 속한다.
- 정한 것 — 현행 봉투에서 `invalid`와 명시적 재조회를 사용한다. AP가 VF 교환용 `decision_digest`와 `decision_set_digest`를 계산한다. 구현 적합성은 VF 교차언어 canonical JSON 벡터와 VF-018 V2의 ID/version 대응 벡터로 확인한다. «확인된 결함» 판정은 설계에 있다.
- 정한 것 — 항목 결정은 기존 포트로 재생하며 24시간 기록이 사라진 뒤에는 결정 정본에서 최초 `data`를 복원한다(`replayed: false`).
- ID 재사용 코드를 하나로 통일할 필요가 생기면 공통 쓰기 계약의 별도 후속 과제로 다룬다.
- 구현 경계 — #3422는 최초 스냅샷을 받고, #3424는 후속 처리와 재병합 게시를 추가한다. [Round 상태 규칙](../design/features/log-lifecycle/README.md#round-상태와-vf-검토)은 기존 큐·Gate의 작업 경계를 따른다.
- VF 연동 의존성 — 현행 VF `ReviewItem`에는 항목별 결함 분류가 없다. VF-018 V1에서 `review_kind`를 제공해야 한다. [AP 분류 규칙](../design/features/log-lifecycle/README.md#유효성-및-목록-파생)에 따라 미분류 항목은 기타 검토 후보로 표시하고 «결함 큐»에서 제외한다.
- Open — VF 근거 본문. 내부 VF 산출물의 접근·보존 책임이 정해지면 AP 별도 저장과 작업자 조회 의뢰를 비교한다. 참조와 기존 권한을 사용한 규칙 근거 열람은 설계 범위에 포함한다.
- Open — 후속 처리 실행 시간대와 전달 소진 뒤 추가 조치. 운영에서 실행 시간대가 필요하거나 `expired` 후 수동 재요청으로 처리하기 어려운 사례가 나오면 범위와 재시도 주체를 정한다. 초기 claim에는 실행 시간대를 적용하지 않으며 API에 명시한 lease·소진 규칙을 사용한다.
- Open — 지식 초안 활성화. 허브에 저장할 사내 내용 범위와 작업자 쓰기 조건을 확인한 뒤 소유자가 활성화한다.
