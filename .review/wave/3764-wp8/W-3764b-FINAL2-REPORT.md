Verdict: CHANGES

## Summary

Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, `vercel-react-best-practices/SKILL.md`
Intent: differs — 일괄 회수·격자·알림의 구현 범위는 PR 초안과 일치하지만, 회수 대기 중 일부 결과와 재확인 자격을 잘못 표시한다.
Tests: missing — 원래 키 재생·429 재개·공유 잠금 시험은 있다. 전송 관문에서 탈락한 행, 부분 완료 뒤 대기 취소, 회수 대기 중 세션 교체, Space 표시명 시험이 빠졌다.

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C3 | major | `packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx:297` | HTTP 전송 전 취소된 회수를 응답 유실로 기록해 자격 검사를 건너뛰는 재확인을 만든다. |
| C4 | major | `packages/sdk/components/src/table/BatchActionBar.tsx:230` | [ADR-0183 규칙 12] 이미 회수된 행까지 «선택»으로 세고, 대기 취소 시 이미 확정된 결과를 버린다. |
| C7 | major | `packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx:249` | [ADR-0183 규칙 5] Space 부여의 원시 slug가 새 선택·실패·대기 이름 및 행 열기 버튼 이름에 들어간다. |

Siblings: C3 같은 취소·확인 조합 없음. C4 알림 대기 건수는 수정됨. C7 부여 상세·회수 확인에도 같은 slug가 남는다. 실행한 검색과 각 위치는 아래 참조.

미확인: 부여 화면의 세션 전환과 비관리자 거절의 별도 브라우저 캡처, FIX3의 DB 변이 실행 및 운영 번들. 호스트 통과 결과는 태스크 기록을 인용했다. 리뷰에서 시험·빌드를 실행하지 않았다.

Rules applied: ADR-0183 규칙 5·12.
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02, ADR-0183 규칙 4·9.
Rule proposal: `packages/sdk/components/src/table/AGENTS.md` — 전송 관문에서 탈락한 행과 응답이 유실된 행을 구분하고, 대기 취소 시 확정 결과를 보존한다.

## Details

`60f81748b`의 `git diff origin/main...HEAD`와 1차 보고서의 HEAD인 `b5eb4d7a6` 이후 수정분을 대조했다. `git diff --check origin/main...HEAD`는 통과했다. PR 초안에 없던 위험은 회수의 마지막 전송 관문에서 요청이 거절됐는데도 응답을 잃은 행으로 분류되는 경우다.

### C3 · 전송되지 않은 행의 재확인

기존 결함을 재현하던 경로는 고쳤다. 응답을 잃은 행의 이름을 보존하고 목록에서 빠져도 원래 사유·키로 재확인한다. `platform/access/src/pages/__tests__/permission-grants-batch.test.tsx:192`에서 활성 목록에서 사라진 행의 재시도 버튼과 요청 키·사유를 확인한다. FIX3 기록에서 가시 행이 있어야 재확인하도록 되돌리면 버튼이 잠기고, 키를 다시 만들면 요청 일치 검증이 실패했다. 재생 전 관리자 확인과 신규 키의 활성 검사를 각각 `apps/platform-api/src/modules/permissions/grant-admin-service.ts:495,507,520` 및 `__tests__/revoke.integration.test.ts:789`에서 확인했다.

새 코드에 남은 경로는 행이 두 자격 확인 사이에 사라지는 경우다. `permission-grants-screen.tsx:284–288`에서 1차 확인 후 변이 함수를 예약한다. 목록 갱신 등으로 행이 사라지면 `useRevokePermission.ts:97–102`에서 HTTP 전송 전에 `CancelledError`가 발생한다. 관리자 세대와 실행 신호가 유효하면 `permission-grants-screen.tsx:292–298`은 이 오류에 `confirm`을 붙인다. 막대는 다시 시도할 때 이 행에는 활성 목록 검사를 적용하지 않는다(`BatchActionBar.tsx:103–105,165–178`). 서버의 신규 회수 자격 검사는 유지되지만, 목록에 없던 미전송 행은 정리되지 않고 재확인 동작이 새 HTTP 요청을 보낸다. 현재 `permission-grants-batch.test.tsx:221`은 다음 순회에 들어가기 전에 행을 없애므로 이 분기를 지나지 않는다.

마지막 전송 관문의 `CancelledError`를 전송 전 결과로 명시해 막대에 돌려준다. 사라진 행은 선택에서 빼고 만료·권한 거절은 각각의 사유를 표시한다. 확인 콜백은 실제로 전송한 뒤 결과를 잃었을 때만 만든다. 두 관문 사이에서 변이를 보류한 뒤 목록에서 행을 없애면 최초 요청과 재확인 요청이 모두 없어야 한다는 회귀 시험을 추가한다.

### C4 · 429 대기와 부분 완료

두 루프 모두 429에서 다음 전송을 멈춘다. 기존 API 클라이언트는 `Retry-After`의 초·날짜 형식을 파싱하며, 소비자는 헤더 또는 오류 본문의 간격을 쓰고 없으면 5초를 표시한다(`packages/feature/screens/src/lib/api/client.ts:283`, `types.ts:33–58`). 0초 값의 최소 대기는 1초다. 권한 회수는 같은 키로 대기 행부터 보낸다. `permission-grants-batch.test.tsx:292`의 키 비교는 키를 다시 발급하는 변이를 잡고, SDK `BatchActionBar.test.tsx:132`는 4초 직전까지 전송이 한 건임과 선택 해제·언마운트 뒤 전송이 없음을 검증한다. `InboxPanel.test.tsx:990,1020`은 3초 전후 전송 순서, 같은 알림부터 재개, 실패 종류, 화면 이탈·캐시 교체 뒤 요청 0건을 검증한다. 실서버 회수도 6번째 429의 60초 뒤 같은 키로 6번째부터 재개했다.

대기 중 부여 화면의 «7개 선택»과 비활성 «7개 권한 회수»는 실제 체크된 두 행과 모순된다. `.review/capture-realserver/a-seven-3-waiting-429.png`에서 다섯 행은 목록에서 이미 사라졌다. `BatchActionBar.tsx:184–186,213–226,245–254`는 성공 ID를 마지막까지 쌓아 두고 처음 선택한 수를 현재 수로 표시한다. 대기 중 «선택 해제»가 실행되면 `:230–239`가 타이머와 보고서를 지운다. 이미 반영된 회수와 대기 취소를 구분하는 완료 안내가 나오지 않는다. 현재 취소 시험은 첫 요청부터 429라서 부분 완료가 없다.

막대 실행 상태에 확정 결과를 쌓고, 성공한 ID는 확인 즉시 선택에서 뺀다. 실행 중에는 완료 수와 남은 행 수를 표시한다. 대기 취소는 예약된 전송과 선택을 비우고 이미 확인한 결과를 표시한다. 같은 관리자 세대에서 첫 회수 성공, 다음 행 429, 대기 취소 순서를 시험한다. 대기 전후의 선택 수·완료 수·취소 행을 확인하고 시계를 더 돌려 전송이 늘지 않음을 고정한다.

부여 쪽 세션 전환은 `PermissionGrantBatchList.tsx:13–16`의 키와 기능 다리의 세대 교체로 막대를 정리하며 SDK 언마운트가 대기를 중단한다. `runBatchRevoke`의 기존 admin 경계 검사는 재전송 직전에도 실행된다. 이 연결은 코드로 확인했다. 권한 소비자 시험에서 로그인 세대를 실제 교체해 전송이 더 없음을 고정하는 검증은 없다.

### C7 · 부여의 사람이 읽는 이름

Site Scope는 `FAB-A`와 `FAB-B`로 체크박스·행 열기 버튼·실패 이름을 구분한다. 미선언 capability는 사람이 읽는 기본 문구로 표시하고 기술 문자열을 접근 이름에서 제외한다. `permission-grants-batch.test.tsx:251,270`이 이를 고정하며, FIX3의 Scope 제거·메타데이터 노출 변이가 각각 실패했다.

Space 부여에는 같은 보장이 없다. `permission-grants-screen.tsx:249–256`이 `scopeTargetLabelOf`에서 받은 문자열을 배치 이름과 행 메타데이터에 넣고, `packages/feature/screens/src/lib/copy/permission-scope.ts:46`은 `scope_space` 원문을 붙인다. 기존 `permission-grants-scope.test.tsx:227`의 `analysis`·`operations` 부여가 정상 데이터 경로임을 보여준다. 이전 배치 체크박스는 Space를 아예 읽지 않았고, 이번 수정은 그 자리에 원시 slug를 넣었다. 같은 이름은 실패 목록과 429 대기에도 재사용된다.

접근 메뉴 조립에서 Registry의 Space 표시명을 넘기고, 부여의 목록·상세에서 같은 표기 함수를 사용한다. 선언이 제거된 Space에는 사람이 읽는 상태 이름을 제공하고 기술 식별자는 별도로 둔다. 표시명이 서로 다른 두 Space와 제거된 Space로 체크박스·행 열기·실패 이름에 slug가 없음을 검증한다.

### 해결된 항목과 검증

- **C1 해결.** `.review/capture-realserver/NOTES.md`와 대기·완료 PNG에서 회수 7건·감사 7행·공통 사유, 다른 Actor의 15개 부여 보존을 확인했다. 알림은 커서 조회 2회 이후 135건을 읽었고 페이지와 셸 벨에 같은 대기·완료가 표시됐다. 카탈로그는 HTML `<br>`과 병합 거절, 헤더가 있는 CSV, 검사 단계에서 카탈로그 DB 변경 0건, 명시적 적용 뒤 모델 2건을 확인했다. 호스트 기록은 permissions 통합 1,068건, notifications 통합 39건, platform-api `src/lib` 단위 392건과 `ops/platform-api` lint 경계 통과를 명시한다.
- **C2 해결.** 시작 시 신호를 동기 설정하고 일반·Shift 핸들러가 모두 같은 신호를 읽는다(`platform/access/src/pages/PermissionGrantBatchList.tsx:44–47,61–72`). 막대는 누른 시점의 ID를 복사하고 각 전송 전 현재 선택을 확인한다(`BatchActionBar.tsx:138–169`). `permission-grants-batch.test.tsx:170`은 응답 지연 중 두 동작을 시도하고 승인된 두 요청만 확인한다. `BatchActionBar.test.tsx:163`은 실행 중 선택 교체로 기존 후보가 빠져도 그 행이나 새 행에 전송하지 않음을 확인한다. FIX3의 잠금 및 실시간 선택 검사 제거 변이가 실패했다. 만료 시험 `:234`는 기존 서버·클라이언트 동작의 보존 근거로 구분했다.
- **C5 해결.** FeatureBridge의 공용 QueryClient가 `['inbox-read-state']`를 소유한다. 그 캐시 객체를 세대로 삼아 두 화면이 일괄 잠금과 개별 읽음 건수를 공유한다. 시작 화면이 닫히면 그 실행이 취소되고 세대 교체의 캐시 삭제도 진행 중인 조회와 쓰기의 신호를 중단한다(`inboxReadState.ts:98–151`, `packages/feature/bridge/src/feature/session.ts:81–94`). `InboxPanel.test.tsx:944,972,1020`에서 벨의 일괄·개별 읽음 잠금, 양쪽 커서, 진행 중 조회의 abort, 대기 이후 전송 금지를 확인했다. FIX3 기록의 인스턴스별 상태·abort 제거 변이가 실패했다. 서버의 Actor/workspace 경계는 유지됐다.
- **C6 해결.** 비활성 `template`에서 병합 속성을 검사한 뒤 현재 격자를 보존하고 `<br>`은 셀 안 공백으로 바꾼다(`clipboardRows.ts:3–14`, `PastedRowsInput.tsx:121–146`). `PastedRowsInput.test.tsx:108–128`은 `rowspan`·`colspan`의 기존 값 보존과 `<br>`의 `Dry Clean`을 검증한다. 원래 변환으로 복원한 변이는 세 경우 모두 실패했다.
- **C8 해결.** `git diff origin/main -- '*changes/3764.md'`의 변경 4개 모두 추가뿐이다. Access 메모에 권한 그룹·규칙 생성과 네 URL 키의 직접 부여 설명이 모두 남았다. SDK 3줄, Access 2줄, Log Knowledge 3줄, My Activity 1줄 추가다. Log Analysis·Log Models·Log Rules의 선행 메모는 현재 `origin/main`과 같다. FIX3에서 복원 행을 빼면 삭제 검사가 실패했다.
- **C9 해결.** `menus/log-dev/log-knowledge/src/messages.ts:1007`의 두 언어가 격자에는 데이터 행만, CSV 첫 줄에는 머리글을 넣도록 안내한다. `importModel.test.ts:222–227`이 오류 복구의 두 문구를 모두 읽고 이전 문구로 복원하면 실패한다.
- **SDK 호환성 확인.** `docs/contract/components.md:454,460–463`과 `packages/sdk/changes/3764.md`에 `retryAfterSeconds`, `retry`, `onRunChange`, `onRowsUnavailable`와 병합 HTML 처리 안내가 있다. 새 필드와 콜백은 선택이고 기존 `canRun` 반환과 결과 형식도 유효하다. 제품 코드 검색에서 `BatchActionBar`는 부여 목록, `PastedRowsInput`은 카탈로그 가져오기만 호출한다. `b5eb4d7a6`의 32px 정렬 변경과 그 시험도 확인했다.

### Siblings

| ID | 실행한 `rg` 패턴 | 위치와 상태 |
| --- | --- | --- |
| C3 | `kind: .confirm\|throw new CancelledError\(\)` — 부여 명령과 SDK 막대 | `useRevokePermission.ts:100`은 같은 짝의 전송 관문이다. `confirm`을 생성하는 다른 사이트 없음. 서버의 원래 키 재생·관리자 확인은 수정됨. |
| C4 | `setReport\(null\)\|t\(.selected.\|waiting.*seconds\|publish\(result\)` — SDK 막대·Inbox | SDK 막대에는 다른 제품 소비자 없음. `inboxReadState.ts:56,87` 및 `InboxPanel.tsx:297–301`은 실제 남은 알림만 세므로 수정됨. |
| C7 | `scopeTargetLabelOf\(\|getCapabilityDisplayLabel\(item\.capability\)\|copy\.select\(row\.label\)` — 부여 화면·범위 문구·접근 메뉴 | `PermissionGrantBatchList.tsx:61`은 같은 이름의 체크박스 출구이며 Space는 미수정. 거절 탭 및 공용 행의 원시 capability 메타데이터는 수정됨. `permission-grant-detail.tsx:43`의 상세·확인 문구에는 Space slug가 남고, `:120,135`의 상세 제목에는 미선언 capability ID가 남는다. `department-rule-parts.tsx:31`과 요청·기보유 Scope 헬퍼는 Space 부여를 입력으로 받지 않는다. |

<!-- W-3764b-FINAL2-DONE -->
