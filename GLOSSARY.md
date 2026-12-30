# Analytics Platform

설비 계측 데이터를 Scope(조회 범위)로 좁혀 분석하는 사내 플랫폼의 핵심 도메인 개념. 현행 용어와 관계를 아래에 정의한다. 전역 소비 계약은 [06](docs/contract/platform-ui-contract.md), 결정 근거는 [ADR](docs/adr/)을 따른다.

## Language

견본 메뉴가 쓰는 지표·업무 용어의 정의는 **견본 정의**다. 사내 적용(M4) 때 도메인 담당이 준 정의로 바꾼다(사용자 2026-10-27). 실제 메뉴가 쓸 이름을 이 용어집에 미리 넣지 않는다.

### 화면 표기

- **생성** — Finding, Task, 설문 같은 독립 객체를 만든 작업.
- **등록** — 설비, 지표, VOC 등을 시스템에 기록하는 작업.
- **제출** — 권한 요청, Task 요청, 설문 응답을 처리 대상으로 보낸 작업.
- **발급** — API 토큰 등 인증 수단을 내준 작업.
- **부여** — 사용자에게 권한을 준 작업.
- **추가** — 설문 문항, 첨부 같은 하위 항목을 보탠 작업.
- **연결** — 두 객체 사이에 관계를 맺은 작업.
- **검토 중** — 검토 대기열에 들어온 요청의 기본 상태. 담당자 배정이나 검토 시작 여부와 무관하다.
- **추가 정보 필요** — 검토자가 보완을 요청해 요청자의 응답을 기다리는 상태.
- **승인됨** — 검토자가 요청을 받아들인 상태.
- **거절됨** — 검토자가 요청을 받아들이지 않은 상태.
- **철회** — 요청자가 요청을 취소한 상태.

### 물리 조직과 접근 범위

**Site**:
공장이 위치한 최상위 물리 조직 단위. 여러 room_name과 Line을 포함한다. 접근 범위의 관계는 Site → room_name → StGroup → Equipment이며, Line은 room_name과 교차하는 독립 축이다. Site는 Scope 부여 축이고, 어느 DB·서버가 그 Site의 데이터를 갖는지는 배포 설정의 라우팅이 정한다(N:M, [ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md)이 [ADR-0004](docs/adr/0004-site-is-db-partition-not-column.md)를 대체). 설비 ID를 쓰기 전에 활성 Scope에서 먼저 확립돼 있어야 한다.
사이트는 MEM(메모리)·FDRY(파운드리)다(mock 값).
_Avoid_: 사업장 — 기존 문서에서 느슨하게 쓰이던 표현으로, 앞으로는 Site로 통일한다.

**Line** (`lineNames`):
Site 내부의 실제 생산 라인. room_name과 교차하는 독립 조회축이며 권한 레벨이나 room_name을 포함하는 상위 접근 범위가 아니다. 하나의 room_name이나 StGroup이 여러 Line에 걸칠 수 있다. Factory는 별도 Scope 레벨로 모델링하지 않는다.
_Avoid_: 공장, Factory — 구어로는 Line과 같은 뜻으로 쓰이지만, 공식 계층에는 Factory 레벨이 없으므로 Line만 쓴다. 근거: [ADR-0005](docs/adr/0005-scope-room-name-line-independent.md).

**Scope** (`scopeId`):
사용자가 조회 한 번에 고르는 단일 접근·조회 범위로, 단위는 Site다 — 사용 권한이 보통 Site 단위로 나뉜다(데이터가 어느 DB에 있는지는 Scope와 무관하다, [ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md)). 그 Site 안에서는 부여된 room_name만 보이며, 서버가 요청마다 권한을 다시 검증한다. v1은 단일 Scope 선택이다([06 §6.2](docs/contract/kernel/06-03-scope-and-permission.md#62-scope와-권한-decided--open)).
_Avoid_: 범위, 조회 범위(단독) — 화면 문구도 `Scope`로 쓴다. 결과 크기를 말할 때는 범위 대신 조건·결과를 쓴다.

**Scope 칩** (`ScopeSelector layout="chip"`):
주 화면 페이지 머리 제목 줄 맨 앞(breadcrumb 앞)에 있는, 화면의 유일한 분석 Scope 선택기. 셸이 `PlatformPageTitleLead`로 주입하고 사이드바 접힘과 무관하다. 분할 칸·전역 화면·`scopeControl` 공간·`scopePresentation: 'hidden'` 공간에는 없다([06 §7](docs/contract/layout/07-application-shell.md#7-application-shell)).
_Avoid_: 사이드바 Scope 선택기 — 사이드바에는 공간의 `scopeControl`만 있다.

### 로그 지식 허브 명세

**모델 명세 Revision**:
발행되어 고칠 수 없는 모델 정의 한 판. 새 정의는 다음 Revision으로 발행한다.

**실효 명세**:
모델 Revision에 해당 SW의 변경점을 적용한 결과.

**변경점**:
특정 SW부터, 선택적으로 어느 SW 전까지 적용되는 지우지 않는 차이 기록. 끝 SW는 적용 구간에 포함하지 않는다.

**재검토 필요**:
새 Revision이 변경점의 대상을 건드려 다시 확인해야 하는 열린 변경점의 표시. **변경점에만** 쓴다. 테스트 Baseline은 `기준 낡음`, Gate는 `재검증 필요`로 따로 부른다(소유자 2026-11-07).
_Avoid_: Baseline·Gate에 같은 이름을 쓰는 것

**안정 키** (모델 명세):
Revision이 바뀌어도 유지되는 Module·Event 식별자.

### 표준 로그 개발 (log-dev)

설계 원본은 [log-lifecycle](docs/design/features/log-lifecycle/README.md)·[log-explorer](docs/design/features/log-explorer/README.md)·[log-test-datasets](docs/design/features/log-test-datasets/README.md). 소유자 용어 결정 2026-11-07(#1463).

**개발 건** (코드 `development_project`):
한 모델의 로그 개발 단위. 개발 단계를 따라 옮기고 그 아래 Round를 연다. 화면 이름은 `개발 건`(예: 개발 건 #12).
_Avoid_: 과제 — «과제» 단독은 Quest 전용이다. 모델 카탈로그의 Model, 개선 아이템과도 다른 객체다.

**개발 단계** (코드 `stage`):
개발 건이 놓인 닫힌 단계 집합 `registered → kickoff → alpha → beta → completed`와 어느 단계에서든 `cancelled`. 화면 이름은 등록·착수·알파·베타·완료(취소는 별도 배지)이며, 등록 마법사의 «시작»이 개발 건을 생성하고 같은 트랜잭션에서 `registered → kickoff`(착수)로 옮긴다. 이유: 등록 시작과 착수가 두 번 밟는 수동 단계처럼 갈리지 않게 하고 첫 차수가 착수 단계로 기록되게 하기 위해서다. 따라서 «개발 건 관리» 서랍은 «착수로 이동»을 두지 않는다. 되돌림은 reopen 한 동작만, 이력에 남긴다.

**Round** (검증 Round, 코드 `validation_round`):
한 개발 건 안에서 샘플 목록과 명세 고정값(`spec_pin`)을 고정하고 검증 실행 요청을 거는 한 회차. 화면에서는 번호가 있으면 «N차»(«1차 로그»), 번호 없이 부를 때는 «차수»(«다음 차수»)로 쓴다. Round를 열 때 샘플 목록과 명세 고정값이 고정되고(삽입 뒤 불변), 바꾸려면 새 Round를 연다. Round는 만들 때 개발 건의 모델·SW(`owner_model_id`·`owner_software_id`)를 불변으로 기록하고, 읽기·쓰기·Gate 권한은 개발 건의 현재 SW가 아니라 이 기록으로 판정한다. 소유를 알 수 없는 옛 Round는 관리자만 본다([log-lifecycle API](docs/architecture/platform-api/api/log-lifecycle.md#immutable-round-ownership-2111)).

**샘플 목록** (코드 `sample_set`):
순서 있는 파일 참조(`fileRef`)·순서·해시와 Source 소유자. 사용자가 확정한 순서를 시간순으로 다시 정렬하지 않는다. 모양 정의는 log-lifecycle 설계 §3 한 곳이고 다른 설계는 링크한다. Source에 있는 원본을 가리키는 참조와 **받은 로그**의 차수 로그 파일을 가리키는 참조가 같은 모양이다.
_Avoid_: 조사 세트, SampleSet

**받은 로그** (코드 첨부 올리기 프로필 `log-archive`):
개발 담당자가 장비 등에서 받아 파일로 가진 로그(`.gz`·`.zip`)를 Round의 검증 입력으로 플랫폼에 올린 것. 압축 그대로 첨부로 보관하고, 읽기 권한은 Round의 것이고 열람마다 기록한다([ADR-0184](docs/adr/0184-received-logs-stored-as-archive-attachments.md)). 사람 등록 항목에 붙이는 **항목 첨부**(ADR-0182), Round에 붙이는 `수동 검증 첨부`(검증 결과를 뒷받침하는 사람의 기록), Source에 있는 원본과는 다른 것이다: 받은 로그는 Round의 검증 입력이고 열 때 고정된다.
_Avoid_: 원본 로그, 업로드 로그 — «원본»은 Source 소유자가 가진 본문이다.

**차수 로그 파일** (코드 `round_log_file`):
받은 로그 중 Round 하나에 속한 파일 하나. `.gz`는 올린 파일 하나, `.zip`은 그 안의 항목 하나다. 풀어낸 본문의 해시·줄 수를 가지고 «파일, 줄»로 참조하며, Round를 열 때 목록이 고정된다. «차수»는 Round의 화면 이름이다(Round 항목). 자동 검증 결과는 파일에 저장하지 않고 규칙 결과에서 읽을 때 정한다.
_Avoid_: 샘플 — 샘플 목록은 Round의 파일 참조 목록 전체다. «차수 로그»·«로그 파일» 단독 — 화면 이름은 «N차 로그»(그 Round의 파일 전체)와 «파일»(하나)로 구분한다.

**개발 작업**:
표준 로그 개발 공간의 첫 화면. «기존 모델로 시작»과 «새 모델 등록», 진행 중인 개발 건과 검수 대기의 미리보기를 제공한다. 옛 이름 «작업 시작판»으로도 메뉴를 찾을 수 있다([ADR-0065](docs/adr/0065-log-dev-and-improvement-spaces-work-queue-first.md#개정-2026-12-13-3933-개발-작업과-두-목록)).
_Avoid_: 대시보드, 홈 — 홈은 플랫폼 전역 첫 화면이다.

**로그 개발 프로세스 · 대기열 · 기준 · 지식 허브**:
표준 로그 개발 공간 레일의 그룹 이름. 로그 개발 프로세스는 개발 작업과 모델 목록, 대기열은 검수 대기·검증 요청·결함 목록, 기준은 검증 규칙과 테스트 데이터셋, 지식 허브는 기술 지식과 카탈로그 메뉴를 묶는다. 로그 분석은 이 네 그룹 아래에서 로그 탐색을 연다.

**등록 마법사**:
모델을 고르거나 카탈로그에 새로 추가한 뒤 개발 건을 등록하며 자료와 첫 차수의 받은 로그를 올리는 화면을 가리키는 내부 설계 용어. 화면 제목은 «개발 건 등록»(영어 «New project»). 마지막 «시작» 단계에서 개발 건 등록과 착수(`kickoff`)를 한 트랜잭션에서 처리하고, 로그를 함께 올리면 첫 차수를 착수 단계로 열어 자동 검증을 요청한다.

**개발 건 작업 공간** (읽기 `roundWorkspace`):
개발 건 상세 화면의 기본 탭. 모델 요약·자료·차수 선택을 위에 두고 선택한 차수를 로그 → 자동 검증 → 검수 → Gate → 결과 정리 다섯 단계로 보여 준다. 이 다섯 단계는 저장하지 않으며 **개발 단계**(`stage`)와 다르다.
_Avoid_: 작업 영역 — 패널을 배치하는 화면 구역(`PanelWorkspace`)이다.

**자료** (개발 건 자료, 첨부 부모 종류 `development_project`):
개발 건에 붙인 명세서·설비 자료 파일. 읽기는 개발 건 가시성을 따른다. 검증 입력인 **받은 로그**와 다르다.

**보냄 기록** (`development_event.kind`의 `result_sent`):
한 차수의 결과를 누구에게 보냈는지 남긴 사건. 플랫폼이 메일을 보내지는 않는다.

**Source** (Source 소유자, 코드 `sourceOwner`):
원본 로그와 Parser 결과를 가진 사내 시스템. 플랫폼은 Source의 원본을 저장하지 않고 위치·해시만 두며, 열람은 요청마다 Source 소유자의 ACL을 따른다. 로그 탐색은 서버의 `SourceReadPort`로 읽는다. 사람이 올린 **받은 로그**는 Source에 있지 않고 그 `sourceOwner`는 고정값 `platform-attachment`다.
_Avoid_: 수집 Source — 이 말은 데이터 수집 원천이며 이 항목이 아니다.

**Validator** (검증 엔진):
사내에서 따로 개발 중인 스크립트 검증 엔진. 규칙 판정 로직은 이쪽이 소유하고 플랫폼은 다시 구현하지 않는다. 어떤 엔진·버전으로 돌릴지는 실행 프로파일 하나로 가리킨다.

**실행 프로파일** (Engine profile, `engine_profile_ref`)
검증 실행 요청이 사용할 엔진·버전의 이름. Round 요청은 관리자가 등록한 목록(`queue_settings.engine_profiles`)에서 고르며 기본값이나 «프로파일 없음»을 사용할 수 있다. 작업자는 claim에 자신이 실행하는 프로파일을 밝힌다.
_Avoid_: 검사 프로파일, validator_profile

**검증 작업자**:
서비스 토큰의 `validation.worker` scope로 검증 실행 요청을 가져가 Validator를 돌리고 결과를 제출하는 외부 프로세스. `validation.worker`는 서비스 토큰 전용 scope다. 받은 로그를 읽는다면 자기가 lease를 쥔 요청의 Round 것만 읽는다(#3933, 구현 전).

**검증 작업자 종류** (코드 `execution_attempt.worker_kind`):
검증 작업자가 claim 때 밝히는 자기 종류(`kind`)와 표시 이름(`name`). 어느 작업자(스크립트 Validator, 에이전트를 쓰는 VF 등)가 검증했는지 화면에 보이기 위한 값이고, 판정(verdict)·Gate·의견·VF 검토 스냅샷 접수는 이 값을 읽지 않는다([ADR-0117 개정 4](docs/adr/0117-validation-request-queue-claim-lease-heartbeat.md#개정-4-2026-12-09-3933)). 실행 프로파일(`engine_profile_ref`)은 요청 쪽이 고르는 것이고 종류는 작업자 쪽이 밝히는 것이다.
_Avoid_: 작업자 유형, validator 종류 — 코드 이름은 `kind`다.

**검증 실행 요청** (`execution_request`) · **시도** (`execution_attempt`) · **lease**:
검증 실행 요청은 Round(또는 회귀 실행 항목) 하나에 대한 한 번의 실행 의뢰다. 작업자가 요청을 가져가면(claim) 시도가 하나 생기고, 시도는 lease(기한 있는 점유)를 하트비트로 연장한다. lease가 끊기면 요청은 대기로 돌아가 다음 시도가 생긴다.
_Avoid_: 단독 «Run» — 의미에 따라 시도·검증 실행 요청·회귀 실행으로 쓴다.
대기열의 메뉴·화면 이름은 «검증 요청»이다. 원 요청이나 실행 단위를 지칭할 때는 «검증 실행 요청»을 쓴다.

**실행 시간대**:
서버가 판단하는, 작업자가 요청을 가져갈 수 있는 시간대(Workspace 설정). `즉시` 요청은 요청자 권한 안에서 시간대 밖에서도 가져가게 한다.
_Avoid_: 유휴 시간(설명 문장 밖에서)

**규칙 결과** (코드 `rule_result`) · **verdict**:
한 시도에서 규칙 하나가 낸 결과(`PASS`·`FAIL`·`WARN`·`NOT_CHECKED`·`SKIPPED`·`NOT_APPLICABLE`·`ERROR`)와 근거 위치. verdict(`pass`·`fail`·`incomplete`)는 규칙 결과에서 **서버가 계산**한 시도 요약이고 작업자 요약으로 대체하지 않는다. 필수 규칙의 미검사·오류는 `pass`에 섞이지 않는다.
_Avoid_: 검증 Finding — Finding은 다른 객체다(아래 Finding).

**의견** (코드 `attempt_opinion`) · **의견 척도**:
시도의 항목 하나에 외부 작업자가 덧붙이는 평가(항목 키, 등급 키, 선택 표식 키, 질의·메모 텍스트, 근거 위치). 규칙 결과와 1:1이 아니고(규칙 결과가 없는 항목도 있다) 판정(verdict)·Gate 결정과 다른 축이며 어느 쪽도 바꾸지 못한다. 등급·표식의 값 목록은 **의견 척도**(`queue_settings.opinion_scale`)로 사내가 선언하고 플랫폼은 값을 갖지 않는다. 화면에서 질의 텍스트는 «설비사 질의»라고 쓴다.
_Avoid_: AI 판정, 등급 판정 — 의견은 판정이 아니다.

**시도 진단** (`AttemptDiagnostic`) · **진단 항목** (`DiagnosticItem`):
성공한 시도 하나에 생산자(`producer`, 진단을 만든 도구의 식별자)별로 하나 붙는 설명·표 문서와 그 안의 항목(항목 키, 출처 `rule|analysis`, 제목, 설명, 근거 위치, 표). 규칙 결과와 1:1이 아니고(`analysis` 항목은 규칙 결과가 없어도 된다) 규칙 결과·의견·사람 등록 항목과 다른 출처다. 판정(verdict)·Gate·Knowledge·회귀 비교는 읽지 않는다. 제목·설명·표 텍스트는 Source 유래라 원본 소유자의 `lifecycle.excerpt.read`로 읽고, 권한이 없으면 형태 메타데이터만 보인다([ADR-0159](docs/adr/0159-attempt-diagnostic-separate-worker-write-and-source-acl-read.md)).
_Avoid_: 단독 «진단 리포트» — 사내 리포트 파일(첨부)과 이 구조를 섞는다. 작업자 요약(`summary`)과 같은 이름으로 부르는 것.

**작업자 요약** (`workerSummary`):
작업자가 결과와 함께 올리는 `summary` JSON 중 서버가 허용 목록(버전 `workerSummaryProjection`)으로 걸러 시도 목록에 내는 값. 키는 `fixture`·`mode`·`durationMs`·`producer`·`producerVersion`뿐이며 자유 텍스트를 담지 않는다. verdict·건수를 대체하지 않는다. 상태는 `not_submitted | no_allowed_fields | available`.
_Avoid_: 작업자 요약을 시도 진단과 같은 이름으로 부르는 것 — 요약은 `platform:view`로 읽히고 진단 본문은 Source ACL로만 읽힌다.

**근거 위치** (`EvidenceRef`: 파일·줄·해시):
원본 로그는 TSV 형식의 `.txt`이며 미리보기에서 탭으로 열을 나눈다. 원본 로그의 한 줄을 가리키는 참조. 규칙 결과와 로그 탐색이 **같은 타입**을 쓰고 본문을 담지 않는다. 같은 이름 계열이지만 다른 항목: Finding에 붙는 근거 조각(Evidence Highlight), 로그 지식 허브의 지식 근거(Evidence Ref). Round에 사람이 올린 검증 기록 파일은 `수동 검증 첨부`로 부른다(검증 입력으로 올린 압축 로그는 **받은 로그**다). 사람 등록 항목·지식 Item에 올린 파일은 **항목 첨부**다(아래). **발췌**는 근거 위치에 딸린 짧은 로그 본문으로 별도 상한·권한·보관 기한을 갖는다.
_Avoid_: 증거(화면 문구), 근거 위치를 첨부와 같은 이름으로 부르는 것

**항목 첨부** (Decided, 소유자 2026-12-08; 코드 `attachment`, 부모 종류 `validation_issue`·`knowledge_item`):
사람이 사람 등록 항목이나 지식 Item에 올린 파일(`data-file` 올리기로 받은 표·텍스트 로그 등; 사람 등록 항목 [ADR-0182](docs/adr/0182-person-attached-log-evidence-files.md), 지식 Item [ADR-0109](docs/adr/0109-log-knowledge-item-ownership-revisions-assessments.md)). 항목의 읽기 권한을 따르고 열람마다 본문 없는 감사를 남긴다. 화면 문구는 «첨부». Round에 올린 `수동 검증 첨부`, Round의 **받은 로그**와 다른 첨부다. «근거»는 근거 위치(`EvidenceRef`)와 지식 근거에만 쓴다.
_Avoid_: 파일 근거, 로그 근거 파일

#### 검증 설계의 후보 용어 (Candidate)

아래는 [진단 리포트 설계](docs/design/features/log-lifecycle/diagnostic-report-parity.md)·[사람 등록/토론 설계](docs/design/features/log-lifecycle/validation-issues-discussion.md)의 미확정 개념이다. 정본 명칭·화면 문구를 고르는 결정이 아니며 독립 용어 검토와 소유자 확인 전에는 확정 용어로 사용하지 않는다. 예외는 **사람 등록 항목** 하나다: 그 한국어 이름만 소유자가 2026-12-07에 정했고, 다른 후보와 이 항목의 남은 설계 질문은 후보 그대로다.

**사람 등록 항목** (en `Human-reported item`, 코드 `ValidationIssue`, Candidate; 한국어 이름 Decided, 소유자 2026-12-07):
사람이 검증 중 발견한 관찰·검토 필요 사항·문제를 등록하는 항목. 공식 결함으로 확정하는 시점은 Open이며 Finding·Task·규칙 결과·로그 검증 항목(VF 검토 항목)과 다른 객체다. 화면에 보이는 짧은 번호는 **Workspace**마다 이어지는 번호 `VI-<n>`(API `displayNo`)이다(소유자 2026-12-07, 추천안 채택). 항목 ID(UUID)는 화면 번호로 쓰지 않는다.

**IssueOccurrence** · **LinkedEvidence** (Candidate):
사람 등록 항목이 특정 Round에서 관찰·재발·재검증된 기록과 그 기록에 연결된 근거 위치. 근거 위치 자체의 의미는 기존 EvidenceRef를 따른다.

**Round discussion** · **Issue thread** (Candidate):
Round 전체를 대상으로 하는 대화와 사람 등록 항목 하나를 대상으로 하는 대화. 댓글 대상이 다르며 작업자가 제출하는 의견과도 구별한다.

#### VF 검토 용어

아래 용어는 [ADR-0181](docs/adr/0181-verification-item-decisions.md)(Decided)의 개념이다. 이름은 소유자가 확인했다(2026-12-01).

**VF** (검증 프레임워크):
사내 검증 엔진(Validator)의 한 구현으로, 검증 작업자로서 검증 실행 요청을 가져가 실행하고 병합한 결과를 VF 검토 스냅샷으로 제출한다. 사람의 항목 결정은 플랫폼이 보관한다(ADR-0181).
_Avoid_: VF를 Validator 전체나 검증 실행 요청 큐와 같은 이름으로 부르는 것.
VF는 내부 용어다. 대기열의 메뉴 이름은 «검수 대기»(Review queue)와 «결함 목록»(Defects)이다. 옛 이름 «내 로그 검증 대기»와 «로그 검증 결함 큐»로도 찾을 수 있다. 두 화면과 차수 상세에서 VF 검토 항목은 «로그 검증 항목»으로 쓰고, 나머지 화면 문구도 같은 말을 쓴다(#3722): VF 항목 상세·근거·후속 처리 요청·결과는 «로그 검증 항목 상세»·«로그 검증 근거»·«로그 검증 후속 처리 요청»·«로그 검증 결과»이고, 권한 `lifecycle.item.decide`·`lifecycle.followup.request`의 표시 이름은 «로그 검증 항목 결정»(Decide log validation items)·«로그 검증 후속 처리 요청»(Request log validation follow-up)이다. 권한 ID·API·DB·코드 이름은 VF를 그대로 쓴다.

**VF 검토 스냅샷**:
원 검증 실행 요청에서 검증 작업자가 제출한 병합 결과의 한 판(`verdict_revision`)을 사람이 검토할 수 있게 고정한 기록. VF 입력 매니페스트는 실행 입력·도구·설정을 고정하는 별도 기록이다.

**VF 검토 항목**:
VF 검토 스냅샷에 있는 단일 검사 또는 검사 그룹 단위의 검토 대상으로, 결함 후보와 기타 검토 후보를 포함한다. 보류 중에는 사람이 결정할 수 없으며, 사람 등록 항목(ValidationIssue)은 별도 기록이다.

**VF 검토 항목 결정**:
한 VF 검토 항목에 대해 남긴 분류(결함·관행·오탐·미확인 종료)와 사유의 기록. 결정의 효력은 판단할 때 본 항목의 내용과 근거에 매인다. 출처가 **사람**인 결정은 사람이 직접 남기고, **판단 규칙**·**자동 분류**에서 온 결정은 플랫폼 시스템 행위자가 같은 저장소에 쓴다([ADR-0186](docs/adr/0186-decision-reuse-rules-and-auto-classification.md)). VF 계약의 확인·거절·미확인 종료 값은 분류에서 유도된다([ADR-0185](docs/adr/0185-vf-review-item-classes-recommendation-stable-key.md)). Gate 결정은 개발 단계에 대한 승인이고, 의견은 검증 작업자가 시도에 덧붙이는 평가다.
_Avoid_: 자동 분류 행을 사람 결정과 같은 이름으로 부르는 것 — 출처를 함께 말한다.

**항목 binding** (코드 `claimDigest`·`membershipDigest`·`evidenceDigest`·`ruleDigest`):
사람이 로그 검증 항목을 보고 결정할 때 본 것을 가리키는 항목 단위 digest 넷. 현재 판의 같은 `item_id`에서 넷이 모두 같으면 결정은 판이 바뀌어도 유효하고, 하나라도 다르면 `stale`(«근거 변경 · 다시 결정»)이다. 판 단위 `snapshotDigest`·기록된 revision·추천·안정 키는 효력 조건이 아니다. 새 결정을 제출할 때의 `binding_stale` 검사만 revision과 다섯 digest(`snapshotDigest`와 항목 digest 넷) 전부를 비교한다([ADR-0185](docs/adr/0185-vf-review-item-classes-recommendation-stable-key.md) 결정 14).
_Avoid_: 항목 digest 넷과 제출 binding(revision + 다섯 digest)을 같은 말로 쓰는 것.

**이어진 결정** (영문 `carried decision`):
이전 판에 기록된 결정이 현재 판에서도 항목 binding이 같아 유효한 것. 행·결정 digest·`ReviewDecision`(접수 때의 `verdict_revision`·`snapshot_digest`)은 고치지 않고 그대로 읽고 보낸다. 이어진 결정이 든 적용은 능력 선언 `carriedDecisions`를 한 작업자에게만 넘긴다. 사람 행뿐 아니라 판단 규칙·자동 행에도 같은 규칙이다.
_Avoid_: 안정 키로 차수(Round)를 잇는 것과 섞는 것 — 이어진 결정은 한 Round 안의 판 사이이고 차수 상태는 Round 사이다. 판단 규칙의 «재사용»과 섞는 것 — 재사용은 사람이 범위를 고른 규칙이 다음 차수·다른 모델의 항목에 적용되는 일이다.

**VF 후속 처리 요청**:
원 검증 실행 요청에 대해 사람이 검증 작업자에게 검토 묶음 적용 또는 재병합을 의뢰한 기록. 검증 실행 요청의 시도는 규칙 실행 작업을 전달하는 단위다.

**검토 묶음 적용**:
사람의 명시적 요청 시점에 결정 가능한 VF 검토 항목의 유효한 현재 결정 집합을 작업자가 내보내기 산출물과 보고서에 반영하는 작업.

아래 용어는 [ADR-0185](docs/adr/0185-vf-review-item-classes-recommendation-stable-key.md)·[ADR-0186](docs/adr/0186-decision-reuse-rules-and-auto-classification.md)(Decided, #3933)의 개념이다. 화면 이름은 «로그 검증»을 앞에 둔다(예: «로그 검증 항목 추천»).

**결함·관행·오탐·미확인 종료** (코드 `classification`: `defect`·`practice`·`false_positive`·`close_unverified`):
로그 검증 항목의 최종 분류 넷. 관행은 설비의 정상 동작이고, 오탐은 정상인데 불필요하게 보고된 것이며, 미확인 종료는 확인하지 못하고 끝내는 것이다. 결함과 미확인 종료는 사람만 정한다. 옛 거절 결정은 «결함 아님 (구분 전)»으로 보인다.
_Avoid_: 확인·거절을 분류 이름으로 쓰는 것(VF 계약 값이다), «설비사 확인 필요»를 분류로 세는 것(대기 상태다), 정상 오탐·False Positive를 다른 뜻으로 쓰는 것. 회귀 비교의 «오탐» 라벨(`false_positive`, [결과 검토 라벨](#표준-로그-개발-log-dev))은 규칙 결과에 붙는 판단이고 다른 객체다.

**설비사 확인 대기** (코드 `vendor_wait`, 사건 표 `vf_item_vendor_check`):
결정할 수 있는 로그 검증 항목에 설비사에게 보낼 질문이 달려 답을 기다리는 상태. 최종 분류가 아니다. 사람이 결함 또는 관행으로 결정하면(사유가 설비사의 답) 닫히고, 열린 대기는 다음 차수의 같은 항목으로 옮겨 간다. «결정 필요»에 넣지 않고 적용 집합에서 뺀다. 지금 범위는 질문 목록 내보내기까지다. «내 로그 검증 대기»의 대기(내가 결정할 것)와 방향이 반대라서 그 목록에는 보이지 않는다. 질문 목록과 시트의 이름은 «설비사 질문»이다.
_Avoid_: 설비사 확인 필요(분류처럼 들린다), 보류(작업자가 결정 불가능하게 낸 `hold`다), 사람 등록 항목의 `vendor_inquiry` 상태(토론의 축이다), 설비사 질의(의견의 질의 텍스트 화면 이름이고 시도에 붙는 별도 축이다).

**추천** (코드 `recommendation`):
작업자가 스냅샷을 제출할 때 항목마다 붙이는 추천 분류(결함·관행·오탐)·판단 이유·과거 유사 사례 참조·확인 항목별 기대와 관측. 항목에 저장되고 결정과 별개다. 자기 확신도 숫자는 없다. 작업자가 보내지 않으면 «추천 없음»이다.
_Avoid_: 추천을 결정·의견과 같은 이름으로 부르는 것 — 의견은 시도에 붙는 별도 축이고, 추천은 결정의 근거가 될 뿐이다.

**일치율** (코드 `vfCheckAgreement`):
검사 ID마다 추천과 사람 결정이 같은 비율. 추천이 있는 항목의 최신 유효 결정 가운데 결함·관행·오탐만 세고 자동 분류 행은 세지 않는다. «n건 중 m건 일치»로 보이고 백분율은 5건부터 보인다.

**안정 키** (VF 검토 항목, 코드 `stable_key`):
작업자가 로그 검증 항목마다 보내는 `검사 ID|대상` 값. 차수를 가로질러 같은 항목을 잇는 유일한 수단이고 저장된 그대로 정확히 비교한다. 키가 없는 항목의 차수 상태는 «—»다.
_Avoid_: Event 관계 기록의 안정 키(`moduleKey/eventKey`, 명세를 가리킨다)와 섞는 것, 대상 이름이 비슷하면 같은 항목으로 보는 것.

**차수 상태** (코드 `roundState`):
안정 키로 정하는 로그 검증 항목의 차수 안 위치: 새로 생김·계속·해결됨·재발. 저장하지 않고 읽을 때 정한다. «차수»는 Round다.
_Avoid_: Round의 열림·닫힘 상태, 대기 사유(`undecided`·`binding_changed`)와 섞는 것.

**재발** (코드 `roundState: regressed`):
더 이전 차수에 있었고 직전 차수에 없었으며 지금 다시 있는 안정 키의 차수 상태.
_Avoid_: 사람 등록 항목 발생 기록의 «재발»(`IssueOccurrence`, Candidate)과 섞는 것.

**판단 규칙** (코드 `vf_decision_rule`):
사람이 관행·오탐로 결정할 때 «같은 조건이면 앞으로도»로 남기는 규칙. 안정 키·분류·범위(모델·SW 버전·설비사)·사유·만료·결정자를 담고, 범위 안의 같은 키 항목이 다음 차수나 다른 모델에 들어오면 적용된 채로 온다.
_Avoid_: 규칙(Rule, Validator의 검사 하나)과 같은 이름으로 단독 부르는 것.

**자동 분류** (코드 `source: auto`):
같은 모델·같은 안정 키에 사람 결정이 연속 5번 쌓이고 모두 추천과 같을 때, 추천이 같은 분류인 새 항목에 시스템이 쓰는 관행·오탐 결정. 결함·미확인 종료는 자동으로 쓰지 않는다. 접힌 «자동 분류» 목록에 근거와 함께 보이고 행에서 한 번에 정정한다.
_Avoid_: 자동 검증(작업자가 검증 실행 요청을 돌리는 일), 자동 의견 생성, Gate 자동 결정과 섞는 것.

**연속 횟수** (코드 `streak`):
(모델, 안정 키) 단위에서 서로 다른 항목에 달린 출처가 사람인 최종 결정이 최신 순으로 이어지며, 각각 그 항목의 추천과 같고 한 분류인 개수. 불일치나 정정에서 0으로 돌아가고, 저장하지 않고 접수 때 센다. 5 이상이면 자동 분류의 자격이 된다.
_Avoid_: 일치율과 섞는 것(검사 ID 단위의 비율이고 연속 조건이 없다).

**표본 확인** (코드 `vf_item_auto_class.sampled`):
자동 분류 자격이 있어도 정해진 비율(Workspace 설정, 기본 10%)로 뽑혀 결정을 쓰지 않고 «결정 필요»에 남는 항목. 자동 분류가 미리 제안되고 사람이 확인한다.
_Avoid_: 샘플(샘플 목록·샘플 위치는 Round의 파일 목록이다)과 섞는 것.

#### 표준 로그 개발의 기존 용어 (계속)

**Event 관계 기록** (`EventRelationRecord`):
지식 Item의 Revision이 «Event A가 Event B보다 먼저 일어난다»를 **관찰했는지(`observed`) 명세가 기대하는지(`expected`)** 구조화해 적은 한 줄. 안정 키(`moduleKey/eventKey`)로 명세를 가리키고 본문 문장과 별개이며 추가 전용이다. 방향 검색은 이 기록에서만 만든다([ADR-0125](docs/adr/0125-event-order-search-uses-structured-event-relation-records.md)). 모델 명세가 선언한 순서(`spec_event_relation`)와 다른 객체다.
_Avoid_: 이벤트 관계(명세의 순서 선언과 섞임), Finding

**객체 접근 규칙**:
로그 지식 허브의 Model·SW·Item을 어느 Actor가 볼 수 있는지 정하는 허용·거절 규칙으로, 상위 제한과 거절이 하위 허용보다 우선한다. Entity Link의 Visibility나 지식 근거 원천의 ACL과는 별개의 규칙이다([ADR-0124](docs/adr/0124-knowledge-search-evaluates-acl-at-query-time-and-reads-display-live.md)).

**접근 방식** (`access_mode`):
객체 접근 규칙에서 대상의 공개 범위를 구분하는 값으로, 내부 공개(`internal`)와 허용 규칙에 든 주체로 제한하는 `restricted` 두 가지다.

**색인 지연** (`indexLag`):
검색에 반영할 최신 원본 변경(새 Revision, 개념·alias·카탈로그 변경)이 검색 색인에 아직 반영되지 않은 상태. 검색 결과 행에 칩으로 보이며 옛 본문은 나가지 않고 순위만 낡을 수 있다([ADR-0124](docs/adr/0124-knowledge-search-evaluates-acl-at-query-time-and-reads-display-live.md)).
_Avoid_: 기준 낡음, 재검증 필요(다른 객체)

**Gate** · **Gate 결정**:
개발 건이 다음 단계로 들어가기 전 사람이 하는 결정(`approved`·`rejected`·`exception`)과 그 근거 스냅샷. 검증 판정(verdict)과 업무 승인은 다른 행이며, 승인이 판정을 바꾸지 않는다. 근거 digest가 달라져 다시 돌려야 하면 Gate는 `재검증 필요`로 표시한다.

**API 토큰** · **scope**:
사람이 아닌 호출자가 기존 업무 API를 부르는 불투명 토큰. 개인 토큰은 발급자의 Actor로, 관리자가 발급한 서비스 토큰은 귀속된 system Actor로 동작한다. 유효 권한은 해당 Actor의 현재 권한과 scope(capability 이름 목록)의 교집합이다. 고위험 동작은 토큰으로 못 하고 사람 세션 전용이다.

**Rule** (규칙) · **RuleSet**:
Rule은 Validator가 정의하고 실행하는 검사 하나이고, RuleSet은 그 묶음이다. RuleSet Revision은 Validator가 구별하는 한 버전이다. 화면은 `검증 규칙`·`규칙`, 외부 객체와 코드 설명은 `Rule`·`RuleSet`을 같은 개념으로 쓴다. 플랫폼은 정의를 소유하지 않는다.

**규칙 카탈로그**:
Validator가 서비스 토큰으로 보고한 Rule·RuleSet·Revision·지원 범위를 읽기 전용으로 받아 둔 목록. 본문·파라미터·스크립트는 저장하지 않는다([ADR-0122](docs/adr/0122-rule-catalog-is-a-token-submitted-read-only-snapshot.md)).

**명세 요구사항**:
실효 명세에서 규칙 선언과 짝지을 수 있는 모듈(`moduleKey`) 또는 이벤트(`moduleKey/eventKey`) 키. 선언한 ID와 **정확히 같은 문자열**일 때만 짝지어진다.

**대상 범위** (Rule):
Rule이 검사한다고 Validator가 선언한 범위. 형식 이름과 텍스트를 그대로 기록·표시하고 플랫폼이 해석하지 않는다. Rule의 `지원 범위`(적용 가능 조건)나 전역 조회 Scope, 토큰 scope와 다르다.

**명세 커버리지**:
Validator가 요구사항 ID를 줄 때, 실효 명세의 요구사항마다 어떤 활성 Rule이 선언했는지의 구성 정보(`규칙 있음`·`일부`·`규칙 없음`·`미지원`·`확인 불가`). ID가 없으면 `계산할 수 없음`. 통과 판정이 아니다.

**실행 커버리지**:
한 시도 또는 회귀 실행에서 기대한 Rule 중 실제로 검사된 것과 미검사의 현황. 구성 정보인 명세 커버리지와 구별한다.

**Carryover**:
시간 순서로 나뉜 로그 파일의 경계에서 앞 파일에서 시작해 다음 파일에서 끝나는 이벤트. 열린 시작을 오류로 확정하지 않고 불완전(`incomplete`/미검증)으로 표시한다.

**Dataset** (테스트 데이터셋) · **Baseline** (기대 결과):
Dataset은 목적·범위·시나리오 태그를 가진 샘플 목록의 이름 붙은 묶음이고 revision마다 불변이다. Baseline은 한 Dataset revision에 대해 사람이 승인한 Rule별 기대 결과와 적용 버전 고정값이며, 실행 결과로 자동 갱신하지 않는다. 고정값이나 원본이 바뀌면 `기준 낡음`으로 표시한다. 지표 Baseline과 다른 객체다.

**회귀 실행** (코드 `suite_run`):
Dataset 묶음을 고정 실행 프로파일로 다시 돌리도록 거는 한 번의 의뢰. 각 항목은 검증 실행 요청이 되고 결과는 Baseline과 읽을 때 비교한다.
_Avoid_: 단독 «Run»

**결과 검토 라벨** (코드 `suite_review_label`):
회귀 비교에서 사람이 규칙 결과에 붙이는 판단(`false_positive`·`false_negative`·`accepted_change`·`needs_review`). 추가 전용이며 Baseline이나 규칙 결과를 바꾸지 않는다.
_Avoid_: Triage — VOC 수신함 전용 용어다.

### 설비 식별 계층

**설비사** (Maker, 코드 `vendorId`):
설비를 만든 회사. 전역 조건 축 라벨도 `설비사`로 보인다(축 id `maker`는 그대로). 모델 가져오기 시트의 대표 머리글은 `설비사명`이고 옛 `메이커명`·`메이커`·`제조사`도 받는다. Model의 상위 개념이며, 하나의 설비사가 여러 room_name에 걸쳐 설비를 공급할 수 있다. 화면·문서는 `설비사`로 쓰고 코드 식별자 `vendorId`·`vendor`는 그대로 둔다(소유자 2026-11-07, #1463).
_Avoid_: 제조사, 벤더, Vendor, Maker(화면·문서 문구에서)

**Model**:
특정 설비사가 만든 설비 기종. 설비사 아래, ChamberType 위의 계층.

**ChamberType**:
Model보다 더 세부적으로 설비를 분류하는 값. 외부 시스템에서 공급되며, 이 플랫폼이 직접 산출하지 않는다.
_Avoid_: 분류값을 `챔버`(단독)로 부르기 — 분류값은 ChamberType으로 쓴다. 화면의 `챔버 유형`은 ChamberType의 한국어 이름이다.

**Chamber** (`챔버`):
설비 안의 개별 챔버를 가리키는 말. 설비를 나누는 분류값인 ChamberType과 구별한다(ChamberType은 분류, Chamber는 개별 대상). Module/Slot과의 정확한 관계는 도메인 담당 확인 전이라 임시다(사용자 2026-10-27: 개별 챔버도 용어로 둔다. 화면 문구는 그대로).

**EquipmentID**:
실제 설비 한 대를 가리키는 식별자이자 사람이 부르는 이름이다. 모든 Site에 걸쳐 전역적으로 유일하며, 설비를 가리키는 키는 이것 하나다. Maker → Model → ChamberType → EquipmentID 설비 분류 계층의 최하위이며, 설비 내부 이벤트에는 이보다 세부적인 Module/Slot 단위가 있다. 형식은 플랫폼 전체에서 영문·숫자 1–10자 하나다(`@ap/contracts` `EQUIPMENT_ID_PATTERN`, 소유자 2026-12-01, #3448).
_Avoid_: 설비명, EquipmentName — EquipmentID와 별개인 설비 이름은 없다.

**유효구간** (`validFrom` / `validTo`):
설비 마스터 속성이 유효한 `[valid_from, valid_to)` 이력 구간. 설비 사용중지는 물리 삭제가 아니라 그 ID 이력의 `valid_to` 종료이며, 종료된 ID는 다른 용도로 재사용하지 않는다([ADR-0003](docs/adr/0003-equipment-master-platform-owned-target.md)).

**설비 상태** (`status`):
샘플 설비 메뉴 코드는 `active`·`idle`·`maintenance`·`retired` 네 값을 쓴다. 이 값들의 도메인 의미와 소유자는 정해지지 않았다. 문서가 정의하는 상태는 사용중지(유효구간 종료)뿐이다.

### 공정 범위와 설비 그룹

**room_name** (`room`, URL 키 `roomNames`):
설비가 속한 공정의 이름(예: PHOTO, ETCH)이자 Site 내 권한·조회 범위의 기준 축. 같은 room_name이 여러 Site에 있을 수 있으며 Site 안에서 구분된다. 하나의 room_name이 여러 Line에 걸칠 수 있으며 Maker/Model 계층과도 독립적이다. 보통 등록 시 정해진 값이 유지되지만 드물게 바뀔 수 있고, 이때도 같은 EquipmentID를 유지한다.
화면 이름은 `공정`(en `Process`)이다(사용자 2026-10-23, 2026-10-27 확정). 코드·문서의 이름은 room_name이다.
_Avoid_: 공정 구역 — `Process`는 room_name의 화면 영어 이름으로만 쓰고 다른 의미와 섞지 않는다. Job 안의 PRC 실행 시간대는 `공정 구간`이 아니라 `PRC 구간`이라 쓴다.

**StGroup** (`stgroup`):
하나의 Operation(제품 라우팅 작업 단위, 아래 참고)을 상호 대체 수행할 수 있는 **설비 단위**(Module/Slot 단위 아님) 묶음. 담당자·조직이 아닌 **공정 능력(capability) 단위**다. Site와 room_name 경계를 넘지 않으며, 여러 Line에 걸칠 수 있다. Maker/Model 분류와는 별개다. 소속은 가변적이고 외부 시스템에서 공급받는다. 사용자가 그 시점 소속 / 지금 소속을 골라 조회하며, 소속 이력이 없는 축은 지금 소속만 허용한다([ADR-0059](docs/adr/0059-app-injected-equipment-axes-and-condition.md)).
_Avoid_: 분임조 — 분임조는 StGroup과 별개의 값이다(아래 참고).

**PRC 그룹** (`prcGroups`):
제품을 만드는 과정에서 실행되는 레시피를 실행할 수 있는 **설비 단위**의 묶음으로, Job이나 PRC 실행 이벤트 및 Operation 대체 수행 기준의 StGroup과 구별한다. 설비는 한 시점에 PRC 그룹 하나에만 속하며 소속은 기간에 따라 바뀔 수 있다. 서버가 소속 이력을 공급하고 `membershipBasis=asOf`로 그 시점 소속을 조회한다(소유자 #513).

**분임조** (`team`):
그 범위의 설비들을 관리하는 **엔지니어들의 묶음**(조직·담당자 단위). StGroup(공정 능력 단위)과 이름은 비슷하지만 완전히 다른 축이다 — 분임조는 사람을 묶고, StGroup은 설비의 공정 대체 가능성을 묶는다. 소속 정보는 외부 시스템에서 공급받는다.

Line·PRC 그룹은 독립 전역 집합 키 `lineNames`·`prcGroups`이며 Condition 축이 아니다(2026-10-21 사용자 정정 — 소유자 #552·#513, [06 §6.1](docs/contract/kernel/06-02-identifier-and-url-ownership.md#61-식별자와-url-소유-상태-decided)).

**커스텀 조회 그룹** (조회 조건 축):
사용자가 조회 조건의 대상 고르기에서 지금 고른 상태에 이름을 붙여 저장한 대상 묶음. 개인이 만들고 공유 그룹과 공유할 수 있으며(조직 팀 공유는 없다, ADR-0099), 만든 사람이 기록되고 수정은 만든 사람만 한다. 구성원은 그 메뉴의 조회 대상 단위(HW Time은 설비)이고, 규칙은 어느 축으로든 쓸 수 있다. 조회 기능이 있는 모든 메뉴가 같은 이름을 쓴다. 저장 내용은 Condition처럼 다시 평가하는 규칙이거나 Selection처럼 고정된 ID 목록이며, 다른 축과 함께 쓰는 «커스텀 조회 그룹» 축의 값이 된다(#2390, #2464). 코드·URL·저장 종류의 이름은 `customGroup`·`custom-group`이다.
_Avoid_: 커스텀 그룹 — 줄이지 않는다(공유 그룹의 옛 이름이다). 공유 그룹 — 저장된 뷰를 공유받는 사람 묶음이다(아래 «분석 조건과 분석 보드»). 커스텀 조회 그룹은 조회 대상을 묶고, 공유 그룹은 사람을 묶는다.

**Equipment Group Condition / Selection** (설비 선택, `equipmentGroup` / `selectedEquipmentIds`):
Condition은 앱이 제공한 설비 묶음 축의 조건으로 선언한 소속 기준에 맞는 설비를 다시 찾는 질의이며, 여러 축은 AND·같은 축의 여러 값은 OR로 결합한다. Selection은 사용자가 명시적으로 고른 고정 EquipmentID 목록으로 Condition과 별개의 상태다([ADR-0059](docs/adr/0059-app-injected-equipment-axes-and-condition.md), [06 §6.1](docs/contract/kernel/06-02-identifier-and-url-ownership.md#61-식별자와-url-소유-상태-decided)).

### 설비 내부 단위와 설정

**Module / Slot**:
EquipmentID로 식별되는 설비 내부의 세부 단위. XFR/FNC/PRC 이벤트 로그는 Module/Slot 단위로 기록된다. 설비 분류값인 ChamberType과는 다른 개념이다.
_Avoid_: 모듈·슬롯(단독) — 호스트 모듈·셸 슬롯과 섞인다.

**Module 타입** (`moduleType`):
Module의 종류 묶음. HW Time 드릴의 첫 단계이며, Module 타입 → Motion → Module 순으로 좁힌다. 조회 파라미터로도 쓴다. 합성 예 PM·TR·LK.
_Avoid_: 모듈 타입(단독 한글).

**Motion** (`drillMotion`):
Module이 수행하는 동작 한 종류(예: Chuck·Dechuck·Pump·Vent·Transfer)로, 동작시간분석 드릴의 두 번째 단계다. Module 타입 → Motion → Module 순으로 좁히고, 어떤 Module이 기록하지 않는 Motion은 그 Module에서 값이 없다.
_Avoid_: 동작(단독) — CLAS의 `설비 동작시간` 메뉴와 섞인다.

**LL · TM · CH** (Module 이름 약어):
CLAS 합성 동작 흐름에 쓰는 Module 행 이름의 약어. LL은 Load Lock(대기압 ↔ 진공 전환실), TM은 Transfer Module(이송 로봇실), CH는 Chamber(공정실)이고 뒤 숫자는 같은 종류 Module의 순번이다(LL1·LL2, CH1–CH3). 실데이터의 Module 이름이 다르면 이 항목을 그에 맞춘다(#3764 소유자 확인).

**HTM**:
Motion 동작 1회 소요시간의 상·하한 기준. 기준은 Motion에만 두며 키는 Maker + Model + PPID + Recipe + Module + Motion이다. 판정은 서버가 정상/상한 초과/하한 미달/판정 불가로 제공한다(판정 `HtmStatus`: normal·over·under·unjudgeable). Module 롤업 우선순위는 상한 초과 > 하한 미달 > 미측정(값 없음, 판정 불가) > 정상 > 기준 없음(값 있음, 판정 불가)이며, 판정 불가 사유(`HtmUnjudgeableReason`)는 Recipe 미분리(`recipe-unsplit`) > 기준 없음(`no-criteria`) > 미측정(`not-measured`) 순이다. Module 판정이 `unjudgeable`이고 선택된 사유가 `not-measured`일 때, 일부 Motion이 측정되었으면 `partial: true`로 «일부 미측정 — 판정 불가»를 표시한다. 같은 사유에서 전부 또는 단일 Motion이 미측정이면 «미측정 — 판정 불가»를 표시한다. 화면 문구는 `HTM` 그대로 쓴다.

**동작시간분석** (`hwTime` 메뉴 그룹, en `Operation time analysis`):
MARS의 메뉴 그룹이자 MARS 대표 메뉴. Module·Motion의 동작 시간 산포를 분석하고, 기본 단위는 설비 하나다(소유자 2026-11-05). Module 타입 → Motion → Module 드릴 깊이에 따라 네 단계의 패널을 보여 주는 HW Time 메뉴 하나다. 화면 배치는 [ADR-0078](docs/adr/0078-hw-time-layout-recipes.md), 단계별 패널·추가·고정은 [ADR-0165](docs/adr/0165-workspace-per-step-panels-add-and-pin.md).
_Avoid_: 설비 동작시간 — CLAS의 다른 메뉴다.

**RCC**:
프로세스 시간 분석. MARS 대표 메뉴. 레시피별로 설비의 프로세스와 그 안 각 스텝의 시간 산포를 분석한다. 기본 단위는 설비 하나다(소유자 2026-11-05).

**비교 묶음**:
RCC에서 비교 대상으로 묶는 단위. 상세 비교 묶음은 PPID + Layer + Recipe 한 조합이다. 비교 단위에 따라 묶는 축이 달라진다.
_Avoid_: 사용처.

**MCC**:
설비 사이클 분석. MARS 대표 메뉴. 설비의 동작 흐름을 간트 차트로 보여 주는 차트가 들어 있다. 기본 단위는 설비 하나다(소유자 2026-11-05).

**WPT**:
웨이퍼 사이클 분석.

**Configuration**:
파라미터 분석. 설비의 파라미터 설정값을 설비별로 나란히 비교하는 메뉴다(소유자 2026-11-05). 비교 대상 설정 기록은 CFG다.

**swap**:
MARS 지표에서 웨이퍼 하나의 process 시간 앞뒤에 있는 유휴시간. MARS는 웨이퍼마다 process 시간과 swap을 묶어 지표로 내고, 설비 단위로 모은다([기존 업무 시스템 배경](docs/product/existing-systems.md), 소유자 2026-11-05).

**wait**:
CLAS 지표에서 웨이퍼 흐름 안의 동작과 동작 사이 시간. PCL에 포함된다(소유자 2026-11-05).

**WCL** / **UCL** / **PCL**:
CLAS의 세 단계 지표. 웨이퍼 하나의 로딩부터 언로딩까지를 구간으로 나눠, 작은 단위부터 모은다. PCL은 구간 안의 세부 동작(wait 포함), UCL은 구간 묶음, WCL은 웨이퍼 흐름 전체다. PCL → UCL → WCL 순으로 모으고, 최종 지표는 설비 단위로 모은다([기존 업무 시스템 배경](docs/product/existing-systems.md), 소유자 2026-11-05).

**CFG** (설비 설정):
설비 단위의 설정 기록. 원천은 이벤트 로그·별도 파일·외부 시스템에 걸쳐 있다. 개별 값 안에 특정 Module을 대상으로 하는 속성이 들어갈 수 있지만, 설정 기록의 귀속 단위는 설비다. Job 분석에서 유효 설정은 **Job 시작 시점의 값**이며, Job 중간이나 개별 구간마다 바뀌는 값을 구분할 필요는 없다.

**CORE** (Configuration):
CFG 항목에 수동으로 등록하는 중요도 표식. 미등록 항목의 중요도는 미확인이며, 규격 충족 여부는 따로 판단한다([#2434](https://github.com/hjung3113/analytics-platform/issues/2434)).

### 생산 실행

**Carrier**:
Wafer를 담는 **물리적** 용기. 재사용되며, 시간에 따라 서로 다른 여러 Lot을 담을 수 있다.

**Lot**:
Wafer가 속하는 **논리적** 개념. Carrier와 1:1이 아니다 — 한 Lot이 제품이 만들어지는 과정에서 여러 Carrier를 거치기도 한다. Operation(아래 참고)을 여러 개 거치며, 그 경로 정보(해당 Lot의 제품이 전체적으로 진행할 Operation 목록)는 외부 시스템에서 공급받는다.
_Avoid_: Job — Lot과 Job은 다른 개념이다(아래 Job 참고). Carrier와도 다른 개념이다.

**Job**:
한 Lot이 **특정 시점에** 수행하는 작업(실행 인스턴스). 한 Lot이 하나의 Operation을 수행할 때도 여러 Job으로 나뉠 수 있다 — Lot:Job은 1:1이 아니다. XFR/FNC/PRC 동작의 시간 기반 생산성 분석은 이 Job 단위로 이뤄진다.

**비Process 체류**:
Job이 설비 안에 있었지만 Process(PRC)를 실행하지 않은 시간(큐 대기). 생산성 개요는 체류 시간 합을 완료 Job 수로 나눈 Job 1건당 시간으로 보인다(#3764 소유자 확인).

**P50 · P95**:
완료 Job 사이클타임의 50번째·95번째 백분위수(#3764 소유자 확인).

**Occurrence** (`equipmentId`, `entityType`, `anchor`):
파서가 완료한 실행 한 건을 가리키는 식별 키이며 세 값의 조합이다. Lot ID로 대체하지 않는다. anchor는 파서의 RecordSequence를 담은 불투명 숫자 문자열로 시각이 아니며 한 설비 안에서만 같음을 비교한다. 시작 시각은 키와 별도 표시 필드다([ADR-0094](docs/adr/0094-occurrence-anchor-is-record-sequence.md)). 분석 Context와 별개인 목적지 객체 ID로 전달한다([06 §6.1](docs/contract/kernel/06-02-identifier-and-url-ownership.md#61-식별자와-url-소유-상태-decided)).

**Wafer**:
Lot에 속하고 Carrier에 담기는 낱장 웨이퍼. 공정 실행 시간은 Wafer 실행 한 건 단위로 기록된다.

**설비 방문** (`visitId`):
Wafer 한 장이 설비에 한 번 들어와서 나갈 때까지. 같은 Wafer가 다시 들어오면 다른 설비 방문이다. 그 안에서 Module 하나에 머문 동안은 **Module 체류**라고 한다([MCC 메뉴 명세](menus/mars/mcc/docs/mcc.md#wafer-연결의-뜻)).
_Avoid_: 방문만 단독으로 — 화면 방문(`ScreenVisit`)과 섞인다.

**Layer** (Process Layer):
한 PPID 안에서 L1 Process가 나올 때마다 순서대로 증가하는 공정 층. PostProcess 같은 다른 L1은 Layer를 올리지 않는다(#2496 소유자 결정). 한 Layer에서는 Recipe 하나가 실행된다고 보지만 아직 확인하지 않았다(#2694).
_Avoid_: 레이어 — 화면 겹침 층(«페이지 조건 레이어»)과 섞인다. 공정 층은 라틴 문자 Layer로 쓴다.

**Step** (`StepNo` + `StepSeq`):
Recipe 안의 PRC 실행 단계(L2). 식별 키는 StepNo와 StepSeq의 조합이다. StepSeq는 «.»으로 구분한 계층 문자열이라 정수로 정렬하지 않는다. null StepNo를 임의 값으로 채우지 않는다(#2496). 라우팅 단위인 Operation과 다르다.

**Recipe** (`prc_name`):
PRC 로그의 `RecipeId`에 대응하는 값 — Lot이 특정 Module/Slot에서 진행하는 PRC 단계의 레시피다. 설비 자체의 고정 속성이 아니라 Lot(그리고 그 안의 PRC 단계)마다 달라질 수 있다. 지표 산출과 분석 모두에서 가장 많이 쓰이는 1급 분류 축이다.

### 제품 라우팅

**Operation**:
제품(웨이퍼)이 처음부터 끝까지 거쳐야 하는 라우팅상의 작업 단위(순서 있음). 이 정보는 파서 로그에 없으며 **외부 시스템에서 공급받는다**(Lot 참고). PPID 및 PRC 실행 단계와 구별되는 라우팅 개념이다.
_Avoid_: Step — PRC 로그의 기존 Step/StepNo/StepSeq(공정 실행 계층)와 이름이 겹쳐 혼동되므로 Operation으로 통일한다(임시 명명, 최종 확정 전).

**PPID**:
LEH 로그의 `FlowId` 필드 값 — 하나의 Operation을 수행하는 방법(레시피 흐름) 하나. PPID 한 개는 여러 Recipe로 구성되며, 같은 Recipe가 여러 PPID에서 재사용될 수 있다(PPID:Recipe = N:M).
_Avoid_: FlowId — 파서(`context_recognized_parser`) 쪽 raw 필드명이며, 플랫폼에서는 PPID로 통일.

### 플랫폼 구성

위계는 플랫폼 → 업무 시스템 → 메뉴 그룹 → 메뉴 → 메뉴 화면이다. 어느 업무 시스템에도 속하지 않는 것은 플랫폼 메뉴다.

**플랫폼**:
업무 시스템들이 얹히는 공통 기반. 셸·Kernel·공통 컴포넌트·차트 계약·페이지 유형·메뉴 간 연결을 제공하고, 업무 화면 자체는 소유하지 않는다.
_Avoid_: 포털, 앱 — 앱은 이 플랫폼을 조립해 띄우는 단위(`apps/*`)다.

**플랫폼 기능** (platform feature):
플랫폼이 공통으로 제공하는 VOC·설문·Task·Finding·관리 같은 사용자 기능. SDK 위에서 동작하는 Consumer이며 업무 시스템 메뉴와 구별한다([ADR-0097](docs/adr/0097-platform-features-and-role-based-names.md)). 메뉴 조립 패키지는 한 단계 `platform/<feature>/`에 두고 업무 시스템 메뉴는 두 단계 `menus/<system>/<group>/`에 둔다. 공간은 폴더가 아니라 `GROUPS`가 정한다.
_Avoid_: FeedbackOps, 피드백 운영 — 과거 제품·업무 시스템 이름이다.

**Kernel** (`@ap/kernel`):
메뉴를 모르는 플랫폼 런타임 — Registry, 분석 Context, 딥링크·URL, 권한·Scope, 감사를 맡는다.
_Avoid_: 플랫폼 — 플랫폼 전체와 섞인다.

**셸** (App Shell, `@ap/shell`):
모든 메뉴 화면을 감싸는 플랫폼 틀. 레일, 사이드바, Context 바, 상세 패널 자리를 그린다.

**SDK**:
업무 시스템과 제품이 받아 쓰는 플랫폼 공개 패키지 묶음(`@ap/contracts`·`@ap/ui`·`@ap/kernel`·`@ap/components`·`@ap/shell`). 하나의 묶음 버전으로 릴리스한다([ADR-0043](docs/adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md), [ADR-0044](docs/adr/0044-sdk-source-in-platform-repo-released-separately.md)).

**AP DevKit**:
에이전트가 플랫폼 SDK의 공개 기능을 찾고 조합·검사할 때 쓰는 개발 도구 묶음. 지금은 SDK 소비자 스킬과 의도어 표다.

**SDK 소비자 스킬** (`ap-sdk-consumer`):
플랫폼 SDK를 쓰는 메뉴 코드를 작성·검사하는 에이전트용 작업 지침.

**의도어 표**:
필요한 기능을 가리키는 말을 공개 SDK 부품과 계약 절에 잇는, 손으로 쓴 표. SDK 소비자 스킬의 일부다.

**SDK 카탈로그**:
특정 SDK 버전의 공개 기능과 그 사용 계약·예제를 생성한 목록. 구현하지 않았다(ADR-0131 Deferred). 페이지 유형 Catalog, 규칙 카탈로그, 모델 카탈로그와 다른 개념이다.
_Avoid_: 카탈로그(이 SDK 목록의 단독 명칭으로 쓸 때)

**업무 시스템** (코드 이름 `Space`):
플랫폼 위에 올라가는 독립된 업무 단위. 자기 메뉴 그룹·메뉴·업무 객체와 진입 권한을 소유하고, 다른 시스템의 객체를 흡수하지 않는다. 지금 등록된 것은 MARS·CLAS(생산성 분석), BRAVO(지표관리), 도구(설비 Top View), 표준 로그 개발, 업무 흐름, 운영 콘솔이다. 개선 실행 공간은 2026-11-04에 접었다(ADR-0106 개정 2). VOC·설문·Task·Finding은 플랫폼 기능이고, 담당자 처리 화면은 `업무 흐름`, 플랫폼 관리는 `운영 콘솔`에 있다([ADR-0097](docs/adr/0097-platform-features-and-role-based-names.md), [ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md)).
CLAS는 약어 그대로 쓰고 영어 풀이 이름은 쓰지 않는다(어차피 바뀔 이름, 사용자 2026-10-27). 메뉴·설명에도 `Equipment operation`·`operation time` 같은 풀이를 두지 않는다. MARS와 CLAS는 지표 정의가 달라 별도 시스템으로 둔다(이 플랫폼의 CLAS에는 견본 메뉴 하나가 있고, 기존 CLAS 화면 이전은 계획).
_Avoid_: 워크스페이스, 공간, 앱, 모듈 — 워크스페이스는 코어 서버의 workspace(테넌트)·작업 영역과, 모듈은 호스트 모듈·설비 Module과 섞인다. 화면 문구는 `업무 시스템`(짧게 `시스템`)이고, `Space`는 코드 이름으로만 쓴다. 화면의 `시스템`은 Managed System도 함께 뜻한다(셀프 등록으로 업무 시스템마다 같은 이름의 Managed System이 생긴다, [ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md) 결정 6).

**업무 흐름** (공간 id `flow`):
담당자가 VOC 처리·분류·Finding·Task·설문 운영과 기능 설정(시스템·Analytics Area·흐름 정책)을 하는 업무 시스템. 제품 이름이 아니라 역할로 묶은 공간이며, 모든 사용자가 쓰는 VOC·설문·공지 화면은 공간 없는 직속 메뉴에 있다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md)).
_Avoid_: 피드백 운영, FeedbackOps, 운영 콘솔 — 운영 콘솔은 플랫폼 관리만 한다.

**운영 콘솔** (공간 id `operations`):
플랫폼 관리 업무 시스템. 권한 요청 검토·부여 목록, 업무 시스템과 시스템 연결 상태, 권한·역할 조회, 감사, 사용 현황, Registry를 둔다. 기능 처리 화면은 업무 흐름에 있다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md)).

**메뉴 그룹** (`GroupDef`):
업무 시스템 사이드바의 한 묶음이자 레일의 섹션 하나(예: MARS의 생산성 분석·설비관리·기준정보관리). 업무 시스템 소속은 메뉴 그룹에 걸리고, 메뉴는 그룹만 고른다. 메뉴 패키지 하나가 그룹 하나를 소유한다.
_Avoid_: 그룹(단독) — 설비 그룹·PRC 그룹·StGroup·작업 영역의 묶음과 섞인다.

**열 묶음** (column group):
표의 여러 열 위에 공통 이름을 붙이는 다단 헤더. 개발자가 `PlatformColumn.columnGroup`의 바깥→안쪽 id 경로와 표의 `columnGroups` 문구 사전으로 선언하거나, 편집 옵션이 켜진 표의 «컬럼» 팝오버에서 사용자가 만든다. 사용자는 선언 묶음도 편집할 수 있고 «기본값으로»는 선언 묶음으로 돌아간다([ADR-0166](docs/adr/0166-table-column-groups.md), [ADR-0167](docs/adr/0167-editable-column-groups.md)). 행 그룹(서버가 행을 묶고 소계를 제공, ADR-0104), 메뉴 그룹, 권한 그룹과 다르다.
_Avoid_: 그룹(단독), 행 그룹(열 헤더를 말할 때).

**묶음 넘김** (in-group pan):
폭을 선언한 최상위 열 묶음 안에서 넘치는 구성 열의 헤더·본문·소계를 함께 가로로 넘겨 보는 동작. 끌기·Shift+휠·헤더의 ←/→·Home/End로 조작한다. 열 순서·저장 폭·내보내기는 바뀌지 않으며 넘김 위치는 저장하지 않는다([ADR-0166](docs/adr/0166-table-column-groups.md)).

**`compact` 표 틀** (`PlatformDataTable.compact`, `compactDescription`):
작은 보조 표에서 제목·결과 수·`⋯`(«표 설정» / `Table settings`)를 한 띠에 모으고 이동할 페이지가 없으면 페이지 이동 줄을 숨기는 선택 표 틀 옵션(#3738, [Components §15](docs/contract/components/15-01-static-table-selection.md#15-platform-data-table-contract)). 기본값은 꺼짐(`false`)이다. 사용자 표 행 높이 설정인 `표 크기: 작게`, 72px 아이콘 동작 열인 `rowAction(..., { compact })`, 상태 카드의 `StateProps.compact`와 구별한다.

**트리 행렬** (`TreeMatrix`):
계층형 행과 평면 열이 만나는 셀 단위 비교 표면. 행과 열의 업무 의미 및 비교 판정은 사용하는 메뉴가 정한다([ADR-0169](docs/adr/0169-tree-matrix.md)).

**메뉴** (manifest, `MenuEntry`):
Registry에 등록된 진입점 하나. manifest에서 경로·권한·Context 지원 방식·페이지 유형을 선언하고 메뉴 화면 하나를 연다. 공간 메뉴의 manifest 경로는 별칭이 될 수 있고 Registry의 `path`는 정규 경로다([06 §6.4](docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)). 화면이 아직 없는 메뉴는 **예정 메뉴**로, 사이드바에 `예정`으로 보이고 열리지 않는다.

**권한 미선언 메뉴** (`undeclaredMenus`, 진단 필드 `undeclaredMenuPermissions`):
메뉴가 요구하는 권한이 서버 권한 선언에 없어서 아무에게도 열리지 않는 메뉴. 메뉴가 권한을 선언하지 않았다는 뜻이 아니며 누구에게도 열리지 않는다(닫힌 쪽). 운영자(`console:access`)에게만 사이드바의 제자리에 회색 행으로 보인다([셸 슬롯 `undeclaredMenus`](docs/contract/layout.md)). 화면 라벨 «권한 미선언»은 그대로 둔다.
_Avoid_: 권한 없는 메뉴 — 사용자에게 권한이 없는 메뉴와 섞인다.

**정규 경로** (canonical path):
Registry가 메뉴의 대표 주소로 제공하는 경로([06 §6.4](docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)).

**별칭** (alias):
같은 메뉴로 들어오는 이전 경로([06 §6.4](docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)).

**플랫폼 홈** (platform home):
앱이 Registry에 지정하는 공간 없는 홈 메뉴([06 §6.4](docs/contract/kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)).

**Context 지원 방식** (`Capability`):
메뉴가 분석 Context 키마다 선언하는 쓰임 — 적용(`apply`, 조회 조건으로 씀), 참조만(`reference`, 보이고 이어지지만 조회에 안 씀), 미사용(`unsupported`, 보존만 함).
_Avoid_: Capability(단독), Context Capability — 공정 능력(StGroup)·기능 권한 어휘와 섞인다.

**페이지 유형** (Page Archetype, `pageType`):
메뉴 화면이 따르는 배치 틀 다섯 — Overview, Analysis Workspace, Management, Catalog, Workflow([06 §12](docs/contract/platform-ui-contract.md)).
_Avoid_: 템플릿.

**플랫폼 메뉴** (`space: null`):
어느 업무 시스템에도 속하지 않고 자기 권한으로만 열리는 메뉴 — 홈, 알림, 내 VOC, 내 Task, 응답 설문, 권한 요청, 공지(`내 활동`은 알림 → 내 VOC → 내 Task → 응답 설문 → 권한 요청, [ADR-0100](docs/adr/0100-feature-navigation-and-independent-access.md)). 전역 화면에서는 사이드바로, 업무 시스템 안에서는 전환기 팝오버로 닿는다([ADR-0070](docs/adr/0070-global-features-platform-menu-and-voc-drawer.md)). 접근 가능한 업무 시스템 수에 들지 않는다.
_Avoid_: 전역 유틸리티 메뉴 — ADR-0028 때의 이름이다.

**레일** (접근 이름 `시스템 레일`):
셸 맨 왼쪽의 세로 띠. 위에서부터 전환기, 현재 업무 시스템의 메뉴 그룹(섹션), 시스템을 바꿔도 그대로인 공통 도구(메뉴 검색·분석 보드·VOC 등록·알림), 도움말·사용자 순이다([15 §3.2](docs/design/multi-workspace-ui.md)). 전역 화면에서는 섹션 자리에 플랫폼 사이드바를 접고 펴는 `홈` 버튼 하나가 있다. 현재 섹션 버튼은 사이드바를 접고 편다([06 §7](docs/contract/layout/07-application-shell.md#7-application-shell)).
_Avoid_: 앱 레일.

**전환기** (`시스템 및 플랫폼 메뉴`):
레일 맨 위 버튼과 그 팝오버. 위쪽은 플랫폼 메뉴, 아래쪽은 권한 있는 업무 시스템 카드다([ADR-0042](docs/adr/0042-system-switcher-and-system-owned-rail.md), ADR-0070).

**상세 패널** (`DetailDrawer`):
메뉴 화면 오른쪽에 목적지 객체 하나의 상세를 여는 셸 자리. 분석 보드에서는 새 칸의 상세가 이전 칸의 상세를 닫는다.
_Avoid_: 패널(단독) — 작업 영역 패널과 섞인다.

**VOC 등록 드로어**:
레일의 `VOC 등록`으로 여는 오른쪽 도킹 드로어. 지금 화면을 떠나지 않고 VOC를 쓴다([ADR-0070](docs/adr/0070-global-features-platform-menu-and-voc-drawer.md)).
_Avoid_: VOC 등록 패널 — 상세 패널과 섞인다.

**링크 목적지 선언** (`linkTargets`):
메뉴가 다른 메뉴로 이동하는 연결에서 의존하는 목적지 메뉴 목록. 주 흐름에 반드시 필요한 목적지와 없어도 되는 목적지를 구분하며, 여는 객체를 가리키는 목적지 객체 ID나 접근 권한과는 별개다([06 §22](docs/contract/cross-menu-links.md#22-cross-menu-context-link), [ADR-0158](docs/adr/0158-unregistered-link-destinations-and-declared-link-targets.md)).

**들어오는 연결** (`opensObject` · `objectLinks` · `ObjectLinks`):
목적지 메뉴가 «이 객체 종류의 ID 하나를 받아 연다»고 선언하고(`opensObject`), 출발 화면이 그 종류·ID로 열 수 있는 메뉴 목록을 얻는 연결. 화면 문구는 «다른 화면에서 열기»다. 목적지 객체 ID와 분석 Context를 따로 넘기는 06 §22 규칙을 그대로 따른다([ADR-0162](docs/adr/0162-inbound-links-destination-declares-object-kinds.md)).
_Avoid_: inbound 링크(단독) — 외부 URL을 플랫폼 경로로 바꾸는 `platform-inbound-link` codec과 섞인다.

**객체 종류 (object kind)**:
같은 ID 공간을 가진 객체를 가리키는 공통 이름. `subjectPageKeys`·`opensObject`·`subjectLinks`, 개선 아이템 `Target['kind']`, 감사 `target.type`이 공유한다. 알려진 분석 대상은 `equipment` = 모든 site에서 유일한 EquipmentID, `metric` = 지표 정의 ID(버전과 별도), `process` = 현재 Scope의 room_name, `lot` = 현재 Scope의 Lot ID다. 기능·감사는 자체 객체 종류도 쓴다. 닫힌 enum이 아니며 메뉴 저자가 의미를 책임진다. 시스템 로컬 식별자는 플랫폼 공통 종류를 재사용하지 않고 `clasEquipment`처럼 한정한다. [06 §22](docs/contract/cross-menu-links.md#22-cross-menu-context-link).

**목적지 객체 ID**:
메뉴 간 이동이나 상세 패널에서 열 객체 하나를 가리키는 ID(예: Occurrence, EquipmentID). 단독 `목적지`는 이동할 화면을 뜻하고, 객체는 늘 `목적지 객체 ID`로 쓴다. 분석 Context와 따로 전달하고, 그 값으로 분석 Context를 추정하지 않는다([06 §22](docs/contract/platform-ui-contract.md)).

**호스트 모듈** (`ModuleManifest`):
플랫폼 밖 제품이 자기 메뉴 그룹·메뉴 화면을 가지고 플랫폼에 올라오는 단위. 플랫폼(호스트)이 주는 기능만 쓴다([ADR-0053](docs/adr/0053-host-module-contract-v1.md)).
_Avoid_: 모듈(단독) — 설비 Module/Slot과 섞인다. 업무 시스템을 모듈이라 부르지 않는다.
SDK(`@ap/kernel`·`@ap/components`)를 쓰는 사내 메뉴는 호스트 모듈이 아니라 `저장소 밖 메뉴 패키지`다.

**저장소 밖 메뉴 패키지**:
사내 조립 저장소가 SDK로 만들어 이 플랫폼에 올리는 메뉴 패키지. 이 저장소의 `menus/*/*`와 같은 규칙을 따르고 저장소 밖에 있다는 점만 다르다([ADR-0142](docs/adr/0142-out-of-repo-menu-package-and-host-module-split.md), [platform-packages.md §3](docs/integration/platform-packages.md) 규칙 11). 자체 UI 제품이 올리는 `호스트 모듈`과 용도로 나뉜다.
_Avoid_: 플러그인, 확장 모듈 — 보류된 Plugin SDK·System Extension 후보 이름과 호스트 모듈에 섞인다.

**Host 조립 함수**:
도메인을 모르는 채로 주입된 registry 선언, 어댑터 조립, slot, 축을 받아 띄울 수 있는 앱을 마운트하는 함수. `@ap/app-host`의 `startAppHost`이며 공개 앱 `apps/platform-web`과 조립 저장소가 부른다([Host 조립 계약](docs/design/host-entry-contract.md) §3). 셸·앱만 import하는 `@ap/kernel/host` 진입점이나 호스트 모듈과 다른 것이다.
_Avoid_: Host 진입점 — `@ap/kernel/host`(ADR-0076)와 섞인다.

**메뉴 선언 스냅샷**:
앱 빌드가 낸, 메뉴·엔드포인트·동작 선언을 고정한 산출물. 코어 서버가 배포 선언 묶음과 대조하는 기준이며, 상류 대상·접속 정보·Scope 카탈로그를 담는 배포 선언 묶음과 구별한다([ADR-0156](docs/adr/0156-core-server-checks-the-bundle-against-a-built-menu-snapshot.md)).

**조립 저장소**:
메뉴 패키지와 합성 핸들러를 모아 Host로 플랫폼을 띄우는, 이 저장소 밖의 사내 저장소. 사내 도메인 의미는 여기가 소유한다([ADR-0141](docs/adr/0141-in-house-assembly-in-separate-repository.md)).
_Avoid_: 포크 — 공개 파일을 고치는 안(ADR-0141 기각 B)과 섞인다.

**전달기**:
코어 서버(Fastify)가 소유자 표를 보고 menu-query 같은 요청을 envelope를 말하는 상류(기본 상류 또는 envelope 상류 대상)로 넘기는 구성요소. 등록된 id인지만 판정하고 outcome을 만들거나 응답 본문을 고치지 않는다. 코어가 행을 읽어 outcome을 만드는 경로는 **연결기**다([ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md))([ADR-0095](docs/adr/0095-dual-backend-fastify-core-fastapi-analytics.md) 결정 2). 브라우저는 상류를 직접 부르지 않는다. menu-query 전달의 범위는 [ADR-0148](docs/adr/0148-minimal-forwarder-and-identity-token.md).
_Avoid_: 프록시, 게이트웨이 — 앞단(nginx) 경로 라우팅과 섞인다.

**신원 토큰** (`X-Internal-Identity`):
코어 서버가 전달할 때마다 서명해 싣는 30초짜리 내부 토큰. 확정 claim은 `sub`·`wid`·`sv`·`cid`이고 상류는 만들 수 없다([ADR-0095](docs/adr/0095-dual-backend-fastify-core-fastapi-analytics.md) 결정 5). 사람이 아닌 호출자의 API 토큰([ADR-0116](docs/adr/0116-platform-api-tokens-personal-and-service.md))과 다르다.
_Avoid_: 세션 토큰, API 토큰

**scope.read**:
site·room 데이터 읽기 부여를 운반하는 capability. 메뉴 권한이 아니며 플랫폼 부여 표에 site 또는 site_room 종류로 저장한다. Admin도 이 부여가 있어야 데이터를 본다([ADR-0154](docs/adr/0154-site-and-room-grants-are-platform-owned.md)).

**선언 capability (Declared capability)** (`ext.<모듈>.<동작>`):
배포 설정 묶음이 `capabilities`에 선언한 capability. 서버의 capability 어휘는 «플랫폼 ∪ 선언»이고, 기본은 `workspace` 범위로 신청·부여되며 `grantScope: 'site_room'`을 고르면 Site·공정 단위로 부여한다(메뉴는 열지 못함). 메타를 비우면 가장 닫힌 기본값(민감, Admin 우회 없음, 세션 전용, `workspace`, Admin·Developer만)을 받는다. 선언은 부여가 아니다([ADR-0157](docs/adr/0157-bundle-declares-menu-capabilities.md), [ADR-0192](docs/adr/0192-site-room-grant-scope-for-capabilities.md)).
_Avoid_: 커스텀 권한, 사내 capability

**Scope 카탈로그 (Scope catalog)** (`scopeCatalog`):
배포 설정 묶음이 내는 `{ site, label, rooms }` 목록. 부여·신청할 수 있는 site·room과 표시 순서의 원본이며 배포의 모든 workspace가 공유한다. 카탈로그만으로 접근을 부여하지 않는다([ADR-0154](docs/adr/0154-site-and-room-grants-are-platform-owned.md)).

**Site 전체 보증** (`timeDomainAssertions`):
지정된 유효 구간에 Site의 모든 설비가 같은 시간 기준으로 기록된다는 배포의 선언. 여러 설비를 한 시간축으로 병합할 때 서버가 사용하는 증명이다([ADR-0172](docs/adr/0172-site-wide-time-domain-guarantee.md)).

**막힌 자리 (blocked place)**:
메뉴·Scope·room 또는 조회 권한이 없어 사용자가 진행하지 못한 자리. 그 대상이 미리 채워진 권한 신청으로 이어진다. 진입과 대상 규칙은 [셸 슬롯 계약](docs/contract/layout/08-00-shell-slots.md#8-shell-slots)을 따르고 메뉴 거부 자리의 남은 범위는 [백로그](.planning/backlog.md)에 기록한다([ADR-0154](docs/adr/0154-site-and-room-grants-are-platform-owned.md)).
- **막힘 카드** (`PermissionBlockedPanel layout="card"`): 막힌 자리를 보여 주는 공용 카드. 잠금 아이콘·설명과 요청 또는 상태 버튼, 홈 버튼을 한 줄에 둔다([컴포넌트 계약](docs/contract/components.md)). _Avoid_: 거부 카드, denial card.
- **목록 막힘 카드** (`ScopedListDenialCard`): 목록 읽기가 거부된 화면에서 목록 조작 대신 홀로 남는 막힘 카드. Findings·Evidence·VOC Clusters·Task 목록·Task 보드·마일스톤과 연동 대시보드의 복구 큐가 쓴다([화면 경로·배치](packages/feature/screens/docs/routes-and-layout.md)).

**신청 가능 site** (`requestableScopes`):
Scope 카탈로그에 있고 사용자에게 부여된 room이 없는 site. 플랫폼 부여 표가 원천일 때 세션의 별도 선택 필드로 내며 `{ id, label, totalRooms }`만 담는다. 부여된 site를 나열하는 `scopes`와 겹치지 않는다([ADR-0154](docs/adr/0154-site-and-room-grants-are-platform-owned.md)).

**Scope resolver**:
요청한 행위자에게 허용된 site·room 집합을 내는, 서버 조립 때 주입하는 구성요소. 없으면 `requiresScope`·`mergeTimeDomain` 엔드포인트 등록이 거부된다([ADR-0147](docs/adr/0147-scope-grants-come-from-an-injected-resolver.md)). 메뉴 권한 판정기 `PlatformPermissionResolver`와 다르다.
_Avoid_: 권한 해석기 — 메뉴 권한 판정기와 섞인다.

**상류 대상** (`targets`):
코어 서버가 menu-query 데이터나 Scope 부여를 읽으러 가는 기존 시스템 하나로, 선언 묶음에 id와 종류(`http`·`sql`)로 선언한다. 어느 대상이 어느 Site·room_name을 답하는지는 엔드포인트의 라우팅이 정한다(N:M, [ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md)). 지식 항목의 **Subject (대상)**, Rule의 **대상 범위**와 다르다.
_Avoid_: 대상(단독), 백엔드, 상류 서버 — 대상 하나가 서버 여러 대(복제본)일 수 있다.

**연결기**:
상류 대상을 선언된 요청·응답 변환(`http` mapped)이나 SQL 문장·프로시저(`sql`)로 읽는 코어 서버의 범용 구성요소. 전달기와 달리 행을 읽고 outcome을 코어가 만든다. 사내 코드가 아니라 선언으로만 움직인다([ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md)).
_Avoid_: 어댑터 — 서버 어댑터(`PlatformAdapter`)와 섞인다. 전달기 — 응답을 고치지 않는 구성요소다.

**Scope 집행 방식** (`scopeCheck`):
코어가 응답을 만드는 Scope 엔드포인트가 원본 행이 부여 밖으로 새지 않게 하는 방식. `verify-rows`(대상이 거르고 코어가 확인, 벗어나면 응답 전체 실패), `drop-rows`(코어가 범위 밖 행을 버림), `resolve-keys`(본 호출 전에 요청 키를 site·room_name으로 풀어 확인) 중 하나다([ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md) 결정 6). 열 필터 `filters`와 다르다.

**사내 데이터 서버**:
사내 분석 데이터를 코어 서버 전달기 뒤에서 06 §19 envelope로 답하는 서버. 선택이다 — 기존 시스템에는 연결기로 직접 붙는다([ADR-0153](docs/adr/0153-upstream-target-routing-and-declared-connectors.md)). ADR-0095의 FastAPI 분석 서버이며 골격·합성 핸들러·적합성 검사는 이 저장소, 실제 핸들러는 사내가 소유한다.
_Avoid_: 분석 데이터 서버, 내부 데이터 서버

**서버 어댑터** (`PlatformAdapter`):
플랫폼이 서버와 주고받는 계약 함수 묶음. 앱이 mock이나 실서버 구현을 주입하고, Kernel·셸·메뉴는 구현을 모른다.
_Avoid_: 서버 포트, API(단독) — 포트는 네트워크 포트와, API는 서버의 HTTP 엔드포인트와 섞인다.

**응답 봉투** (envelope):
조회 응답이 데이터와 함께 싣는 공통 겉 — 결과 상태(`outcome`: 정상·빈 결과·오류·권한 없음·너무 큼·시간 초과), 판정(`assessments`), Data Trust([06 §18–19](docs/contract/components/18-data-trust.md#18-data-trust-contract)).

**반입 묶음**:
사내 조립에 쓰는 승인된 SDK 버전의 시작 키트와 설치 재료. 구성은 [승인 릴리스 반입 묶음](docs/integration/approved-release-bundle.md), 코어 서버 이미지 릴리스 단위는 [ADR-0177](docs/adr/0177-core-server-release-unit-image-tarballs.md)이 정의한다.

**적합성 묶음**:
같은 공개 플랫폼 계약을 합성 어댑터와 실어댑터에 적용하는 [검사 묶음](docs/integration/real-server-checklist.md#4-적합성-묶음으로-확인하기). 사내 기대값과 상태 보고는 SDK 릴리스 태그에 묶는다([환류 절차](docs/integration/upstream-feedback-procedure.md)).

### 업무 시스템과 협업

VOC·Task·설문·알림의 정의와 관계는 이 용어집의 기능 도메인 절이 원본이다.

**Managed System**:
플랫폼이 피드백과 개선 작업을 추적하는 사내 시스템 하나. 업무 시스템은 Managed System 하나에 연결될 수 있지만 같은 개념이 아니다 — 업무 시스템 둘이 같은 Managed System을 가리킬 수 있고, 연결은 기본값과 이동에만 쓰이며 권한을 주지 않는다([ADR-0068](docs/adr/0068-permission-scope-and-business-system-link.md)). Scope(room_name)와도 다르다. 화면 이름은 `시스템`이다(코드·API는 `Managed System`). 업무 시스템 선언의 `feedbackTracking`이 켜진 업무 시스템은 같은 키의 Managed System을 서버가 스스로 등록하고, 플랫폼 밖 사내 시스템은 손으로 등록해 `플랫폼 밖` 표시를 단다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md) 결정 5).
_Avoid_: Customer system, external service, 추적 대상

**「플랫폼」 시스템**:
플랫폼 자체에 대한 피드백을 받는 Managed System. 늘 하나 있고 업무 시스템이 아니라 공간 연결이 없으며 보관할 수 없다. 셸·홈·공지·내 활동처럼 공간 없는 화면에서 등록한 VOC의 기본 시스템이고, 그 VOC의 공개 부분은 로그인 전원에게 보인다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md) 결정 3·5).

**VOC 공개 열람** (`voc.read_public`):
VOC의 공개 부분을 읽는 권한. 공개 필드와 첨부 범위는 [VOC API의 공개 열람 계약](docs/architecture/platform-api/api/voc.md#voc-public-read-adr-0110-decision-3-1288-g)을 따른다. 신고자 답글과 그 첨부는 공개 부분에 포함하지 않는다. 시스템 단위로 부여하고, 내부 부분(내부 메모·분류 상태·심각도·담당 배정·Cluster·연결 객체)은 주지 않는다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md) 결정 3).
_Avoid_: 전체 공개 — 범위 없이 모두에게 여는 안은 채택하지 않았다.

**전체 협업 허브** (폐기된 화면 문구 `FeedbackOps 전체`):
여러 Managed System의 협업 기능을 묶던 이전 진입점. 현재 처리 기능은 업무 흐름에, 플랫폼 관리는 운영 콘솔에, 개인 기능은 전역 내 활동과 플랫폼 메뉴에 배치된다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md)). 별도 저장소나 권한 경계가 아니다.

**피드백 운영** (폐기된 업무 시스템 이름):
FeedbackOps의 운영 화면(수신함·Triage·Finding·Task·설문 관리·설정 등)을 올릴 업무 시스템으로 계획했으나 만들지 않는다. 그 화면들은 역할로 묶은 `업무 흐름` 공간에 있다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md)). 모든 사용자가 쓰는 VOC 등록·내 VOC·설문 응답은 여기가 아니라 플랫폼 메뉴와 레일이다.

**발행** (지표 버전·지식 Item·모델 명세·분석 데이터셋, en `Released`):
버전이 있는 산출물 하나를 사용자가 기본으로 쓰는 판으로 공개하는 것. 지표 버전은 BRAVO가, 지식 Item과 모델 명세 Revision은 로그 지식 허브가 소유한다. 분석 데이터셋은 데이터 책임자가 발행한다([ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)). 토큰으로 못 하는 고위험 동작 목록은 단어가 아니라 capability 이름으로 적는다([ADR-0116](docs/adr/0116-platform-api-tokens-personal-and-service.md) 결정 4).
_Avoid_: 게시, Published — 같은 동작을 두 이름으로 부르지 않는다(사용자 2026-10-23, 2026-10-27 `발행`/`Released`로 통일, 2026-11-07 지식 Item·모델 명세로 넓힘, 데이터 자산 허브의 표 버전도 같은 `발행`). 다른 동작은 다른 이름을 쓴다: Saved View를 공식 단계로 올리는 `공식 등록 신청`(승인·회수 포함)과 VOC의 `답변 공개`(소유자 2026-11-08). 공지의 «게시기간»은 아직 정하지 않았다.

**과제** (Quest):
BRAVO가 발행한 이상 현상 하나. MARS·CLAS에서 그 원인을 찾고, 그 아래 개선 아이템을 모은 뒤 효과를 확인하고 닫는다. 화면·문서 표기는 `과제(Quest)`이며 `과제`와 `Quest`는 같은 객체다([ADR-0106](docs/adr/0106-improvement-task-is-quest.md) 결정 5). BRAVO가 소유한다([ADR-0106 개정 2](docs/adr/0106-improvement-task-is-quest.md#개정-2-2026-11-04-1323-개선-아이템은-플랫폼-db-개선-실행-공간은-접는다), 소유자 2026-11-04).
_Avoid_: Task, Finding, 개발 건 — 각각 Managed System 내부 실행 작업, VOC·설문 근거, 로그 개발 단위로 다른 객체다. «과제» 단독은 Quest 전용이다.

**개선 아이템**:
분석으로 추론한 문제 하나와 그 조치·조치일·상태를 담은 기록. 과제(Quest) 연결은 선택이며, 분석 출처나 대상 설비·공정 중 하나를 갖는다([ADR-0106 개정 2](docs/adr/0106-improvement-task-is-quest.md#개정-2-2026-11-04-1323-개선-아이템은-플랫폼-db-개선-실행-공간은-접는다)).

**문제 기록** (open):
문제를 남겼으며 아직 조치를 시작하지 않은 개선 아이템 상태.

**조치 중** (in_progress):
기록한 조치를 수행하는 개선 아이템 상태.

**조치 완료** (done):
조치와 조치일을 기록했으며 효과 확인을 기다리는 개선 아이템 상태.

**효과 확인됨** (verified):
조치의 효과를 판단하고 결과를 남긴 개선 아이템 상태. 결과는 효과 있음·효과 없음·판단 보류 중 하나다.

**취소** (dropped, 개선 아이템):
더 진행하지 않기로 하고 사유를 남긴 개선 아이템 상태.

**다시 열기** (reopen, 개선 아이템):
조치 완료·효과 확인됨·취소 상태를 각각 조치 중·조치 완료·문제 기록으로 되돌리는 동작. 되돌리는 사유를 남긴다.

**효과 있음 / 효과 없음 / 판단 보류** (effective / ineffective / inconclusive):
개선 아이템의 조치 효과에 대한 세 가지 판단. 각각 개선을 확인함·개선을 확인하지 못함·아직 판단할 수 없음을 뜻한다.

**효과 확인**:
개선 아이템의 조치일을 기준으로 조치 전후 두 기간을 같은 화면에서 비교하는 것. SDK의 범용 기준일 전후 비교 조각을 쓴다([ADR-0106](docs/adr/0106-improvement-task-is-quest.md), 구현 #1243).

**PI** (Process Innovation):
업무 시스템을 플랫폼으로 옮기며 하는 메뉴 설계 작업. 옮기며 찾은 문제·개선점을 여기에 넣는다(사용자 2026-11-02).

**i-MAP**:
이 플랫폼의 이름. 목표는 생산성 분석을 하나로 합친 통합 시스템이다. 지금(1단계)은 MARS·CLAS·BRAVO가 같이 쓰는 공통 바탕(화면 틀·부품·규칙)이고, 장기적으로 데이터·서버·메뉴까지 하나로 모아 시스템 구분 없이 분석 순서대로 메뉴를 묶는다(소유자 2026-11-06, 장기 방향은 [backlog](.planning/backlog.md)에 «구현 안 함»). 발표 자료와 소개 페이지에서 쓰는 이름이다.
_Avoid_: 네 번째 업무 시스템으로 부르지 않는다 — 1단계에서는 세 시스템이 그대로 있고 i-MAP은 그들이 올라가는 자리다.

**EES**:
MARS가 지금 탑재된 설치형 프로그램. 지원 종료가 예정돼 있어 MARS를 먼저 플랫폼에 연결하는 이유다(소유자 발표 자료 v0.26.1, 2026-11-04). CLAS·BRAVO는 독립 웹이다.
_Avoid_: 업무 시스템이라 부르지 않는다 — MARS가 업무 시스템이고 EES는 지금 그것을 싣고 있는 프로그램이다.

**VOC 등록** / **신고자**:
VOC를 처음 쓰는 동작은 `등록`이고, 등록한 사람은 `신고자`(Reporter)다. 신고자에게 보이는 담당자의 글은 `담당자 답변`이라 하며 VOC의 Public Update다. 그 글을 신고자에게 보이게 올리는 동작은 `답변 공개`다(소유자 2026-11-08; «게시»·«발행»이 아니다). 신고자가 다시 쓰는 글은 `신고자 답글`(Reporter Reply)이다.
_Avoid_: 접수 — 등록과 같은 동작을 다른 말로 부르지 않는다.

**화면 정보** (`screen_context`):
VOC를 등록할 때 신고자 브라우저가 보낸 화면 이름·조건 항목·출처를 뺀 경로(`screen_context`, [ADR-0045](docs/adr/0045-feedbackops-entry-link-mapping-and-scope.md#개정-2026-12-28-4694-새-voc의-화면-정보는-따로-저장한다)). 등록할 때 한 번만 저장하며 신고자와 해당 VOC 열람 권한이 있는 담당자에게만 보인다. 신고자 브라우저가 보낸 값이므로 검증된 근거가 아니며, 경로를 열 때는 여는 사람의 권한으로 다시 판단한다.
_Avoid_: `source_context` — `source_context`는 직접 사용·대리 등록 같은 VOC 유입 경로 열거값이다.

### 분석 조건과 분석 보드

**분석 Context**:
화면 하나가 따르는 분석 조건 전체 — 기간·Scope·설비 그룹·지표 같은 공통 키의 값. 본 화면에는 하나, 분석 보드에는 칸마다 하나 있다. 목적지 객체 ID와 구분한다.
본 화면의 분석 Context 중 메뉴를 옮겨도 이어지는 공통 키 집합을 **전역 Context**라 한다(URL 전역 키). 보드에서는 칸마다 따로 있으므로 "칸의 분석 Context"라 쓴다.
_Avoid_: 분석 조건(단독) — 메뉴 화면의 페이지 조건과 섞인다.

**주소 상태** (Address State):
메뉴 주소와 그 메뉴에 적용한 조건을 함께 나타내는 서버 저장 상태. 상태 ID로 찾아 연다([ADR-0180](docs/adr/0180-address-bar-state-id.md)).

**상태 주소**:
메뉴 경로와 주소 상태 ID(`?s=`)로 다시 열 수 있는 메뉴 주소. **공유 스냅샷** 링크는 별도의 공유 동작에서 발급되며 발급 시점의 조건을 가리킨다([Kernel §6.4·§11](docs/contract/kernel.md)).

**공유 스냅샷** (`ShareSnapshot`):
짧은 공유 링크가 가리키는 발급 시점의 적용 조건. 메뉴 ID와 v1 경로·쿼리를 보관하며, 열면 받은 사람의 권한으로 다시 조회한다. 이름·레이아웃 등을 저장하는 뷰와 메뉴 요건을 서버에 전달하는 메뉴 선언 스냅샷은 별개다([ADR-0179](docs/adr/0179-share-snapshot-port.md)).

**조건 세트**:
메뉴 사이에서 재사용할 수 있도록 조회 조건을 담는 저장된 뷰. [Kernel §21.1](docs/contract/kernel/21-01-save-unit.md)

**메뉴 뷰**:
한 메뉴에서 다시 열 수 있도록 적용 조건과 지원하는 화면 상태를 담는 저장된 뷰. [Kernel §21.1](docs/contract/kernel/21-01-save-unit.md)

**공유 그룹** (저장된 뷰 공유 대상):
저장된 뷰를 공유받는 사람 묶음. 사용자가 만들고 멤버를 관리하며, 멤버십은 뷰 객체 접근만 주고 메뉴·Scope 권한은 주지 않는다([06 §21.2](docs/contract/kernel/21-02-ownership-sharing.md#212-소유공유-decided), [ADR-0099](docs/adr/0099-server-saved-view-persistence.md)). 조직 팀(인사/SSO 원천)과 같은 계약이다. 코드의 종류 값은 `ViewGroup.kind: 'custom'`이며 커스텀 조회 그룹의 `customGroup`·`custom-group`과 다르다.
_Avoid_: 커스텀 그룹 — 이 묶음의 옛 이름이다. 커스텀 조회 그룹 — 조회 조건에서 고른 대상 묶음이다(«공정 범위와 설비 그룹»). 공유 그룹은 사람을 묶고, 커스텀 조회 그룹은 조회 대상을 묶는다.

**분석 선택** (차트 선택):
사용자가 차트나 표에서 고른 값 묶음(예: 설비 두 대)이나 범위(예: 14:00–16:00). 패널이 선언한 출력 키로 페이지 키가 되어 URL에 실리고, 연결된 패널의 입력이 된다. 행 묶음은 화면 안에서만 유지한다([ADR-0175](docs/adr/0175-chart-selection-feeds-next-analysis.md), [ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).
_Avoid_: Selection — 설비 선택(`selectedEquipmentIds`)이다. 전역 기간과 설비 선택은 분석 선택이 아니라 명시 동작으로만 바뀐다.

**분석 선택 칩** (칩 구역 `AnalysisSelectionChipZone`):
접힌 조회 조건 줄(과 보드 칸)에 현재 분석 선택의 차원과 값을 보여 주는 칩. 선택을 편집하거나 지울 수 있고, ⋯에서 다음 분석 동작을 연다([Components §13](docs/contract/components/13-01-page-condition-layer.md#13-shared-component-layers), [Chart §16](docs/contract/chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)).

**도착 칩**:
다음 메뉴로 전달된 분석 선택을 목적지에서 보여 주는 칩. 표시할 출처는 [메뉴 간 링크 계약](docs/contract/cross-menu-links.md)이 정한다.

**복귀 줄**:
메뉴 본문 맨 위에서 출발 화면으로 돌아가는 링크를 보여 주는 줄([메뉴 간 링크 계약](docs/contract/cross-menu-links.md)).

**실제 이동 기록**:
연속된 주 화면 방문에서 Kernel이 확인한 출발 화면의 기록으로, 복귀 표시의 근거다. 전달된 선택의 출처가 확인되면 도착 칩에도 쓴다([메뉴 간 링크 계약](docs/contract/cross-menu-links.md)).

**화면 방문** (`ScreenVisit`):
한 화면에 한 번 도착해 머무는 기간을 가리키는 불투명 식별자. 주소 소유자가 도착 시마다 새로 발급하고 참조 동등성(`===`)으로만 비교한다. 같은 방문 안의 페이지 편집이나 정규화는 방문을 잇고, 뒤로·앞으로 이동(같은 URL 포함)·메뉴·경로 파라미터·Scope·세대 변경은 새 방문을 연다. `<Activity>`로 숨겨진 동안 `isCurrent()`는 `false`를 반환하며 다시 표시하면 같은 식별자로 돌아온다([§5 화면 상태 구독](docs/contract/kernel/05-05-screen-subscriptions.md)).

**다음 분석** (`nextAnalysis`):
현재 분석 선택에서 이어 갈 동작을 고르는 줄. 차트가 출력을 연결하면 그 패널 아래 줄과 분석 선택 칩의 ⋯에서 조건에 맞는 나누기·새 패널·다른 분석·조건으로를 제공한다([Chart §16](docs/contract/chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)).
_Avoid_: 동작 막대 — #2734 초기 명세의 설명이다.

**분석 데이터셋** (`AnalysisDataset`):
데이터 책임자가 발행한, 사용자 분석 메뉴의 원천 데이터. 데이터 단위, 필드 역할, 허용 집계, 승인된 관계, 버전을 가진다. 서버가 닫힌 질의로만 조회한다([ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md), #1704).
_Avoid_: Dataset(단독) — 검증용 테스트 데이터셋이다(«표준 로그 개발»).

**합성 분석 데이터셋**:
분석 질의와 엔진을 시험하기 위해 가상 값으로 만든 입력이다. 같은 생성기 버전·시드·파라미터면 같은 논리 행을 만들며, 같은 입력으로 여러 엔진의 결과를 비교할 수 있다. [합성 분석 실행 가이드](docs/integration/synthetic-workload.md).

**내 메뉴**:
사용자가 저장한 분석 정의(저장된 뷰 또는 `analysis-menu`)를 사이드바에 올린 내비 자리. Registry 항목이 아니며 원본 메뉴 또는 등록된 분석 메뉴 화면이 그린다. 공식 승인을 거치면 «공식»으로 보인다([ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).
_Avoid_: 사용자 메뉴(Registry 메뉴로 읽힌다).

**패널 인스턴스**:
사용자 분석 메뉴 정의 안의 패널 하나. `source`는 `declared`(코드 패널, 빌린 패널 포함) 또는 `chart`(설정으로 만든 패널)이고, URL 선택 키는 `<인스턴스>.<출력 키>`다([ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).

**기준** (차트 기준, en `Breakdown`, 코드 `ChartBreakdownDeclaration`):
설정으로 만드는 차트를 갈라 보는 범주 차원(예: 설비, 모듈). 막대는 기준 값마다 막대 하나, 선은 기준 값마다 선 하나를 그린다. 메뉴가 `chartFields`에 지표와 함께 선언하고, 사용자는 차트 하나에 지표 하나와 기준 하나를 고른다(소유자 2026-11-25 «ㅇㅋ 추천대로», #2761).
_Avoid_: 나누기 — «다음 분석»에서 한 단계 아래로 드릴하는 동작이다. 분할(`split`) — 저장되는 `ChartConfig`의 필드 이름일 뿐 화면 말이 아니다.
드릴 단계가 결과를 나누는 축은 **나누기 기준**이고, 목표·한계를 그린 선은 **기준선**이다.

**모양** (패널 설정 구역, en `Shape`):
차트 패널 설정의 구역. 초안 종류에 맞는 행만 보이며, 고르면 바로 저장되고 출력은 바꾸지 않는다.

**쌓기** (모양 행, en `Stack`):
선 차트가 기준별 선을 겹쳐 쌓는 선택. 더할 수 없는 지표는 쌓을 수 없다.

**영역 채우기** (모양 행, en `Area fill`):
선 아래를 채울지의 선택. 자동은 차트가 정하고, 끔은 채우지 않으며, 켬은 모든 선을 채운다.

**막대 방향** (모양 행, en `Bar direction`):
막대를 세로 또는 가로로 그리는 선택.

**색 계열** (모양 행, en `Color series`):
막대 지표 하나의 색을 계열 토큰에서 고르는 선택.

**소수 자리** (모양 행, en `Decimal places`):
숫자 서식의 소수 자리. 자동은 차트가 정한다.

**패널 설정** (서랍, en `Panel settings`, 코드 `PanelSettingsDrawer`):
패널 ⋯(머리줄을 공유하는 단일 차트는 «더보기»)의 «패널 설정»으로 여는 오른쪽 서랍. 설정으로 만든 차트 패널은 **매핑**·**모양**·**연결** 구역을, 코드로 만든 패널은 **연결**만 고친다(소유자 2026-11-25 «ㅇㅋ 추천대로», 2026-11-26 시안 A, #2762, [Components](docs/contract/components/13-18-panelsettingsdrawer.md#panelsettingsdrawer-decided)).

**매핑** (패널 설정 구역, en `Mapping`):
차트 패널의 종류를 고르고 칸(**지표**·**기준**)에 필드를 놓는 구역. X축은 종류가 정한다. 칸 줄과 필드 선반에서 누르기·키보드·끌기가 같은 결과를 낸다(소유자 2026-11-26 A안, #2762·#2917).

**연결** (패널 설정 구역, en `Connections`):
패널 입력이 어느 패널 출력을 받는지와 그 **받는 방식**, **따라가기**/**선택 유지**를 고치는 구역. 화면 표기 목록의 «연결»(두 객체 사이에 관계를 맺은 작업)과 다른 구역 이름이다.

**받는 방식** (`use`: 거르기 · 강조만 · 무시, en `Receiving mode`):
패널 입력이 다른 패널의 분석 선택을 쓰는 방법. «거르기»(`filter`)는 결과를 좁히고, «강조만»(`highlight`)은 행을 그대로 두고 표시만 하며, «무시»는 그 입력을 빼고 저장한다. 사용자가 새로 맺는 연결의 처음 값은 «거르기»이고, 거르기 연결만으로 닫히는 순환은 저장 전에 거절한다(소유자 2026-11-25 «ㅇㅋ 추천대로», #2762, [Kernel §21.1](docs/contract/kernel/21-01-save-unit.md#211-저장-단위-decided)).

**종류로 만들기** (패널 추가, en `Create by chart type`):
«패널 추가»에서 차트 종류와 메뉴가 선언한 **지표**·**기준**을 골라 새 차트 패널을 만드는 갈래. 기본 제목은 «지표 · 기준»이다(소유자 2026-11-25 «ㅇㅋ 추천대로», 2026-11-26 시안 A, #2761, [Chart §16](docs/contract/chart/16-05-interaction-by-chart-type.md#종류별-상호작용)).

**지표** (차트 지표, 코드 `ChartMeasureDeclaration`, `ChartConfig.measures`):
설정으로 만드는 차트가 그리는 값. 메뉴가 `chartFields`에 선언하고, 1단계는 차트 하나에 지표 하나다(소유자 2026-11-25 «ㅇㅋ 추천대로», #2761). 버전이 있는 지표(지표 버전)에서 온 값은 **공식 지표** 배지를 단다.

**작은 다중 차트** (`SmallMultiplesGrid`):
설비처럼 많은 대상을 같은 축의 작은 차트 칸으로 나란히 비교하는 격자([Chart §16](docs/contract/chart/16-06-smallmultiplesgrid.md#작은-다중-차트-smallmultiplesgrid), #2740).

**기준선** / **기준 띠** (`referenceMarks`):
직교 축 위에 목표·한계 같은 값을 선이나 구간으로 그린 표시. 차트 **기준**(갈라 보는 차원)이나 드릴의 **나누기 기준**과 다르다([Chart §16](docs/contract/chart.md), #2741).

**차트 조작 목록** (조작 목록, en `Chart action list`):
차트의 휠·끌기·키 조작과 기본 키 묶음(`Ctrl 묶음`·`글자 묶음`), 입력 거부·충돌·핀치 규칙을 한곳에 선언한 내부 목록. `Timeline`은 개인 설정 키 `chartKeys`에서 묶음과 개별 변경을 읽는다. 개인 설정 창의 «차트 조작» 항목이 이 목록을 보이고 바꾸며, 아직 꺼 두었다([Chart §16 (16)](docs/contract/chart/16-16-chart-actions-and-keys.md#차트-조작-목록과-단축키-decided), [ADR-0098](docs/adr/0098-adapter-preferences-people-notices-ports.md)).

**보기 되돌리기** (en `Undo view`):
시간선에서 한 조작이 바꾼 부분만 직전 값으로 되돌리는 조작. 시간과 행을 모두 바꾼 조작은 한 걸음으로 둘 다 되돌린다. 행은 행 높이와 맨 위 행을 함께 기록한다. 단축키와 분석 선택 되돌리기에 키가 전달되는 조건은 [시간선의 고정 조작](docs/contract/chart/16-16-chart-actions-and-keys.md#시간선의-고정-조작과-누른-글자)을 따른다.

**패널 좁히기**:
한 패널이 메뉴 Context 안에서 적용하는 추가 범위 제한. 같은 메뉴의 다른 패널은 각자의 범위를 유지한다([Kernel §21.1](docs/contract/kernel/21-01-save-unit.md#211-저장-단위-decided)).

**따라가기** (`mode: 'follow'`):
패널 인스턴스의 입력이 연결된 출력(`<인스턴스>.<출력 키>`)의 현재 분석 선택을 그대로 읽는 방식. 앞 패널에서 선택을 바꾸면 이 패널도 바뀐다([ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).

**선택 유지** (`mode: 'hold'`):
패널 인스턴스의 입력이 선택 유지를 고른 순간의 분석 선택을 값으로 저장해 두고, 앞 패널의 선택이 바뀌어도 그 값을 계속 읽는 방식. 범위는 그 순간의 절대 시각 `from`/`to`로 저장하며 «최근 N시간» 같은 상대 기간으로 바꾸지 않는다(소유자 2026-11-25 «ㅇㅋ 둘다 추천대로», #2760).
_Avoid_: 붙잡기(옛 이름), 고정 — 단계별 패널 고정(ADR-0165)과 섞인다.

**공식** (메뉴 단계):
내 메뉴나 공유된 정의가 공식 승인을 거쳐 오른 단계. 단계 이름으로만 쓴다(소유자 2026-11-25 «1 ok», #2760 O1).
_Avoid_: 공식(숫자 등급) — 숫자 등급은 «공식 지표»/«탐색 값»으로 쓴다.

**시스템 승인자** (`saved_view.approve`):
해당 공간(업무 시스템)의 활성 `saved_view.approve` 부여를 받아, 그 공간 메뉴에 속한 저장된 뷰의 공식 신청을 승인하거나 반려하는 사람이다. 자기 신청은 승인하거나 반려할 수 없다. Workspace 관리자(`console:access`)는 공간 부여 없이 공식 신청을 처리한다. [ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md), [Kernel §21.4](docs/contract/kernel/21-04-server-responsibility.md#214-서버-몫-정책-decided-adr-0099).

**공식 등록 신청** · **공식 뷰 변경 신청**:
공식 등록 신청은 현재 공식이 아닌 뷰를 공식 단계에 올리기 위한 신청이다. 공식 뷰 변경 신청은 기존 공식 승인본을 공개한 상태에서 변경 내용의 승인을 구하는 신청이다. [Kernel §21](docs/contract/kernel/21-00-saved-view-contract.md#21-saved-view-contract).

**공식 지표** / **탐색 값** (숫자 등급 배지):
숫자의 출처 등급. 지표 버전을 단 공식 지표의 값은 «공식 지표», 데이터셋 측정과 사용자 계산은 «탐색 값» 배지를 제목 줄에 달고 이미지 복사와 내보내기에도 찍는다(소유자 2026-11-25 «1 ok», #2760 O1, [ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).
_Avoid_: 탐색(단독) — 로그 탐색 메뉴와 섞인다.

**분석 메뉴 화면** (`analysis-menu`를 그리는 화면):
분석 데이터셋에서 출발한 사용자 분석 메뉴(저장 종류 `analysis-menu`)를 그리는 등록된 메뉴 하나. 정의 id 하나로 연다(소유자 2026-11-25 «ㅇㅋ 둘다 추천대로», #2760 O2, [ADR-0176](docs/adr/0176-user-analysis-menu-one-definition-two-homes.md)).
_Avoid_: Host 메뉴 — 호스트 모듈·Host 조립 함수와 섞인다.

**사본 열기**:
공식 메뉴나 공유받은 정의를 원본은 그대로 둔 채 내 사본으로 열어 바꿔 보는 동작(소유자 2026-11-25 «1 ok», #2760 O1).
_Avoid_: 탐색 사본 — Hex의 말이며 «탐색 값», 로그 탐색과 섞인다.

**Context 바** (`GlobalContextBar`):
메뉴 화면 위에서 전역 Context(분석 보드에서는 선택된 칸의 분석 Context)를 보이고 바꾸는 셸 자리.

**조회 바** (`QueryBar`):
초안/적용 방식 메뉴에서 Context 바가 바뀌는 모양. 조건을 모아 `적용`으로 한 번에 조회한다. 바꾸는 즉시 적용되는 메뉴에는 없다.

**최근 조건** (`QueryHistory`, 화면 `최근 조건`):
이 화면에서 적용했던 조회 조건 행 목록. 복원은 초안만 바꾸고 적용해야 조회한다([06 §11](docs/contract/kernel/11-00-global-context-bar.md#11-global-context-bar)).

**최근 본 화면** (`useRecentScreens`):
한 드릴 메뉴에서 단계 이동이나 다른 보기로 떠난 화면의 목록. 탭과 옆 화면마다 따로 메모리에만 두며, 고르면 단계와 선택이 함께 돌아온다([06 §6.4](docs/contract/kernel/06-05-recent-screens.md)). 메뉴 단위로 남는 최근 방문, 조회 조건만 되살리는 **최근 조건**과 다르다.

**최소화 / 복원 (분석 보드)**:
열린 분석 보드가 일반 화면을 보여 주는 동안 숨은 채 남는 상태와 그 되돌림. 최소화 중에는 왼쪽 아래 칩과 레일 버튼이 상태를 알리고 한 번 눌러 복원한다. 닫기(열린 보드를 끝냄)와 다르며, 닫아도 저장된 시트는 남는다.

**본 화면**:
메뉴를 눌러 여는 보통의 메뉴 화면. URL 하나가 화면 하나이고, 분석 Context가 하나뿐인 칸으로 본다.

**옆 화면** (`side`):
본 화면 옆에 함께 보이는 메뉴 화면 하나. 자기 조건을 가지며 주소는 본 화면을 가리킨다. 브라우저 기록에 남아 뒤로 가기로 열고 닫힌다([ADR-0190](docs/adr/0190-tabs-reuse-board-model-with-two-lifetimes.md)).
_Avoid_: 칸 — 저장되는 시트의 자리다. 분할 화면 — 두 화면이 놓인 모양이지 화면의 이름이 아니다.

**옆에 열기**:
차트에서 고른 구간으로 다른 메뉴를 옆 화면에 여는 동작. 구간은 열린 화면의 기간에만 적용된다.
_Avoid_: 분석 보드에 열기 — 저장되는 시트에 칸을 넣는 다른 동작이다.

**가져온 구간** (`carried`, 화면 «선택»):
«옆에 열기»로 받은 옆 화면의 기간. 어느 메뉴에서 골랐는지와 지울 때 돌아갈 기간을 함께 가지며, 기간을 바꾸면 보통 기간이 된다.

**분석 보드**:
사용자가 여러 분석 화면을 나란히 놓고 비교하는 셸 제공 화면. 페이지 유형이 아니고 업무 시스템에 속하지 않으며, 시트 여러 장을 가진다.
_Avoid_: 워크스페이스, 대시보드, 작업대 — 업무 시스템·Analysis Workspace 페이지 유형과 섞인다.

**시트**:
분석 보드 화면 아래 **시트 띠**에 놓인 한 장. 칸을 8개까지 가지며(표시 영역은 4개까지, 표시 영역이 이미 4개일 때 더하는 칸은 기존 영역의 탭으로 겹친다, [ADR-0089](docs/adr/0089-board-tab-cap-split.md)), 칸은 탭으로 겹치거나 나누어 놓인다(기본은 도킹 배치, 1×1 · 1×2 · 2×1 · 2×2 격자는 대체 렌더러, [ADR-0067](docs/adr/0067-dockview-layout-engine-board-v2.md)).
_Avoid_: 탭 — 브라우저 탭·작업 영역 탭과 섞인다. 시트 줄은 `시트 띠`라 쓴다.

**칸**:
시트의 자리 하나(코드 이름 `pane`). 메뉴 화면 하나와 그 화면의 분석 Context·page 상태를 가진다. 만들 때 기본 조건을 복사해 시작하고, 그 뒤로는 다른 칸과 연결이 없다.
_Avoid_: 패널, 패인 — 상세 패널·작업 영역 패널과 섞인다. `pane`은 코드 이름으로만 쓴다.

**기본 조건**:
새 칸이 처음 받는 분석 Context. `분석 보드에 열기`로 넣으면 누른 화면의 조건, 보드에서 직접 넣으면 마지막으로 본 본 화면의 조건이다. 복사일 뿐 상속이 아니다.

### 메뉴 화면 안 배치

**목록 표** (`ListTable`):
기록을 열 이름에 맞춰 읽는 목록. 표 자체 너비에 따라 칸을 아랫줄의 사실로 옮길 수 있다([ListTable](docs/contract/components/13-29-listtable.md)).

**작업 영역** (`PanelWorkspace`):
메뉴 화면 한 장 안에서 내용을 여러 패널로 나누어 놓는 영역. 패널을 탭으로 겹치고, 끌어 옮기고, 나누고, 최대화하고, 숨길 수 있다. 메뉴는 패널·프리셋·기본 패널만 선언하고 조작은 플랫폼이 소유한다(06 §12.8, [ADR-0067](docs/adr/0067-dockview-layout-engine-board-v2.md)). 분석 보드는 화면 여러 개를 나란히 놓고, 작업 영역은 화면 하나의 내용을 나눈다.
_Avoid_: 워크스페이스, 대시보드 — 분석 보드·Analysis Workspace 페이지 유형과 섞인다.

**페이지 머리**:
메뉴 화면 제목 줄 아래, 본문 위의 영역. 메뉴가 넘긴 안내(`contextNotes`)와 페이지 조건·칩(`contextExtension`)이 놓인다. 높이 채움(fill) 화면에서는 한 줄로 접힐 수 있다(06 §12.8, [ADR-0075](docs/adr/0075-page-head-one-line-fold-thin-outcome-strip.md)).
_Avoid_: 헤더 — 제목·동작 줄(06 §8)과 섞인다. Context 바와도 다르다.

**페이지 조건** (`PageFilterBar`):
메뉴 화면이 자기 페이지 키로 거는 조회 조건과 그 입력 막대(초안·적용, 접으면 한 줄 요약). 전역 Context가 아니라 그 화면에만 있다. 화면 문구도 «페이지 조건»이다([ADR-0160](docs/adr/0160-folded-analysis-workspace-query-bar.md), [06 §13](docs/contract/components/13-01-page-condition-layer.md#13-shared-component-layers)).
_Avoid_: 페이지 필터 — 같은 막대를 부르던 옛 이름. 표의 열 필터와도 섞인다.

**임시 편집기** (`retained-inline`, `data-context-editor-retained`):
조회 편집기나 페이지 조건 편집기를 사용하는 도중 작업 영역 도구줄의 늦은 등록·해제 등으로 표면이 바뀌었을 때, 입력과 열린 대화상자를 끊지 않기 위해 닫을 때까지 조건 줄 아래에 남기는 인라인 편집기 상태(#3723·#3742, [06 §12.2](docs/contract/layout/12-02-analysis-workspace.md#122-analysis-workspace), [ADR-0160](docs/adr/0160-folded-analysis-workspace-query-bar.md)). 사용자가 명시적으로 고정한 **고정 편집기**(`pinned`, `data-context-editor-pinned`)와 다르며 표면 전환으로 자동 고정하지 않는다.

**페이지 조건 레이어** (`MenuMeta.pageConditions`, Candidate):
메뉴가 선언한 페이지 조건 범주를 순서대로 편집하는 비모달 본문 레이어. 화면 이름은 «페이지 조건»이며 범주별 요약 칩에서 연다. 전역 Context와 구별하며 선언·인코딩 원본은 [Kernel §5·§6.4](docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract)다.
_Avoid_: 필터 층 — 이슈 제목에 남은 작업 이름이다.

**조건 범주** (`pageConditions.categories[]`, Candidate):
하나의 페이지 조건 선언 단위. 하나 이상의 page key를 소유하며, 묶음 체크 목록은 여러 키를 한 범주 안에 선언한다. 범주 사이의 결합 규칙은 같은 Kernel 계약을 따른다.
_Avoid_: 범주(단독)·분류 — 차트 범주축·분류 큐와 섞인다.

**조건 종류** (`kind.type`, Candidate):
조건 범주가 쓰는 입력의 모양: select·multi·search·range·date·groupedChecks·tree.

**패널**:
작업 영역을 이루는 조각 하나. 제목(탭 이름)을 가지며 차트·표·요약 같은 내용 하나를 담는다. 예: 사이클타임 상세의 추세·요약·분포·느린 실행.
_Avoid_: 칸, 패인 — 칸은 분석 보드 시트의 자리다. 상세 패널(DetailDrawer)과 구분해 필요하면 "작업 영역 패널"이라 쓴다.

**패널 레시피** (`panelRecipe`):
패널의 메뉴 선언, 사용한 SDK 부품과 호스트가 제공한 기능을 보여 주는 설명([Components §13](docs/contract/components/13-03-panel-recipe.md#panel-recipe)).

**패널 최소화** (`PanelWorkspacePanel.minimize`):
호환용 이름(deprecated). 작업 영역의 «위로 접기»로 통합했으며 `minimize.summary`는 위쪽 칩 줄의 요약으로 쓰인다. 새 선언은 `collapse.summary`를 쓴다. 분석 보드의 최소화(칸이 마운트된 채 남는다)와 다르다.
_Avoid_: 최소화(단독) — 분석 보드 최소화와 섞인다.

**패널 접기 / 펼쳐 보기 / 띄우기**:
접기는 패널 내용을 언마운트하고 왼쪽·오른쪽 아이콘 레일이나 위쪽·아래쪽 칩 줄에 남기는 것. 작업 영역이 `edges`로 켠 가장자리로만 접으며 기본은 왼쪽과 위쪽이다. 펼쳐 보기(peek)는 가장자리에서 잠깐 열어 보는 비모달 창이며 저장하지 않는다. 띄우기는 작업 영역 안의 위치·크기를 기억하는 창이다. X를 누르면 기억한 가장자리가 켜져 있으면 그곳으로, 아니면 켜진 위쪽으로 접고, 둘 다 없으면 숨긴 패널 목록으로 보낸다. 기본 패널은 접거나 띄울 수 없다.

**기본 패널**:
메뉴가 지정한 작업 영역의 주인공 패널. 숨길 수 없고, 다른 패널을 다시 보여도 가려지지 않는다. 사이클타임 상세에서는 추세다.

**패널 선언** (`MenuMeta.panels`, Candidate):
메뉴가 Menu Registry에 적는 패널 하나의 계약 — 조회 입력·표시 입력·출력 page key·데이터 단위(`grain`)·엔드포인트. 별도 Registry는 없고 Menu Registry가 검증·역조회한다([Kernel §5](docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), #2433). 화면의 작업 영역 패널(`PanelWorkspace` `panels`)과 같은 id를 쓰지만 선언은 배치를 정하지 않는다. 개발 도구의 «패널 카탈로그»는 이 선언을 보여 주는 화면의 이름이다.
_Avoid_: 패널 레지스트리 — 별도 Registry로 읽힌다. 패널 카탈로그(개념 이름으로) — Catalog Page Archetype과 섞인다. 패널 등록.

**패널 빌려주기** (`MenuMeta.lentPanels`, `PanelBinding`):
받는 메뉴가 자신의 입력을 연결해 원본 메뉴에 선언된 패널을 재사용하는 방식. 원본의 데이터 접근 권한과 받는 메뉴에 적용된 조회 조건을 함께 따른다([ADR-0171](docs/adr/0171-registered-panel-lending.md)).

**시각 선**:
분석용 시간선에서 사용자가 고른 한 시각을 나타내는 세로선. 한 보기에 하나를 두며, 같은 보기를 따르는 전체 기간 띠와 시간 축 산점도에도 이어진다. [Chart §16.8](docs/contract/chart/16-08-timeline-view-and-hits.md#시각-선).

**행 구성** (`TimelineRows`, `collapsedGroups`):
분석용 시간선에서 어떤 행을 어떤 순서로 두고, 무엇으로 묶고, 어느 묶음을 접었는지를 함께 이르는 말. 보이는 시간과 행 높이 같은 보기(`TimelineView`)는 들어가지 않는다. 묶음은 이어진 행에 이름을 붙인 것이다. 접으면 묶음의 막대를 머리 줄에 모아 그린다([Chart §16.8](docs/contract/chart/16-08-timeline-row-groups.md)). 데이터를 거르지 않는다. 행의 기준은 메뉴가 정한다(예: [MCC 시간선 분석 설계](docs/design/mcc-timeline-analysis.md)).
_Avoid_: 행 그룹 — 서버가 표의 행을 묶고 소계를 주는 기능이다(ADR-0104). 묶음(단독) — 작업 영역의 묶음과 섞이면 «행 묶음»이라 쓴다.

**묶음**:
작업 영역에서 패널 여러 개가 한 자리를 탭으로 나누어 쓰는 단위. 한 번에 패널 하나만 보이고 묶음 위 띠의 탭으로 바꾼다. 화면 문구는 `<제목> 묶음으로 옮기기`다(예: `요약 묶음으로 옮기기`, 보드는 `칸 3 묶음으로 옮기기`).
_Avoid_: 그룹 — 메뉴 그룹(Registry `GroupId`)·설비 그룹과 섞인다. 코드(dockview)의 group은 이 묶음이다. 사이드바의 한 묶음은 묶음이 아니라 메뉴 그룹이다.

**탭** (작업 영역):
묶음 위 띠에 붙은 패널 이름표. 누르면 그 패널이 보이고, 끌면 패널을 다른 자리로 옮긴다. 띠 오른쪽에 최대화와 `⋯` 동작 메뉴가 있다.

**탭** (앱):
브라우저 창 하나 안에서 연 메뉴 화면 하나. 옆 화면이 있으면 둘을 함께 갖는다. 콘텐츠 영역 위의 **탭 줄**에 나오고, 창을 닫으면 사라진다. 저장해 두고 다시 여는 것은 탭이 아니라 **탭 배치**다([ADR-0190](docs/adr/0190-tabs-reuse-board-model-with-two-lifetimes.md)).

**탭 배치**:
탭 하나의 화면과 적용한 조회 조건, 화면 너비 비율에 이름을 붙여 이 브라우저에 저장한 것. 코드에서는 저장한 보드의 시트 한 장이고, 열린 탭은 자기를 연 배치와 이어져 있어 달라지면 «수정됨»으로 표시된다. 화면이 셋 이상인 배치는 분석 보드에서 연다. 화면 문구에서 뜻이 분명한 곳은 «배치»로 줄인다.
_Avoid_: 패널 배치 — 작업 영역 안에서 패널을 놓은 모양이고 메뉴 뷰가 저장한다. 페이지 유형(Page Archetype)도, 시트 전체를 담은 분석 보드도 탭 배치가 아니다.

**분할선**:
작업 영역에서 이웃한 묶음 사이의 선. 끌거나 키보드로 옮겨 양쪽 크기를 바꾼다. 패널마다 선언한 최소 크기 밑으로는 줄지 않는다.

**높이 방식**:
작업 영역이 세로 공간을 쓰는 방법을 고르는 선택. 도구줄 끝 `⋯` 메뉴와 칸 `⋯` 메뉴의 라디오 묶음이고 작업 영역마다 저장한다. `아래로 쌓기`(기본)와 `화면 맞춤` 두 가지. 배치 구조를 바꾸지 않고 방식을 오가면 사용자가 바꾼 크기는 방식마다 유지된다(06 §12.8, [ADR-0077](docs/adr/0077-workspace-stack-mode-rows-keep-own-height.md), [ADR-0130](docs/adr/0130-workspace-stack-default-and-declared-stack-layout.md)).

**화면 맞춤**:
높이 방식의 하나(기본은 아니다 — `아래로 쌓기`가 기본). 패널이 보이는 화면 높이를 나눠 쓰고 한 경계를 옮기면 이웃이 함께 변한다.

**아래로 쌓기**:
높이 방식의 하나. 줄마다 자기 높이(px)를 갖고 작업 영역이 줄의 합만큼 커져 페이지가 스크롤된다. 경계는 그 위 줄만 바꾼다.

**줄**:
`아래로 쌓기`에서 작업 영역 맨 위 단계의 가로 한 층. 한 줄에 패널이 나란히 여럿 있을 수 있고 줄이 높이의 단위다. `아래 새 줄로 옮기기`가 새 줄을 만든다: 패널이 `preferredHeight`를 선언했으면 그 높이로, 아니면 360px로 시작한다.
_Avoid_: 행 — 표 행·보드 격자의 행과 섞인다.

**위에 붙는 띠**:
`아래로 쌓기`에서 기본 패널의 묶음이 띠 높이만큼만 남았을 때부터 페이지 머리 바로 아래에 붙어 있는 한 줄. 내용은 메뉴가 그리고 자리·나타나는 때·이름은 플랫폼이 맡는다(`primaryStrip`). 줄 높이와 스크롤 위치를 바꾸지 않고 작업 영역과 함께 사라진다([06 §13](docs/contract/components/13-27-panelworkspace-primary-strip.md)).
_Avoid_: 새 줄 띠 — «여기에 놓으면 아래에 새 줄»은 끄는 동안만 나오는 놓을 자리다. 칩 줄 — 가장자리로 접은 패널을 모은 줄이다.

**쉬는 패널** (`useRestingValue`):
작업 영역에서 보이는 영역 밖으로 그 높이의 4분의 1보다 멀리 벗어났거나 뒤 탭이라, 메뉴가 `useRestingValue`로 받은 값을 마지막으로 깨어 있을 때의 것으로 두는 패널. 마운트된 채라 스크롤·입력·선택·조회는 그대로이고, 다시 가까워지면 놓친 값마다가 아니라 최신 값을 한 번에 받는다. 미뤄지는 것은 그 값이 바뀌어 시작되는 계산이다([06 §13](docs/contract/components/13-28-panelworkspace-resting-panels.md)).
_Avoid_: 최소화 — 분석 보드 화면 전체를 숨긴 상태다. 가려진 화면 — 다른 화면이 덮은 상태다. 숨긴 패널 — 사람이 배치에서 뺀 패널이다.

**프리셋**:
메뉴가 미리 선언한 작업 영역 배치. 도구줄에서 고르고, `기본 배치`는 지금 프리셋의 처음 모양으로 되돌린다. 배치를 되돌리는 말은 `기본 배치`, 조건을 비우는 말은 `초기화`다. 사이클타임 상세는 `기본`(balanced)·`집중`(focus)·`세로`(column) 세 가지다.

### 조회·드릴·데이터 신뢰

**page key** (`pageKeys`):
메뉴가 manifest에 선언하고 URL에 쓰는 그 화면 고유의 상태 키(예: 표 페이지 번호, 드릴 단계 값, `returnTo`). 전역 Context 키가 아니다. 그중 `contextResetKeys`에 함께 선언한 키는 사용자가 전역 Context를 바꾸면 지워진다([06 §6.4](docs/contract/platform-ui-contract.md)).

**드릴** (드릴 단계, `drill.levels`):
한 화면 안에서 단계별로 좁혀 들어가는 조회(예: room_name → StGroup → 설비). 메뉴가 manifest에 단계 순서(page key와 표시 이름)를 선언하고 단계 수에 상한이 없다. 단계 값은 각각 page key에 쓰고, 대안 나누기 기준을 고른 단계에는 기준 키도 쓴다. 올라가거나 값을 바꾸면 뒤 단계 키를 지운다. `DrillLayout` 화면에서는 경로 바로 보이고 단계마다 본문을 바꾸며, 연결 패널 화면(HW Time, [ADR-0078](docs/adr/0078-hw-time-layout-recipes.md))에서는 같은 단계 키를 패널들이 읽는다([ADR-0025](docs/adr/0025-drilldown-level-page-keys-path-bar-layout.md), [ADR-0063](docs/adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md)).
_Avoid_: 드릴다운 메뉴 — 별도 메뉴가 아니라 한 메뉴 안의 단계다.

**나누기 기준** (drill basis):
드릴 단계에서 결과를 나눌 축. 메뉴가 대안을 선언하며 선택한 대안 id는 그 단계의 별도 page key에 남는다. 기준 키가 없는 단계는 기본 기준을 쓴다([ADR-0178](docs/adr/0178-drill-alternative-basis.md)).
차트 **기준**은 설정으로 만드는 차트가 갈라 보는 차원이고, 나누기 기준은 드릴 단계가 나누는 축이다.

**초안 / 적용** (Draft / Apply, `query.mode: 'apply'`):
여러 조회 조건을 모아 한 번에 실행하는 메뉴의 조회 방식. 편집 중인 조건은 칸의 초안에만 있고, `적용`을 눌러야 URL(적용 주소)에 쓰이고 조회가 실행된다. 선언이 없는 메뉴는 바꾸는 즉시 적용되는 live 모드다. 필수 조건이 비면 조회하지 않는 idle 상태다([ADR-0061](docs/adr/0061-query-draft-applied-address-and-required-gate.md)).

**해당 없음** (차트 계열 값):
조회 대상의 구조상 그 계열에서 측정할 항목이 없는 상태. 예를 들어 설비에 해당 Module 타입이 없다. [차트 계약 §16](docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract).

**미측정** (차트 계열 값):
측정 대상에 해당하지만 조회 결과에 관측값이 없는 상태. [차트 계약 §16](docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract).

**Data Trust** (`trust`):
조회 결과 숫자의 상태 — 갱신 시각(`updatedAt`), 데이터 기준 시각(`dataThrough`), Coverage, 지표 버전, 잠정(provisional) 여부, 원천. 응답 봉투의 `trust`로 오고 `DataTrustIndicator`가 같은 어휘로 보인다. 그 조회의 신뢰이며 화면이 말하는 대상의 상태가 아니다([06 §18](docs/contract/components/18-data-trust.md#18-data-trust-contract)). Coverage는 늘 이 Data Trust 필드를 뜻하며, 견본 표시나 기능 연동 화면에 쓰지 않는다.

### 설비 시각화(EV)

설비 시각화 도메인(`packages/eqv/*`, [ADR-0132](docs/adr/0132-eqv-merges-into-platform.md))의 어휘는 [EV 용어집](docs/design/features/equipment-visualization/GLOSSARY.md)이 소유한다. 아래는 AP 용어와 같은 낱말을 다른 뜻으로 쓰는 EV 용어다. 겹치는 낱말은 AP 정의를 그대로 두고 EV 뜻에 «EV …» 이름을 붙인다. EV 안에서 쓰는 한정 없는 낱말은 EV 용어집 뜻이다.

**EV Occurrence**:
원천(parser)이 Start/End를 이미 짝지어 확정한 하나의 실행·이송·체류 구간 자체. 끝이 아직 없으면 열린 Occurrence(`end=null`)다. Replay의 입력 단위다. 같은 실행 한 건을 AP의 **Occurrence**는 식별 키(`equipmentId`, `entityType`, `anchor`)로, EV는 구간 데이터로 가리킨다. EV Occurrence에는 `anchor` 필드가 없다. AP `job` 진입 키의 `anchor`는 대응하는 EV Occurrence의 `start.seq`를 문자열로 쓴 값이며 둘은 같은 RecordSequence에서 온다.
_Avoid_: event(점 이벤트를 뜻할 때만 사용), interval

**EV Template**:
한 설비 구조 아키타입의 재사용 레이아웃(`roleCardinality`로 Role별 허용 개수를 가지며 매칭 후보가 된다). 게시된 Layout Revision에서 승격하면 출처 `promotedFrom`을 가진다. **페이지 유형**(Page Archetype)이나 **Workflow Template**(기능 도메인의 기본 상태 구성)과 무관하다.
_Avoid_: 단독 Template(AP 문서에서), archetype(구조 분류 이름으로만)

**EV Coverage**:
샘플 기간 Occurrence의 alias 참조 중 매핑으로 해석된 비율(건수 가중). Ignored Alias는 분모에서 뺀다. Onboarding의 매핑 완성도이며 **Data Trust**의 Coverage나 **Integration Coverage**와 다르다.
_Avoid_: 단독 Coverage(AP 문서에서)

### 기능 도메인

Workspace는 기능 데이터의 tenant 경계이며 분석 작업 영역과 다르다. Managed System Permission Scope는 Scope(room_name)와 별개의 권한 개념이다.


**Concept Mapping (개념 매핑)**:
A human-reviewed statement that one module or event of a model's spec is the same thing as, or related to, a named common concept. Equivalence exists only as a **confirmed** `equivalent` mapping; a similar or identical name never implies it, and a mapping points at the target by stable key so it survives new spec revisions. A concept row on its own asserts nothing.
_Avoid_: Auto-match, same-name join, alias table

**Proposal (제안)**:
A mapping or suggestion that no person has confirmed yet: a `proposed` mapping row, or a similarity suggestion computed on read (never stored as confirmed). Its score is evidence for the reviewer, not a verdict, and equivalence reads ignore it.
_Avoid_: Suggestion as decision, pending equivalence, auto-confirmed

**Subject (대상)**:
The module or event of a model's spec that a knowledge item revision is about, pointed to by stable key (`module_key` or `module_key/event_key`) with a relation of `about` or `context`. It resolves against the model's current published spec as resolved, gone or no spec.
_Avoid_: Target row id, spec link, item owner (the owner is the model or SW version the item belongs to)

**Workspace**:
The outermost tenant boundary for platform feature-domain records. Every domain record belongs to exactly one **Workspace**, and no cross-**Workspace** links exist in MVP.
코어 서버 하나가 담는 회사 전체 데이터 경계다. 지금은 배포마다 하나다. 업무 시스템이나 시스템(Managed System)이 아니며, 사용자 화면에 나오지 않는다. 기능 권한(VOC 열람·처리·등록 등)이 갈리는 단위는 Workspace가 아니라 시스템(Managed System)이다. 시스템에는 업무 시스템마다 하나씩 자동 등록된 것, 「플랫폼」 시스템, 손으로 등록한 플랫폼 밖 시스템이 있다. 그래서 `requireWorkspace`는 "같은 회사 데이터인가"만 확인하고, 시스템 접근 권한은 확인하지 않는다.
값은 서버 설정 `WORKSPACE_ID` 하나이며, 코드 이름으로만 쓰고 한국어 「워크스페이스」로 옮기지 않는다. 2026-09~10월 문서의 「워크스페이스」·「멀티 워크스페이스」(ADR-0026, `docs/design/multi-workspace-ui.md`, kernel.md §9.1 앵커)는 지금의 **업무 시스템**을 뜻한다. 링크가 걸려 있어 그 제목과 앵커는 그대로 둔다.
_Avoid_: Tenant, Organization, Account, Instance, 「워크스페이스」(한국어 문서·화면 어디에도 쓰지 않는다)

**Actor**:
A human or system identity whose permissions are evaluated inside one Workspace. Human Actors authenticate through the internal sign-in flow; system Actors act through service API tokens and do not receive interactive sessions.
_Avoid_: External user, anonymous user

**Role Level**:
The hierarchical authority level assigned to an **Actor**: Admin, Developer, or User.
_Avoid_: Persona, reporter, managed system

**Admin**:
The highest **Role Level**, allowed to manage feature settings, permissions, and operating policy.
_Avoid_: Customer, account, reporter

**Developer**:
The middle **Role Level**, allowed to investigate or execute improvement work within granted **Managed System Permission Scopes**.
_Avoid_: Customer, contact, reporter

**User**:
The lowest **Role Level**, allowed to submit VOC and access their own allowed work.
_Avoid_: Customer, contact, reporter

**Reporter**:
The **Actor** who submitted a specific **VOC**.
_Avoid_: Customer contact, account, role

**VOC**:
A voice item directly submitted by an internal **Actor** to capture customer or user feedback, complaints, requests, questions, or praise.
_Avoid_: Survey response, task, finding

**Finding**:
An evidence-based judgment object that summarizes a problem, pattern, or execution candidate for one **Managed System**.
_Avoid_: Task, survey result, VOC

**Evidence Highlight**:
A compact evidence fragment stored on one **Finding**, taken from a **VOC**, a Survey Response, or a manual note, that explains why the **Finding** exists. It keeps its source reference and its visibility never exceeds its source's; a Survey Response highlight is an approved, redacted excerpt, never respondent identity or raw response text (FO ADR-0033, FO ADR-0064). Its text is available only while the exact approval is active and source/target access permits it; Survey-derived Finding summaries contain source metadata only.
_Avoid_: Quote, tag, attachment

**Approved Survey Excerpt**:
A redacted fragment explicitly approved as Survey evidence. Result readers may reuse it only when result privacy rules allow it and they can manage the target **Finding**; personal-response access is not required for this safe reuse (FO ADR-0064). Revocation withdraws future evidence reads without erasing independently authored prose.
_Avoid_: Raw response, respondent identity, permanent public quote

**Task Request**:
A reviewed execution candidate for one **Managed System**.
_Avoid_: Task, VOC follow-up note

**Task Request Review**:
The decision to approve, reject, request more evidence for, convert, or link a **Task Request**.
_Avoid_: Admin-only approval, automatic task creation

**Task Request Self-Approval**:
A **Sensitive Permission** allowing a **Developer** to approve a **Task Request** they created within the same **Managed System Permission Scope**.
_Avoid_: default developer approval, unaudited shortcut

**Permission Request**:
An **Actor**'s ask for capability access within supported workspace or **Managed System Permission Scope**, reviewed through administrative authority. Requested and granted scope may differ by supported narrowing. It does not promote **Role Level**; decisions and requester changes are audited (FO ADR-0066).
_Avoid_: Access ticket, permission grant, role change request

**Permission Grant**:
Capability authority granted to an **Actor** for a supported scope, optionally expiring. It can come from a governed direct grant, an approved **Permission Request**, or a **Department Rule**; it does not change **Role Level**.
_Avoid_: Promotion, request approval record

**Permission Group** (권한 그룹):
A named set of capabilities (no managed-system or site scope; the scope is picked when requesting or granting) that expands into per-capability **Permission Grant** rows when granted or approved; each grant keeps its group of origin. Editing a group never changes grants already given. A personal group is a request template only; granting is an operator (`workspace.admin`) action, and a department rule auto-grants operator groups only. It does not add a **Role Level**. Not a share group (the people a saved view is shared with, 공유 그룹) and not a custom query group (a bundle of query targets, 커스텀 조회 그룹); those two never carry capabilities.
_Avoid_: Role, 그룹 (alone), role tier

**Department Rule** (부서 규칙):
A workspace rule that links a department to an operator **Permission Group** and a grant scope; a login reporting that department receives the group's capabilities as **Permission Grant** rows without approval, and loses them when a later login reports another department. Managed in 운영 콘솔 → 권한 → 부서 규칙. Rules: [department rule policy](docs/architecture/platform-api/05-permission-policy.md#department-rule-policy).
_Avoid_: 부서 권한, auto role

**Request Withdrawal**:
The requester closes an open **Permission Request** as `cancelled`, retaining history. It neither revokes a **Permission Grant** nor denies access (FO ADR-0066).
_Avoid_: Rejection, grant revocation, deletion

**Sensitive Permission**:
A permission whose grant or use requires a written reason and explicit audit metadata, not granted by default. Includes **Task Request Self-Approval**.
_Avoid_: Restricted action, locked feature

**Task**:
Internal execution work for one **Managed System**. 요청 단계는 Task Request다. 화면에서도 `Task`로 쓰고 상태 값만 한국어 문구로 보인다([ADR-0110](docs/adr/0110-platform-feature-roles-and-scope.md) 결정 6). `작업`은 `내 작업` 그룹과 겹쳐 쓰지 않는다. 로그 결함·검증 Round(표준 로그 개발), 개선 아이템(플랫폼 DB), 지표 정의·버전(지표관리)과 다른 객체이며 관계만 링크한다.
_Avoid_: Reporter-facing VOC status, 이슈 — 시스템마다 뜻이 달라 단독으로 쓰지 않는다.

**Progress note**:
An append-only internal comment on one **Finding** or one **Task**. A person writes a `note`; a successful status change writes a `status_change`. Finding reads and Task reads do not use the same permission gate.
_Avoid_: VOC Internal Comment, Public Update, Reporter Reply

**My Work**:
An actor-centered queue that gathers assigned VOC triage work, Task Requests, Tasks, Surveys, and review actions. Not an MVP surface (FO ADR-0038, FO ADR-0040): Home's assigned-work panel, `내 Task` (`/my-tasks`, legacy phrasing `/tasks?view=my`), and the `업무 흐름` dashboard (`/flow/dashboard`) cover the need.
_Avoid_: Domain owner, task board

**Inbox**:
An ambiguous label for three distinct surfaces: `VOC 처리함` (`/flow/inbox`, legacy phrasing `/vocs?view=inbox`), Task views (`Task 보드` `/flow/tasks`, legacy phrasing `/tasks?view=board`; `Task 목록` `/flow/task-list`, legacy phrasing `/tasks?view=inbox` — list alias only), and `알림` (`/notifications`, legacy phrasing `/home?tab=inbox`). Name the surface when referring to one.
_Avoid_: Unqualified inbox

**Notification**:
A per-**Actor** in-app row (`core.notifications`) about an event directed at that Actor, such as an assignment, a Reporter Reply, or a Task Request or Permission Request decision, with an optional email copy per event type. It is read and archived per Actor and shown in `알림` (`/notifications`); it is not an audit record (FO ADR-0014).
_Avoid_: Audit event, Dashboard action queue

**Survey**:
A structured question set for one **Managed System**.
_Avoid_: VOC, task

**Outcome Survey**:
A **Survey** of type `outcome`, used to check whether released work improved the experience. It may name one same-Managed-System **Task** whose effect it measures; that optional link is context, not follow-up. A closed Outcome Survey with a poor result (a rating answer in the low band) and no follow-up decision is a follow-up gap; follow-up goes through a **Finding**, never directly from a Survey Response to a **Task Request** (FO ADR-0055).
_Avoid_: Requested outcome (a **Task Request** field), VOC


**Managed System Registry**:
The workspace-managed list of **Managed Systems** and their defaults.
_Avoid_: Project registry, customer registry

**Analytics Program**:
A concrete example of a **Managed System**, such as Tableau, Power BI, or Looker.
_Avoid_: Customer, project, analytics area

**Analytics Area**:
A flat classification catalog entry (`core.analytics_areas`) inside exactly one **Managed System** (two tiers only: Managed System → Analytics Area; no parent Area). Records carry optional nullable Area references (**VOC**, **Finding**, **Evidence Highlight**, **Task**, **Milestone**, and **Survey**; **Task Request** has no stored Area). The current table and DTO have no Menu/Group foreign key or external menu identifier field, and owner teams are routing/defaulting hints only.
_Avoid_: Managed system, app route, code module, permission boundary

**Work Initiative**:
Unimplemented future concept for a larger improvement effort that may group tasks or milestones after triage. No live table, route, or SDK implementation exists; use **Milestone** for implemented **Task** grouping.
_Avoid_: Managed system, analytics area, project

**Milestone**:
The implemented **Task**-system grouping (`task.milestones`, `/flow/milestones`) for work larger than one **Task**, with a Why, an owner **Actor**, start and target dates, and exactly one **Primary Managed System** (immutable after create). Its status is one of `planning`, `in_progress`, `blocked`, or `released` (FO ADR-0050) and does not depend on child **Task** status.
_Avoid_: Work Initiative, project, sprint

**Managed System Permission Scope**:
An authorization boundary granting an **Actor** access to work for one **Managed System**.
_Avoid_: Project scope, analytics-area permission

**Primary Managed System**:
The single **Managed System** that owns the scope, permissions, defaults, and dashboard grouping for a record.
_Avoid_: Multi-system ownership

**Default Owner**:
The **Actor** or team used as the creation-time responsibility default for **VOC**, **Finding**, or **Task** in a **Managed System**. Assignment does not complete triage or start execution. FO ADR-0067 accepts this close-out behavior; it is implemented.
_Avoid_: Final assignee, triage decision

**Default Reviewer**:
The **Actor** or team used as the creation-time review routing default for a **Task Request**; it is distinct from the **Actor** who actually decides the request. Assignment does not grant review authority or self-approval.
_Avoid_: Decision Actor, exclusive approver

**Fallback Queue**:
The existing authorized operational queue for unassigned work within its **Managed System Permission Scope**, used when automatic responsibility cannot resolve. It preserves actionable intake without granting access.
_Avoid_: Assigned team, new permission scope

**Recovery Item**:
A shared identity for one category of workflow gap on a source record. Source-owned repairs determine resolution; personal hiding changes only the current **Actor**'s presentation of the current occurrence. A reopened gap is a new occurrence of the same item.
_Avoid_: Independent work object, dismiss decision, duplicate assignment

**VOC Source Context**:
The situation in which a VOC was submitted, such as direct use, proxy registration from a user report, or operational discovery.
_Avoid_: Reporter role, customer type

**Direct Use**:
A **VOC Source Context** where the **Reporter** experienced the issue while using the **Managed System**.
_Avoid_: Proxy report

**Proxy Report**:
A **VOC Source Context** where the **Reporter** registers feedback on behalf of another internal user.
_Avoid_: Reporter identity

**Operational Discovery**:
A **VOC Source Context** where the feedback is discovered through operations, monitoring, or investigation.
_Avoid_: Direct use

**Stakeholder Request**:
A **VOC Source Context** where feedback originates from a meeting, request thread, or planning discussion.
_Avoid_: Survey response

**Reporter Summary**:
A limited, public-safe summary of linked work shown to the **Reporter** of a **VOC**.
_Avoid_: Task detail, finding detail, internal comment

**Public Update**:
A reporter-visible message about VOC progress or resolution.
_Avoid_: Internal comment, developer note

**Internal Comment**:
A private operational note for Admins and scoped Developers working on VOC or execution work.
_Avoid_: Public update, reporter message

**Reporter Reply**:
A reporter-authored message or attachment added to the public VOC conversation.
_Avoid_: Internal comment, public update

**Rich Content Editor**:
An intuitive WYSIWYG editor for VOC descriptions, public conversations, and internal notes that supports images, tables, and pasted content without requiring users to write Markdown or HTML.
_Avoid_: Markdown-only input, raw HTML input, plain textarea for rich VOC detail

**Inline Attachment**:
An uploaded file, usually an image, displayed inside rich content while being stored and governed as an attachment.
_Avoid_: Base64 body image, raw external URL

**Rich Table**:
A table embedded inside rich content as structured editor content.
_Avoid_: Screenshot table, spreadsheet attachment

**VOC Triage State**:
The internal operational state used to process and classify a **VOC**.
_Avoid_: Reporter-facing status, task status

**Severity**:
The operational impact level assigned to a **VOC** during triage. Describes how serious the problem is, not the order in which work is done. Canonical enum in `docs/product/features/15-data-contracts.md`, locked by FO ADR-0004.
_Avoid_: Priority, urgency, P0/P1, user-submitted urgency, reporter emotion

**Priority**:
The execution-order signal carried by **Task** during planning (a **Finding** carries Severity and Confidence, not Priority). Decided after triage, distinct from **Severity**. Not exposed to **Reporters**.
_Avoid_: Severity, impact, importance, business value

**Reporter-Facing VOC Status**:
The public progress state shown to the **Reporter** of a **VOC**.
_Avoid_: Task status, triage state

**Task Status**:
The internal execution state of a **Task**.
_Avoid_: Reporter-facing VOC status, 이슈 — 시스템마다 뜻이 달라 단독으로 쓰지 않는다.

**Display ID**:
The human-readable identifier of a record: a prefix plus a per-**Workspace** sequence number (`VOC-`, `FIN-`, `CLU-`, `REQ-`, `TASK-`, `SRV-`, `MLS-`), unique within the **Workspace** and assigned at creation. The UUID `id` stays the primary key; the Display ID is the label people and the command palette use (FO ADR-0029).
_Avoid_: Ticket number, primary key

**Workflow Template**:
The shared default status configuration used by all **Managed Systems** in MVP.
_Avoid_: Per-system custom workflow

**Managed System Workflow**:
A future per-**Managed System** customization of status configuration managed by Admins.
_Avoid_: MVP workflow, ad hoc status

**Entity Link**:
A typed loose-coupling relation between two domain records (source and target) within one **Workspace**, used for cross-system context without forcing direct ownership. Carries `relation_type` and `visibility`.
_Avoid_: Foreign key, parent-child relation, hard reference, related record
Screen name: `연결 관계` (the menu under 업무 흐름 › 연동, owner decision 2026-11-05; the code id `entity-links` and the path `/flow/entity-links` stay). 「엔티티 링크」 is no longer shown to users.

**Relation Type**:
The named kind of an **Entity Link**, drawn from a controlled vocabulary (e.g. `related_to`, `created_finding`, `evidence_of`, `requested_task`, `converted_to`).
_Avoid_: Tag, category, free-form label

**Visibility**:
The stored audience policy carried by an **Entity Link** (and by other visibility-controlled records). Canonical enum in `docs/product/features/15-data-contracts.md`: `internal_only | summary_visible | visible_to_reporter | admin_only`. Enforced on every read path.
_Avoid_: Access level, role, permission scope

**UI Visibility Decision**:
The backend-computed rendering state for a linked object; the current effective Entity Link set is `allowed | hidden | summary_visible | denied`. `request_access` remains reserved and is not emitted until a requestable link target exists (FO ADR-0023 §B). It is derived from stored **Visibility**, the requesting **Actor**'s role, source/target readability, summary availability, and reporter identity. This Entity Link vocabulary is distinct from Permission Decision states (`request_access | summary_visible | denied | blocked_not_requestable`) and permission frontend states (`approved | blocked_non_requestable | request_access | pending_request | hidden_existence | rejected | expired | revoked | summary_visible`); they are not one shared enum and are not stored.
_Avoid_: Visibility, permission, frontend filter

**Dashboard**:
An action-queue surface that groups outstanding **VOC**, **Task Request**, **Task**, **Survey**, and **Finding** work needing an **Actor**'s attention within their **Managed System Permission Scope**. Not a chart-only reporting page.
_Avoid_: Chart page, BI report, analytics view, KPI tile board

**Analytics Area operational report**:
A current operational snapshot of readable **VOC**, **Finding**, **Task**, and **Survey** work grouped by each object's own current **Analytics Area** within its **Managed System**, used by **Admin** and same-scope **Developer** to open the work needing attention. Unclassified work remains valid; linked objects do not inherit attribution, **Task Request** has no Area total, and Survey follow-up counts Surveys rather than responses (FO ADR-0069).
_Avoid_: Funnel, improvement score, historical Area snapshot

**Integration Coverage** (qualified alias: `Coverage` in Dashboard/integration context only):
The ratio of eligible records meeting a metric's required condition, classification, or follow-up to eligible records of that kind (for example open **VOC** records linked to a **Task**, open **VOC** records with an **Analytics Area** assigned, active **Findings** with execution work, and released **Tasks** linked from a non-archived **VOC** that have a **Public Update**), shown as value, total, percent, and a `good`/`warn`/`bad` status on the **Dashboard** (`/flow/dashboard`) and `/flow/coverage` (legacy screen-host path `/integration/coverage`). Configurable per-metric bands apply, an empty eligible denominator (`total === 0`) renders as neutral `no_data` (`집계 대상 없음`), and unavailable/omitted metrics remain distinct from a measured zero (FO ADR-0067), so partial integration is not mistaken for total system truth. Distinct from **Data Trust** Coverage and **EV Coverage**.
_Avoid_: Unqualified Coverage, test coverage, BI metric

**VOC Cluster**:
A manually curated grouping of related **VOC** records used by **Developer** and **Admin** for internal triage and bulk operations. **VOC** records remain independent and are not merged. Not visible to **Reporters** in MVP.
_Avoid_: VOC merge, deduplication, duplicate group, parent VOC

**VOC Cluster Suggestion**:
An automatically proposed pair of existing **VOC** records for an authorized **Developer** or **Admin** to review. It is not a **VOC Cluster**; only human confirmation creates the curated grouping, and rejection prevents automatic re-proposal unless promptly undone (FO ADR-0068).
_Avoid_: Auto Cluster, provisional Cluster, Cluster Candidate, merged VOC

**Draft Similar-VOC Preview**:
An optional similarity check of unsaved **VOC** prose that helps the author find an existing authorized **VOC** before submission. It permits navigation only and creates no **VOC** or relationship (FO ADR-0068).
_Avoid_: Draft VOC, automatic duplicate decision, join mutation

**Cluster Candidate**:
A **VOC** selected as a target of a cluster-scoped bulk action; bulk actions apply individually to each candidate rather than to the cluster as a single record.
_Avoid_: Cluster member as a single bulk target, merged record, bare "candidate" (the code also uses it for a candidate peer in the cluster membership picker, a similar-VOC recommendation candidate, and a Public Update review candidate created when a linked **Task** is released; name which one)

**쓰기 시도 (write attempt)**

누른 쓰기의 종류와 대상 ID별로 Provider가 보관하는 진행 또는 실패 기록. 알 수 없는 답을 같은 입력으로 재시도할 때 같은 멱등 키를 쓴다. 확정 성공은 기록을 끝내고 읽기 갱신 번호를 올린다. [입력·수정 계약](docs/contract/components/13-19-07-undo-and-confirmation.md#되돌리기와-확인).

## Relationships

- 개발 건 하나는 여러 Round를 갖고, Round는 샘플 목록 하나와 여러 검증 실행 요청을 가지며, 검증 실행 요청은 시도마다 규칙 결과를 남긴다. Gate 결정은 최근 시도의 verdict를 근거로 개발 단계를 옮긴다.
- Dataset revision은 Baseline과 회귀 실행의 대상이다. 회귀 실행 항목은 Round 없이 검증 실행 요청이 된다.
- 규칙 결과와 로그 탐색은 같은 근거 위치 타입을 쓴다. 근거 위치는 원본을 가리킬 뿐 Finding·지식 근거와 같은 객체가 아니다.

- A **Workspace** contains many **Managed Systems** via its **Managed System Registry**.
- **VOC**, **Finding**, **Task Request**, **Task**, **Survey**, **Analytics Area**, Permission Request, and Entity Link all carry exactly one **Workspace** in MVP.
- Cross-**Workspace** entity links are forbidden in MVP.
- An **Actor** may submit many **VOC** records.
- A **VOC** has exactly one **Reporter** in MVP.
- A **Reporter** is always an **Actor** in MVP.
- An **Actor** has one effective **Role Level** per relevant permission scope.
- **Role Level** authority narrows in this order: **Admin** > **Developer** > **User**.
- **Admin**, **Developer**, and **User** may all submit **VOC**.
- A **VOC** must reference exactly one **Primary Managed System** it is about.
- A **Managed System** may have many **VOC** records.
- A **Managed System Registry** contains many **Managed Systems** in one workspace.
- A **Managed System** may have many **Analytics Areas**.
- An **Analytics Area** belongs to exactly one **Managed System**.
- A **VOC** must reference one **Primary Managed System** and may reference one **Analytics Area** within that system.
- The core server **Analytics Area** catalog (`core.analytics_areas`) is the MVP source of truth and is flat under one **Managed System**; external analytics menu identifiers are optional future metadata only and are not stored on the current row or DTO.
- Automatic BI menu import or synchronization is not an MVP feature.
- **Analytics Area** owner teams are routing/defaulting hints only and do not grant authorization.
- **Analytics Area** is an optional classification reference on **VOC**, **Finding**, **Evidence Highlight**, **Task**, **Milestone**, and **Survey** records (**Task Request** has no stored Area); absence of Analytics Area is valid in MVP.
- A **Finding** must reference exactly one **Primary Managed System**.
- A **Task Request** must reference exactly one **Primary Managed System**.
- A **Task** must reference exactly one **Primary Managed System**.
- A **Survey** must reference exactly one **Primary Managed System**.
- Multi-system impact is represented by description, tags, separate linked records, or entity links; it does not create multi-system ownership in MVP.
- A **Managed System** may define a **Default Owner**.
- A **Default Owner** may prefill actual **VOC** ownership, but the **VOC** still starts as untriaged.
- Default owner or reviewer resolution may create assigned-but-untriaged or assigned-but-pending-review work.
- **Managed System Permission Scope** is the MVP default scope for triage, Finding, Task Request, Dashboard, and permission requests.
- **Analytics Area** does not define MVP permission boundaries.
- A **Developer** role may be granted for one **Managed System** without granting access to sibling **Managed Systems**.
- **Admin** is workspace-level in MVP.
- A **Work Initiative** (unimplemented) may group execution work in a future release, but it is not the MVP scope owner for VOC; **Milestone** is the implemented **Task** grouping.
- **VOC Source Context** describes why the VOC was submitted; it does not replace **Reporter**.
- **VOC Source Context** is optional in MVP and defaults to **Direct Use**.
- MVP **VOC Source Context** values are **Direct Use**, **Proxy Report**, **Operational Discovery**, and **Stakeholder Request**.
- MVP does not track a separate affected user for **Proxy Report**; the problem context belongs in the VOC description.
- **Severity** is assigned during triage by an authorized **Developer** or **Admin**, not by the **Reporter** at VOC creation.
- A **Reporter** may optionally select **Analytics Area** at VOC creation, but only from the chosen **Primary Managed System**.
- **Developer** or **Admin** may correct **Analytics Area** during triage.
- A **Reporter** may edit VOC title, description, or attachments only before triage begins.
- After triage begins, the original VOC description is preserved and additional information is captured through **Reporter Reply**.
- A **Reporter** cannot change the **Primary Managed System** after VOC creation.
- **VOC** description, **Reporter Reply**, **Public Update**, and **Internal Comment** should use a **Rich Content Editor** when rich input is needed.
- **Rich Content Editor** user experience must be WYSIWYG-first; Markdown or HTML may be internal formats or optional shortcuts, but must not be required from users.
- MVP **Rich Content Editor** must support inline images for VOC description and preserve reporter-safe rendering for public-facing fields.
- **Rich Content Editor** uses one shared editor foundation across VOC description, **Reporter Reply**, **Public Update**, and **Internal Comment**.
- Each rich-content surface may restrict toolbar actions, embeds, and rendering according to visibility and safety needs.
- Images pasted or dropped into **Rich Content Editor** should appear inline to the user.
- Inline images are stored as **Inline Attachments** and referenced from rich content rather than embedded as base64 body data.
- **Inline Attachments** are governed by attachment permissions, size limits, file type rules, and visibility checks.
- Rich content must not render external image URLs inline in MVP.
- External URLs may be stored as links, but images must be uploaded and governed as **Inline Attachments** before inline display.
- **Rich Table** support is spike-gated in MVP; when enabled, tables created or pasted in **Rich Content Editor** are stored as structured editor content.
- Large spreadsheet-like data should be attached as a file rather than stored as an oversized **Rich Table**.
- Public-facing surfaces may restrict **Rich Table** size or availability.
- **Finding** is optional; simple VOC follow-up may go directly to **Task Request** without creating a **Finding**.
- **Finding** is used when multiple evidence sources, clusters, survey results, or explicit analysis need to be summarized before execution.
- **VOC** follow-up creates a **Task Request**, not a **Task** directly.
- **Task** is created after **Task Request** review, except for standalone internal work created from the Tasks surface (standalone create is deferred, FO ADR-0027).
- **Task Request Review** may be performed by workspace **Admin** or by **Developer** within the same **Managed System Permission Scope**.
- A **Developer** cannot review **Task Requests** for sibling **Managed Systems** without that scope.
- MVP allows the same **Developer** to create and approve a **Task Request** only when they have **Task Request Self-Approval** capability within their **Managed System Permission Scope**.
- **Task Request Self-Approval** requires a reason and explicit audit metadata.
- **Task Request Review** decisions are audited.
- A **Task** converted from an approved **Task Request** starts in Backlog by default.
- Approval means the work is accepted into the execution backlog; it does not mean immediate execution has started.
- A Backlog **Task** may have an assignee, but execution has not started until it moves to Todo or Doing.
- Assigned Backlog **Tasks** may appear in `내 Task` (`/my-tasks`, legacy phrasing `/tasks?view=my`) as planned work.
- Assigned-work views (Home's assigned-work panel, `내 Task` `/my-tasks`) aggregate work assigned to an **Actor**; they do not own the lifecycle of VOC, Task Request, Task, Survey, or Finding.
- A **Reporter** may see reporter-facing VOC status, public updates, and **Reporter Summary** for linked work on their own **VOC**.
- **Reporter Summary** must not expose **Finding** detail, **Task** internal comments, backlog priority, or Developer discussion.
- **Reporter Summary** may include public title, reporter-facing status, owning team public name, expected resolution date, last public update time, and a public update excerpt.
- **Reporter Summary** must not include internal priority, individual Developer names, internal due dates, root-cause analysis detail, severity, confidence, or private notes.
- **Reporter Summary** must not expose raw **Task Status** values; the canonical enum is defined in `docs/product/features/06-task-project-system.md` and locked by FO ADR-0003.
- Internal **Task Status** may inform public-safe **Reporter-Facing VOC Status**, but only through VOC-owned review/update behavior.
- **Public Update** may be written by workspace **Admin** or by **Developer** within the same **Managed System Permission Scope**.
- **User** cannot write **Public Updates**.
- **Internal Comment** and **Public Update** are separate communication types.
- MVP VOC conversation is an append-only timeline, not real-time chat.
- MVP has a public VOC conversation timeline for **Reporter Reply** and **Public Update**, and a separate internal timeline for **Internal Comment**.
- The public VOC conversation has no mentions, reactions, read receipts, threaded replies, or general message editing; **Internal Comments** and **Finding**/**Task** **Progress notes** allow @mentions.
- A **Reporter** may add **Reporter Replies** to their own **VOC**.
- **Reporter Reply** belongs to the public VOC conversation and is visible to scoped **Developer** and **Admin** users.
- **Reporter Reply** must not be stored as **Internal Comment**.
- A **Reporter Reply** may return a Waiting Reporter VOC to an active triage or follow-up queue.
- When a **Reporter Reply** arrives for a Waiting Reporter **VOC**, the internal queue state moves to follow-up needed or needs review.
- **Reporter Reply** does not automatically change **Reporter-Facing VOC Status**.
- **VOC Cluster** is not reporter-visible in MVP.
- **VOC Cluster** does not merge **VOC** records; each **VOC** remains independent.
- MVP **VOC Cluster** supports manual create, add/remove membership, and confirm; confirming a **VOC Cluster Suggestion** creates a human-curated Cluster. Suggestions themselves are not execution evidence or linkable records (FO ADR-0068). Cluster merge/split is a later feature.
- Cluster bulk update behavior is candidate-only; selected **VOC** records receive individual **Public Updates**.
- **VOC Triage State**, **Reporter-Facing VOC Status**, and **Task Status** are separate state machines with no automatic cross-mapping; canonical enums in `docs/product/features/15-data-contracts.md`, locked by FO ADR-0005.
- **Task Status** reaching Released may create a reporter-facing status review candidate; it does not automatically resolve the **VOC**.
- MVP uses one shared **Workflow Template** across all **Managed Systems**.
- **Managed System Workflow** customization is a future extension, not an MVP feature.
- An **Entity Link** connects two records of type **VOC**, Survey Response, **Finding**, **VOC Cluster**, **Task Request**, or **Task** within one **Workspace**, and only for the source/target/relation pairs in the runtime registry (`docs/architecture/platform-api/06-entity-linking-contract.md`).
- **Entity Link** carries one **Relation Type** from the controlled vocabulary; ad hoc strings are not allowed.
- Cross-system history is canonical through **Entity Link**, not via convenience columns on each table.
- **Entity Link** does not grant write ownership; the source-shaped route does not own the target.
- **Dashboard** surfaces actionable records; it does not aggregate chart metrics as its primary purpose in MVP.
- **Dashboard** is scoped by **Managed System Permission Scope** and is not duplicated per **Analytics Area** in MVP.
- Assigned-work views are filtered by assignee = the current **Actor**; **Dashboard** is filtered by **Managed System Permission Scope** regardless of assignee.
- A record may appear in both an assigned-work view (because it is assigned to me) and **Dashboard** (because it is in my scope); these are independent views, not different storage.
- Assigned-work views never widen beyond the current **Actor**; **Dashboard** never narrows to one assignee by default.
- A **Permission Request** is created by the requesting **Actor** and decided by an **Admin** within the same **Workspace**.
- A **Permission Request** decision may be `approved`, `rejected`, or `needs_more_info`; `needs_more_info` preserves identity for resubmission. The requester may edit a pending ask or withdraw an open ask to `cancelled`, retaining identity and history (FO ADR-0066; implemented #1080–#1086).
- A governed direct **Permission Grant** uses the same supported scope and self-approval policy as approval; an overlapping Explicit Deny must be lifted explicitly, and a matching open ask goes through review. Neither path changes **Role Level** (FO ADR-0066).
- **Sensitive Permission** grants and uses require a reason and are audited.
- Rejection alone permits a fresh **Permission Request**; overlapping Explicit Deny blocks creation and approval until lifted. Post-rejection retry restrictions are [deferred, not implemented](.planning/post-mvp-feature-backlog.md#permission-request-retry-policy-ser-24).

## Example Dialogue

> **Dev:** "Can only Users submit VOC?"
> **Domain expert:** "No. Admins, Developers, and Users are all AD-authenticated Actors and can submit VOC. The Reporter is whoever submitted the VOC; source context explains whether it came from direct use, proxy registration, or operational discovery."
>
> **Dev:** "Can a VOC be created without selecting whether it is about Tableau, Power BI, or Looker?"
> **Domain expert:** "No. Every VOC must belong to exactly one Managed System so triage, ownership defaults, permissions, and dashboard filters have a clear scope."
>
> **Dev:** "If Tableau has a default owner, does that mean the VOC is already triaged?"
> **Domain expert:** "No. The default owner pre-fills the actual owner field, so the VOC is assigned but still untriaged. A manager can still review, classify, and change the owner during triage."
>
> **Dev:** "Should we model Tableau as a Project?"
> **Domain expert:** "No. Tableau is a Managed System. A future Work Initiative can group execution work, but VOC scope and defaults come from the Managed System."
>
> **Dev:** "Is 'permission management' one shared Analytics Area across Tableau and Power BI?"
> **Domain expert:** "No. Analytics Areas are managed under one Managed System. Tableau permission management and Power BI permission management may share a name, but they are separate Analytics Areas."
>
> **Dev:** "Can a Tableau manager see Power BI VOC?"
> **Domain expert:** "Only if they also have Power BI scope or admin access. MVP permissions are scoped by Managed System, not Analytics Area."
>
> **Dev:** "If someone is a Power BI Developer, can they process Tableau VOC?"
> **Domain expert:** "No. Developer authority is granted inside Managed System scope. Power BI Developer access does not imply Tableau access."
>
> **Dev:** "Can a Finding or Task exist without a Managed System if it came from linked evidence?"
> **Domain expert:** "No. VOC, Finding, Task Request, Task, and Survey all carry exactly one Managed System in MVP. Links preserve context; they do not replace scope."
>
> **Dev:** "What if the same login issue affects Tableau and Power BI?"
> **Domain expert:** "Choose one Primary Managed System for the record. If both systems need separate handling, create separate records and link them as related."
>
> **Dev:** "Can the Reporter see the Task linked to their VOC?"
> **Domain expert:** "Only through Reporter Summary. They can see public-safe progress context, not internal task detail, finding detail, comments, or backlog discussion."
>
> **Dev:** "Can we show the linked Task's internal priority to the Reporter?"
> **Domain expert:** "No. Reporter Summary uses public-safe fields only, such as public title, public status, owning team public name, expected resolution date, and public update excerpt."
>
> **Dev:** "If a Task is Released, do we automatically mark the VOC as solved?"
> **Domain expert:** "No. Released work creates a reporter-facing status review candidate. The VOC public status changes only through the VOC-owned review/update flow."
>
> **Dev:** "Can Tableau and Power BI have different VOC statuses in MVP?"
> **Domain expert:** "No. MVP uses the same workflow template for every Managed System. Admin-managed per-system workflows are a later extension."
>
> **Dev:** "If a Developer registers a VOC after hearing a complaint from a User, who is the Reporter?"
> **Domain expert:** "The Developer is the Reporter because they submitted it. The source context is Proxy Report."
>
> **Dev:** "Do we need to store the person who originally felt the pain in a proxy report?"
> **Domain expert:** "No. MVP tracks the submitted problem, not a separate affected user. Put that context in the VOC description when useful."
>
> **Dev:** "Should the VOC creation form ask the Reporter to choose severity?"
> **Domain expert:** "No. Reporters describe the problem. Severity is an operational triage decision made later by Developer or Admin."
>
> **Dev:** "Can the Reporter choose Analytics Area?"
> **Domain expert:** "Yes, optionally. The choices must be limited to the selected Managed System and can be corrected during triage."
>
> **Dev:** "Can the Reporter rewrite the VOC after triage starts?"
> **Domain expert:** "No. Preserve the original description after triage starts. Additional details should be added as Reporter Replies."
>
> **Dev:** "Should users type Markdown or HTML to add screenshots and tables?"
> **Domain expert:** "No. The editor must be intuitive and WYSIWYG-first. Storage format is an implementation detail."
>
> **Dev:** "Do we need separate editors for VOC body, replies, public updates, and internal comments?"
> **Domain expert:** "No. Use one shared editor foundation and restrict features per surface."
>
> **Dev:** "If a user pastes a screenshot into the VOC body, is it just an attachment at the bottom?"
> **Domain expert:** "No. It should appear inline in the body. The system stores it as an attachment behind the scenes and references it from the rich content."
>
> **Dev:** "Is a pasted Excel range an image attachment?"
> **Domain expert:** "Not automatically for MVP. Rich Table support is spike-gated; large spreadsheets should be uploaded as attachments."
>
> **Dev:** "Can a user embed an external image URL in a VOC?"
> **Domain expert:** "No. External URLs can be links, but inline images must be uploaded as Inline Attachments so permissions and security checks apply."
>
> **Dev:** "Does every VOC need a Finding before work can start?"
> **Domain expert:** "No. Finding is optional. Use it when evidence or analysis needs to be summarized; simple VOC follow-up can go directly to Task Request."
>
> **Dev:** "Can a VOC create a Task directly?"
> **Domain expert:** "No. VOC follow-up becomes a Task Request first. A reviewed Task Request can be converted to a Task; standalone internal Tasks are created from the Tasks surface (standalone create is deferred, FO ADR-0027)."
>
> **Dev:** "Who can approve a Task Request?"
> **Domain expert:** "Workspace Admins can review all Task Requests. Developers can review Task Requests only inside their Managed System scope."
>
> **Dev:** "Can the same Developer create and approve a Task Request?"
> **Domain expert:** "Only if they have Task Request Self-Approval capability for that Managed System scope. They must provide a reason, and the decision is audited as self-approved."
>
> **Dev:** "When a Task Request becomes a Task, does it start in Todo?"
> **Domain expert:** "No. It starts in Backlog by default. Moving it to Todo is a separate execution planning decision."
>
> **Dev:** "Can a Backlog Task already have an assignee?"
> **Domain expert:** "Yes. Assignment can indicate planned ownership, but the work has not started until the Task moves to Todo or Doing."
>
> **Dev:** "Can the Reporter see that their linked Task is in Backlog?"
> **Domain expert:** "No. Raw Task Status values are internal. Reporter Summary shows public-safe progress through Reporter-Facing VOC Status and public updates."
>
> **Dev:** "Can a Developer publish an update to the Reporter?"
> **Domain expert:** "Yes, inside their Managed System scope. Users cannot write Public Updates, and Internal Comments remain private."
>
> **Dev:** "Can the Reporter answer when more information is requested?"
> **Domain expert:** "Yes. Their answer is a Reporter Reply in the public VOC conversation, not an Internal Comment, and it can move the VOC back into an active queue."
>
> **Dev:** "When the Reporter replies, do we automatically change the public status?"
> **Domain expert:** "No. The reply reactivates the internal follow-up queue. Public status changes remain an explicit VOC-owned decision."

## Flagged Ambiguities

- "Reporter" was used like a role and also like a customer person. Resolved: in MVP, **Reporter** is the **Actor** who submitted a specific **VOC**, not a standalone role or external **Contact**.
- "Customer" was used for the people who provide VOC. Resolved: this product is internal-only, so use **User** for the lowest internal role level; avoid external-customer language in MVP domain docs.
- "Project" can be confused with **Managed System** when users say things like "Tableau project" or "Power BI project." Resolved for MVP discussion: Tableau, Power BI, and Looker-like independent analytics programs are **Managed Systems**, and every **VOC** must select one.
- "Project Registry" was carrying Managed System responsibilities such as scope, defaults, and filters. Resolved: MVP uses **Managed System Registry** for those responsibilities; **Milestone** is the implemented Task grouping, and broader execution grouping would use **Work Initiative** (unimplemented) only if it becomes necessary.
- "Occurrence", "Template" and "Coverage" were used by the equipment-visualization (EV) repository with other meanings than AP. Resolved: AP keeps its definitions; the EV meanings are **EV Occurrence**, **EV Template**, **EV Coverage** (section 설비 시각화(EV)). **Carrier** agrees in both (a physical wafer container; EV adds that its wafers sit in the LoadPort Holding Site).
