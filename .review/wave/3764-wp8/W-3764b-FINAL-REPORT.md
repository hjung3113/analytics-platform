Verdict: CHANGES

## Summary

Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md
Intent: differs — 확정한 표 머리·격자와 Round 제외 범위는 반영했다. 진행 중 선택 해제와 실서버의 행별 호출 한도 탓에 약속한 일괄 동작이 깨지며, 기존 권한 변경 메모 두 줄도 삭제됐다.
Tests: missing — 기본 흐름, 초점, 부분 실패는 확인한다. 실행 중 선택 변경, 응답 유실 뒤 기존 키 재생, 429 복구, 알림 커서·두 진입점·세션 교체, 병합 HTML 및 `<br>`를 검증할 시험이 없다.
Rules applied: AP 리뷰 규칙 실서버 증거, ADR-0183 규칙 4·5·9·12.
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02.
Rule proposal: 아래 `규칙 제안` 참조.

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C1 | blocker | .review/W-3764b-FINAL-TASK.md:3 | [AP 실서버 증거] 실서버 캡처 누락. PR 초안에 인용된 캡처는 목업이다. |
| C2 | blocker | platform/access/src/pages/PermissionGrantBatchList.tsx:51 | [ADR-0183 규칙 12] 실행 중 체크를 풀어도 처음 선택했던 행이 회수된다. |
| C3 | major | packages/sdk/components/src/table/BatchActionBar.tsx:72 | 회수 성공 응답이 유실되면 목록에서 사라진 행의 멱등 재생이 막힌다. |
| C4 | major | apps/platform-api/src/lib/rate-limit-tiers.ts:39 | 회수 5회·알림 상태 변경 60회/분 제한을 넘으면 일괄 처리가 남은 행에 429를 반복한다. |
| C5 | major | packages/feature/screens/src/features/home/InboxPanel.tsx:203 | [ADR-0183 규칙 9] 알림 페이지와 벨 팝오버에서 동시에 «모두 읽음»을 시작할 수 있다. |
| C6 | major | packages/sdk/components/src/table/clipboardRows.ts:12 | [ADR-0183 규칙 4] HTML 붙여넣기가 병합 셀의 열 위치와 셀 안 `<br>` 경계를 버린다. |
| C7 | major | packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx:243 | [ADR-0183 규칙 5] Scope가 다른 회수 대상의 이름이 같고, 행 상세 단추의 접근 이름에는 원시 capability ID가 들어간다. |
| C8 | minor | platform/access/changes/3764.md:2 | 기존 권한 그룹·규칙 생성 및 직접 부여 변경 메모 두 줄이 덮어써졌다. |
| C9 | minor | menus/log-dev/log-knowledge/src/messages.ts:1007 | 가져오기 복구 안내가 머리글까지 복사하도록 시켜 격자 안내와 충돌한다. |

Siblings: 아래 검색 결과 및 상태 참조.

미확인: 실서버 응답·감사 캡처, 최종 HEAD의 호스트 `VERIFY`와 운영 번들 검사. 리뷰 중 시험·빌드 미실행.

## Details

`git diff origin/main...HEAD`의 HEAD는 `b5eb4d7a6`이다. 구현자 보고서 세 편, PR 본문 초안, ADR-0183과 WP-8의 인수 기준을 대조했다. `platform/access` 자체 `AGENTS.md`는 없으며 상위 가이드를 읽었다.

### C1 · 실서버 증거

최종 태스크는 실서버 캡처 경로를 지정하지 않았다. `.review/pr-body.md:37`은 목업이라고 명시하고 `.review/capture-wp8/`의 재현 절차도 `VITE_AP_WP8_MOCK=1`을 쓴다. `.review/W-3764b-VERIFY.md`는 없다. 실서버에서 부여 목록을 읽고 승인된 행만 회수한 뒤 감사의 대상·사유를 확인한 응답, 권한 거절 응답, 카탈로그 검사와 적용의 경계, 알림 커서와 일괄 쓰기 결과를 캡처해 태스크에서 가리킨다.

### C2 · 실행 중 선택 해제

`BatchActionBar.tsx:85,101`은 눌렀을 때의 `selectedIds`를 순회한다. 막대의 선택 해제와 실행 단추는 처리 중 잠기지만 소비자의 행 체크박스와 Shift 범위 선택은 그대로 동작한다(`PermissionGrantBatchList.tsx:51–61`). 첫 응답이 보류된 사이 둘째 행의 체크를 풀면, `permission-grants-screen.tsx:260–264`는 관리자 여부와 활성 부여만 보고 둘째 행을 회수한다. 막대의 실행 잠금을 행 선택에도 동기적으로 적용하고 처리 중임을 안내한다. 지연 응답 중 체크와 Shift 선택을 시도하는 통합 시험으로 둘 다 고정한다.

### C3 · 응답을 잃은 회수

서버가 둘째 행을 회수하고 응답만 끊기면 클라이언트는 실패로 기록한다. 셋째 행 성공 뒤 공유 무효화가 부여 목록을 다시 읽으면 둘째 행이 사라진다(`useRevokePermission.ts:111–116`). SDK는 사라진 행을 재시도 후보에서 빼고 행 객체도 확인한다. 소비자의 `canRun` 역시 활성 목록에 없는 ID를 막는다. 이 경우 표에서 고를 수 없는 행이 선택에 남고 기존 키는 회수 결과를 확인하는 데 쓰이지 않는다. 이미 전송했으나 결과가 불명확한 행에는 승인된 선택의 이름·사유·키를 보존한다. 같은 관리자 경계에서 기존 키로 서버 결과를 확인하고, 새 실행에는 활성 행 검사를 적용한다. 서버는 같은 키를 재생하기 전에 `assertAdmin`을 호출하며 새 회수는 트랜잭션 안에서 활성 여부를 확인한다(`grant-admin-service.ts:489–526`, `revoke-command.ts:40–47`). 응답 유실, 다른 행 성공 뒤 목록 갱신, 재시도의 세 단계와 두 요청의 `Idempotency-Key` 일치를 시험한다. 현재 통합 시험은 최초 503에서 서버 상태를 유지하고 요청 본문의 ID·사유만 검증한다(`permission-grants-batch.test.tsx:68–82,119–121`).

### C4 · 쓰기 한도

작성자가 명시하지 않은 실서버 위험이다. 회수 경로는 `sensitive` 5회/분, 알림 읽음·보관 경로는 `notificationState` 60회/분을 사용한다(`permissions/routes.ts:747`, `notifications/routes.ts:68–69,98–99`). 짧은 시간에 6개 부여를 회수하거나 61개 알림을 읽으면 빈 버킷에서 시작해도 한도에 닿는다. 알림 서버 시험은 61번째 요청에 429를 기대한다(`notifications/__tests__/routes.integration.test.ts:1051–1070`). 두 루프는 거절 뒤 남은 행을 그대로 진행하고, Inbox는 오류 종류를 버리고 실패 수만 집계한다(`BatchActionBar.tsx:101–120`, `InboxPanel.tsx:227–234`). 기존 명령과 감사 경로를 유지하면서 429의 `Retry-After`를 사용해 남은 행을 보류하고 재개하도록 고친다. 대기와 미실행 행을 화면에 표시하고 그 전에 세션이 바뀌면 큐를 폐기한다. 한도에 닿은 행의 요청을 재개할 때 회수 키를 유지한다. API 클라이언트가 이미 재시도 시간을 해석한다(`client.ts:121–123,162`).

### C5 · 알림 쓰기 잠금

`bulkReadActive`와 변이 상태가 패널 인스턴스별이다. 알림 페이지 위에서 셸 벨을 열면 동일 `featureQueryClient`를 쓰는 두 인스턴스가 각각 버튼을 제공한다. 두 곳에서 누르면 각자의 캐시 객체 검사를 통과하고 같은 미확인 알림 ID에 POST한다. 패널이 닫힌 뒤 다시 열려도 같은 문제가 생긴다. 세션 세대와 공유 QueryClient를 기준으로 실행 상태를 한 곳에서 소유하고 두 진입점과 개별 읽음 동작이 이를 따른다. 세션 교체 시 `featureQueryClient.clear()`로 기존 `Query` 객체를 제거하므로 현재 코드의 다음 POST 차단은 동작한다(`feature/session.ts:88–93`, `InboxPanel.tsx:206–208,227–238`). 다만 진행 중인 직접 조회에는 `signal`이 없어 이전 세션의 응답이 공용 알림 읽기 훅에 전달될 수 있다(`InboxPanel.tsx:215–218`, `lib/api/notifications.ts:42–43`). 공유 실행을 취소할 때 조회도 중단한다. 두 패널 사이 중복 제출, 둘째 커서 페이지, 부분 실패와 세션 변경을 시험한다.

### C6 · HTML 붙여넣기 좌표와 경계

`template`을 문서에 붙이지 않고 문자열만 넘겨 스크립트·이벤트 핸들러 실행이나 레이아웃 주입 경로는 없다. `row.cells`는 앞 행이 차지하는 `rowspan` 열을 건너뛴 물리 셀만 열거한다. 예를 들어 설비사 셀이 두 행에 걸친 범위를 채워진 두 행에 붙이면, 둘째 행의 공정이 설비사 칸으로, 모델이 공정 칸으로 들어가고 예전 모델 칸이 남는다(`PastedRowsInput.tsx:137–144`). 세 칸에 값이 있으므로 로컬 필수 검사를 통과한다. `<br>`도 `textContent`에서는 빠져 각각의 조각이 붙는다. HTML 변환에서 `<br>`을 공백으로 해석하고, 병합 범위는 바꾸기 전에 거절해 병합 해제 후 다시 붙이도록 안내한다. 병합 거절 시 기존 격자를 보존하는 시험과 HTML 줄바꿈 시험을 추가한다. 현재 SDK의 HTML 시험은 평범한 두 셀과 엔티티 디코딩만 다룬다(`PastedRowsInput.test.tsx:54–58`).

### C7 · 회수 대상 이름

새 체크박스와 실패 목록은 같은 `row.label`을 쓴다. 한 사람이 동일 권한을 여러 Site·공정 또는 관리 시스템에서 받으면 어느 부여를 고르는지 이름에서 구분할 수 없다. 행 상세 단추는 `getCapabilityDisplayLabel`이 반환하는 ID와 `meta`의 원시 capability를 접근 이름에 포함할 수 있다(`permission-grants-screen.tsx:394,409`, `copy/capabilities.ts:12–20`, `ObjectRow.tsx:74–78,128–138`). 화면에 이미 쓰는 Scope·시스템 이름으로 선택과 실패의 이름을 구분한다. 상세 단추에도 사람·권한 표시명·범위로 접근 이름을 주고 기술 식별자는 별도 정보로 둔다. 같은 사람·권한의 서로 다른 Scope와 미선언 capability를 시험한다.

### C8 · 변경 메모

`origin/main:platform/access/changes/3764.md`의 «권한 그룹 생성»·«규칙 생성» 버튼 및 `grantCapability` 등 네 주소 키를 통한 직접 부여 설명이 삭제됐다. 두 줄을 복원하고 이번 변경을 아래에 붙인다. FIX1에서 Round 쪽의 같은 덮어쓰기는 이미 복구했다.

### C9 · 머리글 안내

`messages.ts:911`은 머리글 아래의 데이터 행을 붙이라고 하고 `messages.ts:1007`은 읽기 실패 때 머리글을 함께 복사하라고 한다. 격자는 머리글을 제거하지 않고 `importGridText`가 전송용 머리글을 앞에 하나 더 붙인다(`importModel.ts:16–26`). 격자에 붙일 때는 데이터 행만 복사하고 CSV로 열 때는 첫 줄에 머리글을 포함하도록 복구 문구를 고친다.

### 확인한 경로와 시험

- 회수는 단건용 `useRevokePermission`과 `/permissions/grants/:id/revoke`를 재사용한다. 감사·알림·활성 부여 변경은 같은 트랜잭션에 있고, 관리자 캐시와 행 만료 확인은 각 전송 직전에 수행한다. 부여 목록의 새 막대는 기존 관리자 표시 관문 안에 있다. 권한 거절 후 행과 선택을 가리는 기존 ADM-01 시험, 탭 건수 ADM-02와 부여 단추 ADM-04 시험은 변경되지 않았다. 알림 읽기의 서버 쓰기도 요청 Actor와 workspace에 묶이며 다른 Actor의 행에 대한 404를 검증하는 기존 NTF-02 시험이 남아 있다(`notifications/repo.ts:99–113`, `notifications/__tests__/routes.integration.test.ts:933–950`).
- 카탈로그 초안 소유자는 adapter·session 객체·커널 revision·Scope이며 일치할 때만 복원한다. 열 순서와 인용 규칙을 보존한 TSV를 기존 `importPaste`에 보내고, `importValidate` 이후 서버가 오류·충돌이 없다고 표시한 `validated`에서만 4단계로 간다(`import-plan.ts:423–424`). 검사 요청은 스테이징과 검증까지다. 카탈로그 쓰기는 명시적으로 «적용»을 눌러야 시작한다. 앱 테스트는 오류 셀의 초점·행 수·요청 0건, 검사 단계와 적용 전 액션 목록, 정확한 TSV, 단계 이동 후 초안 복원을 고정한다(`knowledge-import-wizard.test.tsx:57–120`).
- SDK 시험은 선택한 세 행·공통 사유(`BatchActionBar.test.tsx:44`), 행별 거절 및 실패행 재시도(`:54,62`), 지연 요청 중 재제출(`:78`), 필수 사유 초점(`:101`)을 검증한다. 격자 시험은 30행 TSV, 인용 탭·개행·따옴표, 평문 붙여넣기, 행 한도, 삭제 이름과 행별 오류를 검증한다(`PastedRowsInput.test.tsx:26–104`).
- Inbox 기존 키보드 시험의 한 번 추가 Tab은 새 머리 단추에 초점이 닿는지 확인한다. 이후 보관 단추 초점과 기존 툴팁 검증을 유지했다(`InboxPanel.test.tsx:450–466`). 새 시험은 한 페이지의 두 POST만 고정한다(`:498–508`). 카탈로그의 빈 입력 시험은 눌러 검증하도록 바뀐 결정에 맞췄고, 잘못된 머리글 시험은 기존 텍스트를 CSV 경로로 보내 같은 거절을 검증한다. FIX1·FIX2가 보고한 Round·시안 A/B 전용 시험 삭제는 제거된 제품 경로와 일치하고, 확정 화면의 회수·입력·단계 전환 시험이 남아 있다.
- 최종 diff에 Round 폼과 모델 메뉴 변경은 없다. `write-look-variant`와 `PermissionGrantBatchPrototype`은 없으며 이전 `?variant=`는 두 회귀 시험 URL에만 남는다. 목업 플러그인은 opt-in인 mock dev serve에만 등록되고 운영 그래프는 mock 조립을 제외한다(`vite.config.ts:45–54,75–88`). 공개 SDK export와 변경 메모 두 줄이 있으며, 신규 소비·프리미티브 import는 패키지 경계에 맞는다. `git diff --check origin/main...HEAD` 통과. 구현자 보고서의 집중 시험·변이·lint/typecheck 결과를 읽었으며, 마지막 정렬 커밋을 포함한 독립 실행 결과는 확인하지 못했다.

### Siblings

| ID | 실행한 `rg` 검색 | 같은 경로 및 상태 |
| --- | --- | --- |
| C1 | `real-server\|실서버\|목업` — 최종 태스크, PR 초안, FIX2 보고서 | 부여 회수·가져오기·알림 모두 실서버 증거 미확인. 초안의 확인 근거는 목업. |
| C2 | `target\.canRun\(row\)\|setDisplayedRange\(` — SDK 표·권한 부여 소비자 | `BatchActionBar.tsx:111`과 `PermissionGrantBatchList.tsx:54`가 한 실행 경로. 다른 제품 `BatchActionBar` 소비자는 없음. |
| C3 | `selection\.has\(failure\.id\).*byId\.has\|previous\?\.reason === reason\|runIdempotent` — 막대·부여 화면·서버 권한 서비스 | 부여 화면의 `:272` 키 재사용은 활성 행에 한해 동작. 서버 `grant-admin-service.ts:520`에 재생 경로 구현됨. 같은 서비스의 `:340,398,608`은 다른 명령의 서버 키 처리이며 이 SDK 후보 필터를 거치지 않음. |
| C4 | `rateLimitConfig\??\.(sensitive\|notificationState)` — 권한 및 알림 라우트 | 권한 `routes.ts:168,649,671,829`의 다른 단건·서버 묶음 명령과 알림 `routes.ts:98`의 단건 보관도 버킷 사용. 이번 클라이언트 반복 실행은 회수와 전체 읽음 두 곳 모두 미수정. |
| C5 | `bulkReadActive\|<InboxPanel` — Inbox·벨·알림 페이지 | `RecentInbox.tsx:14` 및 `Notifications.tsx:16` 모두 같은 인스턴스별 잠금을 쓰며 공유 잠금 미수정. |
| C6 | `\.textContent \?\?\|template\.innerHTML` — `clipboardRows.ts`, `clipboard.*table\|table.*clipboard\|parseTsv\|parseSpreadsheetPaste` — SDK UI·컴포넌트 | 같은 HTML 입력 변환은 `clipboardRows.ts` 한 곳. `tableExport.ts:147` 및 `useTableTransfer.ts` 검색 결과는 내보내기 경로. |
| C7 | `getCapabilityDisplayLabel\(item.capability, declared\)\|copy\.select\(row.label\)` — 부여 상세·목록과 접근 메뉴 | `permission-grants-screen.tsx:394` 공용 행을 쓰는 거절 탭에도 원시 capability가 접근 이름에 들어가며 미수정. 일괄 선택 이름을 쓰는 다른 제품 소비자는 없음. |

규칙 4·12의 후속 적용 후보도 확인했다. `rg -n '폐기\|revoke\|archiv' -g '*[Tt]oken*'`의 `ApiTokensScreen.tsx:130`은 토큰을 한 행씩 폐기하며 미수정이다. `rg -n -i '그룹 멤버\|그룹 구성원\|remove.*member\|member.*remove'`의 `VocClusterDetailPanel.tsx:401`은 VOC 묶음 멤버를 한 행씩 제거하며 미수정이다. 토큰·그룹 멤버 일괄화는 PR 초안이 WP-12로 미룬 범위다. `rg -n -i 'paste\|붙여넣\|textarea\|parseTsv'`의 `DraftDrawer.tsx:206`은 명세 TSV를 여전히 여러 줄 텍스트로 받으며 미수정이다. 명세 입력은 복수 행 종류와 기존 파일 문법을 보존해야 하므로 별도 전환 범위로 본다. Round의 경로·해시·순서 폼은 리드가 제외한 그대로다.

### 규칙 제안

- C2 · `packages/sdk/components/src/table/AGENTS.md` — 행별 일괄 쓰기 중 소비자의 체크박스와 범위 선택도 잠그고 지연 응답으로 검증한다.
- C3 · `packages/sdk/components/src/table/AGENTS.md` — 한 번 보낸 행은 응답 유실과 목록 갱신 뒤에도 동일 권한 경계에서 이전 시도의 사유와 키로 결과를 확인할 수 있어야 한다.
- C4 · `packages/feature/screens/AGENTS.md` — 행별 명령을 반복하는 동작은 서버 제한 응답에서 보류된 행과 재개 시점을 보이며 429 뒤 남은 행에 연속 요청을 보내지 않는다.
- C5 · `packages/feature/screens/src/features/home/AGENTS.md` — 전체 읽음 실행은 알림 페이지와 벨이 세션 세대별로 공유하고 세션 교체 시 남은 작업과 조회를 끝낸다.
- C6 · `packages/sdk/components/src/table/AGENTS.md` — HTML 붙여넣기는 셀 좌표와 줄 경계를 지키며 지원하지 않는 병합을 현재 입력을 바꾸기 전에 보고한다.

<!-- W-3764b-FINAL-DONE -->
