# 권한이 Site·공정 부여 단위를 골라 쓸 수 있다

상태: **Decided (2026-12-27)** — 리드 승인(2026-12-27).
- 결정자: 리드(소유자 위임, #4873) — 되돌릴 수 있음(기존 `workspace` 기본 동작은 바뀌지 않음).
- Scope: [#4873](https://github.com/hjung3113/analytics-platform/issues/4873).
- Amends:
  - [ADR-0154](0154-site-and-room-grants-are-platform-owned.md) 결정 2 — `permission_grants`·`permission_requests`의 `site`·`site_room` 가지가 `scope.read`뿐 아니라 `ext.` 선언 capability도 담을 수 있게 넓힌다.
  - [ADR-0157](0157-bundle-declares-menu-capabilities.md) 결정 5 및 수용 기준 한 줄 — 선언 capability는 기본 `workspace` 단위를 유지하되 `grantScope: 'site_room'`을 고를 수 있다.

## 맥락

[ADR-0154](0154-site-and-room-grants-are-platform-owned.md)는 `scope.read` 한 이름에만 Site·공정 부여를 허용했고, [ADR-0157](0157-bundle-declares-menu-capabilities.md) 결정 5는 선언 capability를 workspace 단위 하나로 묶었다. 공정 단위로 수정 권한을 나눠야 하는 화면이 생기면 `scope.read`와 같은 부여·신청·승인·회수·카탈로그 체계를 다른 권한도 골라 쓸 수 있어야 한다. 현행 세부 규칙은 [05 권한 정책](../architecture/platform-api/05-permission-policy.md#declared-capabilities-adr-0157-1902), 전환 순서는 [사내 적용 가이드](../integration/in-house-rollout.md#선언-capability-메뉴-권한-단위)가 소유한다.

## 결정

1. **부여 단위는 레지스트리 메타다.** 플랫폼(`grantScopeFor`)과 선언(`capabilities` 행) 모두 `grantScope: 'workspace' | 'site_room'`을 가진다(기본 `workspace`, `scope.read`는 `site_room`). 부여 단위를 묻는 코드는 `scope.read` 이름 비교 대신 이 메타를 묻는다.
2. **단위를 섞지 않는다.** `site_room` 권한은 `site`·`site_room` 부여만 받고 workspace·Managed System 부여는 거절한다. `workspace` 권한은 서버에서 `site`·`site_room` 부여를 거절한다(DB CHECK는 `ext.` 접두어만 보므로 서버 검증이 경계다).
3. **메뉴를 열지 못하고 Admin 우회가 없다.** 메뉴 권한 행이 `site_room` 권한을 가리키거나, `site_room` 선언에 `adminModuleBypass`가 `none`이 아니면 기동 실패다. `checkCapability`와 세션 권한 목록은 예전 workspace 부여 행이 남아 있어도 `site_room` 권한을 허용하지 않는다.
4. **공정 판정 함수 `grantedRooms(actor, capability, { tx })`를 둔다.** `ScopeGrant` 모양으로 답하며 순서는 «토큰 규칙(`tokenDenial`) → 현재 Role Level → 권한 전체 명시 거부 → 유효한 부여 → 카탈로그에 있는 공정»이다. 현재 Role Level은 `ActorContext`가 아니라 같은 핸들(`tx`가 있으면 그 트랜잭션)의 DB(`actor-lookup.ts`)에서 읽고 없는 Actor는 빈 결과를 받는다. 만료 기준 시각은 Actor·거부 조회를 마친 뒤 부여를 읽기 직전에 잡는다. 역할 변경과 쓰기를 직렬화해야 하는 호출자는 같은 `tx`에서 Actor 잠금(`lockWorkspaceActor`)을 먼저 잡는다. `readActiveSiteScopeGrants`와 `grantedRoomsBySite`를 공유하며 `workspace` 권한을 묻으면 예외를 던진다.
5. **토큰 전용(`tokenOnly`) 규칙을 공유한다.** 플랫폼 권한의 `CAPABILITY_META.tokenOnly`와 `tokenDenial`이 이미 있으므로 `grantedRooms`도 같은 `tokenDenial`을 탄다. 선언 묶음은 기존처럼 `tokenOnly`를 거부한다.
6. **명시 거부와 부서 규칙.** 공정 신청에서는 명시 거부(`deny`)를 막고 반려(`reject`)만 받는다(권한 전체 거부가 써지는 것을 방지). 부서 규칙은 첫 버전에서 `scope.read` 외의 `site_room` 권한이 든 그룹을 거절한다.
7. **Site 전체 부여는 나중에 추가되는 공정도 포함한다.** 읽기 권한보다 수정 권한에서 영향이 크므로, 확신이 없으면 Site 전체 대신 개별 공정을 부여한다.
8. **기존 권한을 `site_room`으로 옮길 때는 새 이름을 선언한다.** 같은 이름의 단위를 바꾸면 기존 workspace 부여가 즉시 무효가 되므로, 새 `site_room` 이름을 선언 → 부여 → 화면 전환 → 기존 이름 회수·삭제 순으로 옮긴다.

## Considered Options

- **(A, 채택) 기존 부여 표와 `grantScope` 메타 확장.** 신청·승인·만료·회수·카탈로그·감사를 그대로 재사용하고, 마이그레이션은 CHECK 두 곳의 `site`·`site_room` 가지만 넓힌다.
- **(B) 별도 공정 권한 표 신설.** ADR-0068 결정 2와 어긋나고 신청·승인·감사를 중복 구현하게 된다.

## Deferred (구현 안 함)

- 공정별 명시 거부(ADR-0154 Deferred와 동일). 다시 여는 조건: 회수 뒤 재신청까지 막아야 하는 운영 요구.
- 부서 규칙에서 `scope.read` 외 `site_room` 권한 지원. 다시 여는 조건: 부서별 자동 공정 수정 부여 요구.
- `tokenOnly` 선언 capability. 다시 여는 조건: 토큰만 쓰는 사내 선언 엔드포인트 도입(ADR-0157 Deferred와 동일).

## 결과

- `scope.read`의 뜻과 기존 시험은 그대로 유지된다. 마이그레이션 `0184` 뒤 이전 서버로 되돌리는 일은 이전 묶음에 그 이름이 없을 때 안전하다. 이전 묶음이 같은 이름을 `workspace`로 선언하면 이전 서버가 남은 Site·공정 신청을 잘못 표시하고 권한 전체 명시 거부를 저장할 수 있으므로, 되돌릴 묶음에서 그 권한을 새 이름으로 바꾼다. 절차는 [사내 적용 가이드](../integration/in-house-rollout.md)가 원천이다.
- 권한 신청·부여 화면은 `site_room` 선언 권한에도 Site·공정 입력을 열어 `scope.read`와 같은 흐름으로 신청·승인·직접 부여할 수 있다.
