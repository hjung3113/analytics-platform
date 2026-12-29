#### 시간선 계산 조각 (Decided)

[TopN·Lane 시간선 §16.8](16-08-topn-lane-timelines.md#분석용-시간선-timeline)의 `Timeline`과 함께 쓴다.

시간선 막대의 행 배치, 색 배치, 구간 집계는 그리기 없는 계산 조각 `placeTimelineBars`·`paintTimelineBars`·`sumTimelineRange`(`@ap/components`)다. 조각별 번호 열과 메뉴가 만든 번호 표로 막대의 행, 막대 색 번호, 행별 구간 합계를 계산한다. 인수와 반환값은 [charts.md](../../../packages/sdk/components/docs/charts.md)에 있다. SDK는 행이나 종류의 이름을 모른다. `sumTimelineRange`는 반열린 구간 `[from, to)`에서 `started`(구간 안에서 시작한 막대 수), `carriedIn`(구간 전에 시작해 `from`을 넘어 걸친 막대 수), `ms`(구간에 잘라 겹친 시간 합)를 센다. 여러 조각에 걸친 막대는 시작 조각이 있으면 거기서만, 없으면 시간 순서상 첫 조각에서만 `barId`로 한 번만 세어 조각 도착 순서와 무관하게 같은 합을 낸다. 막대의 시각은 정수 ms다. 구간의 끝은 소수여도 되지만(`Timeline`에서 끌어 고른 구간이 그렇다), 소수가 섞이면 `ms`의 끝자리가 더하는 순서에 따라 달라질 수 있어 합끼리는 오차를 두고 비교한다.

조각을 만드는 쪽(메뉴와 서버)은 세 가지를 지킨다. 조각의 시간 `[from, to)`는 비어 있지 않고 서로 겹치지 않는다. 같은 막대는 그것을 담은 어느 조각에서나 id, 시작, 끝이 같다. 막대의 시작 시각이 든 조각은 그 막대를 반드시 담는다(`Timeline`이 그릴 조각은 [분석용 시간선](16-08-topn-lane-timelines.md#분석용-시간선-timeline)의 «입력 네 층»대로 이어 온 막대도 담는다). 첫째를 어기면 집계가 `RangeError`를 던지고(비거나 뒤집힌 구간은 먼저 0으로 답한다), 나머지는 검사하지 않아 합이 틀리거나 그림과 어긋날 수 있다. 조각, 열, 기준은 객체도 배열도 넘긴 뒤 바꾸지 않고 같은 객체로 다시 준다(새 객체는 다시 계산한다). 세부는 [charts.md](../../../packages/sdk/components/docs/charts.md).

열 묶음 조각 응답(`ColumnarRows`)을 위 계산 입력으로 바꾸는 순수 해독 함수는 `decodeTimelineChunk`(`@ap/components`)다. `count: 0`과 빈 열은 유효한 빈 조각이고, `gap`·`unknown` 행은 막대에서 빼 창 `[from, to)`로 잘라 여러 조각에 걸친 결측이 겹치지 않게 한다. `kindOf`는 사전 번호 조합당 한 번만 부르며, `barId`는 id 열만 유지한다. 깨진 조각이 빈 시간으로 보이지 않도록(훅이 실패 조각으로 다루게 하기 위해) 열 누락·모양 불일치, 알 수 없는 `type`, 막대 `id` 누락·중복, 비정수 시각, `end < start`, 시작 시각 역전, 창 밖 행, `0..65535` 정수가 아닌 `kindOf` 결과는 데이터 값을 되풀이하지 않고 규칙과 행 번호를 담아 예외를 던진다. 세부는 [charts.md](../../../packages/sdk/components/docs/charts.md).
