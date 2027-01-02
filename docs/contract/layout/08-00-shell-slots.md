## 8. Shell Slots

페이지가 Shell과 결합하는 지점을 정해둔다.

```text
Page
├─ title
├─ primaryAction
├─ secondaryActions
├─ notice (조회 바 위에 그리는 페이지 수준 안내, 선택)
├─ contextNotes
├─ contextExtension
├─ pageConditionLayer (선언 메뉴의 본문 시작 가장자리 overlay, Candidate)
├─ content
├─ dataTrustSummary
└─ detail (셸 소유 오른쪽 고정 슬롯, §13)
```

메뉴 설명의 표시 위치는 [메뉴 검색](../kernel/10-command-palette.md)이다. 제목 옆의 읽기 전용 표식은 `PlatformPage`의 `readOnly`로 선언한다. 호환용 `description`은 받기만 하고 그리지 않는다.

`contextNotes`(`ReactNode[]`, 요소 하나가 안내 하나; `null`·`false` 요소는 세지도 그리지도 않는다)는 `contextExtension` 위에 그리는 설명 안내 슬롯이다. 페이지가 필터 컨트롤(`contextExtension`)과 설명 문장을 한 덩어리로 섞어 넘기면 접힌 줄이 안내 개수를 알 수 없고 안내만 따로 위·아래로 둘 수도 없다 — 그래서 별도 슬롯으로 둔다([ADR-0075](../../adr/0075-page-head-one-line-fold-thin-outcome-strip.md)). 머리 영역은 `(contextNotes가 비어 있지 않음 || contextExtension) && 게이트 없음`일 때 그린다. flow 페이지는 안내를 확장 위에 항상 그리고(접기 없음), fill 페이지는 §12.8의 머리 접기를 쓴다.

`notice`(`ReactNode`, `null`·`false`이면 그리지 않음)는 Apply 조회 바(`slots.contextBar`) 바로 위에 그리는 선택 페이지 수준 안내 슬롯이다. 링크 이관 안내처럼 자동으로 열리는 조회 조건 편집기에 가려지면 안 되는 안내에 쓴다.

**페이지 조건 레이어(Candidate, 소유자 시각 확인 전):** `pageConditions`를 선언한 analysis/overview 메뉴에서만 `PlatformPage`가 자동 제공하는 본문 overlay 자리다. fill/flow 모두 sticky 머리·조회 바 아래 본문 시작 가장자리에 놓고, 옆 화면에서는 카드 본문 안에 둔다(ADR-0049). 폭은 [`--page-condition-layer-width`](../../../packages/sdk/ui/src/styles/tokens.css)를 쓰며 칸이 더 좁으면 칸 폭을 따른다. 높이는 `visibleArea`와 `--page-sticky-offset`이 계산한 보이는 본문 끝까지다. 내부 스크롤은 하나이며 레이어를 열어도 본문의 폭과 결과를 바꾸지 않는다. scrim·바깥 클릭 닫기·본문 inert·포커스 가두기를 쓰지 않는다. 본문 콘텐츠 위 z-10, sticky 머리/조회 바 z-20 아래이며, 별도 오른쪽 DetailDrawer aside와 사이드바·Context 바를 덮지 않는다. 상세 크게 보기와 모달은 레이어보다 위에 놓이고 기존 상세의 본문 inert가 우선한다. 레이어의 상호작용 원본은 [Components §13](../components/13-01-page-condition-layer.md#13-shared-component-layers)이다. pin/rail은 제공하지 않는다.

이 Slot 외의 위치에 페이지가 직접 전역 UI를 삽입하지 않는다. 상세 내용은 등록 경계로 넘기고, 셸이 main 옆의 전체 높이 오른쪽 aside 배치를 소유한다(§13).

상세 내부의 폭별 배치는 셸이 아니라 `DetailDrawer`가 소유한다(Decided, [§13 영역 선언](../components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013), [ADR-0126 개정](../../adr/0126-detail-panel-content-region-expansion.md#개정--폭별-배치)). 메뉴는 본문·속성·대화만 선언한다. 전환 기준은 뷰포트가 아닌 실제 패널 폭이며, 기본 도킹 폭과 크게 보기의 본문 경계 측정은 그대로다. 열·스크롤·접근 이름·Tab 순서·생략 상태의 원본은 §13이다. 자기 경로를 가진 상세 페이지는 같은 영역 선언을 `PlatformPage` 본문에 `DetailRegions`(페이지 형태)로 둔다. 전환 기준은 그 부품 자신의 폭이고, 본문·대화는 페이지와 함께 스크롤되며 속성 열은 sticky 페이지 머리 아래에 붙는다([§13 페이지 형태](../components/13-14-detaildrawer.md#detaildrawer--docked-shell-slot-decided-adr-0013)).


**VOC 등록 드로어(Decided, [ADR-0070](../../adr/0070-global-features-platform-menu-and-voc-drawer.md)):** 셸이 소유하는 오른쪽 자리이고 페이지 슬롯이 아니다.
레일 `VOC 등록`과 FAQ·내 VOC의 `VOC 남기기`가 현재 주소에서 같은 드로어를 연다. 화면은 `useVocCompose()`의 `openFrom`에 누른 버튼을 넘기고, 이 훅이 값을 주는 동안 해당 화면의 권한에 따라 버튼을 표시한다.
훅은 버튼을 누른 화면의 경로·플랫폼 화면 구분·Context·page 쌍·절대 주소 함수·메뉴 레지스트리로 `VocComposeScreen`을 만들어 `VocComposeActionContext` 제공자에게 넘긴다.
상세 슬롯처럼 본문을 밀어내는 도킹 패널이며 overlay·scrim·본문 inert를 쓰지 않는다.
열 때 지금 화면의 Context를 고정해 지울 수 있는 칩으로 보인다 — 시스템·메뉴, 시각까지 쓴 기간, Global Context(Condition·Selection 포함), 보이는 Correlation ID, 그리고 화면의 URL page key 전부를 묶은 칩 하나 `화면 조건: N개 · 주소에 포함`(키 이름과 값은 보이지 않는다). 메뉴 칩을 지우면 주소가 빠지므로 `화면 조건` 칩도 함께 빠진다.
지운 칩은 첨부하지 않는다(첨부되는 주소에서도 빠진다).
Managed System·Analytics Area는 [ADR-0068](../../adr/0068-permission-scope-and-business-system-link.md)의 연결에서 채우고, 연결이 없으면 사용자가 고른다.
화면 이름으로 추정하지 않는다.
내용이 있는 초안을 닫으면 패널 안에서 `작성 중인 내용을 버릴까요?`를 묻는다.
Esc는 포커스가 패널 안에 있을 때만 받고, 닫히면 포커스가 트리거로 돌아간다.
모달이 열리면 맨 위 포커스·Esc는 모달이 갖는다.
열 때 초안이 없으면 Context를 고정하고(초안이 남아 있으면 같은 고정 Context·같은 내용 인스턴스를 다시 보인다), 칩을 지우면 칩 목록과 첨부 주소(`href`)가 그 칩의 키를 함께 뺀다 — 주소는 고정한 원본 Context와 page 쌍에서 남은 칩만으로 다시 만들고 `extras`는 붙이지 않는다.
Kernel 세션이 바뀌거나 `vocCompose` 슬롯이 사라지면 고정 Context·초안을 버리고 닫힌 채 시작하며, 끝난 초안의 `Compose` 콜백(`onSubmitted`·`onCancel`·`onDirtyChange`)은 무시한다.
라우트 오류 카드의 「이 오류 신고»도 같은 드로어를 연다. 사용할 수 있는 VOC 목적지가 확인되면 이 동작을 표시한다.
셸 훅 `useErrorReport(traceId)`가 `{ status: 'available' | 'denied' | 'off', open, submitted }`를 주고, `open`은 레일 버튼과 똑같이 그 화면의 Context를 고정한 뒤 칩 `추적 번호`(`client-…` 오류 id)와 `메뉴`(실패한 메뉴)를 더한다.
두 칩은 첨부되고(`VocComposeContext.traceId`·`errorMenuId`), 화면 칩과 서로 독립으로 지워진다(추적 번호 칩을 지우면 `traceId`가 빠져 `trace_id` 없이 접수된다).
일반 등록(레일과 화면 버튼)에서는 둘 다 null이다.
`denied`/`off`는 앱이 `vocCompose.availability`로 알려 주는 값이고(없으면 `available`), 판정이 던지거나 `client-` 형식이 아닌 id면 `off`다 — 오류 화면은 이 판정 때문에 깨지지 않는다.
클라이언트는 제출 전에 사용자의 VOC 등록 권한과 화면의 Managed System 허용 여부를 알 수 없어, 브리지는 실서버가 없을 때만 `off`를 주고 나머지는 `available`로 두며 제출 때 거절은 폼의 기존 오류 처리가 보여 준다.
내용에는 제목 `<메뉴 이름> 오류 신고`, 본문 `화면을 사용하는 중 오류가 발생했습니다.`와 안내 문구(본문이 아님)가 미리 채워지고, 이 초안은 처음에는 작성 중이 아니다.
작성 중인 초안이 있으면 덮어쓰지 않고 `작성 중인 내용을 버릴까요?`를 먼저 묻는다(버리면 신고가 열리고, 계속 작성하면 초안 그대로다).
닫으면 포커스는 「이 오류 신고」 링크로 돌아가고(링크가 사라졌으면 레일 버튼), 제출되면 그 오류 화면의 `submitted`가 true가 되며 새 오류에서 다시 false다.
보이는 Correlation ID 칩은 Kernel이 읽는 값을 내기 전까지 고정하지 않는다([백로그](../../../.planning/backlog.md)).
내용(`@ap/menu-my-activity`의 `vocCompose` 구현)은 기능 작성 화면이고, 남은 칩을 설명 끝 `화면 정보` 블록(굵은 문단·목록·`화면 열기` 링크)으로 붙인다([ADR-0045](../../adr/0045-feedbackops-entry-link-mapping-and-scope.md) 개정).
에디터 첨부와 첨부 영역을 합쳐 10개를 넘으면 제출하지 않고 안내한다.
성공하면 내용이 `접수 완료: <VOC 번호>` 토스트를 내고 셸이 닫으며, 제출 중 401은 토스트 없이 세션 종료로 간다.
상세 슬롯과의 관계는 §13. `features` 슬롯의 전체 링크는 레일 대신 사용자 메뉴에 그린다.

앱이 조립 때 주입하는 셸 슬롯은 `PlatformSlots`의 `contextBar`(PlatformPage가 페이지 머리 아래에 그린다), `topBarTools`(레일 아래 도구), `features`(공간별 기능 진입.
`overall` 필드는 SDK 타입에 남아 있고 다른 앱이 쓸 수 있지만 이 앱은 늘 `null`이라 사용자 메뉴 `FeedbackOps 전체`는 없다. 진입 항목은 합 타입이다 — `{ key, label, href, icon }`은 기능을 새 탭으로 열고(`href: null`은 비활성), `{ key, label, menuId, page?, icon }`은 등록된 메뉴를 같은 탭에서 연다: 셸이 `resolveLink(menuId, { global: emptyGlobal, page, returnTo: true })`로 풀고 `allowed`일 때만 그린다(전역 Context는 싣지 않고 `page`와 `returnTo`만).
선택 `permission`은 블록 게이트로, 있으면 셸이 `can(permission)`일 때만 블록을 그린다(셸은 앱 권한 이름을 모른다, ADR-0081 결정 8).
[ADR-0027](../../adr/0027-feedbackops-stays-standalone-entry-links.md)·[ADR-0028](../../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)), `scopeControl`(`{ For(spaceId, menu) }` — 사이드바 머리 아래에 그 공간 전용 선택기 컴포넌트(props 없음; 접힌 사이드바에는 그리지 않는다)를 돌려주고, `null`이면 그 공간은 제목 줄의 분석 Scope 칩을 쓴다(§7).
예외: `SpaceDef.scopePresentation: 'hidden'`인 공간은 `null`일 때(슬롯이 없을 때도) `ScopeSelector` 대신 아무것도 그리지 않고, 컴포넌트를 돌려주면 그대로 그린다. 슬롯인 이유: 공간의 목록 범위가 분석 Scope가 아닌 경우(예: 기능의 Managed System)에도 화면의 Scope 선택기를 하나로 두고(§7: 제목 줄 칩 또는 공간의 `scopeControl`) 셸이 메뉴를 import하지 않으려는 것이다.
넘기지 않으면 `scopePresentation`이 `default`(또는 없음)인 모든 공간이 `ScopeSelector`를 쓴다, [ADR-0081](../../adr/0081-feedbackops-operator-screens-platform-frame.md) 결정 4).
`plannedSpaces`(전환기의 `준비 중` 행 `{ id, label, subtitle?, icon }[]`), `analysisActions`(`{ Actions, appliesTo?, pageTypes? }` — `pageTypes`(기본 `['analysis']`)가 슬롯이 붙을 화면 종류를 고르고, `Actions`는 메뉴가 `subjectPageKeys`로 선언한 설비·공정 키의 현재 값을 `subject`로 받는다.
`appliesTo(menuId)`가 false면 그 메뉴는 건너뛴다.
`Actions`는 그 외에 항목을 하나 이상 그려야 한다 — `pageTypes`에 든 `pageType` 메뉴(기본 analysis)의 본 화면(옆 화면 제외) `⋯` 메뉴에서 `secondaryActions` 뒤에 `Actions`를 그린다.
메뉴 id·전역 Context·그 메뉴가 선언한 `pageKeys` 스냅샷(없는 키는 빠지고 `repeatedPageKeys`는 배열)을 props로 받고, 항목은 `HeaderOverflowItem`으로 그리며 `allowed: false`면 숨기지 않고 비활성 + `reason`을 보인다(§22).
넘기지 않으면 `⋯`는 그대로), `sidebarNotice`(`ReactNode` — 펼친 사이드바 맨 아래, 기능 블록 아래의 안내 한 줄 자리.
  접으면 그리지 않는다.
  셸은 이 자리에 고정 문구를 갖지 않고(데이터 출처 같은 안내는 앱이 아는 사실이다) 넘기지 않으면 아무것도 그리지 않는다.
  이 앱은 mock 조립만 «통합 프로토타입 · 합성 데이터»를 넘기고 실서버 조립은 넘기지 않는다), `notifications`(`{ menuId, UnreadCount, Recent }` — 레일 `알림` 종과 플랫폼 메뉴 배지(전환기·플랫폼 사이드바).
셸이 버튼·팝오버 틀·배지·접근 이름을 그리고 슬롯은 건수(`children(count)` 렌더 함수, `null`이면 배지 없음)와 팝오버 본문(`Recent`)만 준다.
넘기지 않으면 종과 배지를 그리지 않는다.
[ADR-0070](../../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 4)다.
`vocCompose`(`{ Compose }` — 레일 `VOC 등록` 드로어의 본문.
위치·고정 Context 칩·초안 유지·닫기 확인·Esc·포커스는 셸이, 폼과 제출은 슬롯이 가진다.
`Compose`는 `{ context, onSubmitted, onCancel, onDirtyChange }`를 받고 `context`는 지우지 않은 칩 `items`와 그 칩으로 다시 만든 절대 주소 `href`(메뉴가 없는 주소이거나 `menu` 칩을 지우면 null)와 기본값 전용 `spaceId`·`menuId`다.
슬롯인 이유: 셸은 메뉴를 import하지 않고([ADR-0071](../../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md) 결정 6) 폼은 메뉴 패키지가 가진다.
넘기지 않으면 레일 버튼도 없다, [ADR-0070](../../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 5).
`homeTodo`(`{ sources: readonly { id: string; Todo: ComponentType<{ onState: (state: HomeTodoState) => void }> }[] }` — 홈 `내 할 일` 구역.
홈 메뉴가 `usePlatform().homeTodo`로만 읽고(`MenuPlatform`으로 올린 필드, [ADR-0076](../../adr/0076-kernel-host-entry-narrow-menu-platform.md)) 셸은 읽지 않는다.
메뉴끼리 import하지 않으려는 슬롯이다.
읽는 공급자가 행·불러오는 중·실패·거절·다시 시도를 자기 프로바이더와 세션 안에서 직접 그리고, 홈에는 한 단어(`HomeTodoState`: `'reading' | 'none' | 'empty' | 'shown'`)만 알린다. «다시 시도»는 누를 때 실패한 조회를 한 번씩 시작하고, 오프라인 대기를 포함해 마지막 조회가 끝날 때까지 같은 버튼을 비활성 상태로 유지한다. 사라지는 행과 버튼의 포커스는 홈의 패널이 받는다.
첫 보고 전과 그릴 내용 없이 재조회 중(오프라인 대기 포함)에는 `'reading'`, 권한·API가 없으면 `'none'`, 모두 확정되고 그릴 것이 없으면 `'empty'`, 행·실패·거절·다시 시도 버튼을 그리면 `'shown'`이다. 공급자 `id`는 안정적이고 유일해야 한다. 홈은 현재 마운트의 보고만 받고 언마운트하면 그 보고를 거둔다. 같은 `id`를 다시 마운트하거나 새 세션이 시작되면 첫 보고 전까지 `'reading'`이다.
홈은 하나의 `내 할 일` 패널에 공급자를 순서대로 두고, 모든 공급자가 `'empty'` 또는 `'none'`이며 하나 이상이 `'empty'`일 때만 «할 일이 없습니다»를 보인다. 모두 `'none'`이면 공급자를 마운트한 채 구역을 숨긴다. 스켈레톤은 첫 전체 응답 전 `'shown'`이 없을 때만 그리고, 이후 빈 목록 재조회는 같은 줄에서 로딩 문구를 유지한다. 상태 안내(`role="status"`)는 `aria-busy` 영역 밖에 둔다([홈 배치](../../design/multi-workspace-ui.md#31-셸-배치-decided-2026-10-09)). 슬롯을 넘기지 않으면 구역이 없다([ADR-0070](../../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 8).
앱이 `features`를 넘기지 않으면 블록과 전체 링크가 없고, `overall`이 `null`이면 사용자 메뉴의 전체 링크만 없다.
`plannedSpaces`는 아직 들어갈 수 없는 업무 시스템을 알리는 표시용이라 Registry에 넣지 않는다(공간·메뉴·권한이 없고 이동하지 않는다).
앱이 넘기지 않으면 전환기는 `준비 중` 영역을 그리지 않는다([ADR-0042](../../adr/0042-system-switcher-and-system-owned-rail.md), 15 §3.2).
페이지는 `crumbs`로 현재 위치(부모 메뉴 뒤 추가 경로)를 확장할 수 있다.
사이드바 슬롯 둘(Candidate): `navCounts`(`{ For(spaceId) }` — 그 공간 사이드바의 메뉴·하위 항목 건수 배지.
`For`는 `children(counts)` 렌더 함수를 부르는 컴포넌트를 돌려주고 셸이 메뉴 목록 둘레에 한 번 그린다(`NotificationsSlot`과 같은 모양이라 공간을 바꿔도 훅 순서가 바뀌지 않는다).
키는 메뉴 행 `menuId`, 하위 항목 `` `${menuId}/${viewId}` ``이고 `null`이거나 없는 키는 배지가 없다.
건수는 접근 이름에 들어가며(`수신함, 48건` — `unreadNamed`와 다른 문구) 접힌 점은 그리지 않는다.
읽지 않음 알림 배지 동작은 그대로다)와 `spaceNavSection`(`{ For(spaceId) }` → `{ label, Body } | null` — `주 메뉴` 다음, 즐겨찾기 앞의 그 공간 구역.
펼친 사이드바만, 셸이 `<section aria-label>`와 즐겨찾기와 같은 제목 모양을 그리고 `Body`는 props 없이 `usePlatform().route`로 자기 표면을 고른다).
두 `For`가 돌려주는 컴포넌트는 모듈 수준(안정된 정체성)이어야 한다 — `scopeControl`과 같다.
슬롯인 이유: 셸은 메뉴를 모르고(ADR-0052), 기능이 첫 사용자다.
넘기지 않으면 오늘의 사이드바 그대로다.
`VocComposeContext.carried`는 고정한 화면 메뉴의 carry set 키 값(없으면 빈 객체, 칩을 지운 키 포함, 첨부하지 않음 — 기본값 전용)이다.
새 슬롯은 이 절에 근거를 먼저 적는다.

**권한 미선언 메뉴 슬롯 `undeclaredMenus`(Decided):** `{ Read }`. 서버 선언에 없는 권한을 요구해 아무에게도 열리지 않는 메뉴(`visibleMenus`에 없다)를 운영자에게만 사이드바의 제자리(그 그룹, Registry 순서)에 회색·이동 불가 행으로 보인다. `Read`는 `children(list)`를 부르는 컴포넌트이고(`navCounts`와 같은 모양) `list`는 `{ menuId, permission }[]`다. 권한 확인과 요청은 앱이 한다 — 이 앱은 `console:access`가 있을 때만 기존 사용량 요약(`usageSummary`)의 선택 필드 `undeclaredMenuPermissions`를 읽어 넘기고, 그 밖에는 빈 목록을 넘겨 요청도 하지 않는다(새 엔드포인트 없음, [HTTP 어댑터 계약](../../integration/http-adapter-contract.md)). 영어 `reason`은 진단 문자열이라 넘기지 않는다.
- 행: `NavItem`과 같은 행 틀(`navRowVariants({ inert })`), 펼친 라벨은 `text-text-muted`(투명도 금지)와 옆의 `권한 미선언` 글자, 접힌 아이콘은 `text-text-disabled`. hover·선택 배경이 없고 포커스 링만 있다(대비가 떨어진다). 키보드로 닿고(`tabindex=0`, `role=link` + `aria-disabled=true`, 이동하지 않음) 접근 이름은 `<메뉴> · 권한 미선언 (<permission>)`이며 툴팁이 포커스·hover로 같은 문구를 보인다.
- 사이드바에만 그린다. 명령 팔레트·즐겨찾기·최근·공간 마지막 방문·공간 진입·홈 런처·열기 권한 검사는 `visibleMenus`만 읽어 이 행을 모른다. 실제로 볼 수 있는 메뉴가 목록에 있어도, 상세 화면(`navHidden`)이어도, 모르는 id여도 행을 만들지 않는다.
- 슬롯이 던져도(`ShellBoundary`) 행만 사라지고 메뉴 목록은 그대로다. 슬롯이 없으면 오늘의 사이드바 그대로다.
- **섹션·공간 전체가 미선언인 경우(Decided):** 06 §7의 «보이는 메뉴가 없는 섹션·공간은 나오지 않는다»는 노출 규칙을 운영자(`undeclaredMenus` 목록이 비지 않은 경우, 곧 `console:access`)에 한해 넓힌다. 그룹의 메뉴가 전부 미선언이면(보이는 메뉴 0, 목록에 든 메뉴 1개 이상) 레일의 섹션 버튼이, 공간의 보이는 메뉴가 0이고 목록에 든 메뉴가 있으면 시스템 전환기의 카드가 같은 목록으로 흐리게 그려진다. 둘 다 이동하지 않고(`aria-disabled`, 클릭·Enter가 아무것도 열지 않는다) 접근 이름은 `<이름> · 권한 미선언 (<permission 키들>)`이며 Registry 순서의 제자리에 놓인다. 일반 사용자 화면(슬롯 없음·빈 목록)과 기본 동작은 그대로다. 접근 검사·공간 진입·팔레트는 계속 `visibleMenus`만 읽는다.

