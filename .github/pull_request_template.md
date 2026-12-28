Closes #

## 왜

<!-- 사용자에게 보이는 문제와 왜 지금 고치는지. -->

## 무엇을 바꿨나

<!-- 바꾼 동작과 그 방식을 고른 이유. -->

고친 문서: <!-- 고친 소유 문서들, 또는 «없음 — 이유» (.agents/conductor/steps/flow.md, #2284) -->

## 먼저 볼 곳 · 위험한 곳

<!-- 리뷰어가 먼저 읽을 파일·함수와 깨지기 쉬운 곳. 약점도 적는다. -->

## 일부러 안 한 것

<!-- 범위 밖으로 둔 것과 이유. 없으면 «없음». -->

## Decisions

<!-- 고른 안과 이유, 되돌릴 수 있는지, 공통으로 올릴지(06 §24). UI 변경은 최종 전후 캡처·승인된 시안 링크. 분리나 자문 결과가 결정에 영향을 줬으면 여기에 기록. 없으면 «없음». -->

<!-- 아래 줄은 해당할 때만 주석을 지우고 채운다. PR guard가 읽는다(.agents/conductor/steps/flow.md «Mechanical caps»). -->
<!-- Size: <lane|lead|owner> — <400줄·40파일을 넘어도 되는 이유> -->

## 검증

<!-- 돌린 검사와 결과. CI로 확인할 수 없는 동작은 좁혀서 확인. 문서만 바꿨으면 `pnpm docs:links` (.agents/conductor/steps/launch-verify.md). -->

<!-- Review: <역할> <PASS|PASS-WITH-NITS|CHANGES-REQUIRED> @<리뷰한 커밋 sha> (현재 PR 변경을 검토한 통과 판정 필요. 여러 판정은 오래된 것부터. 수정 요구는 그 아래에 적힌, 현재 head를 덮는 통과 판정으로만 닫을 수 있음.) -->
<!-- 바꾼 시험: <기존 시험 파일 — 바뀐 결정> -->
<!-- 변이 증명: <무엇을 깨뜨림 → 어느 시험이 실패>. Vitest는 `pnpm --config.verify-deps-before-run=false test:proof <명세.json>`의 결과 줄을 붙일 수 있다. -->
<!-- 패키지별 테스트 선언 수가 base 대비 늘거나 새 패키지가 추가될 때는 아래 주석을 지우고 같은 줄에 이유를 채운다. (저장된 예산 파일 없음; CI가 GitHub API로 최신 PR 본문을 읽는다.) -->
<!-- Test-Budget-Raise: <package>: <이유> -->

🤖 Generated with [Claude Code](https://claude.com/claude-code)
