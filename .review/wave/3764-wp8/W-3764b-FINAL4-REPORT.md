Verdict: CHANGES

## Summary

| ID | Sev | path:line | 문제 |
| --- | --- | --- | --- |
| C11 | major | `packages/sdk/components/src/table/BatchActionBar.tsx:173` | [ADR-0183 규칙 12] 사유를 고쳐 새 회수를 시작하면 아직 목록에 있는 응답 유실 행의 원래 키를 잃어 회수 결과를 재확인할 수 없다. |

C10의 대기 목록·건수 불일치는 해결됐다. 전체 브랜치에서 남은 중대 지적은 C11 한 건이다.

Intent: differs — WP-8의 기능 범위와 Round 제외 결정은 지켰다. 새 공통 사유가 이전 요청의 재확인까지 바꾼다.
Tests: missing — FIX5가 사라진 행과 사유를 유지한 행을 검증한다. 사유를 고친 뒤에도 이전 키와 사유로 재확인하는 시험이 필요하다.
Siblings: 같은 사유 비교로 재확인을 버리는 다른 위치는 없다. 명시적 재시도와 소비자의 기존 키 전송은 유지된다.
미확인: `a8e04a567`의 실서버·데스크톱 재캡처와 운영 번들. 리뷰에서 시험 스위트와 빌드는 실행하지 않았다.
Guides read: AGENTS.md, docs/AGENTS.md, packages/AGENTS.md, packages/sdk/AGENTS.md, packages/sdk/components/AGENTS.md, packages/sdk/components/src/table/AGENTS.md, packages/feature/screens/AGENTS.md, packages/feature/screens/src/features/admin/AGENTS.md, packages/feature/screens/src/features/home/AGENTS.md, menus/AGENTS.md, menus/log-dev/AGENTS.md, platform/AGENTS.md, apps/platform-web/AGENTS.md, apps/platform-api/AGENTS.md, apps/platform-api/src/modules/permissions/AGENTS.md, apps/platform-api/src/modules/notifications/AGENTS.md, vercel-react-best-practices/SKILL.md
Rules applied: ADR-0183 규칙 12, `docs/contract/components.md:463`.
Rules checked, no finding: ADM-01, ADM-02, ADM-04, NTF-02, ADR-0183 규칙 4·5·9.
Rule proposal: `packages/sdk/components/src/table/AGENTS.md` — 선택한 재확인 행은 새 실행의 사유를 편집해도 원래 요청의 사유와 멱등 키를 보존한다. 권한 부여 목록의 재개 시험에서 전송된 키와 사유를 비교한다.

## Details

### C10 · 대기 목록과 건수

`BatchActionBar.tsx:170–187`에서 선택과 이전 재확인 상태로 실행 후보를 한 번 만든다. 실행 시작 전에 이미 목록에서 사라진 이전 재확인 행은 새 실행 후보에서 빠지고 실패 기록에 남는다. `:227–248`은 같은 후보 배열의 남은 구간으로 대기 목록을 만들고 429가 난 행부터 재개한다. `:284–313`은 대기 목록과 «남은 행» 수에 같은 행 배열을 사용한다. 실행 직전에는 현재 선택과 행 자격을 다시 확인한다. 별도 «실패한 행만 다시 시도»는 목록에 없는 재확인 행을 원래 요청으로 보낸다(`:117–121,319–322`).

`platform/access/src/pages/__tests__/permission-grants-batch.test.tsx:326–379`는 대기 행 이름과 수, 재개 요청의 순서·키·사유, 사라진 행의 별도 재확인을 각각 비교한다. 이전 코드에서는 사라진 행이 `:360–365`의 대기 명단·건수 검증을 깨뜨린다. FIX5 보고서에는 수정 전 실패와 필터 제거 변이에서 같은 실패를 관찰한 기록이 있다. 목록에 남은 행의 기존 동작은 `:369–370`에서 검증하며, 같은 사유의 재확인을 버리는 변이에서 새 키가 전송돼 실패했다.

### C11 · 사유를 편집하면 원래 재확인 요청을 잃음

PR 초안에 없던 위험이다. 관리자가 A의 회수 응답을 잃으면 서버의 회수가 끝난 뒤에도 캐시된 목록에 A가 남을 수 있다. 사유를 고쳐 «권한 회수»를 누르면 `BatchActionBar.tsx:173–179`에서 이전 `confirm`에는 새 공통 사유와 같은 사유가 필요하다고 판단한다. 따라서 이번 실행에서 A는 원래 요청을 재생할 수 없고 새 키로 전송된다(`:197–210`, `permission-grants-screen.tsx:298–315`). 서버는 이미 회수한 부여에 대해 새 키를 받으면 409를 반환한다(`revoke.integration.test.ts:808–810`). 화면은 목록을 갱신하고(`useRevokePermission.ts:132–141`) 막대는 원래 실패를 재확인 콜백 없는 실패로 덮는다(`BatchActionBar.tsx:250–252`). 이 시점에는 «실패한 행만 다시 시도»에서도 원래 키를 사용할 수 없다. 이 사유 비교는 `ebe1e2cd9`에도 있었으며 전체 PR diff에 남아 있다.

스냅샷을 만들 때 목록에 남은 `confirm`은 이전 콜백을 그대로 사용한다. 소비자의 콜백이 보존한 원래 사유와 키로 결과를 확인하고, 처음 보내는 행에는 새 공통 사유를 적용한다. 현재 목록에 남는 시험에서 두 번째 실행 직전에 사유를 편집하고, 429 재개 행에는 새 사유, 응답 유실 행에는 최초 키와 최초 사유가 전송되는지 검증한다.

Siblings: SDK 표, 부여 화면, Access에서 `rg -n 'reusePriorRetries|priorReport\?\.reason === sharedReason|retry\?\.kind === .confirm.|kind: .confirm., run:.*send'`를 실행했다. 미수정 위치는 C11의 `:173,179`다. `BatchActionBar.tsx:120,127,171,178,194,197`의 실패 보존·명시적 재시도와 `permission-grants-screen.tsx:332`의 원래 전송 콜백에 같은 사유 제한은 없다. `PermissionGrantBatchList.tsx:34`가 유일한 제품 소비자다. Inbox의 대기 배열은 현재 실행의 알림 스냅샷을 사용한다(`inboxReadState.ts:87`, `InboxPanel.tsx:299–300`).

### 브랜치 전체 검증

- 일반·Shift 선택 잠금, 전송 전 취소와 전송 뒤 응답 유실 구분, 재생 전 서버 관리자 검사, Space 표시명과 미등록 기본값이 유지된다. 알림은 공유 잠금과 커서를 사용하고 캐시 세대가 바뀌면 중단한다. 카탈로그는 병합·행 한도에서 기존 격자를 보존하며, 검사 뒤 명시적으로 «적용»할 때 카탈로그를 쓴다. Round 폼 diff는 비어 있고 개발용 회수 목업은 opt-in 조립에만 등록된다.
- `.review/capture-realserver/NOTES.md`의 `60f81748b` 실서버 기록에서 회수 429의 같은 키 재전송과 감사 7행, 알림 135건, 카탈로그 적용 전후 DB 수치를 확인했다. 이전 호스트 기록은 권한 통합 1,068건과 알림 통합 39건 통과를 명시한다. FIX5 보고서에는 집중 시험 12·37·380건, 패키지 3곳 typecheck·lint 통과, 두 변이의 실패와 복원 확인이 있다.
- `git diff --check`는 `ebe1e2cd9..HEAD`와 `origin/main...HEAD`에서 모두 통과했다.

<!-- W-3764b-FINAL4-DONE -->
