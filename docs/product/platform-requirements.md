# 17. 플랫폼 요구사항 — 분석 플랫폼이 제공해야 하는 것 전체

상태: **Candidate** — 2026-10-20 작성(사용자 요청, #468). 플랫폼이 제공해야 하는 기능을 이미 된 것과 만들 것까지 한 목록으로 모았다. 소개 사이트(`site/`)는 이 문서를 근거로 재구성한다. 사이트가 인용하는 주장은 [`site/SOURCES.md`](../../site/SOURCES.md)에 행을 먼저 두고 쓴다.

이 문서는 **요구 목록**이다. 규칙의 원본이 아니다. 요구마다 근거 칸이 그 규칙을 소유한 문서(06 계약, ADR, 설계 문서, 이슈)를 가리킨다. 규칙이 바뀌면 그 소유 문서를 고치고, 여기서는 상태와 링크만 맞춘다. 남은 일의 순서는 [`.planning/README.md`](../../.planning/README.md)가 관리한다.

## 0. 읽는 법

### 누가 읽나

| 독자 | 이 문서에서 볼 곳 |
| --- | --- |
| 분석 사용자(생산성 분석 엔지니어, 현업) | §2 대표 장면, §3.1–§3.5 |
| 운영자(권한·메뉴·감사 담당) | §3.6–§3.7 |
| 기존 업무 시스템을 가진 팀(CLAS 등), 새 화면을 만들 개발자 | §3.8–§3.9, §5 |
| 도입을 정하는 사람 | §1, §4, §6, §7 |

### 용어

사용자가 화면에서 보는 말을 쓴다. 개발 용어는 §3.8–§3.9에서만 쓰고, 처음 나올 때 뜻을 붙인다.

| 이 문서의 말 | 뜻 | 계약 용어(개발) |
| --- | --- | --- |
| 업무 시스템 | 플랫폼에 올라가는 업무 단위. **MARS**(생산성 분석), **BRAVO**(지표관리), **CLAS**(생산성 분석), 도구(설비 Top View), 표준 로그 개발, 업무 흐름, 운영 콘솔. 개선 실행 공간은 접음(#1323) | 공간(space), [GLOSSARY](../../GLOSSARY.md) |
| 사이트 | 공장 단위. mock 값은 **MEM**(메모리)·**FDRY**(파운드리) | Site |
| 조회 범위 | 한 번 조회할 때 고르는 Site 단위 Scope. Site 안에서 부여된 공정(room_name)만 보인다 | Scope |
| 분석 조건 | 기간·조회 범위·설비 그룹·설비·Lot·Recipe·지표 버전처럼 여러 화면이 같이 쓰는 조건 | 분석 Context(전역 Context) |
| 화면 | 메뉴 하나를 눌러 여는 화면 | 메뉴, 본 화면 |
| 상세 패널 | 목록에서 행을 누르면 오른쪽에 열리는 패널 | DetailDrawer, 상세 슬롯 |
| 데이터 신뢰 표시 | 숫자가 언제까지의 데이터로, 얼마나 채워진 상태에서, 어느 정의로 계산됐는지 보이는 표시 | Data Trust |

### 상태 표기

| 표기 | 뜻 |
| --- | --- |
| **동작** | 구현된 조립에서 처음부터 끝까지 동작하고 테스트가 있다. mock 조립에만 있거나 실서버 조립(플랫폼 API)에만 있는 기능은 상태 칸에 따로 적는다. 사내 SSO·실배포는 별도다(§7) |
| **진행 중** | 구현 이슈가 열려 있고 일부가 병합됐다 |
| **설계 확정** | 동작이 결정됐고(ADR·설계 문서 Decided) 구현 전이다 |
| **계획** | 하기로 했지만 동작이 아직 결정되지 않았다(이슈·Candidate 설계) |
| **결정 대기** | 사람(사용자·사내 담당)의 답이 있어야 시작한다 |
| **보류** | 지금은 하지 않는다. 근거 칸에 다시 열 조건이 있다 |

## 1. 왜 플랫폼인가

분석 화면 하나는 팀 혼자 만들어도 잘 만들 수 있다. 그런데 아래 일들은 **화면과 화면 사이에서** 깨진다. 화면 하나를 아무리 잘 만들어도 생기지 않는다.

- **옮겨 갈 때 깨진다.** 지표 화면에서 설비 화면으로 가면 기간·공정·설비를 다시 고른다. 동료에게 본 화면을 넘기려면 캡처를 붙이고 조건을 설명한다. 원인 설비까지 내려갔다가 돌아오면 처음 조건이 사라져 있다.
- **화면이 여러 개일 때만 생긴다.** 화면마다 표 정렬, 필터, 차트 확대, 내보내기 쓰는 법이 다르다. 빈 표가 "0건"인지 "조회 실패"인지 화면마다 다르게 보인다.
- **운영하는 사람이 화면 수만큼 일한다.** 권한 부여·회수, 변경 이력 확인, 어느 화면이 쓰이는지 파악을 화면마다 따로 한다.

플랫폼은 이것들을 지킬 수 있는 유일한 자리다. 그래서 각 팀은 **업무 화면만** 만들고, 화면 사이의 일은 플랫폼이 맡는다. 개발 비용이 줄어드는 것(같은 기능을 화면 수만큼 만들지 않는다)은 결과이고, 목적은 위 세 가지가 깨지지 않는 것이다.

## 1.1 플랫폼이 해 주는 기능 한눈에

화면을 만드는 팀이 따로 만들지 않아도 모든 화면에 들어 있는 기능이다. 자세한 요구와 상태는 §3.

| 묶음 | 기능 | 상태 |
| --- | --- | --- |
| 조건과 이동(§3.1) | 분석 조건 유지 · 주소 = 화면(짧은 상태 ID·긴 조건은 공유 스냅샷 링크) · 드릴다운과 복귀 · 화면 사이 링크 · 시스템 전환기·Ctrl+K·즐겨찾기·최근 · 시간대 규칙 · 커스텀 조회 그룹 | 동작(커스텀 조회 그룹의 실서버 전체 경로는 확인 전) |
| 숫자의 신뢰(§3.2) | 데이터 신뢰 표시(갱신·기준 시각·coverage·잠정·지표 버전) · 0건/실패/권한 없음/과대/시간 초과 구분 · 늦은 데이터 잠정 표시 · 지표 정의·버전 카탈로그 · 잘못된 조건 알림 · 차트=표=내보내기 같은 숫자 | 동작(자동 갱신은 계획) |
| 분석 도구(§3.3) | 공통 표(정렬·열 설정·복사·CSV/엑셀) · 공통 차트(확대·구간 선택·이전 기간 비교·주석·내보내기·표로 보기) · 상세 패널 · 필터 줄 · 화면 모양 5종 · 큰 행렬(TreeMatrix) · 패널 빌려주기 · 설비 Top View | 동작(설비 Top View는 mock 조립, 실데이터 연결 대기) |
| 여러 화면·저장·조합(§3.4) | 탭·옆 화면·탭 배치(한 탭에 최대 8화면·4표시 영역, 화면별 조건, 브라우저 저장) · 저장된 뷰 · 패널 구성 저장·내 메뉴·공유·공식 승인 · 자유 피벗 | 동작(탭 배치 서버 저장·공유는 미구현), 자유 피벗은 보류 |
| 알리고 확인(§3.5) | VOC 등록·내 VOC·오류 신고 · 개선에서 원래 화면으로 복귀 · 공지 · 개선 아이템 · 개선 전·후 비교 | 동작(사내 SSO 연결은 대기) |
| 운영(§3.6) | 권한 한 곳(시스템·화면·조회 범위) · 권한 신청·승인·부여·회수 · API 토큰 · 공용 변경 감사 · 화면 활용률 · 메뉴 레지스트리 · 화면 오류 격리 · 적재 상태 | 동작(적재 상태는 계획) |
| 업무 시스템(§3.7) | 시스템마다 자기 메뉴·같은 바탕(MARS·BRAVO·CLAS·도구·표준 로그 개발·업무 흐름·운영 콘솔) · CLAS 화면 이전 · 새 시스템 추가 · 외부 기여 · 예정 화면 자리 | 동작 + 계획 |
| 화면 만드는 사람(§3.8) | 선언 등록 · 공통 부품 · 조회 선언 검사 · 계약 E2E·서버 적합성 · 경계·디자인 lint · mock 서버·생성기 · 하위 경로 배포 · 미저장 이동 가드 | 동작 |
| SDK(§3.9) | 하나의 디자인 시스템 · 앱 manifest ↔ 호스트 포트 계약 · 등록 시 검사 · 서버 계약 + 선택해서 쓰는 참조 구현([ADR-0096](../adr/0096-contract-schemas-zod-source-and-reference-implementations.md); 계약 산출물·적합성 준수는 필수, 참조 구현 채택은 선택) · 버전 고정 배포 | 디자인 시스템·호스트 계약 동작(다른 저장소 앱 연결 전) |

## 2. 대표 장면 — 이상을 보고, 원인을 찾고, 알리고, 고쳐졌는지 확인한다

기능을 나열하기보다 분석 한 건을 끝까지 따라간다. 화면은 견본 메뉴로 보이지만, 단계마다 기대는 것은 메뉴가 아니라 플랫폼 기능이다(실제 메뉴는 사내에서 새로 만든다). BI 도구나 팀별 화면에서는 이 흐름이 중간에 끊긴다.

| 단계 | 사용자가 하는 일 | 기대는 요구 | 지금 |
| --- | --- | --- | --- |
| 1 | 어느 업무 시스템의 분석 화면에서 지표가 튄 구간을 본다. 이 숫자가 잠정인지, 데이터가 언제까지 들어왔는지 같이 본다 | R1.1, R2.1–R2.3 | 동작 |
| 2 | 원인 설비까지 내려가 상세를 연다. 처음 화면으로 돌아오면 조건이 그대로다 | R1.3, R3.1–R3.3 | 동작 |
| 3 | 지난달과 이번 달을 같은 차트에서 비교하고, 판단을 차트 주석으로 남긴다 | R3.2, R3.4 | 동작 |
| 4 | 그 화면에서 바로 VOC를 낸다. 그 업무 시스템으로 좁혀 열리고, 지금 화면 주소가 같이 간다 | R5.1 | 동작. VOC 등록·처리는 플랫폼 기능([ADR-0066](../adr/0066-feedbackops-merges-into-platform.md)) |
| 5 | 기능에서 개선 Task로 이어지고, 담당자는 Task의 링크로 같은 화면·같은 조건에 돌아온다 | R5.2 | 링크 계약 동작. 실제 연결은 사내 SSO 뒤(#150) |
| 6 | 개선 뒤 같은 지표를 이전 기간과 비교해 효과를 확인한다. 탭과 옆 화면에 개선 전·후를 나란히 둔다 | R3.2, R4.1 | 비교와 탭·옆 화면 모두 동작 |
| 7 | 운영자는 누가 무엇을 바꿨는지 변경 감사에서 확인한다 | R6.2 | 동작 |

한 문장으로: **보는 데서 끝나지 않고, 고쳐졌는지 확인하는 데까지 이어지는 곳.**

## 3. 요구 목록

형식: **요구**(사용자의 말) — 없으면 겪는 일 → 플랫폼이 보장하는 것. 요구 ID(R*n.m*)는 사이트와 이슈가 그대로 인용한다. 번호는 바꾸지 않고, 없어진 요구는 지우지 않고 상태를 바꾼다.

### 3.1 분석 조건이 따라오고, 본 화면을 그대로 넘긴다

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R1.1 | 조건을 한 번만 고른다 | 화면을 옮길 때마다 사이트·기간·공정·설비를 다시 고른다 | 분석 조건이 화면과 업무 시스템을 넘어 유지된다. 옮겨 간 화면이 쓰지 않는 조건은 지우지 않고 "이 화면에서 안 씀"으로 보인다. 조회 범위가 바뀌어 맞지 않게 된 값은 지우고 무엇을 지웠는지 알린다 | 동작 | [06 §6](../contract/kernel/06-00-context-capability-contract.md#6-context-capability-contract)·[§11](../contract/kernel/11-00-global-context-bar.md#11-global-context-bar) |
| R1.2 | 본 화면을 그대로 넘긴다 | 캡처를 붙이고 "기간은 이렇게, 필터는…"을 설명한다 | 주소가 곧 화면이다. 조건·정렬·쪽·탭·드릴 단계가 주소에 있어서 링크 복사·새로고침·뒤로/앞으로에 같은 화면이 나온다. 주소창은 적용 조건의 짧은 상태 ID를 쓴다. 현재 조건 공유가 4,000자를 넘으면 30일 스냅샷 링크를 발급한다. 받는 사람의 권한으로 서버가 다시 조회한다(링크가 권한을 주지 않는다) | 동작 | [06 §6.1](../contract/kernel/06-02-identifier-and-url-ownership.md#61-식별자와-url-소유-상태-decided)·[§6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate), [ADR-0180](../adr/0180-address-bar-state-id.md), [ADR-0179](../adr/0179-share-snapshot-port.md) |
| R1.3 | 원인까지 내려갔다 돌아온다 | 지표 화면과 설비 화면이 따로 놀아 원인을 손으로 맞추고, 돌아오면 처음 조건이 없다 | 공정 → 설비 그룹 → 설비 드릴다운, 지표 → 느린 실행 → 설비 상세 이동. 지금 어디까지 내려왔는지 경로가 보이고, 돌아가기는 출발 화면과 조건을 되살리며 바뀐 조건을 알린다 | 동작 | [14](../design/drilldown-platform.md), [ADR-0025](../adr/0025-drilldown-level-page-keys-path-bar-layout.md), [06 §22](../contract/cross-menu-links.md#22-cross-menu-context-link) |
| R1.4 | 다른 업무 화면으로 바로 잇는다 | 다른 화면에서 같은 설비를 다시 검색한다 | 화면 사이 링크가 "열 대상(설비 ID 등)"과 "분석 조건"을 따로 넘긴다. 열 수 없는 목적지는 다음으로 열 수 있는 곳으로 가고, 숨겨진 화면 이름을 드러내지 않는다 | 동작 | [06 §22](../contract/cross-menu-links.md#22-cross-menu-context-link) |
| R1.5 | 원하는 화면에 바로 간다 | 메뉴 트리를 뒤진다 | 업무 시스템 전환기, Ctrl+K 검색(화면·최근·즐겨찾기), 시스템마다 마지막에 보던 화면 복원 | 동작(즐겨찾기·최근은 실서버 조립에서 사용자별 서버 저장, mock 조립은 이 브라우저) | [ADR-0042](../adr/0042-system-switcher-and-system-owned-rail.md), [06 §10](../contract/kernel/10-command-palette.md#10-command-palette-as-platform-navigation), 저장 위치는 [06 §4](../contract/kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities)·[ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md) |
| R1.6 | 시간이 헷갈리지 않는다 | 설비 현지 시각과 보는 사람 시각이 섞여 같은 날짜가 다른 구간이 된다 | 기간 경계·날짜 단위·시간대 규칙이 플랫폼 하나다. 실제 시점은 보는 사람 시간대로, 설비 시각은 설비 시각으로 표시한다. 여러 설비를 합칠 때 시간 기준이 다르면 막는다 | 동작 | [06 §6.3](../contract/kernel/06-04-time-contract.md#ctx-time) |
| R1.7 | 자주 보는 설비 묶음을 다시 고르지 않는다 | 조회할 때마다 같은 설비들을 하나씩 고른다 | 조회 대상을 고르고 커스텀 조회 그룹을 저장·공유하며, 조회 직전에 그룹 구성원을 펼친다 | 동작(전체 경로의 실서버 실행은 확인 전) | [ADR-0164](../adr/0164-target-picker-dialog-and-custom-groups.md) |

### 3.2 숫자를 믿을 수 있는지 안다

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R2.1 | 이 숫자가 어떤 상태인지 안다 | 숫자만 보고 판단했는데 아직 데이터가 다 안 들어온 구간이었다 | 데이터 신뢰 표시가 모든 화면에서 같은 말로 나온다: 갱신 시각, 데이터 기준 시각, 채워진 비율(coverage), 잠정 여부, 지표 버전, 원천. 모르면 "모름"이라고 하고 정상이나 0으로 바꾸지 않는다 | 동작(값 계산은 서버, §7) | [06 §18](../contract/components/18-data-trust.md#18-data-trust-contract) |
| R2.2 | 0건과 실패를 구분한다 | 빈 표가 "결과 없음"인지 "조회 실패"인지 "권한 없음"인지 모른다 | 불러오는 중·0건·권한 없음·범위가 너무 큼·시간 초과·오류를 다른 모양과 다른 문장으로 보인다. 위젯 하나가 실패해도 나머지는 보이고, 어느 위젯이 실패했는지 보인다 | 동작 | [06 §19](../contract/components/19-01-rules.md#19-loading--empty--error-taxonomy), [ADR-0017](../adr/0017-shared-outcome-banner.md) |
| R2.3 | 늦게 들어온 데이터가 숫자를 조용히 바꾸지 않는다 | 어제 본 숫자와 오늘 본 숫자가 다른데 이유를 모른다 | 아직 끝나지 않은 실행이 있는 구간은 잠정으로 표시한다. 늦게 끝난 실행은 정해진 창(1시간) 안에서 자동 재집계하고, 창 밖은 정정 후보로 남긴다 | 표시는 동작. 재집계는 사내 서버 일(§7) | [01 지연 완료](../architecture/architecture-and-data-contract.md#late-arrival-policy) |
| R2.4 | 지표 정의가 하나다 | 같은 이름의 지표를 팀마다 다르게 계산한다. 설비별 P95를 평균해 전체 P95라고 부른다 | 지표관리(BRAVO)에서 지표마다 단위(grain)·분자·분모·기간·버전·발행 이력을 관리하고, 다른 화면은 지표 ID와 버전 쌍으로 같은 정의를 가리킨다. 합산 규칙(분자·분모를 따로 합한다)을 정의에 둔다 | 카탈로그·상세·이력 동작. 발행 쓰기는 사내 서버 뒤 | [13](../../menus/bravo/metrics/docs/metric-catalog.md), [02](domain-menus.md) |
| R2.5 | 잘못된 조건이 조용히 바뀌지 않는다 | 주소에 오타가 있으면 아무 조건으로 조회된다 | 쓸 수 없는 값은 조회하지 않고 "어느 필드의 어떤 값이 왜 안 되는지"를 알린다. 서버 내부 문구 대신 사용자 문장을 보인다 | 동작 | [06 §6.4](../contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate), [ADR-0034](../adr/0034-user-facing-copy-no-contract-vocabulary.md) |
| R2.6 | 같은 조건이면 차트·표·내보내기가 같은 숫자다 | 차트와 엑셀 숫자가 달라 어느 쪽이 맞는지 다툰다 | 차트의 "데이터 표 보기"와 내보내기가 차트와 같은 응답을 쓴다. 조건이 바뀌면 이전 결과를 새 조건의 결과처럼 보이지 않는다 | 동작 | [06 §16](../contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [06 §11](../contract/kernel/11-00-global-context-bar.md#11-global-context-bar) |
| R2.7 | 데이터가 최신으로 따라온다 | 열어 둔 화면이 오래된 숫자를 보인다 | 5분마다 확인하고, 서버의 계산이 새로 끝났을 때만 다시 불러온다 | 계획 — 사내 서버의 계산 세대 신호 필요 | [01 실시간성](../architecture/architecture-and-data-contract.md#데이터-운영-정책), #165 |

### 3.3 어느 화면이든 같은 분석 도구

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R3.1 | 표는 어디서나 같은 손버릇 | 화면마다 정렬·열 설정·복사·내보내기 방법이 다르다 | 서버 쪽 정렬·쪽 넘김, 열 너비·보이기·고정, 행 선택·복사, CSV·엑셀 내보내기가 모든 표에 같다. 열 설정은 화면마다 기억한다 | 동작 | [06 §15](../contract/components/15-01-static-table-selection.md#15-platform-data-table-contract), [ADR-0024](../adr/0024-table-column-controls-drag-width-pin-in-list.md), [ADR-0008](../adr/0008-table-owned-export-fixed-toolbar.md) |
| R3.2 | 차트는 어디서나 같은 분석 동작 | 차트마다 확대·구간 선택·비교 방법이 다르거나 없다 | 확대, 구간 선택(키보드 포함), 초기화, 이전 기간 비교, 주석, 내보내기, 같은 데이터를 표로 보기. 차트에서 고른 구간은 확인한 뒤에만 분석 조건의 기간이 된다 | 동작 | [06 §16](../contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract), [ADR-0036](../adr/0036-chart-range-keyboard-snap-compare-clip.md) |
| R3.3 | 목록에서 상세로, 같은 자리에서 | 상세를 볼 때마다 새 페이지로 가서 목록 위치를 잃는다 | 오른쪽 상세 패널이 모든 업무 시스템에서 같은 자리·같은 동작이다. 전체 화면으로 펼치거나 링크로 넘길 수 있다 | 동작 | [ADR-0013](../adr/0013-detail-panel-shell-docked-slot.md), [06 §20](../contract/components/20-detail-surface.md#20-detail-surface-contract) |
| R3.4 | 해석을 남긴다 | 차트 위 판단이 대화방에 흩어진다 | 차트 주석은 차트·조회 범위에 붙어 다른 사람에게도 보인다. 작성자만 지우고, 지운 것도 감사에 남는다 | 동작 | [ADR-0041](../adr/0041-annotation-author-delete-audit.md) |
| R3.5 | 필터는 한 줄, 화면 모양은 일정 | 화면마다 필터 위치와 적용 방식이 다르다 | 화면 필터는 같은 줄 모양이고, 접으면 고른 값을 생략 없이 요약한다. 관리 화면·분석 화면·개요·카탈로그·업무 흐름 다섯 가지 화면 모양이 정해져 있다 | 동작 | [ADR-0016](../adr/0016-page-filter-bar.md), [ADR-0029](../adr/0029-page-filter-bar-collapse-summary.md), [06 §12](../contract/layout/12-00-page-archetypes.md#12-canonical-page-archetypes) |
| R3.6 | 설비를 그림으로 본다 | 설비 구조와 실행 재생을 다른 도구에서 따로 본다 | 설비 Top View·재생 화면을 업무 화면으로 올리고, 같은 분석 조건·권한·딥링크를 따른다 | 동작(mock 조립, `packages/eqv/*` workspace, ADR-0132). 실데이터 연결은 대기 | #332, #333, [ADR-0039](../adr/0039-equipment-visualization-platform-first-host-contract.md)(Decided, 일부는 [ADR-0053](../adr/0053-host-module-contract-v1.md)·[ADR-0132](../adr/0132-eqv-merges-into-platform.md)로 대체) |
| R3.7 | 큰 행렬을 한 화면에서 | 계층 행 × 많은 열 표를 화면마다 따로 만들고 전체를 한 번에 불러 느려진다 | 계층 행과 평면 열을 가진 큰 행렬을 서버 구간 조회로 보이는 공통 부품(TreeMatrix) | 동작 | [ADR-0169](../adr/0169-tree-matrix.md) |
| R3.8 | 다른 메뉴의 분석 패널을 빌려 쓴다 | 같은 분석 패널을 메뉴마다 다시 만든다 | 등록된 분석 패널을 다른 메뉴에 빌려 조합하고, 선언된 분석 선택을 연결한다. 원본의 전역 조건을 임의로 바꾸지 않는다 | 동작 | [ADR-0171](../adr/0171-registered-panel-lending.md), [ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md) |

### 3.4 여러 화면을 함께 보고, 남기고, 직접 조합한다

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R4.1 | 여러 분석을 한 작업대에서 | 비교할 때마다 브라우저 창을 새로 열고, 다음 날 같은 비교를 다시 만든다 | 탭과 옆 화면, 탭 배치: 메뉴를 탭으로 오가고 한 탭에 최대 8개 화면을 최대 4개 표시 영역과 탭으로 배치하며 자주 쓰는 구성을 탭 배치로 저장한다. 화면마다 자기 분석 조건을 가진다. 위젯을 새로 그리는 도구가 아니라 이미 있는 화면을 나란히 담는다 | 동작. 저장은 이 브라우저에만, 탭 배치 서버 저장·공유는 미구현 | [06 §7 탭 줄](../contract/layout/07-application-shell.md#탭-줄-decided-adr-0190), [옆 화면](../contract/layout/07-side-screen.md), [탭 배치](../contract/layout/07-tab-layouts.md), [ADR-0049](../adr/0049-analysis-context-belongs-to-a-pane.md), [ADR-0089](../adr/0089-board-tab-cap-split.md), [ADR-0190](../adr/0190-tabs-reuse-board-model-with-two-lifetimes.md) |
| R4.2 | 자주 보는 조건을 저장한다 | 매번 같은 조건을 다시 만든다 | 저장된 뷰: 화면·조건·필터·표 열 상태를 이름 붙여 저장하고, 열 때 권한을 다시 확인한다 | 동작(계약 E2E `contract-saved-view`, 서버 저장 [ADR-0099](../adr/0099-server-saved-view-persistence.md); 탭 배치의 서버 저장은 미구현) | [06 §21](../contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract), #294 |
| R4.3 | 내가 직접 분석 화면을 조합한다 | 개발자에게 요청하고 기다리거나 엑셀로 내려받는다 | 개발자가 준 시각화·피벗을 사용자가 축·필터·차트 종류로 바꾸고, 저장·공유한다. 공식 지표와 탐색용 집계를 섞지 않는다 | 동작 — 패널 구성 저장·내 메뉴·공유·공식 승인. 사용자 차트의 범위와 구현 안 한 단계는 ADR-0176을 따른다 | [ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md), #294 |
| R4.4 | 자유 피벗·엑셀식 편집 | 큰 결과를 엑셀로 내려 피벗한다 | 브라우저 안에서만 도는 자유 피벗, 셀 범위 복사·채우기 | 보류 — 업무 필수로 확인될 때 | #163, #164, [ADR-0007](../adr/0007-perspective-browser-engine-only.md) |
| R4.5 | 내 설정이 기기를 따라온다 | 다른 PC에서 즐겨찾기·열 설정이 없다 | 사용자 설정을 서버에 보존 | 동작(실서버 조립: 즐겨찾기·최근·마지막 Scope·언어·표 열을 사용자별 서버 저장, #1104b; 사이드바 접힘은 브라우저) | [06 §4](../contract/kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities), [ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md) |

### 3.5 본 자리에서 알리고, 고쳐졌는지 확인한다

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R5.1 | 본 자리에서 바로 알린다 | 화면을 캡처해 메일·메신저로 따로 신고한다 | 그 자리에서 VOC를 등록하고, 지금 화면 주소가 같이 간다. 화면 오류의 추적 번호 옆에서 바로 오류를 신고한다 | 동작. VOC는 플랫폼 전역 기능이다(레일 `VOC 등록` 드로어, 오류 신고 연결 #606). 사내 SSO 연결은 대기 | [ADR-0066](../adr/0066-feedbackops-merges-into-platform.md), [ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md), [ADR-0045](../adr/0045-feedbackops-entry-link-mapping-and-scope.md). [ADR-0027](../adr/0027-feedbackops-stays-standalone-entry-links.md)(독립 진입)은 ADR-0066으로 대체된 역사적 결정 |
| R5.2 | 개선에서 원래 화면으로 돌아온다 | Task를 받은 담당자가 문제 화면을 다시 찾는다 | 기능에서 원래 화면·조건으로 돌아오는 링크 계약 | 동작(계약·링크, 양쪽). 실제 연결은 SSO 공유 뒤. 복귀 링크 표시는 기능 배포의 허용 origin 설정(`PLATFORM_RETURN_ORIGINS`) | [플랫폼 인바운드 링크](../integration/platform-inbound-links.md), #448, #150 |
| R5.3 | 범위 안의 VOC가 어떻게 됐는지 안다 | 처리 상태를 담당자에게 물어본다 | 직속 `VOC`(`/voc`·`/voc/:vocId`, 소통 그룹) 범위별 공개 목록·상세와 처리 상태(`전체 / 내가 등록한` 필터; 다른 사람의 VOC는 공개 부분만, 본인 VOC는 대화와 답글 작성) | 동작(실서버 조립: 목록은 본인 VOC, 운영 범위 VOC, `voc.read_public` 부여 시스템 VOC, 「플랫폼」 시스템 VOC의 공개 범위를 반환; 다른 사람의 VOC 상세는 [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md) 결정 3과 [VOC 공개 열람 API 계약](../architecture/platform-api/api/voc.md#voc-public-read-adr-0110-decision-3-1288-g)이 정의한 공개 부분만 보이며 신고자 답글·신고자 답글 첨부와 내부 필드는 제외; 본인 VOC(`mine: true`) 상세는 신고자 대화와 답글 작성(첨부 포함)을 제공; 담당자 처리는 `업무 흐름`(`flow`); mock 조립은 `실서버 필요`). 사내 SSO 연결은 대기 | #594, #654, #1288, [ADR-0066](../adr/0066-feedbackops-merges-into-platform.md), [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md) |
| R5.4 | 공지는 한 곳에서 | 공지가 시스템마다 다르다 | 공지·VOC는 업무 시스템 밖의 직속 `소통` 그룹 화면 | 동작 — 공지 목록·내용과 관리 화면, 서버 공지 저장·조회. 사내 조립 실사용은 별도 확인 | [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md), [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md), `platform/notice-voc/`, `platform/my-activity/`, `apps/platform-api/src/modules/platform-notices/` |
| R5.5 | 개선 효과를 숫자로 본다 | 개선이 효과가 있었는지 감으로 말한다 | 같은 지표를 개선 전·후 기간으로 비교(R3.2), 옆 화면으로 나란히(R4.1). 도입 효과 자체를 잴 기준선은 따로 정한다 | 비교는 동작. 기준선은 결정 대기 | #233 |
| R5.6 | 개선을 끝까지 맡긴다 | 개선 담당과 결과가 메신저에 흩어진다 | 개선 아이템을 만들고 담당자를 지정하며, 효과 비교와 판단을 남긴다 | 동작. 편집형 표는 미구현 | [ADR-0106](../adr/0106-improvement-task-is-quest.md), `platform/improvement-items/` |

### 3.6 운영: 권한·감사·활용

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R6.1 | 권한은 한 곳에서 | 화면마다 권한이 따로 있어 회수·점검을 화면 수만큼 한다 | 업무 시스템 진입, 화면 열기, 조회 범위(사이트·공정)를 한 규칙으로 판정하고, 서버가 조회마다 다시 확인한다. 다른 범위 데이터가 보이는 것은 최우선 결함이다 | 동작(mock 세션) | [06 §6.2](../contract/kernel/06-03-scope-and-permission.md#62-scope와-권한-decided--open)·[§17](../contract/kernel/17-permission-aware-ux.md#17-permission-aware-ux-contract), [ADR-0026](../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md) |
| R6.2 | 누가 무엇을 바꿨나 | 변경 이력이 화면마다 다르거나 없다 | 설비·지표·차트 주석 변경이 공용 감사 저장소 하나에 남고, 변경 감사 화면 하나에서 조회한다(누가·언제·전후 값) | 동작 | [ADR-0048](../adr/0048-menu-audit-seeds-join-shared-mock-audit-store.md), [ADR-0033](../adr/0033-audit-window-open-ended-viewer-time-input.md) |
| R6.3 | 무엇이 실제로 쓰이나 | 화면 정리·투자를 감으로 정한다 | 화면 활용률을 플랫폼이 모든 화면에 같은 방법으로 잰다. 조회 조건 값은 기록하지 않는다 | 동작 | [ADR-0020](../adr/0020-usage-events-identity-fields-only.md) |
| R6.4 | 등록된 화면을 한눈에 | 어느 화면이 어떤 권한으로 열리는지 문서로 쫓는다 | 운영 콘솔의 메뉴 레지스트리 화면(화면·화면 모양·필요 권한·지원 조건) | 동작 | [06 §5](../contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) |
| R6.5 | 권한을 화면에서 주고 회수한다 | 권한 요청을 메일로 받아 DB를 고친다 | 권한 신청·승인·직접 부여·회수와 Site·room 부여. 권한 그룹과 부서 규칙을 제공한다 | 동작. 배포별 원천과 사내 계정 연동은 대기(§9) | [ADR-0154](../adr/0154-site-and-room-grants-are-platform-owned.md), [ADR-0163](../adr/0163-permission-groups-replace-role-levels-as-templates.md), `platform/access/`, #98 |
| R6.6 | 데이터가 지금 제대로 들어오고 있나 | 적재가 멈춘 걸 사용자 문의로 안다 | 적재·가공 상태를 원천이 보고한 그대로 보이고, 개발자용 트레이스로 따라간다 | 계획 — 상태 스키마 확정(2026-10-26), #51 화면 설계 대기 | #37, #51, [01 가공 상태](../architecture/architecture-and-data-contract.md#processing-status-report) |
| R6.7 | 화면이 깨져도 나머지는 산다 | 화면 하나의 오류로 앱 전체가 하얗게 된다 | 화면 오류를 그 화면 안에 가두고 추적 번호(Correlation ID)를 보인다. 보고에는 식별 정보만 보낸다 | 동작 | [06 §4](../contract/kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities) |
| R6.8 | 스크립트·서비스가 같은 권한으로 부른다 | 자동화가 공용 계정이나 DB 직접 접근을 쓴다 | 개인·서비스 API 토큰을 발급·조회·폐기한다. 토큰 권한은 현재 권한과 토큰 범위의 교집합이고, 고위험 동작은 로그인 세션 전용이다 | 동작 | [ADR-0116](../adr/0116-platform-api-tokens-personal-and-service.md) |

### 3.7 업무 시스템을 한 곳에

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R7.1 | 업무 시스템마다 자기 메뉴, 같은 바탕 | 시스템마다 로그인·화면 틀·권한이 따로다 | 업무 시스템마다 자기 메뉴 목록을 갖고, 화면 틀·로그인·조건·권한·감사는 같다. 전환기로 옮기고, 옮겨도 분석 조건은 유지된다 | 동작(MARS·BRAVO·CLAS·도구·표준 로그 개발·업무 흐름·운영 콘솔) | [ADR-0026](../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md), [ADR-0042](../adr/0042-system-switcher-and-system-owned-rail.md), [15](../design/multi-workspace-ui.md) |
| R7.2 | 기존 시스템을 옮겨 온다 | 기존 시스템(CLAS 등)이 따로 남아 사용자가 두 곳을 오간다 | CLAS를 업무 시스템으로 열어 두고(견본 메뉴 설비 동작시간), 기존 화면을 플랫폼 화면으로 옮긴다(§5) | CLAS 공간은 동작(#590), 기존 화면 이전은 계획 | #472, #590, §5 |
| R7.3 | 새 업무 시스템을 붙인다 | 새 업무가 생기면 분석 시스템 안에 메뉴를 계속 끼워 넣는다 | 표준 로그 개발을 자기 메뉴를 가진 업무 시스템으로 둔다. 도메인 백엔드는 합치지 않는다 | 동작 — 표준 로그 개발 공간과 여러 메뉴·서버 모듈. 남은 연결과 도메인 범위는 해당 계획에서 관리 | #252, [`.planning/README.md`](../../.planning/README.md) |
| R7.4 | 다른 팀이 만든 화면을 기존 시스템에 더한다 | 시스템 소유 팀만 메뉴를 더할 수 있다 | 외부 패키지가 새 업무 시스템을 등록하거나, 기존 시스템의 허용된 자리에 화면을 기여한다 | 보류(요구 후보) | #428 |
| R7.5 | 아직 없는 화면도 자리는 보인다 | 계획된 화면이 있는지 모른다 | 화면 없이 등록만 한 메뉴는 "예정"으로 보이고, 이동·조건 전달·권한 확인은 그대로 동작한다 | 동작 | [06 §5](../contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract) |

### 3.8 화면을 만드는 사람에게 (개발자)

이 절부터 개발 용어를 쓴다. Kernel = 화면 사이의 일(등록·조건·주소·권한·감사)을 맡는 플랫폼 핵심, Registry = 화면 등록부, 어댑터 = 서버와 이야기하는 경계.

| ID | 요구 | 없으면 | 플랫폼이 보장하는 것 | 상태 | 근거 |
| --- | --- | --- | --- | --- | --- |
| R8.1 | 화면은 선언으로 등록한다 | 메뉴를 하나 더할 때마다 사이드바·경로·권한 코드를 고친다 | 화면 manifest(이름·경로·권한·지원 조건·화면 모양)를 선언하면 사이드바·Ctrl+K·breadcrumb·권한 게이트가 따라온다. 시작할 때 중복·경로 충돌·규칙 위반을 검사한다 | 동작 | [06 §5](../contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), [패키지 경계](../integration/platform-packages.md) |
| R8.2 | 새 화면이 처음부터 받는 것 | 표·차트·상태 화면·필터를 화면마다 새로 만든다 | 공통 부품(표, 차트 틀, 상세 패널, 감사 타임라인, 신뢰 표시, 상태 화면, 필터 줄, 레이아웃 5종, 드릴 경로)과 디자인 시스템 | 동작 | [06 §13](../contract/components/13-01-page-condition-layer.md#13-shared-component-layers), [components](../../packages/sdk/components/AGENTS.md) |
| R8.3 | 서버 조회는 선언하고 플랫폼이 지킨다 | 화면마다 권한·조회 한도·조건 적용을 따로 구현하고 빠뜨린다 | 화면이 조회 엔드포인트(입력·권한·조회 범위·한도)를 선언하면, 요청 모양 검사와 상태 분류를 플랫폼이 하고 서버는 자기 선언 사본으로 판정한다 | 동작(mock 서버) | [ADR-0019](../adr/0019-menu-query-endpoint-declaration.md), [실서버 체크리스트](../integration/real-server-checklist.md) |
| R8.4 | 계약을 자동으로 검사한다 | 새 화면이 주소·권한·상태 규칙을 어겨도 사용자가 발견한다 | 플랫폼 계약 E2E가 새 화면에도 같은 기준을 건다. 서버 적합성 묶음이 실서버가 같은 계약을 지키는지 검사한다 | 동작 | [platform-e2e](../../apps/platform-e2e/AGENTS.md), [server-conformance](../../packages/host/server-conformance/AGENTS.md) |
| R8.5 | 구조와 디자인 규칙을 기계가 지킨다 | 리뷰어가 매번 같은 지적을 한다 | 의존 방향 경계 lint, 디자인 시스템 lint(대신 쓸 토큰·부품을 알려 준다), 운영 빌드에 mock이 섞이지 않았는지 CI 확인 | 동작 | [tooling](../../tooling/AGENTS.md), [ADR-0009](../adr/0009-production-assembly-injection.md) |
| R8.6 | 서버 없이 화면을 끝까지 만든다 | 백엔드가 준비될 때까지 화면 개발이 멈춘다 | mock 서버와 응답 시나리오 도구(정상·느림·0건·권한 거부·과대·시간 초과·오류 등)로 상태 화면까지 만든다. 메뉴 생성기(`pnpm gen:menu`)가 뼈대를 만든다 | 동작 | [사내 적용 가이드](../integration/in-house-rollout.md), [메뉴 생성기](../../tooling/gen-menu/AGENTS.md) |
| R8.7 | 하위 경로·다른 주소에 배포한다 | 배포 경로가 바뀌면 링크가 깨진다 | 위치 어댑터 주입, 앱 안 주소 계약은 그대로 | 동작 | [ADR-0030](../adr/0030-location-adapter-base-path.md) |
| R8.8 | 저장 안 한 편집을 잃지 않는다 | 편집 중 다른 메뉴로 가면 입력이 말없이 사라진다 | 화면이 미저장 변경 보호를 선택하면 이동·뒤로가기 전에 머무르기 또는 이동을 묻는다. Scope·세션 변경은 보류하지 않는다 | 동작 | [ADR-0115](../adr/0115-kernel-navigation-guard-for-unsaved-edits.md) |

### 3.9 SDK — 다른 저장소의 앱이 플랫폼에 올라오는 계약

SDK는 플랫폼에 올릴 앱이 지키는 **계약**이면서, 앱이 자기 프레임워크 없이 쓸 수 있는 **하나의 플랫폼 프레임워크**다. 플랫폼이 소유하고, 의존은 SDK ← 제품 한 방향이다. 앱을 플랫폼 밖에서 따로 돌리는 것은 그 앱의 책임이다([ADR-0043](../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)).

**SDK가 있으면 보장되는 것**

| ID | 보장 | 이득 | 상태 | 근거 |
| --- | --- | --- | --- | --- |
| R9.1 | 같은 디자인 시스템 하나 | 앱마다 버튼·표·패널 모양이 달라지지 않는다. 디자인 결정의 원본이 하나라, 고친 것은 소비자가 태그를 올려 받는다 | 동작 — 기능이 이미 SDK UI(`@ap/ui`)를 받아 쓴다(전환 뒤 시각 비교 변화 없음) | [ADR-0046](../adr/0046-design-system-source-moves-to-platform-whole-package.md), [ADR-0052](../adr/0052-rich-content-stays-in-the-sdk.md) |
| R9.2 | 앱이 선언하고 호스트가 주는 계약 | 앱은 manifest(화면·권한·필요 기능·계약 버전)를 내고, 플랫폼은 세션·조건 읽기·이동·알림·오류 보고를 주고, 선택 기능으로 서버 쓰기(`write`)도 호스트가 대신한다(멱등 키·Scope 게이트·쓰기 뒤 다시 읽기, ADR-0054). 플랫폼 내부를 import하지 않아 플랫폼이 바뀌어도 앱이 깨지지 않는다 | 동작 — 계약 1판(등록 검사·화면 렌더·호스트 포트)을 계약 검사용 고정 모듈로 검증하고, EV(Top View·Focus)는 현재 일반 메뉴 패키지 `@ap/menu-topview`로 `apps/platform-web/src/menus.ts`에서 조립한다(#1659, ADR-0132). 실서버 연결과 나머지 편입은 #332 이후. 계약 패키지(`@ap/contracts`)는 다른 SDK 패키지와 함께 `sdk-v0.12.0`(2026-10-23) GitHub Release의 tarball로 발행했다([git 태그 소비](../../packages/sdk/CHANGELOG.md)). 쓰기 포트는 R9.7 비고와 같은 상태(예시 데이터 기준) | [ADR-0053](../adr/0053-host-module-contract-v1.md), [탑재 설계](../integration/history/platform-hosting-design.md) |
| R9.3 | 등록할 때 잘못을 막는다 | 계약 버전이 다르거나, 필요한 기능을 호스트가 못 주거나, 권한 이름이 다른 앱과 겹치면 사용자가 보기 전에 등록이 실패한다 | 동작(고정 모듈로 검증). 모듈 조회의 모듈 권한 선언은 #492 | [ADR-0053](../adr/0053-host-module-contract-v1.md), #492 |
| R9.4 | 화면 사이 일을 앱이 다시 만들지 않는다 | 앱이 올라오는 순간 R1–R6(조건 유지, 주소, 신뢰 표시, 상태 화면, 권한, 감사, 활용률)을 받는다 | 플랫폼 안 화면은 동작. 다른 저장소 앱은 EV mock 조립 탑재(#801) 외에는 나머지 편입 뒤(#332) | §3.1–§3.6 |
| R9.5 | 서버 계약 + 선택해서 쓰는 참조 구현 | SDK는 백엔드 프레임워크를 강요하지 않는다. 계약 산출물·적합성 준수는 필수이고 참조 구현 채택은 선택이다([ADR-0096](../adr/0096-contract-schemas-zod-source-and-reference-implementations.md)) | 계약·적합성 묶음 동작(지금은 mock 어댑터를 판정). HTTP 실어댑터(`@ap/http-adapter`)와 참조 서버(플랫폼 API 포트, #620–#623) 동작. `@ap/contract-schemas` 및 JSON Schema·endpoints·vocab 자산 완료(#1086). FastAPI/Fastify × PostgreSQL/MSSQL 참조 구현은 아직 구현 안 함(#531). 실서버 대상 적합성 하네스는 #154 | [SDK 포괄 목록](../integration/history/sdk-coverage-inventory.md) §6, [ADR-0069](../adr/0069-platform-port-in-feedbackops-backend.md), [ADR-0096](../adr/0096-contract-schemas-zod-source-and-reference-implementations.md), #149, #154 |
| R9.6 | 버전을 고정해 받는다 | 플랫폼 변경이 앱에 예고 없이 들어가지 않는다. SDK는 앱과 따로 묶음 버전(`sdk-v*` 태그)으로 내고, 앱은 `sdk-v*` 묶음 버전을 정해 릴리스 tarball로 받는다(사내 패키지 레지스트리 없음). 저장소 밖 소비자 검사가 릴리스 게이트다 | 동작 — SDK와 호스트·어댑터를 같은 버전 열차의 GitHub Release tarball과 `SHA256SUMS`로 낸다. 호환 범위는 같은 열차와 롤백용 N-1이다 | [ADR-0044](../adr/0044-sdk-source-in-platform-repo-released-separately.md), [ADR-0056](../adr/0056-sdk-release-github-release-tarballs.md), [ADR-0143](../adr/0143-release-units-and-compatibility-train.md), [git 태그 소비](../../packages/sdk/CHANGELOG.md) |
| R9.7 | 세 제품의 프레임워크를 모두 덮는다 | 제품마다 프레임워크를 따로 키워 차이가 벌어지지 않는다. analytics-platform·FeedbackOps·equipment-visualization이 하는 일을 SDK 하나가 덮고, 빠진 것(쓰기 포트, 기계가 읽는 테마 계약, 접근성·성능 게이트)은 SDK가 새로 정한다 | 계획 — 쓰기 포트는 동작(ADR-0054, #501·#502: 동작 선언·멱등 키·쓰기 뒤 다시 읽기, mock 기준) | [SDK 포괄 목록](../integration/history/sdk-coverage-inventory.md) §5 |

## 4. 판단 기준 — 이 플랫폼이라서 되는 것

요구를 고르고 우선순위를 정할 때 쓰는 기준이다. 사이트·발표에서 다른 제품과 직접 비교하는 문구로 쓰지 않고, 기능 설명의 근거로만 쓴다(사용자 2026-10-20).

- **업무 맥락이 기본이다.** 사이트·공정·설비 그룹·EquipmentID·Lot·Recipe가 처음부터 조건이고, 지표에서 설비·실행 단위까지 내려간다(R1.1, R1.3). 범용 대시보드 도구로는 화면마다 이 맥락을 다시 만들어야 한다.
- **화면 사이에서 깨지지 않는다.** 팀별로 따로 만든 화면에서는 R1·R3·R6이 화면 수만큼 따로 생긴다. 여기서는 한 번만 있다.
- **숫자의 상태와 정의가 따라온다.** 신뢰 표시(R2.1), 지표 정의 버전(R2.4), 같은 조건 같은 숫자(R2.6)는 수작업 집계로는 지켜지지 않는다.
- **보는 데서 끝나지 않는다.** VOC·개선·감사로 이어진다(R5, R6.2).
- **약한 곳도 기준이다.** 자유도는 아직 수작업이 더 크다. 사용자 조합(R4.3)은 패널 구성 저장·공유까지이고, 자유 피벗(R4.4)은 보류다. 이 점을 감추는 문구를 쓰지 않는다.

## 5. 기존 시스템을 옮길 때

기존 시스템(예: CLAS)을 가진 팀이 옮기면 무엇이 남고 무엇이 없어지는지.

| | 기존 시스템이 계속 가진 것 | 플랫폼이 대신 맡는 것(팀이 더는 만들지 않는 것) |
| --- | --- | --- |
| 화면 | 업무 화면의 내용(지표 계산 표시, 업무 흐름, 업무 객체) | 화면 틀·사이드바·전환기·검색, 표·차트·상세 패널·필터·상태 화면 |
| 조건·주소 | 그 화면만 쓰는 조건 | 분석 조건 유지, 주소 계약, 화면 사이 링크, 드릴다운 복귀 |
| 권한·운영 | 업무 규칙에 따른 쓰기 판정 | 로그인 연결, 시스템·화면·조회 범위 권한, 감사, 활용률, 화면 오류 격리 |
| 서버 | 도메인 API와 데이터 | 조회 선언 검사, 상태 분류, 적합성 묶음(서버 구현은 팀이 고른다) |

옮기는 길은 둘이다.

1. **플랫폼 저장소 안 화면으로** — 메뉴 생성기로 패키지를 만들고 화면을 옮긴다. 지금 된다([사내 적용 가이드](../integration/in-house-rollout.md)).
2. **자기 저장소에 둔 채 SDK로 올리기** — manifest와 화면을 내고 플랫폼이 등록한다. 계약 1판(등록 검사·화면 렌더·호스트 포트)이 동작하고 계약 검사용 고정 모듈로 검증했다. 첫 외부 소비자였던 equipment-visualization은 ADR-0132로 이 저장소(`packages/eqv/*`)에 합쳐졌고 mock 조립 탑재(#801)는 그대로 동작한다. 실서버 연결과 나머지 편입은 #332 뒤.

기능은 플랫폼에 합친다 — 모두가 쓰는 기능(공지·VOC·설문·내 활동)은 공간 없는 직속 메뉴, 담당자 처리 화면은 `업무 흐름`(`flow`), 플랫폼 관리 화면은 `운영 콘솔`(`operations`)에 둔다([ADR-0066](../adr/0066-feedbackops-merges-into-platform.md), [ADR-0097](../adr/0097-platform-features-and-role-based-names.md), [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md)). 과거 `피드백 운영` 업무 시스템은 만들지 않았고, 업무 시스템별 독립 진입([ADR-0027](../adr/0027-feedbackops-stays-standalone-entry-links.md))은 ADR-0066으로 대체된 역사적 결정이다.

## 6. 도입 근거로 보일 수 있는 것과 아직 없는 것

**지금 보일 수 있는 것**

- mock 서버 위에서 §2 대표 장면의 1–3·6(비교)·7단계가 끝까지 동작하는 데모.
- §3의 "동작" 요구마다 계약 문서·테스트·E2E가 있다. 숫자(릴리스 수, 테스트 선언 수 등)는 사이트 원장이 재서 적는다.
- 기능이 이미 SDK UI를 받아 쓴다(R9.1): 다른 저장소가 SDK를 실제로 소비한 증거.

**아직 없는 것(숨기지 않는다)**

- **효과 숫자가 없다.** 도입 전 기준선(#233)이 없어 "빨라진다"를 말할 수 없다. 숫자 대신 동작으로 말한다("다시 고르지 않는다", "같은 숫자를 본다"). 무엇을 잴지만 적는다.
- **실데이터가 없다.** 실서버·SSO·배포 환경이 사내 답 대기다(§7). 장점은 아직 "구조로 보장된 약속"이다.
- **사용자가 직접 만드는 분석은 패널 구성까지다**(R4.3). 자유 피벗·위젯 빌더는 없다(R4.4, §8).

## 7. 사내에서 돌기 위한 조건 (비기능·전제)

| ID | 요구 | 상태 | 근거 |
| --- | --- | --- | --- |
| R10.1 | 사내 SSO로 한 번 로그인, 기능과 세션 공유 | 사내 답 대기 | #150 |
| R10.2 | 사내 배포 환경(on-prem·망분리·CI·지원 브라우저) | 반입 방향은 결정(Linux Docker, 사내 npm 미러). 실제 환경 값·설치와 남은 인프라 확인은 대기 | #151, [ADR-0177](../adr/0177-core-server-release-unit-image-tarballs.md), [ADR-0143](../adr/0143-release-units-and-compatibility-train.md) |
| R10.3 | 사내 플랫폼 API와 실어댑터, 적합성 묶음 통과 | 실어댑터 동작. 참조 서버는 플랫폼 API 포트([ADR-0069](../adr/0069-platform-port-in-feedbackops-backend.md)). 실서버 대상 적합성 하네스·사내 배포는 대기 | #155, #154, #149 (#148은 ADR-0096로 닫음) |
| R10.4 | 망분리: 앱이 외부 네트워크(CDN·폰트·분석 스크립트)를 부르지 않는다 | 요구. 사내 환경 확인과 함께 검증 | #151 |
| R10.5 | 동시 사용자 약 100명, 데이터 보존 무제한, 사이트 하나로 시작해 늘린다 | Decided(조직 요구값) | [03](../architecture/backend-stack.md), [05](../overview/roadmap-and-open-questions.md) |
| R10.6 | 접근성 하한(키보드, 색만으로 상태를 나타내지 않음, 대비)과 성능 하한 | 동작(lint·E2E가 일부 검사) | [06 §26](../contract/platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline)·[§27](../contract/platform-ui-contract/27-performance-ux-baseline.md#27-performance-ux-baseline) |
| R10.7 | 한국어·영어 화면 | 동작 | Kernel i18n |
| R10.8 | 1280px 이상 데스크톱, 좁으면 정해진 순서로 양보 | 동작 | [06 §25](../contract/layout/25-responsive-strategy.md#25-responsive-strategy), [ADR-0035](../adr/0035-page-header-yield-order.md) |
| R10.9 | 코어 서버를 릴리스 묶음으로 오프라인 반입한다 | 코어 서버·마이그레이션·웹 이미지와 SBOM·검증값을 릴리스로 묶는다. SDK·호스트와 같은 열차, 롤백은 N-1. 패키징·검사는 구현, 태그 자산 게시는 수동 | [ADR-0143](../adr/0143-release-units-and-compatibility-train.md), [ADR-0177](../adr/0177-core-server-release-unit-image-tarballs.md) |
| R10.10 | 사내 프로필은 외부 AI·임베딩을 부르지 않는다 | 동작 — 내장 외부 AI·임베딩 공급자 설정을 시작 때 거부한다. 메뉴 상류 주소 승인은 사내 조립의 책임 | [ADR-0150](../adr/0150-no-external-ai-or-embedding-calls-in-the-in-house-profile.md) |

## 8. 하지 않는 것

지금 하지 않기로 한 것과 그 이유. 다시 열 조건은 근거 문서에 있다.

- **승인 워크플로우** — 감사와 버전 관리로 대부분 대체한다. 규제 요구가 나오면 다시 본다([00](../overview/overview.md)).
- **범용 알림 규칙 엔진** — 적재 중단·집계 실패 같은 운영 알림부터. 공정 이상 알림은 지표·임계값이 검증된 뒤([00](../overview/overview.md)).
- **스케줄 리포트, 외부 BI 연동** — mart·view를 SQL로 질의할 수 있게 문서화하면 나중에 붙이기 쉽다([00](../overview/overview.md)).
- **자유 SQL·코드를 받는 지표 식** — 감사할 수 없고 주입 위험이 있다. 제약된 식부터([00](../overview/overview.md)).
- **자유 배치 위젯 빌더·대시보드 빌더** — 탭·옆 화면(R4.1)은 위젯 빌더가 아니라 기존 화면을 나란히 담는다. 위젯 빌더는 실제 화면 2–3곳에서 반복이 확인될 때([06 §14](../contract/components/14-platform-component.md#14-platform-component-promotion-rule)).
- **운영 중 설치·원격 로딩 플러그인** — 코드 안 선언형 등록부터([06 §5](../contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), R7.4).
- **원문 로그·설정 파일 drill-through** — 파서 view/mart 조회로 충분하다. 내부 개발자 메뉴가 필요해지면 다시 본다([05](../overview/roadmap-and-open-questions.md)).
- **화면끼리 값을 합치는 교차 계산** — 서로 다른 시스템의 데이터를 합치는 분석이라 별도 결정이다.
- **앱을 플랫폼 밖에서 따로 돌리는 호스트** — 각 제품의 책임이다([ADR-0043](../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md)).

## 9. 열린 결정

사람이 답해야 시작하는 것만 모았다. 질문 전체는 [`.planning/README.md`](../../.planning/README.md)와 [`.planning/inputs.md`](../../.planning/inputs.md).

| 질문 | 막는 요구 | 이슈 |
| --- | --- | --- |
| 도입 효과를 잴 기준선과 지표 | R5.5, §6 | #233 |
| 권한 원천과 사내 계정 그룹 연동(부여·회수 화면은 동작) | R6.5 | #98 |
| equipment-visualization 편입 점검표 6~8 확인(편입은 2026-11-10 완료) | R9.2 외부 소비자 | [ADR-0132](../adr/0132-eqv-merges-into-platform.md) |
| 사내 SSO·배포·백엔드 | R10.1–R10.3 | #150, #151, #155 |
