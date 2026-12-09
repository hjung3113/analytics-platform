Verdict: CHANGES

## Summary

| ID | 심각도 | 위치 | 문제 |
| --- | --- | --- | --- |
| C13 | blocker | `menus/log-dev/log-knowledge/src/importTemplate.ts:72`, `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:41` | 필수 열 하나가 빠지고 사용자 정의 열이 있는 양식은 격자가 데이터로 바꾼다. 같은 CSV를 파일로 열면 서버가 누락을 거절하지만, 격자에서는 머리글과 잘못 매핑된 값이 적용될 수 있다. |
| C18 | blocker | `apps/platform-api/src/modules/log-knowledge/domain/import-headers.ts:26`, `:32` | 모델 수신 API가 기존 사용자 정의 열을 필드로 해석해 적용 시 공정 연결을 해제할 수 있다. 수동 매핑용 파일을 400으로 거절하거나 이전에 유효했던 본문 행을 반복 머리글로 거절하는 변화도 있다. |

C14·C16·C17은 요청한 경계에서 정적으로 해결을 확인했다. 전체 diff에서 찾은 blocker·major는 위 두 건이다.
Intent: differs — 권한 회수·알림과 정상 검사 후 요약은 WP-8에 맞는다. 기존 모델 업로드에서 무시하던 공정 열을 쓰기로 바꾸는 위험은 PR 초안에 없다.
Tests: missing — 공용 표 시험은 올바른 매핑과 지정한 거절을 고정한다. 누락·사용자 정의 열 조합, 기존 수동 매핑과 공정 연결의 호환성은 고정하지 않는다.
Siblings: 두 건의 검색과 수정 상태를 Details에 기록했다.
미검증: `18050fd6a`의 가져오기 E2E·API 통합 재실행, 최신 카탈로그 실서버 캡처, PR CI. 이전 HEAD 통합 21건은 태스크 기록이다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-e2e/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, apps/platform-api/src/modules/log-knowledge/AGENTS.md
Rules applied: none
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02
Rule proposal: C13 · `menus/log-dev/AGENTS.md` — 이름 양식의 필수 열이 없거나 열을 매핑할 수 없으면 머리글을 데이터로 옮길 수 없다. TSV·HTML과 원본 파일에서 양식 거절 및 기존 초안 보존을 확인한다.
Rule proposal: C18 · `apps/platform-api/src/modules/log-knowledge/AGENTS.md` — 모델 머리글 인식 변경은 기존 자동·수동 매핑, 이전에 허용한 본문 및 무시하던 열이 적용에서 하는 일을 양쪽 수신 API에서 보존한다. 변경된 규칙은 명시적 선택이나 새 계약으로 공개한다.

## Details

검토 범위는 `8c2b87691..18050fd6a`와 `origin/main...18050fd6a`다. 기준 ref는 `bc2e8e571`, 공통 조상은 `2cd64d3af`다. 두 범위 모두 `git diff --check`가 통과했다. PR 본문의 목적·위험·제외 범위, FIX9와 이전 검토, 변경 시험을 읽었다.

### C13 · 머리글과 값을 데이터로 적용하는 경로가 남음

- 7차 사례 `제조사\tNotes\t모델`은 수정됐다. 두 필수 별칭 덕분에 머리글로 인식되고 `Notes`를 이름으로 알려 주며, 그리드 초안과 요청을 그대로 둔다. 그러나 설비사 머리글 자리에 사용자 정의 열을 둔 `Notes\t공정명\t모델명\nMemo\tEtch\tModel A`는 `hasRequiredFields`와 `onlyHeaderCells`가 둘 다 거짓이다. `importModel.ts:41–55`에서 두 행을 위치 기반 데이터로 받는다. `ImportWizard.tsx:380–401,202–220`과 `importModel.ts:79–86`이 정식 머리글을 새로 붙여 서버에 보낸다. 서버의 반복 판별에도 첫 행에 설비사 별칭이 없어 걸리지 않는다. 빈 카탈로그에서 적용하면 설비사 `Notes`의 모델 `모델명`과 설비사 `Memo`의 모델 `Model A`가 만들어질 수 있다. 같은 원문을 CSV로 열면 미리보기가 파일을 보존하고, 서버가 설비사 머리글 누락을 거절한다.
- 사용자 정의 머리글만 있는 API 양식도 표 시험의 빈 곳이다. API 문서는 사용자 정의 머리글을 받아 수동 매핑을 허용한다(`log-knowledge.md:641`). `Supplier,Notes,Equipment`로 시작한 파일에서 본문의 `Equipment,Supplier,Notes`는 필수 기본 별칭이 없고 첫 줄과 순서도 다르므로 반복 검사에 걸리지 않는다. CSV 미리보기는 원문 경로를 유지하고, CSV 스테이징 및 모델 CSV/XLSX 업로드는 이 행을 `uploaded` 작업에 저장한다. 수동 매핑 후 이 행이 값으로 해석된다. 격자에서도 같은 이름의 첫 행은 위치 기반 데이터가 된다. 원래 문제와 같은 종류의 값 손실·오염 경로다.
- 권고 수정은 가져오기를 분리한 뒤 이름 양식과 머리글 없는 격자 데이터의 입력 계약을 명시하는 것이다. 양식 모드에서는 열 매핑 실패를 쓸 값으로 해석하지 않고 초안을 보존한다. 파일의 반복 검사에는 사용자 정의 열의 순서 이동과 실제 데이터의 별칭 충돌을 함께 고정한다. 메뉴 `importTemplate.ts:4–65`와 서버 `import-headers.ts:9–70`에 복제된 별칭·판별에서 공통인 부분은 메뉴와 서버가 함께 쓸 수 있는 모델 가져오기 계약 모듈 한 곳에 둔다.
- **Siblings.** `rg -n -g '*.{ts,tsx}' -g '!**/__tests__/**' -g '!*.test.*' 'prepareModelPaste\(|modelHeaderRow\(|isRepeatedModelHeader\(|isRepeatedHeader\?\.|isRepeatedHeader\(record' menus/log-dev/log-knowledge/src apps/platform-api/src/modules/log-knowledge`로 확인했다. 미수정은 격자 호출 `ImportWizard.tsx:380`과 분기 `importModel.ts:36,42,48,51`, 메뉴 판별 `importTemplate.ts:27,72`, 원문 미리보기 `importModel.ts:103`, mock `mock/imports.ts:84`, 서버 판별 `import-headers.ts:32`와 CSV/XLSX 적용점 `import-file.ts:152,336`이다. 두 필수 별칭과 원본의 추가 열을 모두 인식하는 7차 사례는 이 경로에서 수정됐다.

### C18 · 기존 API 입력의 의미와 수신 여부가 바뀜

- 두 기준 버전은 머리글을 NFKC·trim한 뒤 원래 대소문자로 조회했다. 이제 `fieldOfKey`가 소문자로 바꿔 이름 필드와 코드 필드를 모두 찾는다. 예를 들어 기존 모델에 Etch 연결이 있고 입력이 `설비사명,모델명,PROCESS_NAMES\nMaker A,Model A,`이면 이전 수신은 마지막 열을 무시하고 설비사·모델만 매핑했다. 현재는 빈 `process_names`가 공정을 전체 교체한다는 의미다. `domain/import-plan.ts:177–184,349`에서 변경으로 계획하고 `import-apply-service.ts:497–519,548–559`에서 기존 연결을 제거한다. 스테이징만으로는 링크가 변하지 않지만, 기존 파일을 다시 적용할 때의 결과가 달라진다.
- `MODEL_NAME,Manufacturer\nModel A,Maker A`는 예전에는 새 작업을 `uploaded`로 받고 `importMap`에서 두 이름 열을 연결할 수 있었다. 현재는 `MODEL_NAME`만 인식해 설비사 누락으로 스테이징을 거절한다. 대소문자만 다른 사용자 정의 머리글을 함께 쓴 입력은 이제 같은 필드로 충돌할 수도 있다. 본문 판별 역시 집합 멤버십으로 넓어졌다. 예를 들어 `제조사,모델,Notes,Other\nvendor_name,Notes,model_name,Notes`는 이전에 허용했으나 현재는 `Notes` 두 칸을 모두 원본의 한 머리글로 인정해 `repeated_header`로 거절한다. 기존 파일의 단순 추가 허용으로 볼 수 없다.
- `docs/architecture/platform-api/api/log-knowledge.md:639,643,666`에 대소문자 무시와 위치에 무관한 사용자 정의 열 대조를 추가했다. 기존 사용자 정의 열이 자동 매핑되거나 종전의 `uploaded`가 거절로 바뀌는 영향은 설명하지 않는다. 필수 별칭이 하나도 없는 양식의 재배치 반복 행은 문서의 일반 설명과 달리 코드가 거절하지 않는다. 변경은 모델용 옵션에 한정된다. 다른 엔터티의 업로드 옵션은 `import-routes.ts:131` 그대로다.
- 권고 수정은 공개된 기존 수신 API의 기본 매핑과 허용 범위를 유지하고, 새 양식 판별이 필요하면 계약의 명시적 선택으로 도입하는 것이다. 기존 `uploaded → importMap`과 공정 연결 보존을 CSV·XLSX API와 메뉴 액션으로 검증하고, 반복 머리글 거절과 실제 데이터 보존을 함께 둔다.
- **Siblings.** `rg -n -g '*.ts' -g '!**/__tests__/**' -g '!*.test.*' 'FIELD_OF_HEADER\.get\(key\.toLowerCase\(\)\)|recognizeModelHeaders\((headers|header|parsed\.headers)\)|parsePastedText\(text, modelImportOptions\)|entityType === .model. \? modelImportOptions' menus/log-dev/log-knowledge/src apps/platform-api/src/modules/log-knowledge`로 확인했다. 미수정은 서버 검증 관문 `import-headers.ts:75`, 메뉴 액션 `import-intake-actions.ts:79,89`, 모델 파일 수신 `import-routes.ts:131,136`, 같은 새 인식을 사용하는 메뉴 복제 `importTemplate.ts:21`, 격자·미리보기 `importModel.ts:58,101`, mock `mock/imports.ts:78`이다. 모두 같은 대소문자 규칙을 사용하며 기존 입력의 의미를 지키는 분기가 없다.

### 시험과 전체 diff

- **공용 표와 통합 시험.** 같은 153개 사례를 메뉴 격자·CSV 미리보기 시험(`modelImportContract.test.ts:5–23`)과 서버 CSV 입력·CSV/XLSX 파서 시험(`catalog-menu-drift.test.ts:332–357`)에서 쓴다. 예상 셀과 거절 코드는 구현과 별개로 선언돼 있다. 별칭·열 배치·추가 열·지정한 반복 사례가 실제로 어긋나면 단언이 실패한다. 서버 표 시험은 수신 파서를 직접 호출하며 성공 사례는 모두 `mapped`를 요구한다. 명령 응답, 기존 수동 매핑, 적용 뒤 공정 링크를 비교하는 행은 없다. 통합 시험 `import-paste-apply.integration.test.ts:192–216`은 재배치한 `Notes` 머리글을 메뉴 액션과 실제 멀티파트 CSV 경로에서 거절하고 DB의 작업·행이 비었는지 단언한다. XLSX는 파서 수준에서 검증한다. 이전 HEAD 통합 21건과 FIX9의 집중 시험·24개 변이는 보고된 실행 결과다. 최신 HEAD의 통합 통과로 집계하지 않았다.
- **C14 해결.** `features-log-knowledge-import.spec.ts:89–112`는 유효한 250행이 `validated` 뒤 단계 4로 직행하는 흐름과 맞는다. 적용 전 안내, 추가 250·변경 0·제외 0, 적용 가능 상태와 적용 후 250건을 확인한다. `origin/main`의 CSV 행 수·첫 모델·마지막 모델 단언이 유지됐다. 오류·충돌 fixture의 단계 2·3과 적용 전 나가기 단언도 유지됐다.
- **C16 해결.** `git diff origin/main -- menus/log-dev/log-knowledge/src/pages/__tests__/ItemsImportEnglishMode.test.tsx`에서 이전 textarea 값 단언과 대조했다. `:260–272`에서 언어 전환만으로 전송하지 않았음을 확인하고, 다시 검사한 요청이 같은 원문과 파일명을 보내는지 확인한다. `:280–295`는 정상 CSV의 두 실제 행과 파일명이 두 언어에서 같음을 고정한다. 영문 검사·충돌 처리·적용 시험의 결과와 한·영 양식 열 순서·필수 표시도 유지된다.
- **C17 해결.** `PastedRowsInput.tsx:131–152`는 콜백에 먼저 양식 행을 뺄 기회를 주고, 결과 범위에 격자 한도를 적용한다. `ImportWizard.tsx:386–397`은 2열 격자를 다시 만드는 분기에서도 같은 한도를 확인한다. SDK `PastedRowsInput.test.tsx:85–103`은 TSV·HTML에서 머리글과 데이터 1,000행의 전체 값, 1,001행 거절·원래 값 보존·파일 안내를 고정한다. 웹 시험 `knowledge-import-wizard.test.tsx:183–197`은 2열 분기의 거절과 경계 통과를 고정한다. 원문 파싱에는 별도 상한인 잔여 행 + 4,000행이 있다.
- **전체 diff의 나머지.** 부여 목록은 403 시 캐시·선택을 숨기고 부여 버튼 상태의 사유와 미확정 탭 건수를 유지한다. 회수는 선택한 행만 기존 회수 명령으로 보내고 전송 직전 관리자 경계를 확인한다. 응답 유실 재확인은 원래 사유와 멱등 키를 사용한다. 알림의 페이지와 벨은 QueryClient 세대의 잠금을 공유하고 그 세대가 사라지면 실행을 중단한다. 서버의 Actor·작업공간 경계는 유지된다. 가져오기 초안은 어댑터·세션·리비전·Scope가 바뀌면 무효화되며 카탈로그 쓰기는 적용에서 시작한다. URL·Context·Scope와 메뉴 간 링크의 선언 키는 그대로다. Round 폼에는 diff가 없고 부여 mock은 opt-in 개발 조립에만 연결된다.
- **실서버 근거.** 태스크가 지정한 FINAL7 보고서의 `.review/capture-realserver/NOTES.md`에는 `60f81748b`에서 회수 429 후 같은 키로 재개·감사 기록, 알림 135건, 검사 전후 카탈로그 동일 및 명시적 적용 뒤 반영이 있다. C13·C18의 최신 머리글 경로는 이 캡처 이후 변경됐다. `.review/W-3764b-VERIFY.md`와 최신 HEAD의 실서버·E2E 결과 기록은 작업공간에서 찾지 못했다. 리뷰어는 시험 스위트를 실행하지 않았다.

### 분리 권고

이번 PR에서 카탈로그 가져오기 화면과 그에 딸린 서버 계약·mock·문서·시험 변경을 함께 분리한다. SDK 두 부품, 부여 목록, Inbox는 해당 가져오기 판별기에 의존하지 않는다. 머리글이 데이터가 되는 결함이 다시 나왔고, 이를 막는 과정에서 기존 API 호출의 파일이 거절되거나 기존 공정 연결이 바뀔 수 있다. 후속 PR은 현재 서버 계약을 기준으로 메뉴의 입력 모드와 의도한 호환성 범위를 먼저 정한 뒤, 수동 매핑과 링크를 포함한 실서버 회귀가 통과하면 다시 검토한다.

<!-- W-3764b-FINAL8-DONE -->
