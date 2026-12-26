# Kernel이 미저장 변경이 있는 화면의 이동을 한 곳에서 보류하고 확인한다

상태: **Decided (2026-11-06, 소유자: 다섯 항목 모두 추천안).** [06 §6.4](../contract/kernel.md)의 「뒤로가기 복원은 정확해야 한다」와 [§26](../contract/platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline)의 도착 포커스 규칙은 그대로이고, 메뉴가 가드를 켜지 않으면 기본 동작도 그대로다.
상태 보충: 개정 — [ADR-0190](0190-tabs-reuse-board-model-with-two-lifetimes.md): 앱 안의 탭 전환은 pathname이 같아도 이탈이다.
- 결정자: 소유자. 조사·초안: [#1388](https://github.com/hjung3113/analytics-platform/issues/1388).

## 배경

저장하지 않은 편집이 있는 화면에서 브라우저 뒤로가기, 사이드바·레일·팔레트 이동, `navigate` 호출로 나가면 변경이 확인 없이 사라진다. 메뉴가 자기 `뒤로` 버튼이나 `beforeunload`만 막기 때문이다. #1196 노드 d(스펙 편집기)의 최종 리뷰(RF5 C3)가 이 틈을 지적했고, Survey 빌더([backlog](../../.planning/backlog.md) #764 p1)와 로그 지식 가져오기 마법사(#1195 c)도 같은 이유로 보류 중이며 둘 다 「Kernel/셸 이탈 가드가 생길 때」를 다시 여는 조건으로 적었다. 이동의 쓰기는 `MainScreenProvider.commit` 한 곳을 지나지만, 뒤로/앞으로(popstate)는 브라우저가 이미 주소를 옮긴 뒤에 오고, 탭 닫기·새로고침은 문서가 내려간다. 메뉴는 URL·history를 직접 만질 수 없으므로(06 §6.5) 메뉴 몫으로는 해결되지 않는다.

## 결정

1. **메뉴가 `useUnsavedGuard(dirty, { message?, leaves?, onDiscard? })`로 선언한다.** 훅 수명이 등록 수명이고(언마운트·`dirty=false`면 해제), 여러 등록은 하나라도 dirty면 보류하며 문구는 가장 안쪽(나중 등록) dirty의 것이다. Kernel은 headless이고 확인 대화상자는 셸이 `useLeaveRequest()`로 그린다(Kernel은 `@ap/ui`를 import하지 않는다).
2. **이동 보류는 `commit` 한 곳과 popstate 한 곳에서만 한다.** `commit`은 목적지 pathname이 현재와 다르면(기본 `leaves: 'path'`, 선택 `'address'`) 쓰기 전에 요청을 만들고 `false`를 돌려준다. 확인하면 같은 `via`·`focus`로 한 번 다시 커밋한다.
3. **같은 pathname의 `setPage`·`setGlobal`·드릴·`replace`, 도착 재작성, Scope 변경, 세션 만료·강제 이동은 절대 보류하지 않는다.** 사용자를 가두지 않고 초안 키 입력을 막지 않기 위함이다.
4. **popstate는 history 항목에 단조 증가 `apIdx`를 찍고, 막으면 `history.go(-delta)`로 되돌린 뒤 확인한다.** 되돌릴 수 없으면 이동을 통과시킨다(fail open). 세부는 [kernel.md §6.4](../contract/kernel.md) 「이동 가드」가 소유한다.
5. **새로고침·탭 닫기는 브라우저 기본 `beforeunload` 대화상자만 쓴다.**
6. **확인은 표준 모달이다.** `머무르기`(안전한 기본값)·`변경 버리고 이동` 두 버튼이고 「이동하면 변경이 사라집니다.」는 항상 보인다. 대화상자는 셸이 그린다.
7. **SDK 범용 조각으로 둔다**([ADR-0052](0052-rich-content-stays-in-the-sdk.md)). 첫 소비자는 #1196 노드 d, 이어 #1328 개선 항목·콘솔 편집 화면이다. 기존 메뉴의 `beforeunload`·자체 확인은 각 소비자 노드가 훅으로 옮기며 이 ADR이 옮기지 않는다.

## 대안과 버리는 이유

- **경고만 하고 막지 않기(토스트·`beforeunload`만):** 가장 싸지만 변경이 조용히 사라진다. 뒤로가기·메뉴 이동의 손실이 이 이슈의 원인이라 해결이 아니다.
- **메뉴마다 가드 직접 구현:** popstate 보정과 `commit` 가로채기는 메뉴가 URL·history를 못 만지므로 불가능하고, 가능해도 화면마다 늦은 응답·세션 변경·포커스 처리를 다르게 한다(ADR-0114와 같은 이유로 Kernel 한 곳).
- **popstate에 센티넬 항목 push(자주 쓰는 방식):** dirty가 되면 더미 항목을 쌓고 Back마다 다시 쌓는다. history 스택이 어긋나고 Forward가 깨지며 다단계 뒤로·`go(-n)`에서 항목이 남는다. `apIdx` 보정은 항목을 더하지 않는다.
- **Navigation API(`navigate` 이벤트 취소):** 더 깔끔하지만 지원 브라우저의 취소 가능한 traverse 범위를 이 조사에서 확인하지 못했다(미확인). 다시 여는 조건: 사내 지원 브라우저가 모두 지원할 때 점진 향상으로 추가.
- **모든 page 키 push를 이동으로 보기:** 탭·필터 변경마다 대화상자가 떠 쓸 수 없다. `leaves: 'address'`는 화면이 page 키에 초안을 묶을 때만 고르는 선택이다.
- **Scope 변경·세션 만료도 보류:** Scope 변경은 이미 Scope 묶인 상태를 지우고 알리며(`setGlobal`), 세션 만료를 막으면 사용자를 가둔다. 보류하지 않는다.

## 결과

- 공개 추가(선택·기본 동작 불변): 루트 `useUnsavedGuard`·`UnsavedGuardOptions`(`MenuPlatform`), 호스트 `useLeaveRequest`·`leaveRequest`, 선택적 `PlatformLocation.go`. 등록이 없으면 리스너·비용이 없다. `sdk:api` 스냅샷·버전·next-release 행 갱신.
- 계약 문서: [kernel.md](../contract/kernel.md) §4·§6.4 「이동 가드」, [platform-ui-contract.md](../contract/platform-ui-contract.md) §26, [components.md](../contract/components.md)(셸 대화상자). 계약 문단에 없는 것은 여기 둔다: `replace`는 있는 번호를 유지하고 번호 없는 entry에서의 첫 push는 그 entry를 0으로 먼저 `replace`한다. 번호 없는 entry 뒤의 push는 항상 새 번호 구간 `apSeg`를 붙인다(Provider mount 이전에 번호를 보았는지 알 수 없어 옛 구간을 이어 쓰지 않고, 구간이 다른 entry 사이의 Back/Forward는 거리를 재지 않고 통과한다). 확인 replay의 `history.go`가 던지면 목적지 주소를 push해 이동을 마치되, 보정 전에 읽은 목적지 숨은 쌍을 복원한다. 출발 주소가 바뀌면 보류 요청은 폐기된다. `onDiscard`는 떠나는 등록만 돈다. 대화상자는 표준 모달(A)로 정했고 B(메뉴가 담는 배너+모달 대체: 경로가 둘)와 C(팝오버: Back·팔레트에 닻이 없음)는 버린다.
- 구현 시 주의: `useSavedViews`의 popstate 플래그는 취소된 Back에 반응하면 안 된다(받아들인 이동 신호로 교체).
- **추가(2026-11-11, #1745, 팀장 결정, 되돌릴 수 있음, 기본 동작 불변):** `leaves`에 선택형 `{ pageKeys: readonly string[] }`를 더한다. 메뉴를 떠나거나 거기 적은 page 키의 값이 바뀌는 push만 묻고 다른 키(`window`·`variant` 같은 화면 보조 키)는 묻지 않는다. 첫 소비자는 #1658 설비 온보딩(탭·단계 전환에서 미저장 편집 보호). 대안 `'address'`는 모든 쿼리 변경을 이탈로 봐 보조 키 변경마다 묻는다. 숨김 키는 `change`의 주소에 없으므로 적어도 효과가 없다(주소에 남는 키만). 같은 판정이 Back/Forward 보정에도 쓰인다.
- **추가(2026-11-14, #2061, 기본 동작 불변):** 호스트 전용 선택 옵션 `navigate(href, { replace: true, guard: true })`는 그 `replace`를 push와 같이 보류한다. 결정 3의 `replace` 예외는 그대로이고, 메뉴 화면을 내리는 보드 전환([ADR-0087](0087-board-minimize-restore-history.md): 열기·복원·창 최대화·`분석 보드에 열기…` 확인)만 이 옵션을 쓴다. `MenuPlatform`의 `navigate`에는 없다.
- **추가(2026-12-26, #4801, 기본 동작 불변):** 업무 화면 두 곳(Finding, VOC 묶음)도 `guard: true`를 쓴다. 열린 행이 필터나 탭에서 빠져 상세를 닫는 `replace`에 쓴 글이 있으면 먼저 묻는다. 같은 선택·Scope·필터에서는 한 번만 묻고, 다시 읽을 때마다 되묻지 않는다. Scope 변경과 권한 거절(403)·없음(404)으로 닫을 때는 이 옵션을 쓰지 않는다.
