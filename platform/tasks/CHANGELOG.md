# @ap/menu-tasks 변경 기록

내부 버전이며 발행하지 않는다. SDK 범위는 package.json의 ap.sdk를 따른다.

## 0.2.4 — 2026-12-28

- (#4801) Task 진행 메모를 쓰다가 다른 항목이나 메뉴로 떠나거나 새로고침하면 먼저 묻는다.
- (#4855) Task Request 상세의 전환된 Task 요약과 Task 상세가 최신 응답에 맞춰 바로 바뀐다.

## 0.2.3 — 2026-12-17

- (#4037) Task 전환 화면에서 배정 가능한 기본 담당자를 미리 보여 줍니다. 후보 자격을 확인할 수 없으면 전환할 때 담당자가 결정된다고 안내합니다.
- (#4198) Show pending and unavailable assignee labels consistently in Task and Milestone views.

## 0.2.2 — 2026-12-10

- (#3764) 마일스톤 페이지 머리의 생성 버튼을 32px 기본 여백으로 표시.

## 0.2.1 — 2026-11-14

- 화면 설명을 개조식으로 통일하고 관련 사용자 문구·예시 값을 정리 (#1997).

## 0.2.0 — 2026-11-03

- 업무 흐름 space로 이동: 경로 `/operations/*` → `/flow/*`, 메뉴 이름 Task 요청·Task 보드·마일스톤(ADR-0110, #1287).

## 0.1.1 — 2026-10-31

- 상세 Drawer 슬롯에서 본문 제목 중복 제거(#1168).

## 0.1.0 — 2026-10-27

- 초기 기록: FoTaskRequests, FoTaskBoard, FoMyTasks, FoMilestones, FoTaskList.
