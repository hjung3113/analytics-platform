Verdict: CHANGES

## Summary

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C12 | major | `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx:340` | CSV를 연 뒤 «행 추가»만 눌러도 파일명과 원문이 사라지고, «검사»는 그 파일을 다시 열기 전까지 검사하지 못한다. |
| C13 | major | `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:20` | 기존 양식의 머리글까지 붙여넣으면 그 줄이 정상 모델 행으로 검사돼, «적용» 시 머리글 이름의 카탈로그 항목을 만들 수 있다. |

`a8e04a567..4ed2cf731`에서 C11이 해결됐고 C3·C4·C10 및 부여 목록 소비자의 동작이 유지된다. `origin/main...HEAD`에서 남은 중대 지적은 카탈로그 가져오기 두 건이다.

Intent: differs — 일괄 회수와 Round 제외는 WP-8의 결정과 일치한다. 카탈로그에서 원본이 사라지거나 기존 양식의 머리글이 가져올 데이터가 된다.
Tests: missing — 재확인·대기·세션 전환과 플래너의 다섯 상태를 검증한다. CSV 보존과 기존 양식 머리글 거절 시험이 빠졌다.
Siblings: C12의 `onDraftChange`와 C13의 `importGridText` 사용처를 검색했다. 다른 소비자 위치는 없다. Details에 검색식과 위치를 기록했다.
미확인: `4ed2cf731`의 실서버·데스크톱 재캡처, 운영 번들, 현재 HEAD의 CI 결과. 리뷰에서는 시험 스위트와 빌드를 실행하지 않았다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, vercel-react-best-practices/SKILL.md
Rules applied: AP addendum §Quality의 State·Silence, ADR-0183의 입력 보존.
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02, ADR-0183 규칙 5·7·9·12.
Rule proposal: `menus/log-dev/AGENTS.md` — 카탈로그 가져오기에서 연 CSV는 명시적으로 입력 원본을 바꿀 때까지 보존한다. 기존 양식의 머리글이 격자 데이터에 들어가면 첫 행의 오류로 표시하고 검사를 막는다. 두 경우를 검사 요청 시험으로 고정한다.

## Details

### C12 · 빈 행 추가가 열린 CSV를 지움

PR 초안에서 다루지 않은 위험이다. 모델 가져오기에서 유효한 CSV를 열면 `ImportWizard.tsx:348–354`가 격자를 빈 상태로 되돌리고 CSV 원문과 파일명을 저장한다. 실서버 기록의 `c-4-csv-header-first-line.png`도 이 입력 상태를 설명한다. 사용자가 «행 추가»를 누르면 `PastedRowsInput.tsx:109–114,180–181`이 빈 행 배열을 `onDraftChange`로 전달한다. `ImportWizard.tsx:340–342`는 파일명을 지우고 `importGridText`의 결과로 원문을 덮어쓴다. `importModel.ts:20–26`에서 빈 행만 있는 격자의 직렬화 결과는 빈 문자열이므로 `ImportWizard.tsx:181–186`은 «검사»에서 파일을 전송할 수 없다. 파일을 다시 열면 복구할 수 있다. `origin/main`에서는 CSV 원문을 같은 편집 칸에 넣었고 빈 행을 추가하는 별도 조작이 없었다.

`ImportWizard`에서 CSV가 선택된 동안 격자 편집을 잠그고 «CSV 제거»로 입력 원본 전환을 명시한다. 파일 원문은 기존 서버 검사 경로로 전달한다. `ImportWizard.test.tsx:165–179`에서 현재 검사하는 CSV 요청에 더해, 유효한 CSV를 연 다음 빈 행 추가를 시도해도 «검사»에 원래 파일명과 원문이 전달되는 경우를 고정한다. 이 시험은 현재 코드에서 파일명이 먼저 사라지고 검사 요청도 보내지 않아 실패한다.

### C13 · 머리글이 적용할 모델로 들어감

기존 가져오기 화면에서 복사할 수 있던 «설비사명 / 공정명 / 모델명» 머리글을 포함한 표를 그대로 붙여넣으면 첫 행의 필수 셀이 모두 채워져 격자 검사를 통과한다(`ImportWizard.tsx:332–341`). `importGridText`는 첫 행을 포함한 모든 비어 있지 않은 행을 데이터로 변환하고 정규 머리글을 앞에 붙인다(`importModel.ts:16–26`). 서버는 첫 줄만 머리글로 분리하고 나머지를 데이터로 만든다(`import-file.ts:140–151`). 따라서 복사한 머리글의 글자들이 이름과 코드로 쓰이고(`import-plan.ts:170–214`), 빈 카탈로그에서는 «설비사명» 설비사 아래 «모델명» 모델과 «공정명» 공정을 추가할 수 있다. 충돌과 오류가 없으면 행별 검사 결과를 건너뛰므로 적용 요약의 건수에만 이 행이 포함된다(`ImportWizard.tsx:167–178,395–408`). 기존에는 같은 텍스트가 그대로 서버에 전달돼 첫 줄이 머리글로 소비됐다. 현재 안내대로 머리글 아래 행만 복사하면 우회할 수 있다.

가져오기 소비자에서 첫 행 전체가 기존 양식의 머리글과 일치하면 오류 위치와 «머리글 아래 행만 붙여넣어 주세요»를 표시하고 검사 요청을 막는다. 값은 보존해 첫 행을 직접 지울 수 있게 한다. `knowledge-import-wizard.test.tsx:57–71`의 첫 오류 포커스·요청 0건 검증에 기존 머리글과 데이터 행을 붙인 경우를 더한다. 현재 코드에서는 그 경우 `importPaste`를 보낸다.

Siblings: C12는 `rg -n 'onDraftChange=|setSourceName\(null\); setGridRows\(next\)' menus platform apps/platform-web packages/sdk/components -g '*.tsx'`에서 `ImportWizard.tsx:340–341`만 나온다. C13의 `rg -n 'TEMPLATE_HEADER|importGridText\(' menus platform apps/platform-web packages/sdk/components -g '*.ts' -g '*.tsx'`는 `importModel.ts:19,20,26`과 해당 호출 `ImportWizard.tsx:341`만 찾는다. 둘 다 지적과 같은 경로다. CSV 파일의 원문을 직접 보내는 경로에서는 서버가 머리글을 분리한다.

### 5라운드 수정 검증

- **C11 해결.** `batchAttempts.ts:48–50,66–79`는 새 공통 사유를 입력해도 목록에 있는 `sent-unknown` 행을 원래 사유와 재실행 콜백으로 예약한다. `BatchActionBar.tsx:175–192`는 그 콜백을 호출하며, `permission-grants-screen.tsx:298–337`의 콜백이 보존한 키와 사유를 그대로 전송한다. 서버는 작업공간 관리자 검사 뒤 대상과 사유의 해시로 요청을 재생한다(`grant-admin-service.ts:495–526`). `permission-grants-batch.test.tsx:381–407`은 재확인 행의 원래 키·사유와 신규 행의 새 키·사유를 각각 비교한다. FIX6에 수정 전 실패와 같은 경로의 변이 실패가 기록돼 있다.
- **C3 유지.** 권한·행 자격을 최종 전송 관문에서 확인하고 `RevokeSendRefused`를 응답 유실로 분류하기 전에 처리한다(`permission-grants-screen.tsx:285–334`). `batchAttempts.ts:89–99`는 전송 전 탈락을 실패·재확인에서 빼고 `BatchActionBar.tsx:227–230`은 해당 ID를 선택에서 뺀다. `permission-grants-batch.test.tsx:409–435`는 오프라인으로 지연된 전송 전에 행을 없애고 POST 0건, 실패 목록·재시도 없음, 선택 정리를 고정한다. `:202–228`은 이미 전송한 건의 원래 키와 사유를 고정한다. FIX4에 오분류와 키 교체의 변이 실패가 기록돼 있다.
- **C4 유지.** `BatchActionBar.tsx:199–216,237–255,259–261`은 성공 ID를 즉시 빼고 목록에 있는 선택만 센다. 대기 취소는 타이머를 중단하고 확정 결과를 남긴다. `permission-grants-batch.test.tsx:441–491`은 현재 체크·선택 수, 남은 행 수, 취소 뒤 확정 결과와 추가 전송 0건을 비교하고 `:494–515`는 화면 이탈 알림을 확인한다. `:302–324`는 지정한 대기 시간과 같은 키로 재개하는 요청 순서를 고정한다. 세션 교체 시험 `:562–602`는 시계를 진행시켜 추가 POST와 이전 세션 UI·알림이 없음을 확인한다. FIX4의 수·취소·세션 변이와 SDK `BatchActionBar.test.tsx:132–160`의 대기 전송 경계가 이 조건을 지킨다.
- **C10 유지.** 목록에서 이미 사라진 재확인 행은 일반 실행의 `waiting`에서 제외되고 `sent-unknown`으로 남아 별도 재시도에 들어간다. 실행 시작 뒤 사라진 재확인 행은 원래 요청으로 처리한다(`batchAttempts.ts:39–42,58–79,102–107`). 막대의 대기 목록과 수는 같은 배열에서 나온다(`BatchActionBar.tsx:259–290`). `permission-grants-batch.test.tsx:326–379`는 두 경우의 대기 행 이름·수, 자동 재개와 별도 재확인의 요청 순서·키·사유를 모두 비교한다. FIX5·FIX6에 후보 필터를 뺀 변이 실패가 기록돼 있다.
- **플래너와 소비자.** `batchAttempts.test.ts:20–96`의 21건은 새 실행·실패 재시도·결과 반영에서 `waiting`, `sent-unknown`, `settled-ok`, `settled-failed`, `dropped-before-send`를 다룬다. 대기 중 이전 실패 보존, 429 콜백 유지와 초 올림, 행 갱신·선택 해제도 비교한다. `PermissionGrantBatchList.tsx:13–15,26–48,61–72`의 사용자·리비전·Context별 마운트, 일반·Shift 선택 잠금과 성공·탈락 콜백은 그대로 연결된다. 기존 SDK 및 Access 시험은 이번 라운드에서 수정하지 않았고 C11 시험만 추가했다.

### 전체 diff와 검증 기록

- 부여의 목록 거절·탭 건수·동작 안내, Space 표시명, 알림의 Actor·작업공간 경계와 공유 잠금·커서, HTML 병합 거절, 카탈로그의 명시적 적용을 대조했다. Round 폼에 diff가 없고 개발용 회수 목업 플러그인은 opt-in 개발 조립에서만 로드한다.
- FINAL4가 인용한 `.review/capture-realserver/NOTES.md`에서 `60f81748b`의 회수 429 같은 키 재전송·감사 7행, 알림 135건, 카탈로그 검사 전후와 적용 뒤 DB 수치를 확인했다. 앞선 호스트 기록은 권한 통합 1,068건과 알림 통합 39건 통과를 명시한다. FIX6는 집중 시험 33·38·380건, 세 패키지 typecheck·lint, 변이 17건의 실패·복원을 기록한다. 두 범위의 `git diff --check`를 직접 확인했다.

<!-- W-3764b-FINAL5-DONE -->
