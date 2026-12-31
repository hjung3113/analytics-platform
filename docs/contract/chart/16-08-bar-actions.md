#### 분석용 시간선의 막대 동작과 소비자 되돌리기 (Decided)

[TopN·Lane 시간선 §16.8](16-08-topn-lane-timelines.md#분석용-시간선-timeline)의 `Timeline`과 그 [보기](16-08-timeline-view-and-hits.md#되돌리기-기록의-수명)에 적용한다.

- `barActions`는 우클릭, 초점을 둔 막대의 Shift+F10, 선택 요약의 단추에 같은 차트 동작 메뉴를 연다. 막대가 없는 곳이나 항목 목록이 비었으면 열지 않는다. 막대 조각이나 동작의 `revision`이 바뀌면 닫힌다. 항목은 막대 ID와 조각 위치로 계산한다. 기존 `onBarMenu`도 사용할 수 있다.
- 동작 항목에 `title`과 `items`를 주면 제목이 있는 하위 메뉴를 연다. 방향키로 이동하고 Escape를 누르면 상위 항목에 초점을 돌려준다. 열린 메뉴의 항목 ID는 늦은 응답 뒤에도 같은 동작을 가리킨다.
- `paint.palette[]`의 선택 `colorVariable`은 RGB 채널 세 개를 담은 소비자 CSS 변수다. 막대, 전체 보기, 범례에 적용하며 변수가 없으면 `colorToken`을 쓴다.
- `view.recordUndo(undo, signal, id?)`에 기록한 소비자 동작과 보기 조작은 같은 30걸음을 쓴다. Ctrl+Z(맥에서는 ⌘Z)는 현재 되돌릴 수 있는 가장 최근 걸음을 종류에 상관없이 되돌린다. 소비자는 데이터 수명이 끝나면 신호를 취소한다. 기록은 30걸음 한도를 넘기면 밀려난다. 조회가 같은 다른 시간선이 공유 보기를 맡으면 공유 기록에 남고, `data.revision`이 다르면 [기록 초기화](16-08-timeline-view-and-hits.md#되돌리기-기록의-수명)로 사라진다. 이전 시간선의 자체 보기에서는 그 걸음에 닿을 수 없다.
- 두 종류의 걸음은 기록과 순서만 함께 쓴다. 소비자 걸음을 되돌리면 그 동작만 실행한다. SDK는 보기와 찾아간 행을 바꾸지 않고 `onMove`도 부르지 않는다.
- `recordUndo`의 반환 함수와 `view.undoRecorded(id)`는 살아 있는 그 걸음만 소비한다. `undoRecorded`는 걸음이 없거나 취소됐으면 `false`를 돌려준다.
