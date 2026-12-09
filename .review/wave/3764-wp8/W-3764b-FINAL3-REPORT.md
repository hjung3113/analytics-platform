Verdict: CHANGES

## Summary

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C10 | major | `packages/sdk/components/src/table/BatchActionBar.tsx:227` | [ADR-0183 규칙 12] 새 회수가 429로 멈추면 이번 실행에서 건너뛸 이전 재확인 대상까지 대기 목록과 «남은 행» 수에 들어간다. |

Intent: differs — WP-8의 기능 범위와 제외 항목을 지켰으며, 새 회수의 대기 표시가 실제 재개 대상과 어긋난다.
Tests: missing — 전송 구분·같은 키·일반 대기 취소·Space 표시는 검증하지만, 목록에서 사라진 이전 재확인 대상과 새 회수의 429가 겹치는 경우가 빠졌다.
Siblings: 부여 목록이 `BatchActionBar`의 유일한 제품 소비자다. 알림의 대기 수에는 같은 결함이 없다. 검색 결과는 아래에 기록했다.
미검증: `ebe1e2cd9`의 실서버·데스크톱 재캡처와 운영 번들. 리뷰에서는 시험 스위트를 실행하지 않았다.

Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, `vercel-react-best-practices/SKILL.md`
Rules applied: ADR-0183 규칙 12, `docs/contract/components.md:462`.
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02, ADR-0183 규칙 4·5·9.
Rule proposal: none

## Details

`60f81748b..ebe1e2cd9`와 `origin/main...HEAD`를 대조했다. PR 초안에 없던 위험은 같은 선택에 남은 이전 회수의 재확인 대상이 새 회수의 대기 행으로 표시되는 경우다. 전체 PR에 남은 blocker는 없고 major는 C10 한 건이다.

### C10 · 새 회수의 대기 수와 실제 재개 대상

한 번에 B, A, C 순으로 회수한다. B는 409를 반환해 목록에 남고, A는 회수된 뒤 응답이 끊긴다. C가 성공해 활성 목록을 다시 읽으면 A가 목록에서 사라지며, A는 원래 키로 재확인할 수 있도록 실패 기록과 선택에 남는다. 여기서 «1개 권한 회수»를 누르고 B가 429를 반환하면, `BatchActionBar.tsx:168,172–173,224–230,277–280`은 선택에 남은 A도 `confirmation`으로 대기 목록에 넣는다. 화면에는 «남은 행 2개»가 표시된다. 시간이 지나면 B만 이어서 처리한다. 일반 실행은 `previous`가 없고 시작 시 목록에 없던 A를 `BatchActionBar.tsx:178–181`에서 건너뛴다. 재확인 경로를 따로 둔 결정은 유지하면서, 현재 시도의 후보 조건을 대기 명단과 순회가 함께 쓰도록 고친다. 회귀 시험에서는 대기 행이 B 하나이고 자동 재개도 B에만 같은 키를 보냄을 확인한다. A는 별도의 «실패한 행만 다시 시도»로 원래 키와 사유를 보낼 수 있어야 한다.

Siblings: `rg -n 'snapshot\.slice\(index\)|rows\.slice\(index\)|waitingRows\.length|bulk\.rows\.length' packages/sdk/components/src/table packages/feature/screens/src/features/home platform/access/src`를 실행했다. `BatchActionBar.tsx:224,303`은 C10의 생성·표시 위치다. `inboxReadState.ts:87`과 `InboxPanel.tsx:299–300`은 수정됨으로 판정했다. 둘 다 현재 실행에서 조회한 알림 배열의 남은 구간을 표시한다. `platform/access`에 같은 대기 후보를 만드는 곳은 없다.

### 이전 지적 확인

- **C3 해결.** `permission-admin.ts:56–64`는 본문과 경로를 검증한 뒤 전송 관문을 실행한다. `permission-grants-screen.tsx:304–334`는 `RevokeSendRefused`를 먼저 처리하고 전송 단계에 도달한 요청에만 응답 유실 재확인을 붙인다. 재확인에서도 `AbortSignal`과 작업공간 관리자 경계를 검사한다. `permission-grants-batch.test.tsx:202–228,326–352`는 같은 키·사유와 전송 전 탈락 뒤 POST 0건을 각각 고정한다. 서버는 `grant-admin-service.ts:495–526`에서 관리자 검사 후 키를 재생한다. `revoke.integration.test.ts:789–821`은 새 키 409, 관리자 자격 상실 뒤 원래 키 403, 감사 1행을 확인한다.
- **C4의 기존 두 증상 해결.** `BatchActionBar.tsx:210–214,232–239,262–280`은 성공 ID를 즉시 빼고, 현재 목록과 교차한 선택만 세며, 대기 취소 뒤 확정 결과를 남긴다. 실행은 막대 인스턴스의 컨트롤러에 속하고 다음 실행·선택 해제·언마운트에서 정리된다. 부여 목록은 사용자·revision·Context 키가 바뀌면 다시 마운트한다. 대기 중 화면 이탈 결과는 현재 관리자 확인을 거쳐 세션에 속한 셸 알림으로 전달한다. `permission-grants-batch.test.tsx:358–431,479–516`은 선택 수·부분 결과·이탈·세션 교체 뒤 추가 전송 0건을 검증한다. 새 실행과 이전 재확인 대상이 겹치는 대기 표시 결함은 C10에 기록했다.
- **C7 해결.** `FeaturePermissionGrants.tsx:13–19`가 현 언어의 Registry 표시명을 넘기고, `permission-grants-screen.tsx:223–240,261–280`이 미등록 Space에는 공용 문구를 사용한다. 이 이름이 행 열기·체크박스·실패·대기 및 `permission-grant-detail.tsx:47–54,81–88`의 상세·회수 확인에 들어간다. `permission-grants-batch.test.tsx:434–474`는 등록·미등록 두 경우에서 이름과 slug 부재를 검증한다.
- **기존 기대값 두 건 유지.** `permission-grants-scope.test.tsx:251–267`은 표시명 결정에 맞춰 문자열만 바꾸고 운영 콘솔의 목록·상세 두 곳, 분석 행의 별도 표시, 회수 확인의 대상 구분과 실제 회수 ID를 계속 확인한다. `:298–301`은 선언 권한 표시명으로 행을 찾고 같은 행 안에 기술 ID가 보이며 접근 이름에는 빠지는지, 선언을 한 번만 읽는지 확인한다.
- **기존 승인 범위.** Inbox 공유 잠금·커서·세션 취소, HTML 병합 거절·`<br>` 처리, 카탈로그 검사와 적용, 서버 통합 시험에는 이번 라운드 diff가 없다. 부여 목록의 일반·Shift 선택 잠금과 순회 중 선택 재검사도 유지된다. `origin/main...HEAD`에서 Round 폼 차이는 없고, mock 회수 전송은 개발용 opt-in이며 `changes/3764.md` 변경은 추가뿐이다. 두 diff의 `git diff --check`가 통과했다.
- **검증 근거.** `.review/capture-realserver/NOTES.md`의 `60f81748b` 실서버 기록은 회수 7건의 동일 키 429 재개·감사 7행, 공유 알림 135건, 명시적 적용 전 카탈로그 변경 0건을 보여 준다. 태스크의 호스트 기록에는 권한 통합 1,068건과 알림 통합 39건 통과가 있다. FIX4 보고서에는 집중 시험 210건과 변이 10건의 실패·복원 결과가 있다.

<!-- W-3764b-FINAL3-DONE -->
