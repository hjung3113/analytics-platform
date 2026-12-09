# Real-server captures, #3764b wp8 (head 60f81748b)

Backend preview `app-preview.py start <wt> --backend --env env.verify.3764b --seed --name p3764b` (checkout backend, DB `platform_3764b` on :5439, no MinIO). Playwright chromium 1440x900, `ko-KR`, login `mock-admin-1` through `/auth/mock-login`. ego-browser screenshots hang on this host, so Playwright was used. The only synthetic element: the first revoke response is held 3 s with `page.route` (the request still reaches the real server) so the «처리 중» state is visible.

## (a) 부여 목록 batch revoke
- Seed (SQL): 7 grants for `mock-user-2` (copied from developer-1: workspace.read, eqv.view, voc.read, voc.triage, finding.read, finding.manage, survey.read); later 3 for `mock-user-1`.
- `a-seven-1-selected.png` 7 selected, one reason. `a-seven-2-in-progress.png` «처리 중», 22/22 checkboxes disabled. `a-seven-3-waiting-429.png` «60초 뒤 이어서 처리합니다» with 2 rows «대기 중». `a-seven-4-done.png` «7개 완료 · 0개 실패» + toast.
- Requests: 5 x 200, 6th `eed7948b` -> 429 `Retry-After: 60`; resent 60 s later with the same idempotency key `a4d4be72` -> 200, then the 7th -> 200.
- DB: `revoked=7 active=0` for mock-user-2; other actors' 15 grants still active; 7 `core.audit_log` `permission_revoked` rows, 7 distinct grant ids, reason `3764b 실서버 캡처 seven`, `revoked_by` = admin.
- 3-revoke path: `a-three-1-selected.png`, `a-three-2-in-progress.png`, `a-three-4-done.png`. Steps: select 3, type one reason, click «3개 권한 회수», result «3개 완료 · 0개 실패». 3 x 200 (no 429); DB 3 revoked, 3 audit rows with reason `... three`; active grants 18 -> 15.

## (b) 알림 «모두 읽음»
- Seed (SQL): 135 unread for mock-admin-1 (5 existing + 130). Other actors' unread counts (7/3/2/2) untouched.
- `b-1-notifications-before.png`; `b-2-bell-open-shared-lock.png` and `b-3-waiting.png` show the page and the shell bell popover both on «읽음으로 표시하는 중…» and the same «40초 뒤 이어서 처리합니다 / 105개 알림 대기 중» (bell opened ~1.5 s after the click, i.e. while the run was active; the page's button cannot be clicked through an open popover, so click first, then open the bell). `b-4-done.png` «알림 135개를 읽음으로 표시했습니다.» in both.
- Requests: after the click, 2 cursor reads `unread=true&limit=100` (+ `cursor=`) before the first `POST /api/features/notifications/<id>/read`; 135 x 200, 2 x 429 (`Retry-After` 40, then 58); done at ~104 s.
- DB: admin unread 135 -> 0 (archived 0); mock-user-2/mock-user-1/others unread unchanged (7/3/2/2).
- The first 429 came after about 30 writes because the previous run of the same script (bucket 60/min) was <60 s earlier.

## (c) 카탈로그 가져오기 (Log Dev -> 카탈로그 관리 -> 모델 -> 가져오기)
- `c-1-import-step1.png` empty grid. `c-2-pasted-two-rows-linebreak.png` real clipboard (Ctrl+V) of an HTML table, 2 rows, cell `Model<br>Alpha` -> `Model Alpha`. `c-3-merged-range-notice.png` merged `colspan=2` range -> notice «병합된 셀이 있는 표입니다…», grid kept (2 rows).
- CSV (first line header `설비사명,공정명,모델명`, 2 data rows, vendor `Zeta Corp`): `c-4-csv-header-first-line.png` (file name shown, grid empty: the CSV text is sent as is), `c-5-csv-check-review.png` after «검사» (steps 2-3 pass, «해당 없음», step 4: «아직 아무것도 저장되지 않았습니다», «새로 추가 2행 … 새 설비사 1 · 공정 2도 함께 만듭니다»), `c-6-apply-ready.png`, `c-7-applied-result.png` after «적용» «적용했습니다», 반영 2.
- Requests: `logKnowledge.importPaste` 200, `importValidate` 200 on «검사»; `importApply` 200 only after the «적용» click (`expectedPlanVersion 2`).
- DB: before: vendors=3 models=6 model_process=6 import_jobs=0. After «검사»: vendors=3 models=6 model_process=6, `catalog_import_job` 1 `validated`, `catalog_import_row` 2. After «적용»: vendors=4 models=8 model_process=8, job `completed`.
