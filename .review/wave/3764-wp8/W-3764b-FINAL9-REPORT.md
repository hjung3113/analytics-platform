Verdict: CHANGES

## Summary

카탈로그 가져오기 제외가 불완전하다. 가져오기 모듈 초기화를 막는 C19가 병합 차단 사유다.

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C19 | blocker | `menus/log-dev/log-knowledge/src/messages.ts:883`, `menus/log-dev/log-knowledge/src/pages/import/importModel.ts:17` | 복구한 가져오기 모듈이 초기화 중 빠진 머리글 키를 읽는다. 메뉴 타입 검사도 막힌다. |
| C20 | minor | `docs/contract/components.md:463` | 계약이 제외한 카탈로그 격자의 머리글·CSV 동작을 설명한다. |
| C21 | minor | `packages/sdk/components/src/table/__tests__/PastedRowsInput.test.tsx:60` | 소비자 시험과 함께 공개 `reportErrors()`의 초점·요약·반환값 검증이 빠졌다. |
| C22 | nit | `packages/sdk/components/src/table/PastedRowsInput.tsx:35`, `packages/sdk/components/src/table/PastedRowsInput.tsx:49` | 제외한 소비자만 쓰던 초안 복원·첫 셀 포커스 API가 호출부와 시험 없이 남았다. |

Intent: differs — 일괄 회수 b·Inbox·SDK 부품은 결정에 맞는다. 초안이 다루지 않은 위험은 화면과 메시지의 불완전한 복구다.
Tests: missing — 권한 회수·알림의 회귀 단언은 유지됐다. 가져오기 타입 불일치가 남고 격자 제출 전 오류 보고의 직접 시험이 빠졌다.
Siblings: C19의 검색식, 관련 호출부와 복구 상태는 Details에 기록했다.
미확인: `946088704`의 CI·타입 검사·번들·실서버 재검증. 기존 실서버 근거는 FINAL2가 지정한 `.review/capture-realserver/NOTES.md`의 `60f81748b` 기록이다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, platform/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-e2e/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, apps/platform-api/src/modules/log-knowledge/AGENTS.md, vercel-react-best-practices/SKILL.md
Rules applied: none
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02
Rule proposal: C19 · `menus/log-dev/AGENTS.md` — 화면 변경을 제외할 때 기존 호출부와 메시지 사전을 함께 기준 브랜치로 복구한다. 제외한 메뉴 경로의 diff와 메뉴 타입 검사로 확인한다.

## Details

검토 범위는 `origin/main...946088704`다. 공통 조상은 `b45074feb`이고 `git diff --check origin/main...HEAD`는 통과했다. 분리 전 작업이 로컬 브랜치 `feat/3764d-catalog-grid-saved`의 `18050fd6a`에 있는 것을 확인했다. 현재 브랜치의 PR을 찾지 못해 `.review/pr-body.md`의 «왜», «먼저 볼 곳 · 위험한 곳», «일부러 안 한 것»을 태스크의 분리 결정과 대조했다. 초안의 소비자 목록·시안 결정·검증에는 카탈로그 격자가 남아 있다. PR 본문은 이번 범위와 해당 검증 근거에 맞춰 갱신해야 한다.

### C19 · 가져오기 화면과 메시지 키가 어긋남

- `8fc754db6`은 화면과 모델 파일을 복구했으나 `messages.ts`의 `importMessages` 변경을 남겼다. Git 객체에서 가져오기 코드의 속성 접근을 사전의 키와 비교한 결과 `origin/main`은 누락 0개, `8fc754db6`과 병합 HEAD는 각각 8개다. 병합 전부터 있던 누락이다.
- `importModel.ts:16`의 `importHeaders()`는 빠진 `makerHeader`, `processHeader`, `modelHeader`를 언어 키로 읽는다. 모듈 최상위 `TEMPLATE_HEADER` 초기화(`:19`)에서 곧바로 호출되므로 해당 모듈을 불러올 때 예외가 난다. `ImportWizard.tsx:315`, `:321`, `:331`도 사전에서 없어진 `pasteHelp`, `headerCopied`, `copyFailed`, `copyTemplate`, `example`을 읽는다.
- **수정 권고.** 현재 `origin/main`과 `messages.ts`의 diff는 가져오기 문구에 한정된다. 이 파일을 현재 `origin/main`의 내용으로 복구하면 기존 키와 `unreadablePaste`의 머리글 안내가 돌아오고, 격자 전용 키가 빠진다. 이 파일을 포함한 메뉴 diff가 비었는지 확인하고 기존 메뉴 타입 검사와 가져오기 시험으로 복구를 검증한다.
- **Siblings.** `rg -n 'importMessages\.(pasteHelp|headerCopied|copyFailed|copyTemplate|example|makerHeader|processHeader|modelHeader|unreadablePaste)' menus/log-dev/log-knowledge/src` 결과의 미수정 지점은 `ImportWizard.tsx:315`, `:321`, `:331`과 `importModel.ts:17`, `:128`이다. 마지막 지점은 기존 필드가 격자용 오류 문구를 계속 표시한다. `rg -n -g '*.ts' -g '*.tsx' '\b(gridHelp|nameGridHelp|pasteColumnOrder|pasteAtFirstColumn|pasteColumnCount|pasteFileColumn|pasteGridRowLimit|pasteColumnSet|removeCsv|csvCheckOnly|repeatedCsvHeader)\b' menus/log-dev/log-knowledge/src`는 `messages.ts:883`, `:884`, `:885`, `:889`, `:890`, `:891`, `:895`, `:899`, `:902`, `:903`, `:904`의 미수정 선언만 찾았다. 위 복구 범위에서 이 지점들이 함께 해결된다.

### C20 · SDK 계약의 카탈로그 설명

`docs/contract/components.md:463`에 양식 머리글·열 순서·사용자 정의 열 안내가, `:464`에 CSV 원문 및 격자 편집 규칙이 남았다. 해당 두 문장과 카탈로그 문단을 지우고 범용 격자 계약을 유지한다. `packages/sdk/changes/3764.md:35`의 격자 설명과 접근·활동 변경 메모에는 카탈로그 소비자 설명이 없다.

### C21 · 소비자와 함께 빠진 오류 보고 시험

`PastedRowsInput.test.tsx:60`은 셀의 접근 가능한 오류 문구와 시험용 저장 버튼의 비활성만 확인한다. 소비자가 쓰는 `reportErrors()`를 호출하지 않아 `PastedRowsInput.tsx:104`의 초점 이동이나 오류 행 수 안내를 제거해도 이 시험은 통과한다. SDK 시험에서 제출 단추를 누르고 첫 오류 셀의 초점, 오류가 있는 행의 수, 반환값에 따라 전송이 막히는지를 직접 고정한다.

### C22 · 호출부가 사라진 선택 API

`initialRows`와 `onDraftChange`의 초안 왕복, `focusFirstCell()`의 명시적 재초점은 현재 코드에서 호출부와 시험이 없다. 첫 소비자가 필요로 할 때 독립 시험과 함께 추가하는 편이 공개 계약을 작게 유지한다. 뺄 경우 SDK 계약과 변경 메모도 함께 정리한다. `preparePaste`는 도메인 중립적이고 TSV·HTML에 대한 1,000/1,001행 단언이 남아 있다(`PastedRowsInput.test.tsx:85`). 범용 조각을 소비자 없이 내보내는 결정은 ADR-0052에 맞는다.

### 나머지 범위와 근거

- **제외 범위.** `messages.ts` 외에는 로그 지식 메뉴 경로, 가져오기 서버 구현과 API 문서, 카탈로그 디자인 문서, 기존 E2E·웹 개발 시험, 패키지 선언과 잠금 파일이 현재 `origin/main`과 같다. 카탈로그 variant 키·런타임 파싱·전용 mock 연결은 찾지 못했다. 부여 목록 시험의 `?variant=a`(`permission-grants-batch.test.tsx:90`)는 과거 쿼리가 붙어도 확정한 b가 그려지는 경로를 고정한다. 남은 mock은 `vite.config.ts:88`의 개발 mock 조립과 `VITE_AP_WP8_MOCK=1`을 함께 요구한다. Round 폼과 기존 변경 메모 행은 기준 브랜치와 대조해 보존을 확인했다.
- **회수·시도 기록.** `4ed2cf731`의 관리자·Inbox 코드, 막대와 행별 플래너, 해당 시험과 병합 HEAD를 직접 비교해 동일함을 확인했다. 부여 목록은 선택을 잠그고 권한·행 자격을 전송 직전에 다시 본다. 응답 유실은 원래 멱등 키·사유로 재확인하며, 전송 전 탈락은 실패와 재확인에 넣지 않는다. `permission-grants-batch.test.tsx:381`, `:409`, `:441`, `:469`, `:562`는 각각 원래 요청, 전송 전 탈락, 선택·대기 수, 확정 결과 유지, 세션 교체를 고정한다. 서버는 관리자 확인 후 재생하고 원래 키 재생에도 감사가 한 건임을 단언한다(`revoke.integration.test.ts:789`). 규칙 5의 Space 이름은 Registry 표시명 또는 일반명이며 목록·상세·확인에서 원시 슬러그를 찾지 못했다. 선택·실패 이름의 대상과 미선언 권한 키 노출 여부는 `permission-grants-batch.test.tsx:261`, `:280`에서 검증한다.
- **Inbox.** 페이지와 셸 벨은 QueryClient의 같은 캐시 세대를 사용한다. 변경 전 모든 미읽음 커서를 모으고 요청을 직렬화하며, 429 뒤 같은 알림부터 재개하고 세대 제거 시 중단한다. `InboxPanel.test.tsx:944`, `:972`, `:990`, `:1020`은 중복 요청, 커서 누락, 취소 이후 전송, 대기 재개를 검증한다. 기존 키보드 시험은 «모두 읽음» 한 정거장을 명시적으로 더하고 기존 보관 버튼까지의 단언을 유지했다. 서버 라우트·저장소의 Actor 및 작업공간 경계와 승인 경로에 diff가 없다.
- **SDK와 실행 근거.** 격자 파서는 분리된 `template` 안에서 HTML을 읽고 셀 텍스트만 꺼낸다. SDK 시험은 인용 TSV, 셀 안 줄바꿈, 병합 범위 거절과 값 보존, 행 한도, 삭제 접근 이름을 고정한다. FINAL2가 지정한 실서버 기록에는 회수 7건의 429 뒤 동일 키 재개와 감사 7행, 알림 135건의 두 커서 조회·공유 잠금이 있다. FINAL2의 권한·알림 통합 1,068·39건 및 FIX6의 집중 시험 33·38·380건과 변이 17건은 이전 실행 근거다. 병합 HEAD의 별도 VERIFY 파일은 찾지 못했다. 이번 리뷰는 읽기 전용 정적 확인으로 진행했다.

<!-- W-3764b-FINAL9-DONE -->
