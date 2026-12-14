Closes #

## 왜

<!-- 사용자에게 보이는 문제와 왜 지금 고치는지. -->

## 무엇을 바꿨나

<!-- 바꾼 동작과 그 방식을 고른 이유. -->

고친 문서: <!-- 고친 소유 문서들, 또는 «없음 — 이유» (PROFILE §Size and path, #2284) -->

## 먼저 볼 곳 · 위험한 곳

<!-- 리뷰어가 먼저 읽을 파일·함수와 깨지기 쉬운 곳. 약점도 적는다. -->

## 일부러 안 한 것

<!-- 범위 밖으로 둔 것과 이유. 없으면 «없음». -->

## Decisions

<!-- 작성자가 고른 것과 이유(되돌릴 수 있는지), 공통으로 올릴지(올림 / 소비자에 둠 — 이유, 06 §24), UI 변경이면 전후 캡처·컨펌된 프로토타입 링크. 없으면 «없음». -->

<!-- 아래 줄은 해당할 때만 주석을 지우고 채운다. PR guard가 읽는다(PROFILE §Size and path «Mechanical caps»). -->
<!-- Size: <lane|lead|owner> — <400줄·40파일을 넘어도 되는 이유> -->
<!-- Round cap: <lane|lead|owner> — <rewrite | revert | split | fix | 질문 #n> -->
<!-- Advisor: <advisor 보고서>.md — <REBUILD | REFACTOR | CONTINUE> (리뷰 2회차 이후 수정 커밋이 있으면) -->

## 검증

<!-- 돌린 검사와 결과: 바뀐 패키지의 lint·typecheck·test, `verify-root.sh --light`, 바꾸거나 Impact에 적힌 E2E describe(`-g`), 브라우저 확인. 루트 test·build는 PR CI. 문서만 바꿨으면 `pnpm docs:links` (PROFILE §Verify). -->

<!-- Review: <역할> <PASS|PASS-WITH-NITS|CHANGES-REQUIRED> @<리뷰한 커밋 sha> (full tier PR, 라운드마다 한 줄, PASS 한 줄 필요) -->
<!-- 바꾼 시험: <기존 시험 파일 — 바뀐 결정> -->
<!-- 변이 증명: <무엇을 깨뜨림 → 어느 시험이 실패>. Vitest는 `pnpm --config.verify-deps-before-run=false test:proof <명세.json>`의 결과 줄을 붙일 수 있다. -->

🤖 Generated with [Claude Code](https://claude.com/claude-code)
