Verdict: CHANGES

## Summary

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C13 | blocker | `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:62` | 서버가 인식하는 별칭으로 시작하는 CSV에서 한·영 양식 머리글이 본문에 반복되면 카탈로그 데이터로 검사·적용될 수 있다. |
| C14 | blocker | `menus/log-dev/log-knowledge/src/pages/__tests__/ItemsImportEnglishMode.test.tsx:178` | 기존 메뉴 시험 3건과 카탈로그 E2E 4건이 격자 전환으로 사라진 입력 또는 «양식 복사»를 사용한다. |
| C15 | blocker | `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:31` | 열 순서가 다른 기존 양식을 붙여넣으면 머리글만 빠지고 모델과 공정 등 실제 값이 다른 필드로 보내진다. |

C12 해결. C13은 표준 격자·CSV 시험의 입력에서는 해결됐고 별칭 CSV에서 재현 경로가 남았다. `origin/main...HEAD`의 병합 차단 사유는 위 세 건이다.
Intent: differs — 일괄 회수·알림과 Round 제외는 WP-8에 맞는다. 초안에 언급되지 않은 열 순서 변경이 카탈로그 데이터 의미를 바꾼다.
Tests: missing — FIX7의 집중 시험과 변이 증거는 표준 입력 경로를 검증한다. 별칭 CSV, 열 순서가 다른 붙여넣기, 기존 메뉴·E2E 경로가 빠졌다.
Siblings: C13의 모델 파일 수신 두 경로, C14의 메뉴·E2E 및 웹 집중 시험, C15의 격자 직렬화·CSV 미리보기를 Details에 기록했다.
미검증: `175ecf70a` 실서버·데스크톱 재검증, 운영 번들 실측, PR CI. 리뷰에서는 시험 스위트와 빌드를 실행하지 않았다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-e2e/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, apps/platform-api/src/modules/log-knowledge/AGENTS.md
Rules applied: none
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02
Rule proposal: C13 · `apps/platform-api/src/modules/log-knowledge/AGENTS.md` — 모델 가져오기 수신 시 서버가 인정하는 이름·코드 열의 반복 머리글을 스테이징 전에 거절한다. C14 · `menus/log-dev/AGENTS.md` — 입력 컨트롤이 바뀌면 기존 메뉴·E2E 시험의 진입점을 함께 옮기고 거절·미적용 단언을 유지한다. C15 · `menus/log-dev/AGENTS.md` — 머리글이 있는 붙여넣기는 머리글에서 정한 필드에 값을 놓고 칸의 의미를 유지한다.

## Details

검토 대상은 `4ed2cf731..175ecf70a`와 `origin/main...175ecf70a`(기준 ref `a55098dfe`)다. FIX7의 결과와 변이 기록, PR 본문 초안, 기존 실서버 기록을 대조했다. 두 diff의 `git diff --check`는 통과했다.

### C13 · 별칭 CSV의 머리글이 검사·적용 대상에 들어감

`제조사,공정,모델\n설비사명,공정명,모델명`을 CSV로 열고 «검사»를 누르면 첫 줄과 둘째 줄의 글자가 달라 정확히 같은 줄을 찾는 비교를 통과한다. 첫 줄은 미리보기의 이름 세트와 일치하지 않아 `original`로 반환되며, 양식 머리글을 찾는 다음 비교에 도달하지 못한다. `ImportWizard.tsx:184–189`는 원문을 전송한다. 서버는 첫 줄의 별칭 세 개를 인식하고 둘째 줄을 정상 데이터로 저장한다. 빈 카탈로그에서는 검사 결과가 새 행이며, «적용»을 누르면 설비사 «설비사명», 공정 «공정명», 모델 «모델명»을 만들 수 있다. 영문 양식 머리글도 같은 경로를 탄다. 근거는 `importModel.ts:56–64`, `domain/import-headers.ts:9–15`, `domain/import-file.ts:140–150`, `import-intake-actions.ts:79–108`, `domain/import-plan.ts:170–203,281–343`, `import-apply-service.ts:438–452`다.

모델 머리글 인식기에서 각 헤더를 필드 키로 정규화하고, 서버의 모델 입력 수신에서 반복 머리글을 스테이징 전에 거절한다. 화면은 그 거절과 같은 안내를 표시한다. 별칭 첫 줄과 국·영문 반복 줄을 조합하고 파일만 검사 가능한 경우도 포함한 요청 시험에서 생성된 스테이징 행이 0건임을 확인한다. 기존 `ImportWizard.test.tsx:229–240`의 두 시험은 조기 반환을 타는 별칭과 다르게 표기한 반복 줄의 조합을 검사하지 않는다.

Siblings — `rg -n -g '*.ts' -g '!**/__tests__/**' -e 'parsePastedText\\(' -e 'parseImportFile\\(' apps/platform-api/src/modules/log-knowledge`로 확인했다. `domain/import-file.ts:166,336`은 공용 파싱 진입점이며 반복 머리글을 제거하지 않는다. 메뉴 수신 `import-intake-actions.ts:79`와 별도 모델 업로드 `import-routes.ts:131`는 둘 다 미수정이다. 후자는 이번 UI diff 밖의 같은 수신 경로다.

### C14 · 전체 패키지·E2E 시험이 기존 진입점에서 실패

`ItemsImportEnglishMode.test.tsx:178,250`의 두 시험은 영문 `List to paste` 텍스트 영역을 기다린다. `ImportWizard.tsx:365`는 이 이름을 표에 주고, SDK `PastedRowsInput.tsx:152,207`은 표와 셀의 이름을 각각 준다. 같은 시험 파일 `:265–280`의 세 번째 시험은 삭제된 «양식 복사» 단추도 기다린다. `origin/main`의 `ImportWizard.tsx:321`에는 실제 복사 동작이 있었고 PR 초안에는 이 기능의 제거 결정이 없다. log-dev 패키지 시험은 `.github/workflows/ci.yml:348,386–396`에서 실행된다. 기존 `apps/platform-e2e/tests/features-log-knowledge-import.spec.ts:23`도 같은 이름에 `fill()`하는 공용 헬퍼로 네 건 모두 시작한다. 직접 실행하지 않고 현재 컨트롤과 시험의 셀렉터를 대조했다.

영문 시험과 E2E의 붙여넣기 입력을 이름 있는 격자 셀의 붙여넣기 이벤트로 옮기고, 이름 붙은 서버 머리글 거절 시험은 CSV 파일 열기로 진입시킨다. 기존 지역화·요청 횟수·미적용·내보내기 단언을 유지한다. CSV를 만드는 데 쓰이는 «양식 복사»는 기존 클립보드 경로로 복원하고 3번째 시험을 유지한다.

Siblings — `rg -n -g '*.{test,spec}.{ts,tsx}' -e 'List to paste' -e '붙여넣을 목록' -e 'Copy template' -e '양식 복사' apps packages menus platform`으로 확인했다. 메뉴 시험 `:178,250,260,274,277`과 E2E `:23`은 미수정이다. `apps/platform-web/src/dev/__tests__/knowledge-import-wizard.test.tsx:52,60,77`은 표를 찾아 셀을 조작하도록 수정됐다.

### C15 · 붙여넣은 머리글을 버리면서 실제 열 순서도 잃음

`설비사명\t모델명\t공정명\nMaker A\tModel A\tEtch`를 붙여넣으면 `isTemplateHeader`가 열 순서와 관계없이 첫 행을 머리글로 인식한다. `importGridText`는 이후 행을 그대로 두고 «설비사명, 공정명, 모델명» 순서의 새 머리글을 붙인다. «검사» 요청의 모델은 `Etch`, 공정은 `Model A`가 된다. 세 셀이 모두 채워졌으므로 격자 검사를 통과하며, 빈 카탈로그에서는 «적용»으로 잘못된 모델과 공정이 만들어진다. 이전 화면은 원문을 서버에 보내 열 이름에 따라 매핑했다. 동일한 열 순서를 서버 파서의 기존 시험도 사용한다. 근거는 `importModel.ts:26–41`, `PastedRowsInput.tsx:138–146`, `domain/import-headers.ts:37–55`, `apps/platform-api/src/modules/log-knowledge/__tests__/import-paste.test.ts:17,32–38`이다.

카탈로그 소비자가 붙여넣기 첫 행에서 필드 위치를 정하고, 뒤따르는 데이터 행을 해당 순서로 격자에 채운다. 공정 열이 생략된 기존 두 열 양식은 공정 미지정이라는 의미를 보존한다. 붙여넣은 열과 기존 격자를 안전하게 합칠 수 없는 경우에는 새 입력을 안내하고 기존 값을 보존한다. 한·영 머리글과 순서를 바꾼 TSV를 실제 격자에 붙여넣어 전송된 설비사·모델·공정이 각각 맞는지 검증한다.

Siblings — `rg -n -g '*.ts' -g '*.tsx' -e 'isTemplateHeader\\(' -e 'importGridText\\(' -e 'previewImportCsv\\(' menus/log-dev/log-knowledge/src`로 확인했다. `ImportWizard.tsx:193`이 격자 직렬화의 유일한 호출부이며 미수정이다. CSV 이름 양식의 `importModel.ts:60–67`과 호출부 `ImportWizard.tsx:292`는 머리글에서 열 위치를 구하므로 순서가 다른 정규 CSV는 수정됐다. 별칭 CSV의 반복 머리글은 C13에 해당한다.

### 확인한 수정과 검증 경계

- **C12 해결.** `ImportWizard.tsx:182–201,288–300,365–385`는 파일을 열면 원문·파일명·미리보기를 한 입력으로 둔다. 격자를 편집하기 전에 «검사»를 누르면 파일명과 원문을 보내고, 편집 또는 행 추가 뒤에는 이미 채워진 행을 포함한 격자를 보낸다. 파일 전용 형식은 원문으로 검사한다. 이름 두 열 CSV에 공정 열을 새로 붙이지 않는다. `ImportWizard.test.tsx:182–227`의 편집 시험은 수정 전 첫 설비사 값 기대에서 실패한다. 미편집 시험은 기존 동작 보존을 고정하며 FIX7의 원문 공백 제거 변이에서 실패했다.
- **초안 소유자.** `ImportWizard.tsx:73–78,93–98,128–141,211–216`과 `importDraft.ts:17–34`에서 어댑터별 메모리와 세션 객체·리비전·Scope 비교를 확인했다. 소유자가 바뀌면 화면을 다시 마운트하고 같은 어댑터의 낡은 초안을 지운다. 검사 직후 작업 ID와 현재 입력을 함께 기록한다. 기존 시험은 재진입, 세션 교체, 진행 중 작업 ID 복구를 검증한다. (`ImportWizard.test.tsx:351–367,416–428,503`).
- **C13의 시험 증거.** 표준 한·영 머리글만 붙인 격자는 요청 0건이고, 중간 머리글이 있는 정규 격자는 데이터 두 행만 전송한다. 반복 줄이 있는 CSV 두 종류는 요청 전에 거절한다. FIX7에는 필터 및 반복 머리글 가드를 뺀 시험의 실패와 복원이 기록돼 있다. CSV에 정상 머리글만 있으면 서버가 `empty`로 응답하고 작업을 만들기 전에 끝낸다. 근거는 `knowledge-import-wizard.test.tsx:98–121`, `ImportWizard.test.tsx:229–240`, `domain/import-file.ts:140–146`, `__tests__/import-paste.test.ts:51–55`다.
- **파서와 의존성.** 브라우저의 `csv-parse/browser/esm/sync`와 스테이징의 `csv-parse/sync`는 같은 7.0.3이다. delimiter 선택, BOM 제거, 엄격한 열 수, 빈 줄 건너뛰기, 256 KiB·1,000행 한계가 일치한다. 서버의 추가 5 MiB 레코드 한도는 그보다 작은 입력 한도 안에서 결과를 바꾸지 않는다. 레코드 파싱 뒤 머리글 판단의 차이는 C13에 해당한다. 메뉴 `package.json:23`과 락파일 `:632`에 기존 버전의 importer 항목 3줄만 생겼고 의존성이 빈 기존 스냅샷을 재사용한다. 로컬 배포 파일은 122,302 B, gzip 25,708 B였다. CSV를 여는 시점에 동적으로 가져오므로 비용은 제한적이다. 운영 청크 크기는 미측정이다.
- **적용 경계.** «검사»에서 작업·행과 검사 계획만 저장한다. 카탈로그 쓰기는 «적용»이 호출한 `importApply`에서 시작한다. `ImportWizard.tsx:206–217,247–257,470–472`, `import-intake-actions.ts:93–110,114–142`, `import-actions.ts:152–182`를 확인했다. 웹 시험 `knowledge-import-wizard.test.tsx:85–95`은 클릭 전 호출을 `importPaste`와 `importValidate` 두 건으로 고정한다. `.review/capture-realserver/NOTES.md`의 `60f81748b` 실서버 기록에서도 검사 전후 설비사 3·모델 6·공정 연결 6이 유지됐다. 그 캡처는 이번 CSV 수정 전의 것이다.
- **전체 diff.** FIX7은 권한과 알림 코드에 손대지 않았다. 목록 403의 캐시 차단과 미확정 건수, 회수의 최종 관리자 재확인·재시도 키·대기 해제, 알림의 Actor별 커서·공유 잠금 및 세션 교체 중단을 이전 기록과 대조했다. 선택 범위 밖 행의 추가 전송 경로를 발견하지 못했다. Round 폼은 기준 브랜치와 같고, 회수 mock은 opt-in mock 개발 서버에서만 연결된다. 릴리스 메모는 `origin/main` 위에 추가됐다. FIX7이 기록한 시험은 메뉴 집중 104건과 웹 dev 73건이며 C14의 패키지 전체 및 E2E 결과는 포함하지 않는다.

<!-- W-3764b-FINAL6-DONE -->
