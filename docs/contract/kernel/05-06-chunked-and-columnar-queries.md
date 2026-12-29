# §5 (6) 조각·열 묶음 조회

한 메뉴 조회가 큰 기간 데이터를 시간 조각으로 나누어 읽거나 행 배열 대신 열 묶음 모양으로 답할 때의 선언·응답·클라이언트·원천 규칙이다.

## 선언

- **`chunk?: { maxMinutes: number }`** — 기간 안의 시간 조각 하나를 읽는 조회임을 선언한다. `maxMinutes`는 양의 정수다. `context.time: 'apply'`와 `paramKeys`의 `from`·`to`·`version`이 필수이며, 페이지·커서 키(`page`·`pageSize`·`cursor`)와는 함께 선언할 수 없다. `limits.maxRows`는 `chunk` 자체의 요구가 아니라 비페이지 코어 응답 엔드포인트의 기존 규칙을 따른다.
  - 요청의 `from`·`to`는 `YYYY-MM-DDTHH:mm:ss` 달력 시각이고 `context.from <= from < to <= context.to`이며, 조각 길이는 `chunk.maxMinutes` 이하, `version`은 공백이 아닌 200자 이하 문자열이다. 값 규칙을 어기면 `data: null`과 요청 값을 되풀이하지 않는 규칙 메시지를 담은 `error`로 답한다.
- **`columns?: { dictionary: readonly string[] }`** — 응답을 열 묶음 모양으로 받는 선언이다. 페이지·커서 엔드포인트가 아닌 행 배열 엔드포인트라면 `chunk` 없이도 선언할 수 있다.

## 응답 모양과 공집합

- `columns` 엔드포인트의 정상 응답 `data`는 `{ count: number, columns: Record<string, unknown[] | { values: unknown[], at: number[] }> }`다.
  - 열은 첫 행의 필드 순서대로 놓는다.
  - `dictionary`에 이름을 적은 필드만 값 목록 `values`와 행별 색인 배열 `at`으로 나타낸다. 코어와 mock이 행을 변환할 때 `values`에는 첫 등장 순서로 고유 값을 담는다. Envelope 상류가 보낸 목록에는 중복 값이나 쓰이지 않는 값도 허용한다.
  - 셀 값은 `null`, 문자열, 불리언 또는 유한한 수다.
  - 모든 행은 같은 own key 집합을 가져야 한다. 행마다 키가 다르거나 상류가 잘못된 열 묶음 모양을 보내면 `unavailable`로 실패한다.
  - `outcome: 'ok'`는 한 행 이상을 담는다. 조회 결과가 0행이면 `outcome: 'empty'`, `data: { count: 0, columns: {} }`로 답한다.
- 적용된 집합 Context 키가 명시적 공집합(`[]`)이면 원천을 읽지 않고 `outcome: 'empty'`, `data: null`로 답한다(§19).

## 클라이언트의 `empty`와 `chunk_version_changed` 해석

- **`empty`:** `data`가 0행 열 묶음이나 빈 배열이면 해당 조각이 요청한 버전으로 정상 조회되었으나 그 조각에 기록이 없음을 뜻한다. `data: null`인 `empty`는 버전을 확인한 답으로 다루지 않는다. 위의 명시적 공집합은 원천을 읽지 않고 답하기 때문이다.
- **`chunk_version_changed`:** `outcome: 'error'`, `data: null`, `message: 'chunk_version_changed'`(`recovery` 없음)는 요청한 조각의 버전이 바뀌어 응답을 받지 못했음을 뜻한다. 클라이언트는 이를 빈 시간이 아니라 빠진 조각으로 다루고, 이미 받아 둔 다른 조각은 유지한다.

## 원천이 지켜야 할 불변식

- 조각은 한 번에 통째로 교체한다.
- 한 번 쓴 버전 이름은 다시 쓰지 않는다.
- 기록의 값이나 소속 room이 바뀌면 그 기록이 걸친 모든 조각의 버전을 함께 바꾼다.
- 버전은 텍스트(문자열)로 내보낸다.
- 시작과 끝이 있는 기록을 돌려주는 엔드포인트는 적용된 Scope 안에서 조각 `[from, to)`에 시작하는 모든 기록을 그 조각에 담고, 뒤 조각까지 걸친 기록은 뒤 조각에도 같은 id·시작·끝으로 다시 돌려줄 수 있다.

서버 판정 순서와 기동 거부는 [실서버 체크리스트 §3](../../integration/real-server-checklist.md#3-menuquery-판정-순서), 코어 라우팅의 `versionCheck`와 `wallclockMs`는 [ADR-0153](../../adr/0153-upstream-target-routing-and-declared-connectors.md)이 소유한다.
