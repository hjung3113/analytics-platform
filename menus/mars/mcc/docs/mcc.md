# MCC 사내 원천 계약

선언의 원본은 [endpoints.ts](../src/endpoints.ts)다. 시간 조각·열 묶음·버전 불변식·`empty`와 `chunk_version_changed` 해석·`wallclockMs`·`versionCheck` 공통 규칙은 [Kernel §5 (6) 조각·열 묶음 조회](../../../../docs/contract/kernel/05-06-chunked-and-columnar-queries.md)를 따른다.

## 공통 요청 경계

- 한 번에 설비 1대(`limits.maxEquipment: 1`), 기간(`time`)과 설비 선택(`selection`) 필수, Scope 필수(`requiresScope: true`) — 여러 설비를 한 타임라인에 섞어 대량 행이 쏟아지는 일을 막는다.
- 조각 경계는 매시 `:00`·`:30`으로 자르되 첫 조각과 마지막 조각만 요청 기간 `[context.from, context.to)`에 맞춰 자른다 — 어느 기간으로 읽어도 안쪽 조각 경계와 캐시 키가 같다.

## `mcc.summary` (요약)

- 조각 × 종류마다 한 행(`from`, `to`, `version`, `moduleId`, `moduleName`, `moduleType`, `motion`, `fromId`, `toId`, `started`, `busyMs`)을 낸다 — 막대를 받기 전에 조각 목록·버전·행 축·종류 색인을 확정한다.
- 요청 기간 `[context.from, context.to)`의 30분 분할(첫·마지막 조각은 요청 기간에 맞춰 절단)과 정확히 일치하는 조각 구간을 빠짐없이 내야 한다(첫·중간·마지막 조각 누락, 분할 밖 구간, 0행 응답은 모두 클라이언트가 거부한다) — 빠진 조각을 빈 시간으로 오인하지 않게 한다.
- `version`은 `mcc.bars` 계약이 허용하는 비어 있지 않은 문자열(최대 200자)이어야 한다 — 요약이 내린 버전으로 막대 조회가 거부되지 않게 한다.
- 종류 행도 모듈 전용 행도 없는 조각은 종류 필드가 모두 `null`이고 `started: 0`, `busyMs: 0`인 행을 그 조각의 유일한 행으로 한 줄 낸다 — 빠진 조각과 빈 조각을 구분한다.
- 이송 경로의 `fromId`·`toId`와 `gap`·`unknown` 행의 `moduleId`에 등장하는 모듈 ID는 같은 응답의 `moduleId`에도 반드시 한 번 이상 등장한다(동작이 없으면 `motion: null`, `started: 0`, `busyMs: 0`인 모듈 전용 행을 쓰며, 결측 행만 있는 조각에 이 행이 들어가면 빈 조각 표식 행은 같이 내지 않는다) — 경로·결측 표시 때 알 수 없는 모듈 ID가 생기지 않게 한다. 이렇게 이름만 나온 모듈도 Module 기준에서는 막대 없는 행으로 보인다.
- `started`는 시작 시각이 그 조각 안에 드는 막대 수, `busyMs`는 그 조각 구간으로 자른 막대 겹침 시간 합(ms)이다 — `mcc.bars`를 해독해 집계한 값과 조각마다 정확히 일치해야 한다.
- 조각에 든 유일한 막대가 정확히 그 조각의 `from`에서 끝나는 종류도 `motion`을 채운 종류 행(`started: 0`, `busyMs: 0`)을 내야 한다 — 기간이 그 경계에서 시작해도 막대의 종류를 알 수 있게 한다.
- 요약 새로고침으로 종류가 추가·제거돼도 버전이 같은 조각의 막대는 재조회하지 않고 기존 종류 번호로 해석된다(버전 불변식은 [Kernel §5 (6)](../../../../docs/contract/kernel/05-06-chunked-and-columnar-queries.md) 참조) — 클라이언트는 기존 종류 번호를 유지하고 사라진 번호는 비워 두며, 빈 번호를 포함해 65,536개를 넘으면 거부한다.
- 같은 조각에 서로 다른 `version`, 겹치는 조각 구간, 같은 `moduleId`에 서로 다른 이름·타입, 같은 조각 안의 중복 종류, 0이 아닌 집계를 가진 빈 조각 표식·모듈 전용 행, 다른 행과 섞인 빈 조각 표식 행은 클라이언트가 거부한다 — 요약 자체의 모순을 빈 화면으로 숨기지 않는다.

## `mcc.bars` (시간 조각 막대)

- 열 묶음 응답의 열은 `type`, `id`, `start`, `end`, `moduleId`, `motion`, `fromId`, `toId`이고 사전 열은 `type`, `moduleId`, `motion`, `fromId`, `toId`다 — 반복 문자열을 줄여 조각당 최대 30,000행(`limits.maxRows`)을 빠르게 전송한다.
- `type`은 `'bar'`, `'gap'`, `'unknown'` 셋만 허용하고, `start`·`end`는 정수 벽시계 ms(`wallclockMs`), `end >= start`이며, 행은 `start` 오름차순 다음 `id` 오름차순으로 정렬한다 — 해독기가 단일 패스로 이월 막대와 겹침 집계를 계산한다.
- 조각 구간 `[from, to)`에 닿는 행(`start < to && end >= from`, 시작이 `from`보다 앞서고 끝이 정확히 `from`인 이월 막대 포함)만 포함하고, 여러 조각에 걸친 이월 막대는 모든 조각에 같은 `id`·`start`·`end`로 반복한다 — 조각 도착 순서와 무관하게 시작 건수와 점유 시간을 한 번만 센다.
- `bar` 행은 비어 있지 않은 고유 `id`를 가져야 하며, `gap`·`unknown` 행은 구간 밖으로 넘쳐도 클라이언트가 조각 경계에 맞춰 자르고 `moduleId`(`null` 제외)는 같은 요약 응답에 선언된 모듈이어야 한다 — 조각 경계에서 결측 구간이 중복 표시되거나 알 수 없는 모듈로 흘러들지 않게 한다.
