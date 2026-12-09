Refs #3764

## 왜

입력 UX 사양 WP-8(P10): 같은 일을 행마다 되풀이하는 곳(권한 3개 회수 = 12단계)과, 엑셀에서 복사한 표를 한 칸씩 옮겨 적는 곳(카탈로그 가져오기)이 가장 큰 번거로움이다. 규칙 4(스프레드시트는 일급 입력)·12(여러 행 = 선택 한 번·행동 한 번·사유 한 번)를 SDK 부품 둘로 한 번에 푼다.

## 무엇을 바꿨나

- **`BatchActionBar`(`@ap/components`, 새)**: `useTableSelection` 위의 일괄 막대. 선택 개수, 동작별 공유 사유(`required|optional|forbidden`), 행마다 권한 확인(`canRun`, 못 하는 행은 이유와 함께 목록에 남기고 건너뜀), 직렬 실행, 실패한 행만 선택에 남고 사유도 남아 «실패한 행만 다시 시도»(원래 사유·행별 멱등 키), 결과를 `aria-live`로 알림. 위험 동작은 `tone: 'danger'`, 단추 이름에 개수(«3개 권한 회수»). 사유가 필요한데 비었으면 단추는 눌리고 사유 칸으로 초점+안내(규칙 7).
- **`PastedRowsInput`(`@ap/components`, 새)**: 선언한 열의 한 줄 셀 격자. 엑셀(TSV·HTML 표) 붙여넣기, 칸 직접 입력, 행 추가·삭제(아이콘 버튼, 접근 이름 «N행 삭제»), 저장 전 행별 오류(셀 테두리 + 행 아래 한 줄), 행 상한 초과는 «파일로 첨부하세요» 안내.
- **소비자**: 운영 콘솔 «부여 목록» 권한 회수(표 머리가 일괄 막대로, 행은 움직이지 않음), 로그 지식 «카탈로그 → 모델 가져오기»(붙여넣기 격자; «검사» 결과 확인할 행이 없으면 바로 «적용 결과», 오류가 있으면 «검사»를 눌러도 막히지 않고 첫 오류 셀로 초점), 알림 «모두 읽음»(머리 동작, 여러 쪽의 안 읽은 알림을 한 번에).
- 개발용 mock 전송(`VITE_AP_WP8_MOCK=1`): 부여 목록의 일부 실패 시나리오를 화면에서 재현하기 위한 opt-in.

고친 문서: `docs/contract/components.md`(두 부품), `docs/design/features/log-knowledge-hub/design-v0.6-candidate.md`(검사 결과 없음 → 요약), 변경 메모(`packages/sdk/changes/3764.md`, 메뉴별).

## 먼저 볼 곳 · 위험한 곳

- `packages/sdk/components/src/table/BatchActionBar.tsx`(직렬 실행·재시도·선택 유지), `PastedRowsInput.tsx`·`clipboardRows.ts`(붙여넣기 파서: 따옴표 TSV, 인라인 HTML 표, 셀 안 줄바꿈은 공백).
- 부여 목록 일괄 회수는 기존 단건 회수와 같은 명령·무효화·감사 경로를 쓴다(행마다 한 번의 쓰기). 쓰기 직전 작업공간 관리자 여부와 행 자격을 다시 확인한다.
- 약점: 붙여넣기 격자는 현재 카탈로그 가져오기 한 곳에서만 쓰인다(소비자 2–3곳 확인 전이라도 일반 부품이라 SDK에 둠, ADR-0052). 열 단위 `validate`는 호출부가 준다.

## 일부러 안 한 것

- Round 샘플 입력의 격자화: 남는 비-키 열이 «순서» 하나뿐이라 억지 소비자였다(시안 중 걷어냄). 경로·SHA-256은 WP-7 `FileSourceInput`에서 다룬다.
- 부여 목록 외 목록(토큰 폐기·그룹 멤버 등)의 일괄 동작과 알림의 «읽음 취소(되돌리기)»: WP-12(`useActionOutcome` 이후).

## Decisions

- 시각: 시안 a/b 중 리드가 부여 목록 b(표 머리가 막대로), 붙여넣기 a(처음부터 표)로 결정(2026-12-09). 시안 https://claude.ai/artifact/HQKYKMYHEfgy4wkEkPHo6Q, 확정형 캡처 https://claude.ai/artifact/92qRvraFswM4Kgw4Q6b7f9 (리드 «확인, 승인»; 지적 3가지 — 위험 모양+개수, 한 줄 셀·아이콘 삭제, 검사·회수 눌림+첫 오류 초점 — 및 «N개 선택» 세로 정렬 nit 반영).
- 알림 «모두 읽음»은 머리 동작으로 둠: 선택 없이 즉시 읽는 동작이라 별도 선택이 필요 없다.
- «검사» 결과 확인할 행이 없으면 단계 3을 건너뛰는 변경은 WP-8 인수 기준(logtools-12)의 문구 그대로다.
- 구현: codex impl-complex-sol(시안·고침 3라운드).

## 검증

- 바뀐 패키지(components, menu-access, platform-web, feature-screens, menu-log-models, menu-log-knowledge) typecheck·lint 통과. 집중 시험: BatchActionBar·PastedRowsInput 17, 부여 목록 일괄 2, mock·가져오기 8, 부여 화면 96, Inbox 포함 feature-screens 149 등 통과. 변이 증명 보고서에 표.
- `pnpm docs:links`, `pnpm sdk:changelog --check` 통과. 브라우저: 위 캡처(1440×900 데스크톱, 목업).
- 측정 안 함: 일괄 회수 실행 시간(직렬 N회)·번들 크기.

<!-- Size: lane — SDK 부품 둘과 소비자 셋(부여 목록·가져오기·알림)이 한 계약(입력 UX WP-8)이라 나누면 부품이 소비자 없이 병합됨 -->
<!-- 규칙: 없음 — 새 SDK 부품(ADR-0183 규칙 4·7·12의 구현), 규칙 ID를 더하거나 고치지 않음 -->
<!-- 바꾼 시험: InboxPanel.test.tsx — 알림 머리에 «모두 읽음»이 추가돼 키보드 순서에 그 단추가 먼저 온다는 결정(WP-8) -->
<!-- 변이 증명: 위험 모양·개수 이름·사유 비면 비활성·초점 생략·textarea 셀·삭제 이름 생략·셀 줄바꿈 유지·검사 비활성·첫 오류 초점 생략·행 오류 요약 생략·오류 행에도 검사 진행 등 19개 → 각 시험 실패(cp 복원 cmp, 보고서 표) -->

🤖 Generated with [Claude Code](https://claude.com/claude-code)
