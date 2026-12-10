# 백로그에서 옮긴 제안 — 2026-09-22 요구사항 조사·다른 저장소 조사

`.planning/backlog.md`(2026-12-11, #4007)에 섞여 있던 2026-09-22 조사 블록을 옮긴 기록이다. 권위 문서가 아니고 채택 결정도 아니다. 필요해지면 이슈로 올리고, 정해지면 ADR과 소유 계약 문서가 원본이다. 조사 원문은 [SYNTHESIS](platform-build-2026-09-22/SYNTHESIS.md)다. 결정을 미루는 규칙은 [PROFILE.md §Deferrals](../../.agents/conductor/PROFILE.md#deferrals)에 있다.

## 검토하지 않은 제안 (2026-09-22 3-모델 요구사항 조사)

채택 결정이 아니다. 필요해지면 이슈로 올린다.

- z-index/오버레이 스택 계약(Dropdown·Popover·Drawer·Modal·Palette·Toast).
- 부품 전체를 한 상태씩 가로지르는 상태 갤러리(정상·빈값·권한 없음·긴 한글·부분 실패) — 미구현. 다시 열 조건: 시각 회귀 게이트 이슈를 열 때. 개별 상태 예제는 [SDK Storybook](../integration/platform-packages.md#6-경계-강제와-도구)(#2828)의 QueryView·OutcomeView 등 상태 페이지에서 본다. 자기 페이지가 없는 export와 이유는 Storybook «기초/문서 범위».
- 시간역(timeDomain) 매핑 관리 화면 — 복수 설비 병합을 제공하면 필수.
- 지연 완료·정정/backfill 후보 목록 화면.
- 운영 이벤트 뷰어(적재 중단·mart 실패 — 원천이 확인한 사건만).
- 비동기 작업 모니터(내보내기·재집계 상태·취소).
- 마스터 필드 원천 소유권 설정 화면.
- 사용자 온보딩(첫 Scope 선택, Context 개념 안내).
- 메뉴 간 연결 행렬(출발/목적지별 적용·보존·미지원·권한)을 계약 문서에 첨부.
- 공통 키보드 단축키 레지스트리.
- 환경 배너(staging/prod)와 메타데이터 쓰기 경고.
- 레지스트리 필드로 메뉴 점진 노출(feature flag).
- 차트 타입 레시피·허용 목록(시계열·분포·히트맵·구간 타임라인).
- 도식은 도메인 컴포넌트로 유지(반복 확인 전 범용 다이어그램 엔진 금지).
- 접근성 릴리스 게이트(색만으로 상태 구분 금지).
- 브라우저 지원 매트릭스(→ #151).
- 운영 관측/runbook(API 실패·쿼리 지연을 Correlation ID로 연결).
- 쓰기 동시성/중복 실행 정책(마스터 수정, 지표 발행, VOC 전이, backfill 충돌).

## 다른 저장소에서 가져올 수 있는 것 (2026-09-22 조사)

채택 결정이 아니다. 관련 기능 수요가 생길 때 다시 본다.

| 저장소 | 참고할 것 | 확인할 점 |
| --- | --- | --- |
| FileGateway | 설비·기간 기준 원본 로그·설정 파일 조회 | 원문 조회 수요, 권한 전달, wall-clock 매핑. 원문 drill-through는 05에서 defer |
| ProjectGraph | 원본 필드 → 변환 → 출력 컬럼 계보 | 정적 분석과 실행 데이터 구분 |
| standard-log-lifecycle | 모델·검증 회차·결함·재검증 흐름 | 원본 `hjung3113/standard-log-lifecycle` @ `2d2dce25087a6a7b469e60fde448a76b29055041` |
| log-contract-lens | 원본 줄 → 추출 필드 → 진단 근거 | 구현 없음 |
| jira-voc-nexus | 이벤트 재처리 방지, 근거 제한 답변 | 로컬 POC |
| vocpage | 알림 수신자·읽음·반복 억제, 목록/상세 UX | FeedbackOps와 중복 제외 |
| system-survey | 임시저장·첨부·댓글 설문 흐름 | FeedbackOps Survey와 중복 |

