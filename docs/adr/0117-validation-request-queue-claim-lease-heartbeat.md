# 검증 요청 큐: 등록하면 외부 작업자가 유휴 시간에 가져가 결과를 저장한다

상태: **Decided (2026-11-07, v0.30.0 구현 착수 — 소유자 답 반영, 서비스 토큰 발급 주체는 관리자만).** 결정자: 소유자(2026-11-07). 초안: 설계 레인, 근거 [#1420](https://github.com/hjung3113/analytics-platform/issues/1420), [#1330](https://github.com/hjung3113/analytics-platform/issues/1330), [#1346](https://github.com/hjung3113/analytics-platform/issues/1346) P0-3. 데이터 모델과 화면은 [log-lifecycle 설계](../design/features/log-lifecycle/README.md)가 소유하고 이 ADR은 큐 계약만 정한다. 받은 로그의 lease 결합 읽기는 개정 4다.

## 배경

검증 요청을 목록에 등록해 두면 외부 작업자가 새벽·주말에 가져가 검증하고 결과를 올린다. 로그 수집은 당분간 외부 도구가 하므로 플랫폼은 **요청 등록·가져가기·결과 저장**만 맡는다. 사내 Validator·LLM은 개발 중이라 플랫폼이 그쪽을 호출하지 않고 작업자가 플랫폼에서 가져가는 방향(pull)이 인터페이스 실사 전에도 성립한다. 작업자는 API 토큰([ADR-0116](0116-platform-api-tokens-personal-and-service.md))으로 인증한다.

## 결정

1. **pull 모델**(소유자 2026-11-07). 작업자가 `claim`으로 요청 하나를 받고(lease), `heartbeat`로 연장하고, `result`로 제출한다. 플랫폼은 작업자를 부르지 않는다.
2. **상태 전이.** `queued →(claim) claimed →(result ok) succeeded`, `claimed →(fail) failed`, `claimed →(lease 만료) queued`(시도 번호 +1; `max_attempts` 소진이면 `expired`), `queued|claimed →(사람 취소) cancelled`. 종료 상태는 되돌리지 않고 다시 하려면 새 요청(새 시도 행)이다. 한 요청이 동시에 두 작업자의 lease를 갖지 못한다.
3. **claim 구현.** 한 트랜잭션에서 `select … for update skip locked`로 가장 높은 우선순위·오래된 `queued`(`not_before` 지남) 한 건을 잠그고 `claimed`·lease(기본 5분; 설정)·`execution_attempt` 행을 만든다. 내줄 것이 없으면 `204`. 이 선택이라 별도 큐 인프라가 없다.
4. **lease·heartbeat.** 하트비트는 lease를 현재 시각 + 기간으로 연장한다. lease가 만료된 요청은 claim 호출이나 주기 작업이 `queued`로 되돌린다. 만료 뒤 도착한 하트비트·결과는 이미 다른 시도가 있으면 `409 lease_lost`, 아무도 가져가지 않았으면 그 시도로 받는다(결과를 버리지 않는다).
5. **멱등 결과.** 결과 제출의 키는 `(요청, 시도 번호, result_digest)`다. 같은 digest 재전송은 같은 응답을 돌려주고 새 행을 만들지 않는다. 같은 시도에 다른 digest는 `409 conflict.stale_write`다.
6. **판정 축 분리.** 서버는 규칙별 결과에서 `verdict`(`pass`·`fail`·`incomplete`)를 **계산**한다. 작업자의 요약은 참고로만 저장한다. 필수 규칙의 `ERROR`·`NOT_CHECKED`·`SKIPPED`와 샘플 매니페스트 digest 불일치는 `incomplete`다. 결과 API는 AI 의견으로 규칙 결과를 바꾸는 경로를 두지 않으며, AI 의견은 **별도 테이블·별도 필드**로 붙는다(개정 2). AI 의견이 스크립트 `FAIL`을 덮지 못한다(#1346 P0-3).
7. **저장 범위 — 로그 발췌도 허용한다**(소유자 2026-11-07; 추천 «위치·해시만»과 다름). 결과는 규칙 ID·결과·필수 여부·기대/관측·근거 위치(`fileRef`, 줄, 파일 해시)·실행기 버전/해시에 더해 **짧은 로그 발췌**를 저장한다. 원본 파일 전체나 발췌 범위를 넘는 본문은 받지 않는다. 근거 위치는 Round 샘플 목록에 있는 `fileRef`여야 한다. 발췌는 민감도가 높아 다음을 계약으로 둔다.
   - **크기 상한(시작값, 측정 후 조정):** 근거 하나의 발췌 2,000자, 규칙 결과당 근거 20개, 시도당 발췌 합계 256KB. 넘으면 `validation.failed`로 거절하고 자르지 않는다.
   - **분리 저장·기본 숨김.** 발췌는 `rule_result_excerpt` 별도 테이블에 둔다. 규칙 결과 목록 응답에는 발췌 유무(`hasExcerpt`)만 있고, 본문은 상세에서 «발췌 보기»를 눌렀을 때만 내려간다.
   - **열람 권한 = 원본 Source ACL을 따른다.** Round `sample_set.sourceOwner`가 발췌의 출처다. 발췌 읽기는 capability `lifecycle.excerpt.read`를 해당 `sourceOwner` 범위로 가진 사용자만 받는다(워크스페이스 사용자 전체에 열지 않는다). 출처의 접근 권한이 철회되면 같은 호출부터 거절된다. 열람마다 감사 로그에 남기되 **감사 로그·알림·검색 인덱스·내보내기에는 발췌 본문을 쓰지 않는다**.
   - **보관·삭제.** Round가 닫힌 뒤 90일(워크스페이스 설정)이 지나면 발췌 본문을 삭제하고 위치·해시·규칙 결과는 남긴다. 관리자는 Round·시도 단위로 즉시 삭제할 수 있고(사유 필수, 감사), 삭제된 발췌는 `삭제됨`으로 보인다.
   - **입력 검사.** 서버는 제어 문자를 제거하고, 인증 토큰 형식(`ap_` 접두사 등)과 흔한 비밀키 패턴이 보이면 거절한다. 마스킹은 작업자 책임이며 플랫폼은 마지막 방어선일 뿐이다.
   - **신뢰하지 않는 입력.** 발췌는 화면에 텍스트로만 그리고(HTML 해석 금지) 후속 AI 입력으로 쓸 때는 신뢰하지 않는 입력으로 취급한다.
8. **유휴 시간은 서버가 판단하고, 요청별 「즉시」를 고를 수 있다**(소유자 2026-11-07; 추천 «시간대만»과 다름). 기본은 워크스페이스 설정의 실행 시간대(시작값 평일 22–06시, 주말 종일, IANA 시간대 기준 서버 시각)에서만 `claim`이 요청을 내주는 것이다. 요청 등록 때 `immediate: true`를 고르면 그 요청만 시간대 밖에서도 내준다(우선순위와는 별개 필드). 남용 방지:
   - 「즉시」는 요청자가 이미 가진 `lifecycle.round.manage` 안에서만 고를 수 있고 별도 권한을 만들지 않는다.
   - 사유 입력은 필수가 아니지만 요청 행에 «즉시» 표시와 요청자가 남고, 등록·취소가 감사 로그에 기록된다.
   - 사용자당 «즉시» 대기 요청은 동시에 5건까지(설정값), 넘으면 `queue.immediate_limit`로 거절한다.
   - 작업자는 `claim`이 내준 요청만 받는다. 「즉시」 요청도 작업자 토큰이 없으면 실행되지 않는다.
   - 관리자 목록에서 «즉시» 요청 비율을 필터·집계로 볼 수 있다. 시간대 변경은 관리자만 하고 감사한다.
   작업자 스케줄에만 맡기면 낮 시간 부하를 서버가 막을 수 없어 서버 판단을 기본으로 둔다.
9. **권한**(Gate 결정 세션 전용: 소유자 2026-11-07). 작업자 호출은 토큰 scope `validation.worker`만 받는다. 사람 세션에는 이 capability를 주지 않는다. 요청 등록·취소는 `lifecycle.round.manage`(사람 세션 또는 토큰). Gate 결정은 세션 전용이다([ADR-0116](0116-platform-api-tokens-personal-and-service.md) 결정 4).
10. **잠정 `v0`.** 요청·응답 스키마는 `@ap/contract-schemas`에 `v0`로 낸다. 참조 작업자(통합 테스트·dev 시드용 스크립트)는 «합성 fixture»이고 실제 사내 Validator 연동 증거가 아니다.

## 개정 1 (2026-11-08, [#1479](https://github.com/hjung3113/analytics-platform/issues/1479), 결정자: 소유자 2026-11-07 «요청 주체 확장 B»)

회귀 실행([log-test-datasets §4](../design/features/log-test-datasets/README.md), [ADR-0120](0120-regression-runs-reuse-validation-queue-dataset-identity-separate-from-round.md))은 Round가 없다. 아래만 바뀌고 결정 1–10의 나머지(상태 전이, lease, 멱등 결과, 권한)는 그대로다.

1. **요청 주체(subject)는 `round_id` XOR `suite_run_item_id`.** DB CHECK `execution_request_subject_check`가 정확히 하나를 강제한다. 기존 행은 `round_id`를 그대로 가진다(가산 변경). 회귀 항목 요청은 `suite_run_id`와 등록 시점에 고정한 샘플 목록(`subject_sample_set`·`subject_sample_manifest_digest`)을 같은 행에 가진다. 이유: claim 응답이 요청 행만으로 만들어져 log-lifecycle이 log-datasets를 import하지 않는다(의존 방향 유지). `suite_run_item_id`는 평범한 uuid이고 교차 스키마 FK는 없다. 이 열들은 생성 뒤 가드 트리거가 바꾸지 못하게 한다.
2. **작업자 REST는 그대로(4개 경로).** `claim` 응답의 `request`는 `roundId`와 `suiteRunItemId` 중 하나만 채우고 다른 쪽은 `null`이며, `sampleSet`·`sampleManifestDigest`는 그 주체의 것이다(`specPin`은 회귀 항목에서 `null`). `execution_attempt`·`rule_result`는 변경 없다. 결과의 근거 위치 `fileRef`는 그 주체의 샘플 목록에 있어야 하고, 서버 verdict 규칙(입력 manifest digest 불일치 = `incomplete`)도 같다.
3. **발췌 보관 시계(결정 7 확장, 소유자 확인 필요).** 회귀 항목에는 Round 닫힘 사건이 없다. 시계는 **그 suite 실행이 끝난 시각**이다: 실행의 모든 요청이 `queued`·`claimed`를 벗어나고 가장 늦은 `ended_at`이 보관 일수(워크스페이스 설정, 기본 90일)보다 오래됐을 때 본문을 지운다. 아직 열린 형제 요청이 있으면 지우지 않는다. 같은 정의기(`erase_excerpts`)가 두 주체를 처리한다. 대안은 «항목 요청 자신의 종료 시각»(구현이 더 단순, 형제 대기가 길면 더 일찍 지워짐)이다.
4. **Round 요청 화면·취소는 Round 요청만 본다.** `logLifecycle.requests`·`requestDetail`·`requestCancel`은 Round 조인을 하므로 회귀 항목 요청을 목록·열기·취소하지 않는다(suite 실행의 취소와 운영 목록은 backlog). 회귀 항목 요청은 우선순위 0(가장 낮음), 즉시 아님으로 등록한다.

## 개정 2 (2026-11-11, [#1778](https://github.com/hjung3113/analytics-platform/issues/1778), 결정자: 소유자 2026-11-11)

결정 6이 미뤄 둔 «나중에 별도 테이블·별도 필드»를 지금 만든다: 시도의 항목별 **의견**(opinion). 결정 1–10의 상태 전이·lease·멱등 결과·verdict 계산은 그대로다.

1. **의견은 시도에 붙는 추가 전용 행이고, 규칙 결과와 1:1이 아니다.** 사내 LLM만 찾은 항목이 있을 수 있어 `rule_result` 연결은 필수가 아니다. 테이블 `log_lifecycle.attempt_opinion`: 시도 FK(`execution_attempt`, 요청·Round 또는 회귀 항목은 시도에서 따라간다), **항목 키** `item_key`(사내가 정한 항목 식별자, 플랫폼은 해석하지 않는다), 규칙 결과 FK `rule_result_id`(nullable; 서버가 같은 시도에 `rule_id = item_key`인 규칙 결과가 있을 때만 채운다), 작성 actor·토큰, 등급 키, 표식 키(선택), 메모, 근거 위치(0–20), 입력 리비전·생산자 참조(선택), 제출 키, 작성 시각. 갱신·삭제는 없고 정정은 새 제출이다. 항목의 현재 의견은 같은 시도·항목 키의 가장 늦은 행이며, 다른 시도의 의견은 섞이지 않는다. `verdict`·`rule_result`·Gate 결정·Knowledge 상태·회귀 비교는 이 테이블을 읽지도 쓰지도 않는다(결정 6 유지: 의견이 스크립트 `FAIL`·`incomplete`를 덮지 못한다). 플랫폼은 LLM을 호출하지 않고 토큰으로 Gate·Knowledge를 승인하는 경로도 만들지 않는다(ADR-0116, 결정 9). 이 불변식은 시험으로 고정한다.
2. **등급과 표식의 값은 사내가 선언하고 플랫폼은 값을 갖지 않는다.** 선언은 워크스페이스의 `queue_settings.opinion_scale`(`{ grades: [{ key, label }], marks: [{ key, label }] }`, 순서는 배열 순서)에 두고 관리자가 `logLifecycle.queueSettingsUpdate`로 바꾼다(`console:access`, 감사). 플랫폼이 내는 기본값은 빈 선언이고, 선언이 비면 의견 쓰기는 `opinion.scale_undeclared`로 거절된다. 키는 `^[a-z0-9_-]{1,32}$`, 라벨은 40자 이하 텍스트, 등급·표식 각 12개 이하. 쓰기는 선언된 키만 받고, 선언에서 빠진 키의 기존 행은 라벨 없이 키 텍스트로 보인다. 대안과 버리는 이유: (a) 작업자가 요청마다 값 목록을 같이 보냄 — 순서·라벨이 흔들리고 화면이 비교할 기준이 없다. (b) 배포 설정 파일·환경변수 — 바꾸려면 배포가 필요하고 감사가 없다. (c) 코드 상수 — 사내 어휘가 저장소에 들어온다.
3. **쓰기는 작업자 토큰 전용이다.** `POST /api/v1/validation-queue/requests/:id/attempts/:attemptNo/opinions`, 권한은 결정 9와 같은 `validation.worker`(서비스 토큰 전용 scope). 사람 세션과 scope 없는 토큰은 403이다. 사람이 직접 쓰는 경로는 이번에 만들지 않는다(다시 여는 조건은 backlog). 의견은 `succeeded` 시도에만 붙고, 그 시도를 가져간 작업자가 아니어도 된다(평가 작업자가 따로 있을 수 있다). Round 상태와 무관하다. 의견이 한 건도 없으면 읽기는 지금과 같은 응답이고 Round 화면도 지금과 같다.
4. **메모와 근거는 신뢰하지 않는 입력이고 저장량에 상한이 있다.** 결정 7의 입력 검사(제어 문자 제거, 비밀·토큰 패턴 거절, 길이 상한)를 `note`·`item_key`·참조 필드에 그대로 쓰고, 화면은 텍스트로만 그린다. 메모는 로그 발췌가 아니며(작업자 계약: 로그 본문을 붙이지 않는다) 목록 응답에는 `hasNote`만 있고 본문은 상세 읽기에서만 내려간다. 근거는 위치(`fileRef`, 줄, 파일 해시)만이고 Round(또는 회귀 항목)의 샘플 목록에 있어야 한다. 상한: 메모 1,000자, 항목 키 200자, 참조 필드 200자, 호출당 500건, 시도당 2,000건·메모 합계 256KB. 넘으면 자르지 않고 거절한다. 감사 로그·알림·검색 인덱스·내보내기에는 메모 본문을 쓰지 않는다. 플랫폼은 메모에 로그 본문이 섞였는지 판정할 수 없으므로 이를 작업자 책임으로 계약에 적는다.
5. **멱등은 제출 키로 한다.** 본문의 `submissionId`(작업자가 정하는 문자열, 200자 이하)와 `(시도, 작성 actor, submissionId, 항목 키)`가 같은 재전송은 새 행 없이 같은 응답이다. 다른 `submissionId`는 새 행이라 정정은 새 제출이고 A→B→A는 현재 의견을 A로 되돌린다. 같은 `submissionId`에 다른 내용은 `409 conflict.stale_write`다.
6. **오류.** 쓰기 거절은 `opinion.scale_undeclared`(척도 비어 있음), `not_declared`(등급·표식), `not_in_sample`(근거 위치), `secret_detected`, `too_long`, `too_many`, `duplicate`(한 본문 안 같은 항목 키)이고, `succeeded`가 아닌 시도는 `409 conflict.attempt_not_succeeded`, 요청·시도를 모르면 `404 not_found`다(Round 요청과 회귀 항목 요청 모두 대상). 정의는 API 계약이 소유한다.
7. **감사.** 쓰기는 `lifecycle.opinion.recorded`(주체 `execution_request`, 시도 번호와 건수만, 본문 없음)를 남긴다.
8. **잠정 `v0`.** 스키마는 `@ap/contract-schemas`의 `validationOpinion*`. fixture는 합성이다. 사내 원본·프롬프트·벤더 비공개 자료는 이 저장소에 두지 않는다.
9. **미확정(사내 실사 전, 질문으로 둔다).** 등급 값의 의미와 순서, 표식(🟡 등)의 뜻이 경고 플래그인지 검토 플래그인지, 화면 용어 «설비사 질의»가 `note`의 화면 이름인지 상태를 가진 별도 항목인지, 사내 LLM 출력 포맷, 재실행의 의미. 플랫폼은 이를 확정하지 않고 사내 선언과 `note` 텍스트로만 담는다. 화면 용어는 «설비사 질의»를 쓴다.
10. **시험(비변경 증명).** 의견을 쓰거나 다시 제출해도 스크립트 `FAIL`·`incomplete` verdict, 필수 규칙 상태, `roundDetail.gateAvailability`, Gate 승인 규칙, 회귀 비교(`lifecycleSuiteResults`)가 그대로임을 명시적으로 확인한다. 의견이 없는 Round 응답은 개정 전과 같다. 개정 4의 표시 전용 작업자 종류·이름과 작업 공간 읽기를 [소스 시험](../../apps/platform-api/src/modules/log-lifecycle/__tests__/opinion-input.test.ts)에 함께 고정한다.

## 개정 3 (2026-12-02, [#3521](https://github.com/hjung3113/analytics-platform/issues/3521), 결정자: 팀장, 되돌릴 수 있음)

결정 3의 claim은 실행 프로파일(`engine_profile_ref`)을 보지 않아, 실서버 합성 검증에서 VF 작업자가 다른 엔진의 요청(`engineProfileRef:"non-vf-engine-profile"`)을 가져가 입력을 확인하지 못하고 `/fail`로 끝냈다(3회 중 1회차에 `failed`, 원래 엔진은 받지 못함). 아래만 바뀌고 상태 전이·lease·멱등 결과·verdict·권한은 그대로다.

1. **claim 본문에 선택 필드 `engineProfiles: string[]`**(1–20개, 서로 다름, 각 1–200자, 문자열만, 공백을 다듬지 않고 그대로 비교)를 둔다. 잘못된 값은 `422 validation.failed`와 작업자 필드 코드(`malformed`, `duplicate`, `too_many`, `too_long`)이고 아무것도 가져가지 않는다. 다른 본문 필드는 지금처럼 무시한다.
2. **`engineProfiles`가 있으면 `engine_profile_ref`가 그 목록에 있는 요청만, 없으면 `engine_profile_ref`가 null인 요청만 가져간다.** 이유: 프로파일 없는 작업자가 아무 요청이나 가져가면 이번 결함이 반대 방향(다른 작업자가 VF 요청을 가져감)으로 그대로 남는다. 프로파일이 붙은 요청은 그 프로파일을 밝힌 작업자에게만 간다. 회귀 suite 요청도 같다(suite의 `engineProfileRef`가 요청에 복사된다).
3. **조건은 같은 `select … for update skip locked` 안에 둔다**(두 번째 조회·추가 잠금 없음). 우선순위·나이·실행 시간대·`not_before`·열린 Round 조건은 필터 안에서 그대로다. 기존 claim 색인 `(workspace_id, state, priority, created_at)`이 그대로 쓰이고 프로파일은 그 위의 잔여 조건이라 새 색인을 두지 않는다(측정: #3521 보고서의 `explain`).
4. **같은 호출의 lease 만료 복귀(`requeueExpiredLeases`)는 필터하지 않는다.** claim이 아니라 만료 처리라서다.
5. **VF 후속 처리 큐(`/vf-followups/claim`)는 VF 전용이라 바꾸지 않는다.** 이 항목은 개정 6이 대체한다.
6. **결정된 동작 변경.** 지금까지 필터 없는 claim은 프로파일 요청(회귀 suite 포함)도 가져갔다. 이제 그런 작업자는 프로파일을 밝혀야 한다. 참조 작업자는 `engineProfiles`를 받는다.

## 개정 4 (2026-12-09, #3933)

결정자: 리드, 소유자 승인([#3933](https://github.com/hjung3113/analytics-platform/issues/3933)). Round의 받은 로그가 플랫폼에 저장되면서([ADR-0184](0184-received-logs-stored-as-archive-attachments.md)) 작업자는 큐 계약을 두 곳만 더 쓴다. 상태 전이·lease·멱등 결과·verdict·Gate·권한은 그대로다.

1. **claim 본문에 선택 필드 `worker: { kind, name? }`를 두고 시도에 저장한다.** 표시 전용이다: `verdict`, 결과 수락, Gate 가능 여부, 회귀 비교, 의견·VF 스냅샷 접수는 이 값을 읽지 않는다(개정 2 결정 1·10과 같은 불변식이고 시험으로 고정한다). `kind`는 작업자 종류 키, `name`은 표시 이름이다. 잘못된 값은 `422 validation.failed`(필드 `worker`)이고 아무것도 가져가지 않는다. 없으면 저장하지 않는다. 값의 형식·상한은 [API](../architecture/platform-api/api/log-lifecycle.md#received-round-logs-3933)가 소유한다. 이유: 화면이 «어떤 작업자가 검증했는가»를 말하려면 요청을 가져간 주체의 종류가 시도에 남아 있어야 한다.
2. **작업자는 자기가 lease를 쥔 요청의 Round 로그를 읽는다.** (lead amendment, #3933 node f) `GET /api/v1/validation-queue/requests/:id/files/:order?attemptNo=`, 권한은 결정 9의 `validation.worker`. `order`는 claim이 반환한 고정 샘플 항목의 양의 정수 순번이다. URL에 항목 이름을 넣으면 edge 요청 줄 길이 한도를 넘을 수 있고 접근 로그에 이름이 남으므로 순번을 쓴다. Round가 없는 회귀 실행 항목 요청과 해당 샘플 목록에 없는 순번은 `404 not_found`다. 요청이 `claimed`이고 lease가 살아 있으며 토큰 Actor와 시도가 일치해야 한다. 보관물 검증과 임시 파일 준비가 끝나면 읽기 슬롯 안에서 이 조건과 토큰을 다시 확인한 다음 바이트를 보낸다. lease 조건이 어긋나면 `409 queue.lease_lost`다. 읽기마다 저장소를 열기 전에 본문 없는 감사 한 줄을 쓰고, 쓰지 못하면 읽기가 실패한다(ADR-0184 결정 6). 이유: 작업자에게 Round 전체 읽기 권한을 주지 않고, lease가 다른 작업자에게 넘어가면 옛 작업자의 읽기도 끊긴다.
3. **시험.** lease가 끝난 뒤의 읽기와 lease를 쥐지 않은 토큰의 읽기가 거절된다. 개정 2 결정 10의 «이 값이 판정을 바꾸지 않음» 시험에 `worker` 종류·이름을 더한다.

## 대안과 버리는 이유

- **플랫폼이 Validator를 호출(push):** 사내 API·CLI·인증이 아직 없어 어댑터를 가짜로 만들게 된다(#1330 §9 금지). pull은 인터페이스가 없어도 계약이 선다.
- **pg-boss 등 기존 잡 큐:** 이 저장소는 pg-boss를 쓰지만 큐 이름을 허용 목록으로 제한하고, 요청은 사람이 목록에서 보고 취소·우선순위를 바꾸는 **업무 객체**다. 도메인 테이블이 원본이어야 하고 외부 작업자가 lease를 직접 다뤄야 해서 테이블 + `skip locked`로 간다.
- **작업자 스케줄에만 맡김(유휴 판단):** 서버가 부하를 통제하지 못한다.
- **결과에 원본 전체 저장:** 용량·민감도·소유자 권한 재검증이 모두 플랫폼으로 넘어온다. 그래서 원본은 위치·해시만 두고, 소유자가 허용한 짧은 발췌만 상한·ACL·보관 기한 아래 둔다(결정 7).
- **발췌 금지(위치·해시만, 추천이었음):** 가장 안전하지만 소유자가 실패 지점 확인에 발췌가 필요하다고 판단했다(2026-11-07).
- **요청을 Round와 분리(#1420 본문 3번):** 같은 릴리스에 Round가 들어가면 샘플 위치·해시의 모양이 둘이 된다. `round_id`를 필수로 한다(소유자 2026-11-07). 개정 1이 회귀 실행을 위해 이를 «Round XOR suite 실행 항목»으로 바꾼다.

## 결과

- 소유 문서(구현 때): 발췌 보관 기한·「즉시」 한도는 워크스페이스 설정 문서도 소유한다. `docs/architecture/platform-api/api/log-lifecycle.md`(토큰 호출 REST 4개, 오류 코드 `queue.lease_lost` 등), `04-database-and-migrations.md`, workspace 설정 문서(실행 시간대).
- 구현 노드 d. 시험 필수: 동시 claim 두 개, lease 만료 복귀, 만료 뒤 늦은 결과, 같은 digest 재전송, 다른 digest 충돌, 유휴 시간 밖 claim, AI 의견 경로가 없음, 토큰으로 Gate 결정 거절.
- 열린 것: 발췌 상한 값과 90일 보관(시작값), 「즉시」 동시 5건, lease 기본값(5분), `max_attempts`(3), 하트비트 간격 권고, 시간대의 표준 시간대 표기(IANA).


## 개정 5 (2026-12-10, #3952)

1. **Round의 검증 실행 요청은 Workspace 설정(`queue_settings`)에 등록된 실행 프로파일에서 고른다.** 목록은 `queue_settings.engine_profiles`(기본 빈 배열), 기본값은 `default_engine_profile`(기본 null)에 둔다. 목록은 입력 순서대로 표시한다. 최대 20개, 각 1–200자이며 서로 달라야 한다. 항목과 null이 아닌 기본값은 `/^[!-~]+(?: [!-~]+)*$/`를 따른다. ASCII 인쇄 문자 사이에만 공백 한 칸을 허용한다. 작업자가 설정에 다시 입력하는 식별자이므로 읽은 값을 그대로 입력할 수 있어야 한다. 허용 범위를 나중에 넓혀도 기존 설정은 유효하다. 범위를 좁히면 기존 설정이 거절될 수 있다. 기본값은 null이거나 목록에 정확히 일치하는 값이어야 한다. 형식에 맞지 않는 항목과 기본값은 해당 필드를 `malformed`로 거절한다. 요청·설정·claim은 받은 값을 다듬거나 정규화하지 않고 그대로 비교한다. 개정 3의 claim 입력 규칙은 유지한다.
2. **설정은 기존 관리자 동작 `logLifecycle.queueSettingsUpdate`로 관리한다.** 한 번에 두 필드를 바꿀 수 있고, 한 필드만 바꾸면 다른 필드는 유지한다. 최종 목록에 기본값이 없으면 변경을 거절한다. 기존 `console:access` 판정과 변경 필드 이름만 남기는 감사를 적용한다. 새 설정 화면 없이 API/CLI에서 운영한다. 목록을 배포 상수로 두면 워크스페이스별 관리와 변경 감사가 어려워 설정 테이블을 택했다.
3. **생략·null·지정값을 구분한다.** `requestCreate.engineProfileRef`를 생략하면 Workspace 기본값을 쓰고, null을 보내면 프로파일 없이 등록한다. 명시한 문자열이 목록에 없으면 `unknown_engine_profile` 필드 오류로 거절한다. 확정한 값으로 다이제스트를 계산하며, 같은 멱등 키와 입력으로 성공 응답을 다시 읽을 때 바뀐 설정을 적용하지 않는다.
4. **등록 서랍은 `queueStatus`에서 목록과 기본값을 읽는다.** 처음 읽은 목록에서 «프로파일 없음»을 포함해 선택지가 4개 이하면 [Components §13 규칙 6](../contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183)에 따라 라디오 카드로 표시한다. 5개부터는 선택 상자를 쓴다. 처음 읽은 목록이 비면 선택 칸을 숨긴다. 기본값을 먼저 표시한다. 서랍이 열려 있는 동안 목록을 다시 읽어도 입력 방식과 선택한 값을 유지한다. 그 값을 쓸 수 없으면 이름과 사유를 표시하고, 등록 전에 다른 프로파일이나 «프로파일 없음»을 고르게 한다. 이름은 JSON 문자열로 표시해 «프로파일 없음»과 구분하고, 기존 자유 입력 값의 앞뒤 공백도 보존한다. 라디오 카드의 이름과 선택 상자 아래의 선택값은 줄을 바꿔 전체를 표시한다. 요청 목록과 상세에는 등록 때의 값이 남는다. 목록에서 값을 빼도 이미 등록된 요청의 라우팅은 그대로이며 개정 3의 작업자 선언으로 가져갈 수 있다.
5. **후속 검토.** 회귀 suite의 기존 자유 입력은 이번 범위에서 유지한다. suite 작성에도 카탈로그를 적용할 때 기존 suite 프로파일과 Baseline 호환성을 함께 검토한다.

## 개정 6 (2026-12-10, [#3572](https://github.com/hjung3113/analytics-platform/issues/3572))

VF 후속 처리 claim에도 개정 3의 실행 프로파일 조건을 적용한다. 개정 3 결정 5를 대체한다. 다른 엔진의 작업자가 VF 후속을 가져가 시도의 소유자가 되는 일을 막기 위해, 원 검증 실행 요청의 `engine_profile_ref`로 새 시도를 배정한다. 선언이 없으면 프로파일 없는 요청의 후속만 받는다. 호환성: 현재 VF 작업자는 후속 claim에 `{}`만 보내고 VF가 처리하는 요청은 모두 프로파일이 있으므로, 이 개정만 배포되면 VF의 apply·remerge 후속은 배정되지 않고 `queued`로 남는다. VF가 붙는 환경에는 VF 작업자가 후속 claim에 `engineProfiles`를 보내는 변경(VF-f)을 먼저 배포한다. 만료 복귀와 같은 시도의 소유자 판정은 기존 규칙을 따른다. 입력과 배정의 상세 규칙은 [VF worker REST](../architecture/platform-api/api/log-lifecycle.md#worker-rest-for-vf-review)가 소유한다.
