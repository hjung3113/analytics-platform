#### 플랫폼 표현 키

**플랫폼 표현 키 `expand` (Decided, [ADR-0126](../../adr/0126-detail-panel-content-region-expansion.md)):** `expand=1`은 상세 패널 크게 보기이며 메뉴 page key가 아니다. `page`·`pageParam(s)`·`extras`·`setPage`·조회 초안 신원·저장된 뷰 및 수정 판정·조회 이력의 정규 query·공유 링크·VOC 화면 정보·`resolveLink`에 들어가지 않는다. Registry는 `pageKeys`·`hiddenPageKeys`·carry set·`navViews`에서 `expand` 선언을 거부하고 `setPage` 쓰기도 거부한다. 호스트 전용 `detailExpanded`·`setDetailExpanded(on)`만 읽고 쓰며 `MenuPlatform`에는 없다. 쓰기는 항상 `replace`다. 같은 화면의 `setPage`·`setGlobal`·초기화·기간 materialize·조회 적용은 유지하고, 메뉴 간 이동·복귀 출발 주소·공간 진입/복원·즐겨찾기·최근/공간 마지막 주소에는 전달하지 않는다. 셸은 크게 열린 표면이 닫힐 때만 키를 지운다(open → closed). 초기 빈 슬롯의 남은 키는 무시하되 지우지 않아 늦게 등록되는 상세도 복원한다. `/board`와 보드 칸 소유 상세는 메모리에만 두고 주소·칸 query·보드 저장소에 쓰지 않는다. 배치·Escape·포커스는 [§13](../components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013)이 소유한다.

**플랫폼 표현 키 `personal-settings` (Decided, [ADR-0191](../../adr/0191-personal-settings-open-over-the-screen-as-one-back-step.md)):** 보던 화면 위에 연 개인 설정 창이다. 키가 있으면 값과 상관없이 열리고, 플랫폼은 `personal-settings=1`을 쓴다. 메뉴 page key가 아니며, `expand`가 들어가지 않는 모든 곳에 이 키도 들어가지 않는다. Registry와 `setPage`의 거부도 같다. 호스트 전용 `settingsOpen`·`setSettingsOpen(on)`만 읽고 쓰며, `MenuPlatform`에는 없고 보드 칸·옆 화면·풀리지 않은 공유 링크에서는 늘 닫혀 있다.
- **열기:** 같은 주소에 키만 더한 push 한 번이고 도착이 아니다. 화면과 그 방문, 스크롤, 포커스, 복귀 출발지, 옆 화면이 그대로이고 이동 가드는 묻지 않는다. 새 항목은 `history.state.apOver`(`{ v: 1, step }`)에 자기가 덮은 화면의 단계를 적는다. 보이는 주소에 키만 더한 링크도 같다.
- **닫기:** `apOver`가 있으면 새로고침 뒤에도 뒤로 가기 한 번이다. 없거나(링크로 연 창) 브라우저가 뒤로 가기를 거절하면 키만 지우는 `replace`다. 거절은 `SettingsWindowHistoryError`로 알린다.
- **열려 있는 동안:** 덮인 화면과 옆 화면의 push는 `replace`로 쓴다. 닫거나 앞으로 가기로 다시 열면 도착한 항목을 지금 보이는 화면에 맞추며, 화면을 옛 주소로 되돌리지 않는다. 선택 되돌리기(Ctrl/Cmd+Z)는 돌지 않는다.
- **떠나기:** 다른 메뉴나 다른 탭으로 가면 키가 빠지고, 이동 가드는 평소처럼 묻는다. 뒤로 가면 창이 열린 채로 돌아온다. 뒤 항목이 다른 화면을 보이게 되었으면 그 창은 `apOver`를 잃고 제자리에서 닫힌다.
- **짧은 주소(`?s=`):** 키는 저장된 긴 주소에 있다. 복사하는 주소에는 없다.
