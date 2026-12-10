### 6.5 분석 Context의 범위 — 칸 (Decided, [ADR-0049](../../adr/0049-analysis-context-belongs-to-a-pane.md))

이 절의 "전역 Context"는 **현재 칸의 분석 Context**를 뜻한다. 본 화면은 칸이 하나뿐인 경우이고, 분석 보드([16](../../design/analysis-board.md))는 칸마다 분석 Context를 하나씩 가진다. 구현은 #421 — #496(Kernel 칸 Context), #497(보드 화면), #498(메뉴 보드 지원)로 끝났다(v0.14.0).

- **값의 위치:** 본 화면의 칸은 §6.1–6.4대로 URL이 소유한다. 보드의 칸은 보드 상태가 소유하고 URL에 쓰지 않는다. 메뉴는 어느 쪽인지 모르고 Kernel 훅으로만 읽고 쓴다. 메뉴·모듈 코드는 URL을 직접 읽거나 쓰지 않는다.
- **시작과 독립:** 새 칸은 공용 원본 검사([분석 보드 §5](../../design/analysis-board.md#5-조건-모델-decided))를 통과한 분석 Context를 복사해 시작한다. `분석 보드에 열기`는 누른 화면, 보드에서 바로 넣기는 최근 방문한 본 화면을 원본으로 삼는다. 그 뒤로 칸끼리, 그리고 본 화면과 연결이 없다. 일괄로 맞추는 것은 명시적 동작(시트의 모든 칸에 적용, 다른 시트에 복사)뿐이고 한 번 복사한다.
- **같은 규칙을 칸 단위로:** 지원하지 않는 Context의 보존·미적용 표시(§6.4), `contextResetKeys` 초기화, 드릴다운 단계 키와 `drill.resetKeys` 초기화는 칸마다 같은 규칙을 따른다. page 키는 칸 상태에 산다.
- **Scope:** 칸 하나는 언제나 단일 `scopeId`다(§6.2). 칸마다 서버가 권한을 다시 판정하고, 거부된 칸만 권한 상태가 된다. 여러 칸의 Scope를 한 조회로 합치지 않는다.
- **Context 바:** 바는 늘 지금 선택된 칸 하나의 분석 Context를 편집한다. 본 화면에서는 지금과 같다.
- **구현 위치:** Kernel `PaneScreenProvider`(`@ap/kernel`)가 칸 하나의 화면 상태를 준다. `usePlatform()`은 가장 가까운 화면의 상태를 읽고 `screenMode`(`'main'`·`'pane'`)·`paneId`를 더한다. 쓰기와 메뉴 이동은 URL 대신 칸의 `onChange`·`onLeave`로 간다(#496).

---

