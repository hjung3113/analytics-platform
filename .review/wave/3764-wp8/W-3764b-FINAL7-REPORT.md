Verdict: CHANGES

## Summary

| ID | 심각도 | 위치 | 문제 |
| --- | --- | --- | --- |
| C13 | blocker | `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:45`, `apps/platform-api/src/modules/log-knowledge/domain/import-headers.ts:32` | 서버가 허용하는 추가 열을 포함한 머리글이 격자에서 데이터로 들어간다. CSV와 모델 업로드에서도 같은 머리글의 열 위치가 달라지면 스테이징·적용될 수 있다. |
| C14 | blocker | `apps/platform-e2e/tests/features-log-knowledge-import.spec.ts:93` | 정상인 250행 작업은 단계 4로 바로 가는데 내보내기 시험은 단계 2와 «다음 단계»를 기다린다. |
| C16 | major | `menus/log-dev/log-knowledge/src/pages/__tests__/ItemsImportEnglishMode.test.tsx:264` | 언어를 바꾼 뒤 CSV 원문이 유지되는지 확인한 단언이 파일명과 표의 DOM 동일성 확인으로 약해졌다. |
| C17 | major | `packages/sdk/components/src/table/PastedRowsInput.tsx:129` | 정상 양식 머리글을 데이터 행과 함께 세어, 서버가 허용하는 데이터 1,000행의 붙여넣기를 거절한다. |

C15의 표준 양식 열 순서와 어긋난 순서의 거절은 해결됐다. C13과 C14는 위 경로가 남았으며, 표의 네 건이 전체 diff의 blocker·major다.
Intent: differs — 일괄 회수, 알림, 정상 검사 뒤 요약, Round 제외는 WP-8에 맞는다. 추가 열이 있는 엑셀 입력은 원래 값의 의미를 잃을 수 있다.
Tests: missing — 표준 양식과 별칭 변이는 집중 시험으로 다뤘지만, 추가 열의 머리글·1,000행 경계·언어 전환 뒤 원문 단언이 빠졌고 250행 E2E는 결과 단언에 도달하지 못한다.
Siblings: C13·C14·C16·C17의 검색과 수정 상태를 Details에 기록했다.
미검증: 레인 E2E와 API 통합 실행 결과, 최종 HEAD 실서버 재검증, 운영 빌드·번들, PR CI. 정적 검토와 두 범위의 `git diff --check`를 수행했다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-e2e/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, apps/platform-api/src/modules/log-knowledge/AGENTS.md
Rules applied: none
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02
Rule proposal: C13 · `menus/log-dev/AGENTS.md`와 `apps/platform-api/src/modules/log-knowledge/AGENTS.md` — 인식한 필수 머리글과 사용자 정의 열이 함께 있을 때도 격자가 값을 다른 필드에 넣거나 수신기가 반복 머리글을 스테이징하지 않게 한다. C14 · `apps/platform-e2e/AGENTS.md` — 입력 진입점을 옮길 때 현재 상태 전이를 실제 fixture와 대조하고 최종 결과 단언까지 도달하는지 확인한다. C16 · `menus/log-dev/AGENTS.md` — 입력 방식이 바뀌어도 거절 뒤 보존된 초안은 재검사 요청의 원문으로 확인한다. C17 · `packages/sdk/components/src/table/AGENTS.md` — 붙여넣기 원문 파싱 한도와 소비자가 양식 행을 뺀 뒤의 격자 데이터 행 한도를 구분한다.

## Details

검토 범위는 `175ecf70a..8c2b87691`과 `origin/main...8c2b87691`이다. 현재 `origin/main`은 `bc2e8e571`, 공통 조상은 `2cd64d3af`다. 두 diff의 `git diff --check`가 통과했다. 6차 보고서, FIX8 보고서의 «바꾼 시험» 일곱 건, PR 본문 초안의 목적·위험·제외 범위, 6차 보고서가 지정한 실서버 기록을 대조했다.

### C13 · 추가 열이 있으면 머리글을 데이터로 적용할 수 있음

- **격자.** 첫 칸에 `제조사\tNotes\t모델\nMaker A\tMemo\tModel A`를 붙인다. `endpoints.ts:721–726`에서 `Notes` 때문에 첫 행은 머리글로 인식되지 않는다. `importModel.ts:39–48`은 공정 열이 있는 기본 격자를 유지하고 두 행을 모두 데이터로 넘긴다. 격자는 세 칸을 모두 채운다. `importModel.ts:68–75`는 앞에 `설비사명\t공정명\t모델명`을 붙인다. 서버에서 `Notes`는 공정 머리글 별칭도, 새 첫 줄의 같은 위치에 있는 머리글도 아니므로 반복 검사에 걸리지 않는다. 빈 카탈로그에서 «적용»을 누르면 머리글에서 설비사 `제조사`와 모델 `모델`이 생기고, 실제 모델에는 메모 값 `Memo`가 공정으로 연결될 수 있다. 기존 파일 계약은 `Notes`를 무시하고 공정 열을 미지정으로 둔다. 이 차이는 PR 초안에서 언급하지 않았다.
- **CSV와 직접 모델 업로드.** `제조사,Notes,모델\nMaker A,Memo,Model A\nvendor_name,model_name,Notes`에서 마지막 행은 첫 줄과 같은 필수 필드와 사용자 정의 머리글을 영어 별칭과 다른 순서로 적은 행이다. 미리보기와 서버는 `Notes`를 원본의 같은 위치에서만 찾으므로 마지막 행을 놓친다. 미리보기는 추가 열 때문에 원문 검사를 제공한다. 서버는 첫 줄로 양식 필드를 매핑하므로 마지막 행을 설비사 `vendor_name`, 모델 `Notes`로 스테이징하며 «적용»으로 생성할 수 있다. XLSX에도 같은 세 행을 넣을 수 있다. 기본 별칭, 빈 코드 열 및 원래 자리의 사용자 정의 머리글을 다룬 drift 사례는 이 경우를 고정하지 않는다. 근거는 `endpoints.ts:732–738`, `importModel.ts:89–96`, `domain/import-headers.ts:26–34,47–64`, `domain/import-file.ts:146–155,321–339`, `import-intake-actions.ts:79–108`, `import-routes.ts:131–137,164–168`, `import-apply-service.ts:438–451`, API 문서 `log-knowledge.md:639`다.
- **수정.** 머리글의 필수 필드와 사용자 정의 열을 인식하는 규칙을 메뉴·서버 양식 계약에 함께 둔다. 격자에서 안전하게 표현할 수 없는 이름 양식은 격자에 쓰기 전에 파일로 열도록 안내하고 기존 초안을 보존한다. 파일에서는 원본의 사용자 정의 열 이름을 위치와 독립적으로 대조해 반복 머리글을 거절한다. 일반 데이터가 우연히 머리글 단어를 하나 포함하는 경우는 유지한다. 추가 열이 있는 TSV·HTML에서 격자와 요청이 바뀌지 않음을, CSV·XLSX와 두 서버 수신 진입점에서는 작업·행이 생기지 않음을 고정한다.
- **Siblings.** `rg -n -g '*.{ts,tsx}' -g '!**/__tests__/**' 'prepareModelPaste\(|isRepeatedModelHeader\(|isRepeatedHeader\?\.|previewImportCsv\(|parsePastedText\(|parseImportFile\(' menus/log-dev/log-knowledge/src apps/platform-api/src/modules/log-knowledge packages/sdk/components/src/table`로 확인했다. 미수정은 메뉴 판별기 `endpoints.ts:721,732`, 격자 연결 `ImportWizard.tsx:380`, CSV 미리보기 `importModel.ts:90`와 호출부 `ImportWizard.tsx:303`, 메뉴 액션 `import-intake-actions.ts:79`, 모델 업로드 `import-routes.ts:131`, CSV/XLSX 파서 `domain/import-file.ts:152,336`과 진입점 `:172,345`, 같은 메뉴 판별기를 쓰는 mock `mock/imports.ts:89`다. 표준 두·세 열과 원래 위치의 코드·사용자 정의 열을 포함한 반복 머리글은 이 경로들에서 수정됐다.

### C14 · 250행 내보내기 시험이 현재 단계 전이에서 멈춤

`features-log-knowledge-import.spec.ts:89–107`의 서로 다른 `Bulk` 모델 250개는 이름 길이·중복·활성 공정 검사에 걸리지 않는다. mock은 `mock/imports.ts:96–136,243–246`에서 이 결과를 `validated`로 저장하고, `ImportWizard.tsx:180–182`에서 정상 검사 결과를 바로 단계 4로 보낸다. «다음 단계»는 단계 2·3에만 있다(`:491–495`). 따라서 93행의 단계 2 기대부터 실패하며, 적용 후 CSV 250행과 첫·끝 모델 확인은 실행되지 않는다. 250행 fixture를 유지하고 단계 4와 검사만 마친 상태의 안내를 확인한 뒤 «적용»을 누르게 고친다. 기존 CSV 건수·첫 행·마지막 행 단언은 유지한다.

Siblings — `rg -n -g '*.{test,spec}.{ts,tsx}' 'List to paste|붙여넣을 목록|Copy template|양식 복사|toContainText\(.검사 결과' apps/platform-e2e menus/log-dev/log-knowledge apps/platform-web/src/dev`로 확인했다. 같은 E2E의 `:59,113,118`은 충돌이 있는 fixture이므로 단계 2가 맞고 격자 진입점은 수정됐다. CSV 머리글 거절 `:78–86`과 메뉴·웹의 격자 셀 진입점은 수정됐다. 웹 정상 검사 시험 `knowledge-import-wizard.test.tsx:85–95`은 단계 4를 확인한다. 내보내기 시험만 미수정이다. 메뉴 언어 시험의 원문 단언은 C16에 기록했다.

### C16 · 언어 전환 뒤 파일명만으로 CSV 원문 보존을 판단함

`175ecf70a`의 `ItemsImportEnglishMode.test.tsx:258–262`는 언어를 바꾼 뒤 같은 입력 컨트롤의 `value`가 원문인지 확인했다. 현재 `:260`의 원문 비교는 전환 전 요청에만 있고, 전환 후 `:264–266`은 같은 표, 같은 파일명, 자동 요청 0건을 확인한다. 파일 검사 전용 CSV의 원문만 비우거나 바꿔도 이 세 단언은 통과한다. 전환 자체가 추가 동작을 보내지 않았음을 확인한 직후 사용자가 다시 «검사»를 눌러, 두 번째 요청의 `text`와 `sourceName`이 처음과 같은지 확인한다.

Siblings — `rg -n -g '*.{test,spec}.{ts,tsx}' 'Missing required header for Maker|설비사명.*머리글이 없습니다|missing-maker\.csv|toBe\(draft\)' menus/log-dev/log-knowledge/src/pages/__tests__/ItemsImportEnglishMode.test.tsx apps/platform-e2e/tests/features-log-knowledge-import.spec.ts`로 확인했다. 같은 시험의 Item 변경·파생·검증 초안 `:236–241`은 언어 전환 후 값 비교를 유지한다. 가져오기 E2E의 머리글 거절 `:77–86`에는 언어 전환이 없으며 기존 단언을 유지한다. 이 원문 보존 단언의 미수정 위치는 위 메뉴 시험 한 곳이다.

### C17 · 양식 머리글이 데이터 1,000행 한도를 차지함

첫 행의 표준 머리글과 유효한 데이터 1,000행을 복사하면 화면은 «한 번에 1,000행까지»라고 표시하지만, `PastedRowsInput.tsx:129–138`이 머리글을 지우는 `preparePaste`보다 먼저 1,000행을 한도로 파서를 부른다. HTML은 `clipboardRows.ts:12`, TSV는 `:26`에서 1,001번째 원문 행 때문에 거절한다. `domain/import-file.ts:144–150`은 첫 줄을 제외한 데이터 행을 세며 기존 서버 시험 `import-paste.test.ts:73–74`는 1,000행 통과와 1,001행 거절을 고정한다. CSV로 열면 같은 양식과 데이터 1,000행을 처리할 수 있다. 원문 파싱의 자원 한도는 유지하면서 소비자가 선언한 양식 행을 처리한 뒤 격자 데이터 행 한도를 적용한다. 첫 칸에서 TSV와 HTML 각각 머리글+1,000행이 들어가고, 머리글+1,001행은 초안을 유지하며 파일 안내를 표시하는 경계를 확인한다.

Siblings — `rg -n -g '*.{ts,tsx}' 'clipboardRows\(|PASTE_(ROW_LIMIT|MAX_ROWS)|maxRows - row' packages/sdk/components/src/table menus/log-dev/log-knowledge/src apps/platform-api/src/modules/log-knowledge`로 확인했다. HTML·TSV의 두 사전 행 한도는 미수정이다. CSV 미리보기 `importModel.ts:86–89`, 메뉴 수신 `domain/import-file.ts:144–150,172–175`은 머리글을 제외하고 데이터 행을 센다. 격자의 제품 소비자는 `ImportWizard.tsx:375–378` 한 곳이다.

### 옮긴 시험 일곱 건

| 시험 | 대조 결과 |
| --- | --- |
| 메뉴 영문 검사·적용 (`ItemsImportEnglishMode.test.tsx:172`) | 이름 있는 셀에 TSV를 붙이고 모델 값까지 확인한다. 검사·충돌 건너뛰기·적용·결과 및 언어별 표 단언을 유지했다. |
| 메뉴 영문 머리글 거절 (`:244`) | CSV 경로도 이름 붙은 서버 거절과 언어 전환 자체의 요청 0건을 확인한다. 전환 뒤 원문의 동일성이 빠졌다(C16). |
| 메뉴 양식의 두 언어 표시 (`:269`) | 확정된 격자 A의 표시 머리글로 옮겼다. 두 언어에서 같은 열 순서와 필수 표시를 확인해 양식 발견의 취지를 유지했다. |
| E2E 붙여넣기·건너뛰기·적용 (`features-log-knowledge-import.spec.ts:55`) | 필수 칸이 비어 있는 행을 65자 모델명의 서버 오류 행으로 바꿨다. 첫 오류 셀에서 멈추는 로컬 검사는 웹 시험이 따로 다룬다. 이 E2E의 적용 전 안내, 충돌 3건, 건너뛰기, 적용 후 카탈로그 단언은 그대로다. |
| E2E 이름 붙은 머리글 거절 (`:77`) | 파일 경로로 옮겨 파일을 연 사실과 함께 누락된 모델 머리글, 현재 단계, 다시 검사 가능을 확인한다. |
| E2E 250행 내보내기 (`:89`) | 파일 행 수와 양 끝 모델 단언은 남았으나 현재 단계 기대가 잘못되어 해당 단언에 도달하지 못한다(C14). |
| E2E 적용 전 나가기 (`:110`) | 격자로 옮긴 뒤 나가기 확인과 «계속하기», 적용 전 카탈로그 미반영 단언을 유지했다. |

### 계약과 전체 diff에서 확인한 사항

- **양식과 열 순서.** 메뉴 `endpoints.ts:698–738`과 서버 `domain/import-headers.ts:8–34`의 표준 순서, 한·영 별칭, 코드 열, 필수 여부는 같다. `catalog-menu-drift.test.ts:321–338`은 선언 전체와 반복 머리글 사례를 각각 비교한다. 구현 보고서의 서버 별칭 제거 변이는 이 단언에 걸린다. `importModel.ts:39–65`는 표준 양식의 순서가 틀리면 첫 어긋난 열을 알려 주고, `ImportWizard.tsx:378–397`과 SDK `PastedRowsInput.tsx:136–141`은 그 범위를 격자에 쓰기 전에 반환한다. 한·영 별칭을 제 순서로 붙인 데이터를 그 순서로 직렬화하는 시험과 TSV·HTML의 초안·요청 보존 시험이 있다(`knowledge-import-wizard.test.tsx:123–152`). C13은 이 선언을 벗어나는 추가 열이 있는 양식에서 남는다.
- **공정 열 생략과 적용 경계.** 이름 두 열의 붙여넣기·CSV 편집은 `includeProcess: false`를 보존하며 양식 헤더에도 공정 열을 붙이지 않는다(`importModel.ts:39–42,68–75,91–99`, `ImportWizard.tsx:387–397`). 웹 시험 `knowledge-import-wizard.test.tsx:154–163`와 메뉴 시험 `ImportWizard.test.tsx:217–227`은 전송 문자열을 확인한다. 서버는 매핑에서 두 공정 필드가 빠졌을 때 기존 링크를 작업 대상으로 삼지 않는다(`domain/import-plan.ts:177,349`, `import-apply-service.ts:497`). 기존 통합 시험 `import-apply.integration.test.ts:815–825`는 이름 변경 뒤 같은 연결이 남는다고 단언한다. «검사»는 작업·행과 검사 계획을 저장하고 카탈로그 쓰기는 «적용»에서 시작한다. 초안은 어댑터별로 저장되고 세션 객체·리비전·Scope가 바뀌면 유효성을 잃는다(`importDraft.ts:17–34`). 검사 응답의 작업 ID는 즉시 초안과 함께 저장한다(`ImportWizard.tsx:220–229`).
- **회수·알림·제외 범위.** 전체 diff에서 목록 403 시 캐시와 선택을 감추는 경로, 읽기 전 미확정 건수, 부여 단추의 거절 안내를 기존 시험과 대조했다. 일괄 회수는 선택한 행과 전송 직전의 관리자 경계를 재확인하고, 응답 유실 행은 원래 사유와 멱등 키로 재확인한다. 알림은 페이지와 셸 벨이 QueryClient의 실행 상태를 공유하며 세션 세대가 끝나면 실행을 중단한다. 알림 API의 Actor·작업공간 경계와 감사 경로는 유지된다. 7차 수정에는 두 기능의 변경이 없다. `origin/main...HEAD`에서 Round 폼은 변경되지 않았다. 회수 재현용 mock은 opt-in 개발 서버에만 연결된다. 새 SDK API의 변경 메모가 있고 URL·Context·Scope와 기능 간 링크의 선언 키는 유지된다.
- **실행 근거.** FIX8 보고서는 메뉴 187건, 웹 77건, API 집중 125건, SDK 격자 13건과 관련 typecheck·lint, 여덟 변이의 실패·복원을 기록했다. 이 수치는 구현자의 실행 기록이다. `.review/capture-realserver/NOTES.md`는 `60f81748b`의 실서버 회수 429 재개와 같은 키, 알림 135건, 카탈로그 검사 전후 데이터 동일성과 적용 뒤 반영을 기록한다. 머리글과 격자의 최신 수정은 그 캡처 이후에 커밋됐다. `.review/W-3764b-VERIFY.md`는 작업공간에 없었다. 레인의 `카탈로그 가져오기 마법사(#1195 c)` E2E와 `import-paste-apply.integration.test.ts` 실행은 FIX8 보고서에서 대기 중이다.

<!-- W-3764b-FINAL7-DONE -->
