# 레이아웃

> Scope: 셸 구조·Shell Slot·Page Archetype·반응형 전략.  
> 포함 절: §7, §8, §12, §25  
> 색인과 「절 → 문서」 대응표: [06. Platform UI Contract](platform-ui-contract.md)  
> 상태 표기(Decided / Candidate / Open / Deferred): [문서 소유권과 결정 상태](platform-ui-contract.md#문서-소유권과-결정-상태)

## 7. Application Shell

Desktop-first를 기본으로 한다.

구조는 기능 AppFrame을 따른다(Decided, 2026-10-04, [ADR-0011](../adr/0011-design-direction-feedbackops-shell.md)). 셸은 플랫폼 `@ap/shell`이 그리며 기능 앱 코드를 가져오지 않는다.

셸 배치도(레일·사이드바·페이지 머리·Context 바·콘텐츠 슬롯, 상세가 열린 상태 포함)는 [07 §4](../design/app-shell.md#4-wireframe-decided-구조-2026-10-04--adr-0011)에 하나만 둔다.

- **레일** (위 → 아래): `시스템 및 플랫폼 메뉴` 전환기(맨 위, §9.1, ADR-0070) → 현재 시스템의 섹션 버튼(그룹 단위, 공간 밖 화면에서는 비어 있음) → 공통 도구(명령 팔레트 §10) → 앱이 주입하는 도구 슬롯(`topBarTools`, ADR-0009 이름 유지), 도움말, 사용자 메뉴(`언어`를 품는다, ADR-0070; `기능 전체` 링크는 없앴다, ADR-0081 결정 6, #764 p2). 공통 도구는 시스템을 바꿔도 같은 자리다. 배치·치수 원본은 [15 §3.2](../design/multi-workspace-ui.md#32-시스템별-레일-decided-2026-10-19-adr-0042), 방향은 [ADR-0042](../adr/0042-system-switcher-and-system-owned-rail.md)다.
- **사이드바**: 머리에 공간 이름과 현재 섹션 이름(같으면 한 줄)과 접기. 그 아래 공간의 `scopeControl`(있을 때만), 현재 섹션(그룹)의 메뉴, «내 메뉴»(Kernel §21.2), 공간의 내비 영역(있을 때만), 즐겨찾기·최근이 이어진다(§9). 접으면 사이드바가 사라지고 레일 52px만 남는다(#2727, 56px 접힘 모드 없음). 레일 섹션 버튼은 현재 섹션이면 사이드바를 접고·펴고, 다른 섹션이면 그 섹션의 첫 열 수 있는 메뉴로 가며 접혀 있으면 편다. 버튼은 `aria-expanded`(현재 섹션이고 펼침일 때 true)와 펼침일 때 `aria-controls="platform-sidebar"`를 가진다. 펼친 사이드바는 본문을 밀어내며 덮지 않는다. 전역 화면의 레일에는 플랫폼 사이드바를 접고 펴는 `홈` 버튼 하나가 있다. `[` 단축키와 머리 접기 버튼, 저장된 접힘 선호(`platform:sidebar-collapsed`)는 그대로다. 미등록 경로·공간 진입 거부의 fallback 사이드바는 레일 섹션 버튼이 없어 접은 뒤에는 `[`로만 다시 연다. 미등록 경로·공간 진입 거부의 fallback 사이드바는 접근 가능한 공간의 모든 그룹을 그대로 그린다.
  메뉴가 `navTree`를 선언하면 고정 메뉴 목록 끝, 그 선언 메뉴가 속한 그룹 안에 제목 있는 `role="group"` 구역을 그린다(업무 시스템·플랫폼 사이드바 모두). 제목은 기존 그룹-title 클래스의 `<p>`이며 섹션 이름이 머리에 있어 기존 그룹 제목을 숨긴 경우에도 보인다. 데이터 노드와 고정 메뉴의 선택 표시는 함께 남는다. 240px 사이드바에서 남은 공간을 쓰는 목록이다(접힌 사이드바에는 `navTree`를 그리지 않는다). 데이터·제한은 [§13 HierarchyNav](components.md#hierarchynav), 선언 검증은 [§5](kernel.md#5-menu-extension-contract)가 소유한다.
- **상단 바는 없다.** 페이지 머리는 한 줄에 위치·제목·설명·동작을 둔다(§8 슬롯).

Scope는 개념적으로 Global Context에 포함되지만 선택기는 **주 화면 페이지 머리 제목 줄 맨 앞(breadcrumb 앞)의 Scope 칩 하나만** 둔다(#2727). 셸이 `@ap/components`의 `PlatformPageTitleLead` 컨텍스트로 칩을 주입하고 `PlatformPage`가 그린다. 분할 칸(pane)에는 제목 줄이 없어 칩이 없다. 전역 화면, `scopeControl`을 가진 공간(그 컨트롤은 사이드바에 남는다), `scopePresentation: 'hidden'` 공간에는 칩이 없다. 칩은 좁은 머리에서 머리 글자 배지와 펼침 표시까지 줄어든다. Context Bar에 두 번째 Scope 선택기를 만들지 않는다. 예외: 분석 보드([16](../design/analysis-board.md))에는 업무 시스템 사이드바가 없으므로, 보드 Context 바의 Scope가 **선택된 칸의 Scope이자 그 화면의 유일한 Scope 선택기**다(§6.5, [ADR-0051](../adr/0051-analysis-board-pane-header-signal-chips-numbered-selection.md)). 구체 셸 배치는 `../design/app-shell.md`를 따른다.

### Context 바 우선순위 넘침 (Decided, 2026-10-04 — #56, [ADR-0015](../adr/0015-context-bar-priority-overflow.md))

- 독립 Context 바와 보드 칸의 Context 바는 모든 폭에서 **한 줄 48px**을 유지한다. 본 화면의 live 조건 줄은 [§12.2](#122-analysis-workspace)를 따른다. 뷰포트가 아닌 바 자체 폭을 측정해 상세 슬롯·사이드바 변화에도 반응하며, 측정용 레이어는 inert·접근성 제외·중복 데이터 조회 없음으로 유지한다. 재측정 조건 등 구현 세부는 [ADR-0015](../adr/0015-context-bar-priority-overflow.md)를 따른다.
- 독립 Context 바와 보드 칸의 Context 바에서는 기간이 항상 보인다. Context 바는 "전역 Context" 라벨을 region의 접근 이름으로 쓴다(2026-10-26 사용자 결정, #914). 날짜 입력과 단축 범위는 모든 폭에서 기간 팝오버에 둔다(#2586). 기간 버튼은 축약할 수 있으나 전체 범위를 접근 이름과 title로 제공한다.
- 기간 표기는 `@ap/contracts`의 `formatPeriod(from, to, lang)` 하나다(`MM-DD → MM-DD (7일)`, 영문은 `7d`, 끝은 배타적 날짜, 열린 끝은 `—`이고 길이 생략). Context 바 기간 버튼의 글자·접근 이름·title과 `querySummaryItems`의 기간 항목이 이 표기를 쓴다. 편집기의 포함 종료일은 Kernel §6.3을 따른다.
- 기간 다음에 [대상 단추](kernel.md#64-url-계약-decided-필드명enum-문자열은-candidate)를 둔다([ADR-0164](../adr/0164-target-picker-dialog-and-custom-groups.md)). 적용 가능한 공정·Line·PRC 그룹·Condition·Selection은 이 단추 하나로 편집한다. 이어서 참조만·미지원 전달값을 `roomNames → line → prcGroup → condition → selection → lot → ppid → recipe → metric` 순서로 남기며 뒤쪽부터 하나의 넘침 팝오버로 옮긴다. 예외인 참조만·미지원 capability만 배지로 표시하고 적용 상태 배지는 생략한다. 넘침에서도 같은 대상 대화창을 열며 편집 중 위치가 바뀌어도 초안을 유지한다.
- 넘침 버튼은 `조건 N개 더` / `N more`다. 숨은 키 중 기본값이 아닌 값이 M개 있으면 ` · M개 적용 중` / ` · M applied`를 붙이고 M=0이면 생략한다. 명시적 빈 선택은 기본값과 다르므로 센다.
- 좁을 때 링크 복사·초기화는 아이콘만 보이고 접근 이름과 title을 유지한다. 편집·초기화·링크·URL·권한·미지원 보존 의미는 §6을 그대로 따른다.

### Baseline (Decided, 2026-10-04 — 기능 레이아웃 토큰)

```text
Rail                 52px   (--rail-width)
Sidebar expanded    240px   (--sidebar-width)
Sidebar collapsed      0px   (사이드바 없음, 레일만; #2727)
Detail slot         440px   (--detail-panel-width; 미제공 시 440px, 360–520px clamp; 비어 있으면 0)
Top header           없음
Page header          50px   (--toolbar-height)
Standalone/pane Context bar  48px
Content padding      기능 PageShell 기준 (좌우 32px / 위 28px / 아래 36px); PlatformPage 페이지는 기본 밀도 compact 16/12/16px(§12, #1217)
Section gap          24px
Component gap        12~16px
```

치수 값의 단일 원본은 `packages/sdk/ui/src/styles/tokens.css`의 레이아웃 토큰이다. 셸은 이 토큰과 같은 값을 쓴다(페이지 머리 50px·독립 및 보드 칸 Context 바 48px는 코드 리터럴). DESIGN은 [셸 시각 보완](../../DESIGN.md#shell-visual-rules)만 소유하며 이 Baseline을 재정의하지 않는다.

50px 페이지 머리와 live 모드 Context Bar는 스크롤되는 main 안에서 하나의 sticky 래퍼로 유지한다. Apply 모드는 페이지 머리만 이 래퍼에 두며 조회 영역이 sticky이면 머리 바로 아래에 둔다. Sticky offset에는 머리와 조회 영역의 높이를 더한다. 분석 작업 영역과 live 화면의 40px 조건 줄 및 고정 편집기 배치는 [§12.2](#122-analysis-workspace)를 따른다. 본문은 기능 `PageShell`의 여백을 사용하며 분석 페이지에 폭 제한은 추가하지 않는다. 페이지 머리는 한 줄을 유지하고, 머리 자신 폭이 줄면 설명·Data Trust 요약·잠정 배지·제목 말줄임 순으로 양보하며 주 동작은 남긴다. 보조 동작은 ⋯ 팝오버의 이름 있는 동작 그룹에 둔다. 모든 양보 뒤에도 들어가지 않을 때(예: 1024px + 펼친 사이드바 + 상세 패널)만 머리가 가로로 스크롤된다. 주 동작은 Tab 포커스나 스크롤로 닿으며, 포커스한 컨트롤은 머리의 보이는 범위로 스크롤된다. 시각 스크롤바는 감추지 않는다. 정상 폭(1280px 이상 + 상세 패널)에서는 스크롤이 생기지 않는다(시각 순서는 [DESIGN 셸 시각 보완](../../DESIGN.md#shell-visual-rules), [ADR-0035](../adr/0035-page-header-yield-order.md)).

분석 페이지에는 임의의 좁은 `max-width`를 적용하지 않는다.

---

## 8. Shell Slots

페이지가 Shell과 결합하는 지점을 정해둔다.

```text
Page
├─ title
├─ description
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

`contextNotes`(`ReactNode[]`, 요소 하나가 안내 하나; `null`·`false` 요소는 세지도 그리지도 않는다)는 `contextExtension` 위에 그리는 설명 안내 슬롯이다. 페이지가 필터 컨트롤(`contextExtension`)과 설명 문장을 한 덩어리로 섞어 넘기면 접힌 줄이 안내 개수를 알 수 없고 안내만 따로 위·아래로 둘 수도 없다 — 그래서 별도 슬롯으로 둔다(#680, [ADR-0075](../adr/0075-page-head-one-line-fold-thin-outcome-strip.md)). 머리 영역은 `(contextNotes가 비어 있지 않음 || contextExtension) && 게이트 없음`일 때 그린다. flow 페이지는 안내를 확장 위에 항상 그리고(접기 없음), fill 페이지는 §12.8의 머리 접기를 쓴다.

`notice`(`ReactNode`, `null`·`false`이면 그리지 않음)는 Apply 조회 바(`slots.contextBar`) 바로 위에 그리는 선택 페이지 수준 안내 슬롯이다. 링크 이관 안내처럼 자동으로 열리는 조회 조건 편집기에 가려지면 안 되는 안내에 쓴다.

**페이지 조건 레이어(Candidate, #2339, 소유자 시각 확인 전):** `pageConditions`를 선언한 analysis/overview 메뉴에서만 `PlatformPage`가 자동 제공하는 본문 overlay 자리다. fill/flow 모두 sticky 머리·조회 바 아래 본문 시작 가장자리에 놓고, 보드에서는 칸의 본문 안에 둔다(ADR-0049). 폭은 `--page-condition-layer-width` 360px이며 칸이 더 좁으면 칸 폭을 따른다. 높이는 `visibleArea`와 `--page-sticky-offset`이 계산한 보이는 본문 끝까지다. 내부 스크롤은 하나이며 레이어를 열어도 본문의 폭과 결과를 바꾸지 않는다. scrim·바깥 클릭 닫기·본문 inert·포커스 가두기를 쓰지 않는다. 본문 콘텐츠 위 z-10, sticky 머리/조회 바 z-20 아래이며, 별도 오른쪽 DetailDrawer aside와 사이드바·Context 바를 덮지 않는다. 상세 크게 보기와 모달은 레이어보다 위에 놓이고 기존 상세의 본문 inert가 우선한다. 레이어의 상호작용 원본은 [Components §13](components.md#13-shared-component-layers)이다. pin/rail은 제공하지 않는다.

이 Slot 외의 위치에 페이지가 직접 전역 UI를 삽입하지 않는다. 상세 내용은 등록 경계로 넘기고, 셸이 main 옆의 전체 높이 오른쪽 aside 배치를 소유한다(§13).

상세 내부의 폭별 배치는 셸이 아니라 `DetailDrawer`가 소유한다(Decided, #1530, [§13 영역 선언](components.md#detaildrawer--docked-shell-slot-decided-adr-0013), [ADR-0126 개정](../adr/0126-detail-panel-content-region-expansion.md#개정--폭별-배치)). 메뉴는 본문·속성·대화만 선언한다. 전환 기준은 뷰포트가 아닌 실제 패널 폭이며, 기본 도킹 폭과 크게 보기의 본문 경계 측정은 그대로다. 열·스크롤·접근 이름·Tab 순서·생략 상태의 원본은 §13이다. 자기 경로를 가진 상세 페이지는 같은 영역 선언을 `PlatformPage` 본문에 `DetailRegions`(페이지 형태)로 둔다. 전환 기준은 그 부품 자신의 폭이고, 본문·대화는 페이지와 함께 스크롤되며 속성 열은 sticky 페이지 머리 아래에 붙는다([§13 페이지 형태](components.md#detaildrawer--docked-shell-slot-decided-adr-0013)).


**VOC 등록 드로어(Decided, 2026-10-22, [ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md)):** 셸이 소유하는 오른쪽 자리이고 페이지 슬롯이 아니다.
레일 `VOC 등록`이 연다.
상세 슬롯처럼 본문을 밀어내는 도킹 패널이며 overlay·scrim·본문 inert를 쓰지 않는다.
열 때 지금 화면의 Context를 고정해 지울 수 있는 칩으로 보인다 — 시스템·메뉴, 등록된 URL page key, 집계 단위, 시각까지 쓴 기간, Global Context(Condition·Selection 포함), 열려 있는 상세 엔티티, 보이는 Correlation ID.
지운 칩은 첨부하지 않는다(첨부되는 주소에서도 빠진다).
Managed System·Analytics Area는 [ADR-0068](../adr/0068-permission-scope-and-business-system-link.md)의 연결에서 채우고, 연결이 없으면 사용자가 고른다.
화면 이름으로 추정하지 않는다.
내용이 있는 초안을 닫으면 패널 안에서 `작성 중인 내용을 버릴까요?`를 묻는다.
Esc는 포커스가 패널 안에 있을 때만 받고, 닫히면 포커스가 트리거로 돌아간다.
모달이 열리면 맨 위 포커스·Esc는 모달이 갖는다.
열 때 초안이 없으면 Context를 고정하고(초안이 남아 있으면 같은 고정 Context·같은 내용 인스턴스를 다시 보인다), 칩을 지우면 칩 목록과 첨부 주소(`href`)가 그 칩의 키를 함께 뺀다 — 주소는 고정한 원본 Context와 page 쌍에서 남은 칩만으로 다시 만들고 `extras`는 붙이지 않는다.
Kernel 세션이 바뀌거나 `vocCompose` 슬롯이 사라지면 고정 Context·초안을 버리고 닫힌 채 시작하며, 끝난 초안의 `Compose` 콜백(`onSubmitted`·`onCancel`·`onDirtyChange`)은 무시한다.
라우트 오류 카드의 「이 오류 신고」(#606 노드 b1, #2535)도 같은 드로어를 연다. 사용할 수 있는 VOC 목적지가 확인되면 이 동작을 표시한다.
셸 훅 `useErrorReport(traceId)`가 `{ status: 'available' | 'denied' | 'off', open, submitted }`를 주고, `open`은 레일 버튼과 똑같이 그 화면의 Context를 고정한 뒤 칩 `추적 번호`(`client-…` 오류 id)와 `메뉴`(실패한 메뉴)를 더한다.
두 칩은 첨부되고(`VocComposeContext.traceId`·`errorMenuId`), 화면 칩과 서로 독립으로 지워진다(추적 번호 칩을 지우면 `traceId`가 빠져 `trace_id` 없이 접수된다).
그 외 경로(레일 버튼)에서는 둘 다 null이다.
`denied`/`off`는 앱이 `vocCompose.availability`로 알려 주는 값이고(없으면 `available`), 판정이 던지거나 `client-` 형식이 아닌 id면 `off`다 — 오류 화면은 이 판정 때문에 깨지지 않는다.
클라이언트는 제출 전에 사용자의 VOC 등록 권한과 화면의 Managed System 허용 여부를 알 수 없어, 브리지는 실서버가 없을 때만 `off`를 주고 나머지는 `available`로 두며 제출 때 거절은 폼의 기존 오류 처리가 보여 준다.
내용에는 제목 `<메뉴 이름> 오류 신고`, 본문 `화면을 사용하는 중 오류가 발생했습니다.`와 안내 문구(본문이 아님)가 미리 채워지고, 이 초안은 처음에는 작성 중이 아니다.
작성 중인 초안이 있으면 덮어쓰지 않고 `작성 중인 내용을 버릴까요?`를 먼저 묻는다(버리면 신고가 열리고, 계속 작성하면 초안 그대로다).
닫으면 포커스는 「이 오류 신고」 링크로 돌아가고(링크가 사라졌으면 레일 버튼), 제출되면 그 오류 화면의 `submitted`가 true가 되며 새 오류에서 다시 false다.
보이는 Correlation ID 칩은 Kernel이 읽는 값을 내기 전까지 고정하지 않는다([백로그](../../.planning/backlog.md)).
내용(#656, `@ap/menu-my-activity`의 `vocCompose` 구현)은 기능 작성 화면이고, 남은 칩을 설명 끝 `화면 정보` 블록(굵은 문단·목록·`화면 열기` 링크)으로 붙인다([ADR-0045](../adr/0045-feedbackops-entry-link-mapping-and-scope.md) 개정).
에디터 첨부와 첨부 영역을 합쳐 10개를 넘으면 제출하지 않고 안내한다.
성공하면 내용이 `접수 완료: <VOC 번호>` 토스트를 내고 셸이 닫으며, 제출 중 401은 토스트 없이 세션 종료로 간다.
상세 슬롯과의 관계는 §13. `features` 슬롯의 전체 링크는 레일 대신 사용자 메뉴에 그린다(구현 #594).

앱이 조립 때 주입하는 셸 슬롯은 `PlatformSlots`의 `contextBar`(PlatformPage가 페이지 머리 아래에 그린다), `topBarTools`(레일 아래 도구), `features`(공간별 기능 진입.
`overall` 필드는 SDK 타입에 남아 있고 다른 앱이 쓸 수 있지만 이 앱은 늘 `null`이라 사용자 메뉴 `FeedbackOps 전체`는 없다, #764 p2. 진입 항목은 합 타입이다 — `{ key, label, href, icon }`은 기능을 새 탭으로 열고(`href: null`은 비활성), `{ key, label, menuId, page?, icon }`은 등록된 메뉴를 같은 탭에서 연다: 셸이 `resolveLink(menuId, { global: emptyGlobal, page, returnTo: true })`로 풀고 `allowed`일 때만 그린다(전역 Context는 싣지 않고 `page`와 `returnTo`만, #760).
선택 `permission`은 블록 게이트로, 있으면 셸이 `can(permission)`일 때만 블록을 그린다(셸은 앱 권한 이름을 모른다, ADR-0081 결정 8).
[ADR-0027](../adr/0027-feedbackops-stays-standalone-entry-links.md)·[ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)), `scopeControl`(`{ For(spaceId, menu) }` — 사이드바 머리 아래에 그 공간 전용 선택기 컴포넌트(props 없음; 접힌 사이드바에는 그리지 않는다, #2803)를 돌려주고, `null`이면 그 공간은 제목 줄의 분석 Scope 칩을 쓴다(§7).
예외: `SpaceDef.scopePresentation: 'hidden'`인 공간은 `null`일 때(슬롯이 없을 때도) `ScopeSelector` 대신 아무것도 그리지 않고, 컴포넌트를 돌려주면 그대로 그린다, #1251. 슬롯인 이유: 공간의 목록 범위가 분석 Scope가 아닌 경우(예: 기능의 Managed System)에도 화면의 Scope 선택기를 하나로 두고(§7: 제목 줄 칩 또는 공간의 `scopeControl`) 셸이 메뉴를 import하지 않으려는 것이다.
넘기지 않으면 `scopePresentation`이 `default`(또는 없음)인 모든 공간이 `ScopeSelector`를 쓴다, [ADR-0081](../adr/0081-feedbackops-operator-screens-platform-frame.md) 결정 4, #759).
`plannedSpaces`(전환기의 `준비 중` 행 `{ id, label, subtitle?, icon }[]`), `analysisActions`(`{ Actions, appliesTo?, pageTypes? }` — `pageTypes`(기본 `['analysis']`)가 슬롯이 붙을 화면 종류를 고르고, `Actions`는 메뉴가 `subjectPageKeys`로 선언한 설비·공정 키의 현재 값을 `subject`로 받는다(#1429).
`appliesTo(menuId)`가 false면 그 메뉴는 건너뛴다.
`Actions`는 그 외에 항목을 하나 이상 그려야 한다 — `pageTypes`에 든 `pageType` 메뉴(기본 analysis)의 본 화면(보드 pane 제외) `⋯` 메뉴에서 `secondaryActions`·`boardEntry` 뒤에 `Actions`를 그린다.
메뉴 id·전역 Context·그 메뉴가 선언한 `pageKeys` 스냅샷(없는 키는 빠지고 `repeatedPageKeys`는 배열)을 props로 받고, 항목은 `HeaderOverflowItem`으로 그리며 `allowed: false`면 숨기지 않고 비활성 + `reason`을 보인다(§22).
넘기지 않으면 `⋯`는 그대로, #1424), `sidebarNotice`(`ReactNode` — 펼친 사이드바 맨 아래, 기능 블록 아래의 안내 한 줄 자리.
  접으면 그리지 않는다.
  셸은 이 자리에 고정 문구를 갖지 않고(데이터 출처 같은 안내는 앱이 아는 사실이다) 넘기지 않으면 아무것도 그리지 않는다.
  이 앱은 mock 조립만 «통합 프로토타입 · 합성 데이터»를 넘기고 실서버 조립은 넘기지 않는다, #2022), `boardEntry`(보드 지원 메뉴의 본 화면 페이지 머리 `⋯`에 PlatformPage가 덧붙이는 `분석 보드에 열기…` 항목, [16 §6](../design/analysis-board.md#6-메뉴-쪽-요구-decided) — 컴포넌트가 셸을 import하지 않도록 앱이 넘긴다.
슬롯이 없거나 메뉴가 보드를 지원하지 않거나 열 수 없거나 칸 안이면 항목도 `⋯`도 만들지 않는다.
항목의 대화상자는 `⋯` 메뉴가 닫혀도 남도록 머리가 들고 있다), `notifications`(`{ menuId, UnreadCount, Recent }` — 레일 `알림` 종과 플랫폼 메뉴 배지(전환기·플랫폼 사이드바).
셸이 버튼·팝오버 틀·배지·접근 이름을 그리고 슬롯은 건수(`children(count)` 렌더 함수, `null`이면 배지 없음)와 팝오버 본문(`Recent`)만 준다.
넘기지 않으면 종과 배지를 그리지 않는다.
[ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 4, #652)다.
`vocCompose`(`{ Compose }` — 레일 `VOC 등록` 드로어의 본문.
위치·고정 Context 칩·초안 유지·닫기 확인·Esc·포커스는 셸이, 폼과 제출은 슬롯이 가진다.
`Compose`는 `{ context, onSubmitted, onCancel, onDirtyChange }`를 받고 `context`는 지우지 않은 칩 `items`와 그 칩으로 다시 만든 절대 주소 `href`(보드이거나 `menu` 칩을 지우면 null)와 기본값 전용 `spaceId`·`menuId`다.
슬롯인 이유: 셸은 메뉴를 import하지 않고([ADR-0071](../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md) 결정 6) 폼은 메뉴 패키지가 가진다.
넘기지 않으면 레일 버튼도 없다, [ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 5, #655).
`homeTodo`(`{ Todo }` — 홈 `내 할 일` 구역.
홈 메뉴가 `usePlatform().homeTodo`로만 읽고(`MenuPlatform`으로 올린 필드, [ADR-0076](../adr/0076-kernel-host-entry-narrow-menu-platform.md)) 셸은 읽지 않는다.
메뉴끼리 import하지 않으려는 슬롯이다.
`Todo`는 보일 것이 없으면 아무것도 그리지 않고, 넘기지 않으면 구역이 없다, [ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md) 결정 8, #657).
앱이 `features`를 넘기지 않으면 블록과 전체 링크가 없고, `overall`이 `null`이면 사용자 메뉴의 전체 링크만 없다.
`plannedSpaces`는 아직 들어갈 수 없는 업무 시스템을 알리는 표시용이라 Registry에 넣지 않는다(공간·메뉴·권한이 없고 이동하지 않는다).
앱이 넘기지 않으면 전환기는 `준비 중` 영역을 그리지 않는다([ADR-0042](../adr/0042-system-switcher-and-system-owned-rail.md), 15 §3.2).
페이지는 `crumbs`로 현재 위치(부모 메뉴 뒤 추가 경로)를 확장할 수 있다.
사이드바 슬롯 둘(#761, Candidate): `navCounts`(`{ For(spaceId) }` — 그 공간 사이드바의 메뉴·하위 항목 건수 배지.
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

**권한 미선언 메뉴 슬롯 `undeclaredMenus`(Decided, 소유자 2026-11-14, #1846):** `{ Read }`. 서버 선언에 없는 권한을 요구해 아무에게도 열리지 않는 메뉴(`visibleMenus`에 없다)를 운영자에게만 사이드바의 제자리(그 그룹, Registry 순서)에 회색·이동 불가 행으로 보인다. `Read`는 `children(list)`를 부르는 컴포넌트이고(`navCounts`와 같은 모양) `list`는 `{ menuId, permission }[]`다. 권한 확인과 요청은 앱이 한다 — 이 앱은 `console:access`가 있을 때만 기존 사용량 요약(`usageSummary`)의 선택 필드 `undeclaredMenuPermissions`를 읽어 넘기고, 그 밖에는 빈 목록을 넘겨 요청도 하지 않는다(새 엔드포인트 없음, [HTTP 어댑터 계약](../integration/http-adapter-contract.md)). 영어 `reason`은 진단 문자열이라 넘기지 않는다.
- 행: `NavItem`과 같은 행 틀(`navRowVariants({ inert })`), 펼친 라벨은 `text-text-muted`(투명도 금지)와 옆의 `권한 미선언` 글자, 접힌 아이콘은 `text-text-disabled`. hover·선택 배경이 없고 포커스 링만 있다(대비가 떨어진다). 키보드로 닿고(`tabindex=0`, `role=link` + `aria-disabled=true`, 이동하지 않음) 접근 이름은 `<메뉴> · 권한 미선언 (<permission>)`이며 툴팁이 포커스·hover로 같은 문구를 보인다.
- 사이드바에만 그린다. 명령 팔레트·즐겨찾기·최근·공간 마지막 방문·공간 진입·홈 런처·열기 권한 검사는 `visibleMenus`만 읽어 이 행을 모른다. 실제로 볼 수 있는 메뉴가 목록에 있어도, 상세 화면(`navHidden`)이어도, 모르는 id여도 행을 만들지 않는다.
- 슬롯이 던져도(`ShellBoundary`) 행만 사라지고 메뉴 목록은 그대로다. 슬롯이 없으면 오늘의 사이드바 그대로다.
- **섹션·공간 전체가 미선언인 경우(Decided, 소유자 2026-11-15 «추천대로», #2201):** 06 §7의 «보이는 메뉴가 없는 섹션·공간은 나오지 않는다»는 노출 규칙을 운영자(`undeclaredMenus` 목록이 비지 않은 경우, 곧 `console:access`)에 한해 넓힌다. 그룹의 메뉴가 전부 미선언이면(보이는 메뉴 0, 목록에 든 메뉴 1개 이상) 레일의 섹션 버튼이, 공간의 보이는 메뉴가 0이고 목록에 든 메뉴가 있으면 시스템 전환기의 카드가 같은 목록으로 흐리게 그려진다. 둘 다 이동하지 않고(`aria-disabled`, 클릭·Enter가 아무것도 열지 않는다) 접근 이름은 `<이름> · 권한 미선언 (<permission 키들>)`이며 Registry 순서의 제자리에 놓인다. 일반 사용자 화면(슬롯 없음·빈 목록)과 기본 동작은 그대로다. 접근 검사·공간 진입·팔레트는 계속 `visibleMenus`만 읽는다.

**막힌 자리 신청 슬롯 `accessRequest`(Decided, [ADR-0154](../adr/0154-site-and-room-grants-are-platform-owned.md) 결정 6, #1844):** `{ Pending, Dialog }`. 막힌 자리에서 그 자리의 대상(`PermissionRequestTarget`, `@ap/contracts`: `permission` / `site` / `site_room`)이 미리 채워진 앱의 권한 요청 대화상자를 그 자리에서 연다. 셸과 페이지 컴포넌트는 진입의 위치와 모양(`권한 요청` 버튼, 대기 중이면 `검토 중` 표시와 `요청 상태` 링크)을, 앱은 대화상자·대기 상태의 서버 읽기(사용자 자신의 요청)·자리별 대기 판정을 가진다. `Pending`은 `children({ pending, statusHref, requestHref?, read?, retry?, missing?, requiredRole?, note?, approvedPartial? })`를 한 자리에서 부르는 모듈 수준 컴포넌트이고 `pending: null`(모름·읽는 중·실패)이다. `missing`은 권한명과 선택 시스템명이고, `requiredRole`은 역할 요건에 막힌 경우의 역할명이다. 앱이 이유를 알면 `read`로 알린다(#1933): `checking`(읽는 중, 실제로 읽는 동안에만)은 같은 자리의 `권한 요청`을 `aria-disabled`·`aria-busy`와 스피너로 두고 본문이 «요청 상태를 확인하는 중입니다.»라고 말하며, `error`(실패, `retry`와 함께)는 «요청 상태를 확인하지 못했습니다.»와 「다시 시도」를 더하고 `권한 요청`은 그대로 쓸 수 있다(이미 요청했다면 서버가 중복을 알린다, #1907). 기존 신청 자리에서 두 상태는 일반 문장이고 자리는 줄이 움직이지 않는다. Scope 차단 카드는 설명을 상태 알림으로 표시한다. `read`가 없으면(mock·세션 준비 전·`permission` 자리) 평범한 진입을 그린다. `grantHref`(#3764 소유자 결정)는 운영 콘솔의 직접 부여 화면 주소이며, 앱은 자기 승인이 가능한 관리자(`workspace.admin`, 작업 공간 `permission_self_approval` `allowed`, 그 대상이 본인의 부여 후보)에게만, 판정 읽기가 끝난 뒤에만 넘긴다. 있으면 자리가 «권한 요청» 옆에 «운영 콘솔에서 직접 부여»를 그리고(Scope 선택기는 Site 행), 없으면 오늘 그대로다. 주소는 «부여 목록»(`permission-grants`) 메뉴의 페이지 키 `grantCapability`·`grantSystem`·`grantSite`·`grantRoom`(메뉴가 `pageKeys`로 선언, 필드별 검증)과 `returnTo`를 싣고, 화면은 대상을 채운 부여 창을 한 번 열고 키를 지운다(자동 제출 없음; 잘못된 조합·후보 아님·자기 승인 금지면 창 없이 안내). 부여는 콘솔의 직접 부여 경로라 자기 승인 서약과 `self_grant` 감사가 그대로이고, `adminModuleBypass`는 바꾸지 않는다. `Dialog`는 제어형(`open`·`onOpenChange`)이고 자리가 열림 상태를 가지며 메뉴 밖에 그린다. `returnTo`는 막힌 화면의 앱 상대 주소다. 새 URL 키·Context 변경이 없다(요청해도 `scopeId`는 그대로). site·room 자리 (b)–(e)는 슬롯이 있고 세션에 `requestableScopes`가 있을 때(부여 표 원천)만 그린다. 자리: (b) Scope 선택기 메뉴의 `권한 요청` 구역 — 부분 부여 site(`grantedRooms < totalRooms`)와 `requestableScopes`의 site, 대상 site, 닫히면 포커스는 Scope 버튼으로; (c) Scope `forbidden` 게이트의 동작, 대상 site; (d) 지금 Scope가 부분 부여일 때 공정 필드 옆(값이 있을 때만 보이는 필드 안 `전체로` 지우기와 무관하게 늘 보인다), 대상은 필드 값 중 부여받지 않은 첫 room(`site_room`, 예: deep link) 또는 site; (e) 조회 응답이 `forbidden`과 확인된 `recovery.deniedScope`를 함께 보내고 슬롯이 `supportsExactTarget: true`를 선언하면 공유 띠 또는 단일 인라인 카드가 `Dialog`에 `exactTarget: true`를 넘긴다. 대화상자는 대상 변경을 막고 제출에도 응답의 대상을 그대로 사용한다. 대상이나 슬롯을 확인할 수 없으면 조회 조건 편집을 안내한다([components §19](components.md#19-loading--empty--error-taxonomy), #2535). 진입이 포커스를 가진 채 사라지면(승인으로 게이트가 닫힘) 포커스는 main으로 간다(§26). 슬롯인 이유: 셸은 기능 화면을 모르고, 요청 대화상자·요청 API는 기능 쪽에 있다(`PlatformAdapter` 메서드가 아니다). 넘기지 않으면 모든 자리가 오늘 그대로다. `note`(#3764)는 요청을 둘 수 없는 자리의 자기 설명(이미 사용자 언어의 한 문장)이다. 있으면 메뉴 권한 없음 카드가 일반 문구 «관리자에게 요청하세요» 대신 그 문장을 그리고, 대기·요청 주소가 있거나 읽는 중이면 그리지 않는다.
- `requestHref`에 주소를 넘기면 그 신청 화면으로 이동한다. `null`이면 새 신청 동작을 표시하지 않는다. 생략하면 Site·공정 자리는 기존 대화상자를 열고, 메뉴 차단 카드는 기존 `statusHref` 이동을 사용한다. `pending: true`이면 새 신청 주소 대신 `statusHref`로 이동하며, 그 주소가 `null`이어도 카드의 대기 상태는 유지된다. Scope 선택기는 `requestHref: null`일 때 새 신청 행을 숨기고 대기 행은 별도로 표시한다.

`navTree`는 두 번째 공간 슬롯이 아니라 메뉴의 선택 선언이다. 그 메뉴의 그룹 안 고정 행 뒤에 동적 데이터 탐색을 붙인다. `spaceNavSection`은 공간 전체의 별도 콘텐츠 구역으로 `주 메뉴` 다음·즐겨찾기 앞에 남으며 펼친 상태에서만 보인다. 두 구역은 위치·소유자가 다르고 서로 대체하지 않는다. 새 트리 소비자는 `spaceNavSection`에 전용 탐색기를 넣지 않고 메뉴의 `navTree.Source`를 선언한다.

### 이유

메뉴가 수십 개로 늘어나면 화면 자체보다 다음 문제가 먼저 발생한다.

- Action 위치 불일치
- Filter 위치 불일치
- Export 버튼 중복
- Help/설명 위치 불일치
- Data Freshness 표기 방식 불일치

Shell Slot은 이를 방지하는 플랫폼 계약이다.

---

## 12. Canonical Page Archetypes

**Page density: compact by default (Decided, #1141; default compact since #1217, owner 2026-11-01).** `PlatformPage.density` defaults to `compact` on every page (content horizontal 16px, top 12px, bottom 16px); `comfortable` (horizontal 32px, top 28px, bottom 36px) stays an explicit developer option and renders exactly as before when declared. Owner reason: the comfortable margins looked worse ("여백이 너무 커서 오히려 못생겨 보이는데 다 기본 컴팩트로 하자"), and margin choice stays a developer option ("여백 조절도 물론 개발자에게 옵션으로 주고"). Menus do not declare it and `gen-menu` does not emit the attribute. An internal React context carries the declaration to SDK descendants; it is not URL or saved state. It applies equally to flow/fill and pane content, preserving the page head, QueryBar, focus, Scope gates and fill/stack height rules. It is independent of `AnalysisLayout.density` and PanelWorkspace's width-based `compactPreset`/`compactBelow` admission. In compact the rows above the content — the `contextExtension`/notes head (flow and fill), and the return row — use the same 16px side inset as the content, so their left edge aligns with it; comfortable keeps 32px. Also in compact (Decided, #1166, owner 2026-10-31): the collapsed QueryBar row uses the same 16px inset (comfortable 12px), `StatCard` uses 12px inner padding with an 8px icon–body gap (comfortable 16px/12px, number sizes unchanged), and sibling panels in a page body are 12px apart (the page stacks them; `QueryView` wraps its children in a plain block, so a page that returns several panels from a `QueryView` wraps them in its own 12px stack).

**Page body inset (Decided, #1291).** `PlatformPage.bodyInset?: 'default' | 'none'` (default `'default'`, unchanged output). `'none'` removes the content body's horizontal inset and top/bottom padding so an edge-to-edge child (a list shell, a board, a split pane) meets the page edges, for screens that draw their own full-bleed frame; a Scope gate message and the outcome banners keep the density inset, and the content element carries `data-body-inset="none"`. The page head, return row and density semantics are unchanged. Visual only.

**Embedded chrome follows the container (Decided, #1166, [ADR-0103](../adr/0103-compact-analysis-and-snap-dock.md) amendment).** A chart frame (`AnalysisChartFrame` or `AnalysisChart`, #2358) or table inside a container that owns the border — a `PanelWorkspace` panel or a board pane — draws no border, radius or outer padding of its own, at `comfortable` and `compact` density alike. Density does not gate chrome; it only sets the spacing below. A panel also draws card titles `sr-only` (its tab names it); a board pane keeps titles visible. An embedded `AnalysisChart` also draws its selection line with a top divider instead of a sunken backdrop. Stand-alone cards keep their border. Hosts that draw their own bordered container wrap the screen in `EmbeddedPane`.

In a compact page, PanelWorkspace's outer gap is 6px instead of 8px. Embedded chart headers use top 4px/side 8px padding and 4px gap; table toolbars use min-height 40px, vertical 6px/side 8px padding (also for standalone compact tables). Embedded chrome removal (above) does not depend on density and keeps accessible regions, headings and controls; standalone outer cards keep their frame. Analysis-section corner controls retain their reserved space. Table cells retain their 32px minimum; actual row heights remain content-measured. Fonts, columns, targets, virtualizer and persistence do not change. Consumers opt in at the page, without independent public chrome controls. Rationale: [ADR-0103](../adr/0103-compact-analysis-and-snap-dock.md).


플랫폼이 처음부터 모든 화면을 자유롭게 만들게 하지 않는다.

초기에는 아래 Archetype을 제공하고, 실제 반복이 확인되면 추가한다.

### 12.1 Overview

사용 목적: 상태 요약 + 다음 행동 진입.

```text
Page Header
Global Context
Primary KPI / Summary
Main Trend or Status
Attention List
Data Trust
```

### 12.2 Analysis Workspace

사용 목적: 조건 설정 → 시각화 → 선택 → Drill-down → Detail 검증.

```text
Page Header
Global Context
KPI Summary
Primary Chart
Selection / Annotation
Breakdown Table
Data Trust
```

공통 조회 막대가 이 배치에 들어갈 때는 [Kernel §5의 조회 선언](kernel.md#5-menu-extension-contract)과 [§21의 저장된 뷰 계약](kernel.md#21-saved-view-contract)을 따른다([ADR-0170](../adr/0170-analysis-apply-and-saved-view-defaults.md)).

**분석 작업 영역의 조건 줄 (Decided, #2728, [ADR-0160](../adr/0160-folded-analysis-workspace-query-bar.md)).** 본 화면의 `PlatformPage layout="fill"`·`pageType: 'analysis'`에서 apply 조회 막대와 작업 영역 도구줄이 등록되고 관문이 없으면, 제목 아래에 40px 조건 줄 하나를 고정한다. 1440×900의 사이클타임 화면에서 첫 패널 윗변 목표는 y≈103이다. 초안 페이지 요약만 제공하는 화면은 기존 페이지 조건 표시를 유지한다. 조건 줄이 없는 화면과 보드 칸의 조회 막대는 각각 기존 배치를 쓴다.

- 조회 조건, 페이지 조건, 작업 영역 도구 순서로 배치한다. 적용된 조건 묶음도 조회 조건 칩 하나로 보인다. 조회 조건은 중립 테두리, 페이지 조건은 채운 표면을 쓰며 라벨은 보조 글자색, 값은 중간 굵기의 기본 글자색을 쓴다. 초안은 적용 칩을 바꾸지 않는다.
- 칩은 최대 폭에서 말줄임하고 툴팁과 접근 이름에 전체 내용을 둔다. 도구를 제외한 가용 폭과 칩의 실제 폭을 재서, 들어가지 않는 칩은 `+n` 하나로 접는다. 목록을 열면 나머지 조건의 라벨과 값이 순서대로 모두 보인다.
- 오른쪽은 배치 메뉴, 메뉴가 제공하는 `+ 패널 추가`, `숨김 n`, 안내 `ⓘ n`, 조회 조건 동작 `⋯` 순서다. 숨긴 패널과 안내는 각각 0건이면 그리지 않는다. 조회 완료 시각은 안내 목록의 맨 앞에 두고 안내 건수에서 뺀다. 안내가 없으면 오른쪽 도구 앞에 완료 시각을 보조 글자로 표시한다. ⋯에는 조건 공유, 초기화, 초안 되돌리기와 사용 가능한 최근 조건 및 뷰를 둔다.
- 조회 편집기와 페이지 조건 편집기는 L3 팝오버에서 열고, 본문을 미는 경우는 둘뿐이다: 사용자가 고정한 편집기와, 사용 중에 표면이 바뀌어 닫을 때까지 조건 줄 아래에 남는 임시 편집기. 고정은 사용자가 선택할 때만 적용한다(Decided, 2026-12-07 리드 결정). 고정·고정 해제 아이콘은 편집기 첫 입력 줄의 오른쪽 끝에 두고 별도 줄을 만들지 않는다(#3753, [DESIGN](../../DESIGN.md#dos-and-donts)). 페이지 조건은 기존 입력을 바로 열며 편집기를 다시 접어 여는 단계가 없다. 동작에는 툴팁과 접근 이름을 붙이고 열림 상태를 알린다. 키보드로 열고, Esc로 닫으면 연 버튼으로 돌아간다.
- `pageConditions` 선언의 범주별 트리거와 §8 레이어는 별도 계약을 따른다(Candidate, #2339). 적용 조건을 편집하는 동안에도 작업 영역 패널의 StatCard는 패널 경계를 사용하고 선택 링·hover를 유지한다. Overview와 보드 칸의 독립 StatCard는 자체 경계를 사용한다.

**Live 화면의 조건 줄 (Decided, #2728).** 본 화면에서 Context를 쓰는 live 메뉴는 같은 40px 줄을 제목 아래에 둔다. 전역 Context는 테두리 칩, `queryBarExtension.appliedPageSummary`로 제공하는 페이지 조건은 채운 칩으로 보인다. 그 요약에 대응하는 `contextExtension`은 페이지 조건 편집기에 둔다. 긴 값의 말줄임, 실측 `+n`, 키보드 포커스 복귀 및 고정 편집기는 위 규칙을 공유한다. `+n` 안의 live 칩에서도 해당 편집기를 열 수 있다. 넘침 버튼은 `조건 N개 더 보기` / `N more conditions`로 읽힌다. Condition 프리셋을 선언한 메뉴에서는 전역 Context 편집기에서 프리셋을 전환한다. 오른쪽 `⋯`에는 기존 공유와 초기화를 둔다. 작업 영역 도구는 해당 작업 영역에 둔다. 보드 칸과 Context 미지원 화면은 기존 배치를 유지한다.

본 화면과 보드 칸의 접힌 조회 막대는 조회 요약 오른쪽, 조회 동작 앞에 분석 선택 칩을 둔다(#2733). 한 줄에 들어가면 칩을 순서대로 모두 보이고, 공간이 부족하면 `+n ›`와 마지막 칩을 보인다. 도착 칩이 있으면 칩 영역 앞에 모으고, 공간이 부족하면 첫 도착 칩과 `+n ›`을 보인다(#2735). `+n`을 누르면 전체 분석 선택 칩을 볼 수 있다. 분석 선택이 없으면 칩 영역과 구분선을 그리지 않는다.

본 화면의 apply 조건 줄은 도구 폭을 먼저 확보하고, 조건 칩을 `+n`으로 접은 뒤 남은 폭에 분석 선택을 맞춘다(#3060). 선택 칩 하나와 «모두 지우기»를 함께 두기 어려우면 칩의 ⋯에 «모두 지우기»를 둔다. 마지막 칩과 `+n ›`을 함께 둘 수 없거나 칩 하나도 들어가지 않으면 `+n ›`만 보인다. 이 목록에서 전체 선택과 «모두 지우기»를 쓸 수 있다.

### 12.3 Management

사용 목적: Master / 기준정보 / 사용자 / 설정 관리.

```text
Page Header
Search + Filter
Data Table
Selection Actions
Detail Drawer
History / Audit
```

검색 필드는 `PlatformDataTable`의 `search`로 넘기면 표 툴바 줄(제목 옆)에 놓인다([components.md §15](components.md)). 필터 레일은 없다.

### 12.4 Catalog

사용 목적: Metric처럼 정의·버전·사용처가 중요한 객체.

```text
Catalog List
Definition Detail
Version
Ownership
Coverage
Usage / Dependency
History
```

### 12.5 Workflow

사용 목적: VOC처럼 상태 전이가 있는 객체.

```text
Queue/List
Status/Priority/Owner Filter
Detail
Timeline
Comments
Related Context
```

Domain 메뉴는 가능하면 이 Archetype을 조합하고, 새로운 Page Type을 만들 때는 기존 패턴으로 표현할 수 없는 이유를 기록한다.

### 12.6 pageType의 현재 계약과 레이아웃 슬롯 (#104, #156)

**지금 pageType이 강제하는 것:** manifest의 `pageType`(5종 중 하나)과, 생성기(`pnpm gen:menu --page-type`)가 만드는 화면 뼈대의 콘텐츠 슬롯(위 12.1–12.5의 슬롯 이름, 읽는 순서 그대로)이다. Page Header·Global Context는 셸 슬롯(§8)이라 `PlatformPage`·셸이 이미 그리므로 뼈대에 다시 넣지 않는다. Data Trust는 12.1·12.2가 슬롯으로 적으므로 뼈대에 `trust` 슬롯으로 넣는다 — `PlatformPage`는 소비자가 넘긴 `dataTrustSummary`만 그리므로 신뢰 정보를 가진 화면이 그 슬롯을 채워야 한다. 슬롯 이름은 12.1–12.5의 영문 표기 그대로다. Management 공통 레이아웃은 `ManagementLayout`, Analysis 공통 레이아웃은 `AnalysisLayout`으로 제공한다. Management 뼈대는 filter·table 자리표시를 공통 레이아웃 안에, actions·drawer·history를 레이아웃 아래에 렌더한다. Analysis 뼈대는 kpi·chart·breakdown 자리표시를 공통 레이아웃 안에 렌더하며, annotation은 chart 노드 안에서 chart 자리표시 바로 뒤에, trust는 레이아웃 아래에 두어 kpi → chart → annotation → breakdown → trust 읽는 순서를 유지한다. 나머지 archetype 뼈대는 점선 구획으로 렌더한다.

**Archetype별 layout 부품과 검증 소비자:** `pageType` 값과 생성기 뼈대는 다섯 종류 모두에 있다. `@ap/components`의 공통 layout 부품이 있는 것은 Analysis Workspace와 Management뿐이다. 나머지 셋을 고른 메뉴는 공통 layout 없이 화면을 직접 배치한다.

| Archetype | layout 부품 | 검증 소비자 (메뉴 경로 또는 화면) | 상태 |
| --- | --- | --- | --- |
| Overview (12.1) | 없음. 뼈대만 | 공통 layout 없이 화면을 직접 배치한다. 구성 화면: `/home`, `/analytics/productivity`, `/tools/eqv-topview`(`/log/my-queue`는 아직 화면이 없다) | Decided: 승격하지 않음, 이유는 아래 «Overview·Catalog» 문단 ([#1684](https://github.com/hjung3113/analytics-platform/issues/1684)) |
| Analysis Workspace (12.2) | `AnalysisLayout` | `menus/clas/clas`의 `OperationTime`. 다른 analysis 메뉴는 `pageType`만 선언하고 자체 배치를 쓴다 | Decided |
| Management (12.3) | `ManagementLayout` | `EquipmentMaster`, `AccessDirectory`, `AuditTrail`, `ImprovementItems`, `RulesScreen`, `CatalogManagement`, `ItemList`, `ModelExplore` | Decided |
| Catalog (12.4) | 없음. 뼈대만 | 공통 layout 없이 화면을 직접 배치한다. 구성 화면: `/metrics`, `/metrics/:metricId`, `/admin/registry`, `/operations/systems`, `/tools/eqv-studio`, `/log/rules`·`/log/rules/:ruleSetKey/:ruleKey`(`ManagementLayout`을 쓴다. `/log/recent-models`는 아직 화면이 없다) | Decided: 승격하지 않음, 이유는 아래 «Overview·Catalog» 문단 ([#1684](https://github.com/hjung3113/analytics-platform/issues/1684)) |
| Workflow (12.5) | 없음. 뼈대만 | 없음. 선언한 메뉴가 없고, VOC 메뉴도 `management`다 | Deferred: 검증 [#1685](https://github.com/hjung3113/analytics-platform/issues/1685) |

새 메뉴가 뼈대만 있는 Archetype을 고르면 생성기의 점선 구획만 받는다.

**Overview·Catalog — Decided (승격하지 않음, #1684, 2026-11-15):** 구성 화면(Overview 3, Catalog 6)을 비교한 결과 `@ap/components`에 `OverviewLayout`·`CatalogLayout`을 두지 않는다. ① 화면마다 되풀이되는 구조(`PlatformPage` 틀, `Panel` 구역 카드, `DetailDrawer` 상세, `QueryView` 영역별 실패, 잘못된 페이지 키 경고)는 이미 SDK 부품이고, 남는 것은 `space-y-3`/`space-y-4` 세로 간격 한 겹뿐이다. ② Catalog는 서로 다른 두 모양이다: 목록 + 상세 서랍(`/admin/registry`, `/operations/systems`, `/metrics`, `/log/rules`)과 객체 한 쪽 + 구역 6개(`/metrics/:metricId`만 §12.4 골격 전부를 채운다). `/tools/eqv-studio`는 편집기다. ③ Overview도 서로 다른 세 모양이다: 런처(`/home`), KPI·추이·분해·Attention List(`/analytics/productivity`), 뷰어 + 상태 목록(`/tools/eqv-topview`). KPI 띠·Attention List·Version/Ownership/Coverage/Usage 구역은 각각 한 화면에만 있고, Data Trust 위치도 머리 슬롯·본문·없음으로 갈린다. §24의 승격 기준(실제 소비자 2–3개가 같은 패턴을 확인)을 채우지 못하므로 지금 슬롯을 정하면 한 화면의 모양을 SDK 계약으로 굳히는 것이다. 12.1·12.4의 슬롯 이름은 생성기 뼈대와 읽는 순서의 안내로 남는다. **다시 여는 조건:** 같은 구조를 가진 두 번째 소비자가 생길 때(예: 구역 6개짜리 객체 쪽을 쓰는 두 번째 Catalog 메뉴, KPI·Attention List 순서를 따르는 두 번째 Overview 메뉴). 그때는 새 시각 부품이므로 UI 규칙 A에 따라 `?variant=` 시안과 소유자 확인을 먼저 받는다.

**Management — Decided ([ADR-0022](../adr/0022-management-filter-rail-analysis-two-column.md), 구조는 [ADR-0105](../adr/0105-one-table-filter-model.md)로 바뀜, 소유자 결정 2026-11-01):** `ManagementLayout`은 `table`(ReactNode)/`drawer` 슬롯을 제공한다. 필터 레일은 없다(`filter` 슬롯·접힘 기억·좁은 폭 팝오버 없음). 구조는 표 툴바 한 줄(제목·ⓘ·빠른 검색·컨트롤; 검색은 페이지가 `PlatformDataTable`의 `search` 슬롯에 직접 준다) → 표 위 합친 한 줄(왼쪽 필터 줄의 컬럼 필터 칩, 오른쪽 `N건 · p/P쪽 · 신뢰`; [components.md §15](components.md)) → 표다. 필터는 열마다 조건 하나이고 편집기의 적용/Enter로 적용된다(칩 ×·지우기는 바로). 조건은 URL의 숨은 `filter` 키 하나가 담는다. 상세는 셸 슬롯(ADR-0013)에 두고 드로어 열림은 URL page key(§6.1)다. 필터 의미·URL key·초기화 키 목록은 화면이 소유한다. 카탈로그는 이 행 없이 같은 표 필터 모델로 합쳐졌고([ADR-0112](../adr/0112-catalog-joins-table-filter-model-analysis-bar-keeps-apply-once.md)), 분석 막대의 `PageFilterBar`(초안·접이식)만 남았다.

**Analysis — Decided ([ADR-0022](../adr/0022-management-filter-rail-analysis-two-column.md)):** `AnalysisLayout`은 `kpi`/`chart`/`breakdown` 슬롯을 KPI 띠·차트·분해 표 순서로 16px 간격으로 배치한다. 기본 `density: 'regular'`에서는 자기 폭 960px 이상이고 펼친 차트가 2개 이상이면 차트는 2열이며 홀수 개의 마지막 차트는 전체 폭을 쓴다. 좁거나 펼친 차트가 하나면 1열이다. 같은 행의 차트는 머리·범례 높이를 공유하여 그림 영역 윗변을 맞추고 카드가 행 높이를 채운다. KPI·분해 표는 전체 폭이다. KPI 띠·각 차트·분해 표를 각각 접을 수 있으며 접은 단위는 배치에서 빠지고 맨 위 “접힌 항목” 칩으로 원래 순서에 복원한다. 접으면 칩으로, 펼치면 접기 버튼으로 포커스가 이동한다. 접힌 단위는 계정·메뉴·섹션별 JSON boolean으로 기억한다([브라우저 선호 키](components.md#15-platform-data-table-contract), #2194). 모르는 id는 무시한다. 조회 중단은 보장하지 않으며 펼칠 때 차트·표 로컬 상태는 초기화될 수 있다. 사내에서 분석 메뉴를 새로 만드는 플랫폼 목적에 따라 사용자 결정으로 §24의 반복 기준(소비자 2–3곳)보다 먼저 공통 레이아웃으로 올린다.

**크기·밀도 선택지 (Decided, #547):** 기본 2열(A)은 그대로이며, 차트 섹션의 `span: 'full'`은 열 수와 무관하게 행 전체를 쓰는 hero(B)다. `AnalysisLayout`의 `density: 'compact'`(C)는 자기 폭 640px 미만 1열, 640px 이상 2열, 960px 이상 3열, 1280px 이상 4열이고 마지막 홀수 차트를 늘리지 않는다. 명시한 full 섹션은 compact에서도 전체 열을 쓴다. 읽는 순서를 유지하며 빈 칸을 앞선 항목으로 메우지 않는다. 같은 행은 머리·범례와 본문의 두 행을 공유하고 그림 영역 윗변·최소 폭 보호, KPI·분해 표 전체 폭, 접기·복원 순서·포커스·메뉴별 기억은 모든 밀도에서 유지한다.

`AnalysisChart`·`AnalysisChartFrame`의 `size`는 명시한 값 → 차트 섹션의 명시한 full이면 hero → compact 레이아웃이면 compact → regular 순서로 정한다(KPI·분해 표·독립 차트는 상속하지 않는다). 그림 기본 높이는 hero 360px, compact 200px, regular는 각각 280px·260px다. 명시한 `height`는 그림 높이만 덮어쓰며 상속한 compact 콘텐츠 처리는 유지한다. compact는 ReactNode 설명을 이름 있는 정보 버튼의 hover·키보드 포커스 Tooltip으로 제공하고 지표 버전은 계속 표시한다. 범례 글자는 `text-tiny`로 줄이되 기호·선 패턴·Compare 기간 구분과 동작 이름·보이는 글자는 유지한다. 크기·밀도 변경은 차트 로컬 상태와 포커스를 보존하며 접어서 언마운트하는 기존 의미는 그대로다. 모든 크기에서 §16 상호작용과 §26 접근성 계약을 따른다.

차트의 채움 높이와 바닥값은 [차트 계약 §16](chart.md#16-analysis-chart-contract)을 따른다.

승격 판단은 §24(실제 소비자 2–3곳 반복)를 따르고, 패턴별 소비자 현황은 이슈 #104·#156에서 추적한다.

### 12.7 드릴다운 레이아웃 (Decided, [ADR-0025](../adr/0025-drilldown-level-page-keys-path-bar-layout.md))

단계 이동이 함께 지우는 page key(`drill.resetKeys`)의 규칙은 [§6.4](kernel.md#64-url-계약-decided-필드명enum-문자열은-candidate)가 소유한다.

`DrillLayout`은 페이지 본문 맨 위에 경로 바(`DrillPath`)를 두고 그 아래에 현재 단계의 본문을 그린다. `DrillLayout`은 단계마다 본문에 key를 주거나 본문을 다시 마운트하지 않는다. 단계별 본문은 메뉴가 정하고, SDK는 앞 단계 본문을 스스로 남기지 않는다. 0단계(단계 키 없음)에서는 경로 바를 숨기고 메뉴의 요약 본문을 그대로 둔다. 형식 오류(§6.4)와 결과에 없는 값은 `DrillLayout`이 본문 자리에 명시적 상태로 그린다.

- 경로 바는 `전체 › <단계 이름>: <값> › …` 칩이고 마지막 칩이 현재 단계(`aria-current="step"`)다. 앞 칩을 누르면 그 단계로 올라간다. 칩이 5개 이상(깊이 4 이상)이면 `전체`와 마지막 2개만 두고 가운데를 `…` 메뉴로 접는다.
- 대안 나누기 기준을 쓴 단계는 칩과 접힌 단계 목록에서 `<단계 이름>: <값> · <기준 표시 이름>`으로 보인다. 링크나 저장된 뷰의 기준을 사용할 수 없어 앞 단계로 복구되면, `DrillLayout`은 복구된 본문 위에 안내를 띄운다. 안내에 거부된 기준의 이름은 표시하지 않는다.
- 메뉴가 같은 단계의 다른 값 목록을 주면 그 칩 옆 ▾ 메뉴로 바로 바꾼다(형제 비교).
- 경로 바는 `PlatformPage`의 고정 breadcrumb(메뉴 위치)과도, 다른 메뉴로 돌아가는 복귀 버튼(§22)과도 다른 요소다.
- 단계 진입은 행 끝 들어가기 버튼(접근 이름 `<값> 들어가기`)처럼 눈에 보이는 동작으로 한다. 메뉴가 §16의 `pointActivation`을 선택하고 키보드로 같은 동작을 실행할 수 있으면 차트 지점 활성화로도 진입할 수 있다. 행 전체 클릭은 진입 동작으로 쓰지 않는다(교차 필터와 구분).
- 객체 하나인 마지막 단계는 오른쪽 상세 슬롯(ADR-0013)으로 연다. 슬롯을 닫으면 바로 앞 단계로 올라간다.
- 메뉴가 **현재 단계 본문의 일부로 선언한** 부모 맥락 패널은 허용한다(예: 마지막 단계에서 고른 항목 옆에 부모 단계의 항목 전체를 보인다). `DrillLayout`은 단계마다 본문에 key를 주거나 다시 마운트하지 않으며, 단계별 본문은 메뉴가 정한다. 메뉴가 단계가 바뀌어도 같은 자리에 선언한 맥락 패널은 인스턴스·선택·스크롤을 유지한다. SDK는 앞 단계 본문을 스스로 남기지 않는다([ADR-0078](../adr/0078-hw-time-layout-recipes.md)).
- `DrillPath`·`DrillLayout`의 선택 `summary`([ADR-0078](../adr/0078-hw-time-layout-recipes.md))는 경로 바와 같은 줄에 한 줄 요약을 둔다(경로 바가 길어 폭이 모자라면 요약이 경로 바 아래 자기 줄로 내려가며 사라지지 않는다). `<nav>` 목록 밖의 형제이며, `summary` prop을 넘기는 한(값이 `null`이어도, 조회 중에도) 바깥 래퍼가 같아 요약이 늦게 와도 `<nav>`와 그 포커스가 유지된다(단독 `DrillPath`에 prop을 넘기지 않으면 `<nav>`만 렌더링한다. `DrillLayout`의 경로 줄은 작업 영역 칩이 바뀌어도 유지한다), 문자열이면 말줄임표로 줄이고 전체 문장을 `title`에 담으며, ReactNode이면 그 노드가 자기 `title`을 가진다. 0단계에서는 경로 바처럼 숨기고, 정적 텍스트이므로 라이브 리전이 아니다(단계 이동 안내는 §26 포커스 규칙이 맡는다).

- `DrillLayout`의 선택 `fill`(`QueryView`의 선택 `fill`과 함께)은 부모 높이를 채우는 열을 만든다. 래퍼는 `flex min-h-0 flex-1 flex-col`, 본문 영역은 `min-h-0 flex-1`이고 경로 바·요약은 스크롤 밖에 남는다. 없으면 출력은 이전과 같다(`space-y-4`). `PlatformPage layout="fill"` 안에서 `size="fill"` 차트가 정해진 높이를 받게 하는 용도다.

### 12.8 PanelWorkspace (Decided, [ADR-0067](../adr/0067-dockview-layout-engine-board-v2.md) 결정 3–9·18–22)

작업 영역에서 `QueryView.panel`을 쓰는 패널의 상태 표시와 복구는 [공통 컴포넌트 §19](components.md#19-loading--empty--error-taxonomy)를 따른다.

`pageConditions` 선언 메뉴의 페이지 조건 편집기는 작업 영역 패널이 아니라 §8의 본문 overlay다(Candidate, #2339). 접힌 조회 바에서는 §12.2의 요약 자리를, 그 밖에는 페이지 머리의 요약 줄을 쓴다. 보드 칸의 레이어는 칸 본문을 벗어나지 않으며 칸마다 열림 상태가 독립적이다. 기존 페이지 머리 접기 선호와 레이어의 열림 상태는 별개이며 레이어는 저장하지 않는다.

패널이 4개 이상인 밀집 분석 메뉴가 쓰는 선택 레이아웃이다. 메뉴가 패널·프리셋·기본 패널을 선언하고, 탭·끌기·나누기·최대화·숨긴 패널 목록·기본 배치·브라우저 로컬 선호는 플랫폼이 소유한다. 그 밖의 메뉴는 `AnalysisLayout`(§12.6)을 그대로 쓴다. `@ap/components` 루트의 `PanelWorkspace`이고(메뉴는 `@ap/components/dock`을 import할 수 없다), 두 번째 실제 소비자(HW Time 비교·개요, #690)가 쓰면서 공개 API는 Decided다(ADR-0067 결정 22). 휠: 탭 줄은 넘치지 않으면 세로 휠을 바깥으로 넘기고([16 §4.1](../design/analysis-board.md)), 그림은 수정키 없는 휠을 막지 않으며(§16), 패널 안 표 행 영역은 끝에서 휠을 넘긴다(§15)(#700).

- **props:** `panels`(`id`·`title`·`render`·`primary?`·`minWidth?`·`minHeight?`·`preferredHeight?` — 기본 패널은 정확히 하나, 숨길 수 없고 비는 자리를 먼저 얻는다. `preferredHeight`는 아래 "선호 높이"), `presets`(`id`·`label`·`layout`: 그룹 `{type:'group', panels, active?}` 또는 `{type:'branch', dir, sizes(비율), children}`)·`initialPreset`·`compactPreset?`·`stackPreset?`·`persistKey`·`label`·`compactBelow?`(기본 900px, 컨테이너 폭). `persistKey`는 `^[a-z][a-z0-9._-]{0,63}$` 정적 식별자다. 패널 ID는 같은 정적 문자 규칙으로 저장 키에 데이터 값이 들어가지 않게 하고, 최대 1,024자로 로컬 배치 기록의 크기를 제한하면서 v1 인스턴스 ID(최대 UTF-16 코드 단위 200개, 이스케이프한 칸 ID 최대 1,015자)를 모두 손실 없이 대응시킨다.
- **`initialMode` (#690, [ADR-0077](../adr/0077-workspace-stack-mode-rows-keep-own-height.md) 보충):** 선택 prop `'fit' | 'stack'`(기본 `stack`, [ADR-0130](../adr/0130-workspace-stack-default-and-declared-stack-layout.md); `fit`은 예전 시작을 지킨다). 아무도 만지지 않은 작업 영역(저장값 없음, 또는 읽을 수 없는 저장값)의 높이 방식만 정한다. 저장된 선호는 `화면 맞춤`이어도 항상 이기고, `mode`가 없는 옛 저장값은 `initialMode`가 아니라 화면 맞춤으로 읽는다(사용자가 정한 방식은 사용자 것이다). `stack`의 줄 px는 저장된 `stack` 모드와 같은 경로로 잰다. 선호 높이 없는 자동 채움 줄은 보이는 영역을 계속 따른다(아래 "선호 높이와 한 줄 시작"). `compactBelow` 미만에서는 화면 맞춤이 보이고 저장값은 그대로다. `기본 배치`는 사용자의 현재 높이 방식을 바꾸지 않는다(`initialMode`로도 `fit`으로도 되돌리지 않는다 — 줄 px만 프리셋에서 다시 구한다).
- **`stackPreset` (#701, [ADR-0130](../adr/0130-workspace-stack-default-and-declared-stack-layout.md)):** 선택 prop, 프리셋 id. 쌓기로 시작하는 만지지 않은 작업 영역은 이 프리셋에서 시작한다(`initialMode="fit"`이면 `initialPreset`). `화면 맞춤 → 아래로 쌓기`는 지금 배치가 아직 `initialPreset`의 배치일 때만 `stackPreset`을 적용하고, `아래로 쌓기 → 화면 맞춤`은 아직 `stackPreset`의 배치일 때만 `initialPreset`을 적용한다. 그 밖의 배치는 사용자 것이라 그대로 둔다. "아직 그 배치"는 가지 방향·자식 순서가 같고 그룹마다 패널 집합이 같은 것이다(크기·활성 탭·탭 순서는 세지 않고, 숨긴 패널은 지금 보이는 패널로 만든 프리셋과 견준다). 저장값은 불러올 때 다시 쓰지 않는다. `기본 배치`는 지금 프리셋을 쓰고 방식을 바꾸지 않는다. 모르는 id는 무시하고 개발 중에는 진단을 남긴다. `stackPreset`이 없으면 모든 전환이 배치를 지킨다.
- **`revealRequest` (#690):** 선택 prop `{ panelId, seq, restoreHidden?, exitMaximize? } | null`. `seq`가 바뀌면 `panelId`를 자기 그룹의 활성 탭으로 만든다(순수 `activatePanel`, 사용자의 탭 선택과 같이 저장). 메뉴는 상태로 몬다(`setReveal({ panelId: 'trend', seq: n + 1 })`). 규칙: (1) **숨긴 패널은 다시 보이게 하지 않는다** — 숨기기는 사용자의 결정이고 알림은 패널 배지가 맡는다. 명시적인 열기 동작에서 `restoreHidden: true`를 주면 숨긴 패널을 복원해 활성화한다. 프리셋에서 같은 그룹에 속한 패널이 보이면 그 그룹에 합류하고, 합류할 그룹이 없는 `placement: 'below'` 패널은 맨 아래 새 줄에 열린다. 접거나 띄운 패널은 그 배치를 유지한다. URL이나 저장된 뷰 복원에서 옵션을 생략하면 숨김을 유지한다. (2) **다른 패널의 최대화는 끝내지 않는다** — 사용자가 고른 집중이다. 최대화 중에는 아무 일도 없고 대기열에 넣지 않는다(최대화가 끝나도 적용되지 않는다). 단, 패널을 처음 추가하면서 reveal을 요청하면 새 패널을 활성화한다. 새 패널이 최대화한 그룹 바깥에 있으면 최대화를 푼다. `restoreHidden: true`가 숨긴 패널을 복원할 때도 다른 패널의 최대화를 풀어 복원한 패널을 표시한다. 이미 배치된 패널을 여는 명시적 동작은 `exitMaximize: true`로 다른 패널의 최대화를 풀 수 있다. 숨김 복원에는 `restoreHidden`을 함께 쓴다. (3) **포커스는 움직이지 않는다.** (4) 모르는 `panelId`는 아무 일도 없고 개발 중에는 진단을 남긴다. (5) 같은 `seq` 반복과 `null`은 아무 일도 없고, 마운트 때 이미 있던 요청은 적용하지 않는다. 이미 열린 패널의 탭 전환은 리마운트·재조회 없이 처리한다. `WorkspaceCommandsHost` 안에서도 같다. 좁은 폭(compact 배치·한 묶음 표시)에서도 같다: 대상 패널이 보이는 탭이 되고(메모리 선택, 이후 사용자 선택이 이긴다), 숨김을 유지한 패널은 전달되지 않는다.
- **패널 배지 `badge` (#690):** 패널의 선택 필드 `{ count?, tone?: 'neutral' | 'warning', description: Text }`. 배경 탭이나 숨긴 패널이 "무언가 있다"(`추세 · 2 rows added`, 일부 데이터 없음)를 알리는 자리다. 탭 안에 `StatusBadge` 어휘로 그리고(99 초과는 `99+`, `warning`은 삼각형 아이콘을 더해 색만으로 알리지 않는다), 배지는 접근성 트리에서 빼서 탭 이름은 패널 제목 그대로다 — 제목에는 배지를 붙이지 않는다(탭 이름·경계 이름·명령 이름이 제목을 쓴다). `description`은 탭의 `aria-description`으로 읽고 라이브 영역으로 알리지 않는다. 좁은 폭의 배경 탭에서도 남는다(`data-dock-tab-shrinkable`을 붙이지 않는다). 숨긴 패널은 `warning` 배지가 하나라도 있으면 도구줄 `숨긴 패널 n` 버튼에 경고 표시를 달고(이름은 그대로, 설명에 경고 문구), 각 `다시 보기` 항목(도구줄·보드 호스트 메뉴, `WorkspaceCommand.description`)이 그 패널의 `description`을 함께 보인다. `badge`를 바꿔도 패널은 리마운트되지 않는다. `badge`가 없으면 탭 마크업은 그대로다.
- **패널 접기·peek·띄우기 (#2435):** 모든 `PanelWorkspace`에서 기본 제공하며 처음 접힌 패널은 없다. `minimize`(#2359)는 deprecated 호환 선언으로 남고 요약만 위쪽 칩 줄에 전달한다. 최소화 버튼·도구줄 칩은 없다. 옵션·기본값·저장·접근성·좁은 폭 동작은 [공통 컴포넌트 §13](components.md#panelworkspace-edge-collapse-peek-and-float)이 소유한다. 접기는 숨김과 같은 언마운트이며 재사용할 조회·zoom·범례 상태는 작업 영역 위에 둔다.
- **패널 옵션 `PanelOptions` (Candidate, #2396, #2391):** 패널 하나의 보기 설정(정렬·묶음 바꾸기·켬/끔)을 메뉴가 선언하면(`PanelOption`: `id`·`kind: 'choice' | 'toggle'`·`pageKey`·`label`·`choices`/`default` 또는 `on`/`off`·`hidden?`) SDK가 그린다. `choice`는 값 2개면 두 칸 전환(`SegmentedRadio`), 3개 이상이면 `<이름>: <현재 값> ▾` 메뉴이고, `toggle`은 `<이름>: 켬|끔`으로 상태를 글자로 말한다(`aria-pressed`, 접힌 메뉴에서도 같은 글). 둘러싼 패널(`[data-dock-panel]` 또는 `section`) 폭이 `collapseBelow`(기본 480px) 미만이면 한 개의 `보기 ▾` 메뉴로 접힌다(`collapsed`로 고정 가능). 놓는 자리는 메뉴가 고른다(예: 차트 도구 줄 앞 Frame `toolbarStart`, #2459, 또는 `extraActions`). `PanelOptionChips`는 기본과 다른 옵션마다 패널 머리 칩 하나(`합 큰 순 ×`, × = 그 옵션만 기본으로, 그 뒤 포커스는 다음 칩 ×, 없으면 이전 칩 ×, 없으면 페이지 fallback)를 그리고 «기본과 다름» 문장은 쓰지 않는다. `hidden: true`인 옵션(그 단계에서 뜻이 없는 옵션)은 그리지도 칩으로 보이지도 않고 키는 남는다. **상태:** `usePanelOptions(options)`가 옵션마다 메뉴의 page key 하나(kernel 식별자 규칙 `/^[a-z][a-zA-Z0-9]*$/`, 점 없음, 예 `barsSort`)를 읽고 쓴다. 기본값 = 키 없음이고, 잘못된 값은 기본으로 그리되 고치지 않으며 `rules`를 `usePageKeyRules`에 넘겨 거절한다(§6). 메뉴는 이 키를 `pageKeys`에 선언하고 보통 `hiddenPageKeys`로 숨긴다(공유 링크·저장된 뷰는 숨은 키도 싣는다, kernel §6.4). 저장된 뷰는 선언된 page 키를 그대로 저장하므로(kernel §21.1) 패널 옵션은 자유 형식 `chartOptions` 슬롯에 넣지 않는다 — `chartOptions`는 page 키가 아닌 차트 내부 표시 상태의 자리로 남는다.
- **드릴 단계별 패널 (Decided, [ADR-0165](../adr/0165-workspace-per-step-panels-add-and-pin.md), #2397, #2391, #3356):** 메뉴는 각 단계의 `panels`·`presets`·`initialPreset`을 넘긴다. 단계마다 `persistKey`를 바꾸면 본문을 다시 마운트하고 그 단계의 저장 배치를 읽는다. 한 키를 유지하면 열린 작업 영역이 패널 집합을 맞추고 남은 패널과 배치를 유지한다. 고정 패널처럼 여러 단계에 걸치는 패널은 메뉴가 각 단계의 `panels`에 넣는다(#2398).
- **열린 배치에 더할 패널의 자리 (#3356):** 선택 prop `panelSplits`에 패널 ID별로 `{ before, share }`를 넘기면 패널이 합류할 때 기준 패널 묶음 왼쪽에 그 묶음 너비의 `share`%를 나눈다. 기준 묶음이 없으면 기본 추가 규칙을 쓴다. 이 선언을 패널이 없는 단계에도 유지하면 패널이 자기 묶음의 유일한 탭이고 두 묶음이 같은 가로 분할에 속할 때, 패널이 사라지면 기준 묶음이 그 너비를 돌려받는다. 가로 분할 안의 묶음 순서와 간격은 상관없다. `placement: 'below'`와 `{ below }`를 함께 넘기면 화면 맞춤에서 새 아래 줄의 초기 비율을 정한다. 프리셋과 이미 놓인 패널의 자리는 그대로 쓰고, 비율은 0보다 크고 100보다 작은 유한한 수만 받는다.
- **아래 줄 공유 (#2490):** 패널에 `placement: { row: '줄-id' }`를 선언하면 같은 id의 패널이 주 패널 아래 한 줄에 선언 순서로 나란히 놓인다. 하나만 열리면 줄 전체를 쓴다. 패널을 열거나 닫는 순서에 따라 각각 새 줄이 생기지 않으므로 같은 분석의 결과를 함께 볼 수 있다. 줄 높이와 패널 너비는 같은 작업 영역 선호에 저장하고, 패널이 다시 돌아오면 복원한다. 작업 영역을 열 때 돌아오는 공유 줄에는 기억한 높이를 복원하고 첫 화면의 표시 상한을 적용한다. 열린 작업 영역에서 공유 줄이 돌아오거나 패널 구성이 바뀌면, 이미 기억한 높이를 쓰는 줄은 그 높이를 유지한다. 높이를 새로 정할 때는 기억한 높이를 [최소, 보이는 영역 높이]에 맞춰 적용하고 기억한 값은 그대로 둔다. 보이는 영역 높이를 아직 모르면 처음 잴 때 줄 높이를 정한다. `기본 배치`는 기억한 크기를 지운다. 화면에 남아 있는 패널은 다시 마운트하지 않는다.
- **패널 추가와 고정 (Decided, [ADR-0165](../adr/0165-workspace-per-step-panels-add-and-pin.md), #2398, #2391):** 패널 선언 `placement: 'below'`는 배치가 아직 그 패널을 갖지 않을 때(사용자가 더한 패널, 그 패널을 적지 않은 프리셋·`기본 배치`) 주 패널 묶음의 탭 대신 맨 아래 새 줄(전체 폭)로 연다. 사용자가 이미 놓은 자리는 옮기지 않고, 쌓기 모드의 저장된 줄은 px를 지키며 새 줄은 360px다. `PanelAddMenu`(`+ 패널 추가`)는 메뉴가 준 `PanelAddItem` 목록과 «추가하면 고정» 체크 하나(기본 켬, 눌러도 메뉴는 열린 채)를 그리고 목록에서 고르면 `onAdd(id, pin)`을 부른다. 차트 필드를 전달한 메뉴에는 [차트 선택기](chart.md#16-analysis-chart-contract)가 같은 팝오버에 붙는다. 이미 있는 패널은 «이미 있음», `disabledReason`이 있는 항목은 그 사유와 함께 사용 불가다. 행 오른쪽 클릭 메뉴는 없다. 패널 선언 `pin: { pinned, onToggle }`은 패널 머리에 `<제목> 고정` 누름 버튼(`aria-pressed`, 최대화 중 숨김)을 그린다. **상태:** `usePinnedPanels(pageKey, known)`가 고정 집합을 메뉴의 반복 page key 하나(kernel 식별자 규칙, `pageKeys`·`repeatedPageKeys`, 보통 `hiddenPageKeys`)에 고정한 순서로 쓴다. 기본 = 키 없음, 모르는 id는 무시하되 고치지 않고 `rules`를 `usePageKeyRules`에 넘겨 거절한다(`PageKeyRule.repeated: true`는 반복 키의 모든 값을 검사). 공유 링크와 저장된 뷰는 선언된 page 키로 고정을 싣는다(kernel §6.4, §21.1). 고정된 패널을 다음 단계의 `panels`에 넣는 것은 메뉴다. 선택 prop `toolbarActions`(#2416)는 메뉴의 작업 영역 동작(예: `PanelAddMenu`)을 작업 영역 도구줄 끝, 높이 `⋯` 앞에 오른쪽 정렬로 그린다. 보드처럼 도구줄을 그리지 않는 명령 호스트 안에서는 패널 위 한 줄에 오른쪽 정렬로 그린다.
- `PanelWorkspace.panelAddDrag`를 켜면 `toolbarActions`의 «패널 추가»에서 사용 가능한 행 전체를 끌어 패널 묶음 위나 아래에 놓을 수 있다(#2917 ②). 끄는 동안 목록은 가려지고 놓일 쪽에 기존 Dock 분할 윤곽을 그린다. 좁은 폭·최대화·띄운 패널에는 사유를 표시하며 놓기를 받지 않는다. 끌기는 맞춤(fit)과 쌓기(stack) 모두에서 시작한다. 끄는 동안 스크롤·크기·배치가 바뀌면 미리보기와 놓기 위치가 그 화면을 따른다(#3081). 위치가 바뀌면 다시 끌라는 안내가 나온다. `onAdd(id, pin)`은 클릭과 마찬가지로 호출된다. 같은 업데이트에서 `id`의 패널을 `panels`에 넣는다. 행의 ID와 패널 ID가 다르면 `onAdd`가 실제 패널 ID를 반환한다. 키보드로는 기존대로 추가한 뒤 새 패널의 `⋯`에서 «<제목> 묶음 위로/아래로 옮기기»를 고르면 같은 배치가 저장된다. «종류로 만들기»는 기존 «더하기»로 열고 같은 메뉴에서 옮길 수 있다.
- **패널 추가 범주 (#2744):** `PanelAddItem.category?: { id: string; title: Text }`는 메뉴가 선언하는 평면 범주다. 범주 선언이 하나라도 있으면 «이 메뉴의 패널» 아래 검색 칸과 범주 열을 그린다. 열은 처음 선언된 순서로 배치하고 미선언 항목은 «기타»에 넣는다. 검색은 번역된 패널 이름을 거르며 열 머리에는 남은 항목 수를 표시한다. 빈 열은 숨기고 결과가 없으면 «일치하는 패널이 없습니다.»를 표시한다. 기본값은 사용할 수 없는 행에 한 줄 상태 «사용할 수 없음»을 표시한다. `reasonDisplay="row"`를 주면 행에 `shortDisabledReason` 또는 전체 사유를 표시한다. 전체 사유는 접근성 설명과 미리보기 칸에 둔다. 이미 배치된 행은 «이미 있음»을 표시하며 동작을 제공하지 않는다. 포인터를 올리거나 초점을 준 행의 제목, 사유, `description`은 오른쪽 한 칸에서 본다. 미리보기 동작을 사용하지 않고 가리키거나 초점을 준 행이 없으면 처음 추가할 수 있는 행(없으면 첫 행)을 보인다. `reasonAction`이 반환한 버튼은 목록 다음 Tab 순서에 놓인다. 포인터가 행에서 미리보기 버튼으로 이동하는 동안 사유와 버튼을 유지한다. 다른 행을 가리키거나 목록에서 초점을 옮기거나 키를 누르면 해당 행을 기준으로 다시 표시한다. 버튼을 누르면 팝오버가 닫히고 콜백이 포커스 이동을 맡는다. 선택 필드 `kind`는 행 아이콘과 미리보기 그림의 종류를 정한다. 종류를 선언한 행은 접근성 설명에도 종류 이름을 넣는다. `kind`를 생략해도 제목과 설명을 미리 볼 수 있다. 범주 선언이 없으면 항목 수와 관계없이 기존 목록을 쓴다. «추가하면 고정»과 선택적인 «종류로 만들기»는 목록 아래에 이어진다.
- **리마운트 0:** 프리셋 전환·`기본 배치`·이동·나누기·탭 선택·최대화는 이미 마운트된 패널을 재배치하므로 상태와 조회가 유지된다. 숨긴 패널의 하위 트리는 내려가므로 숨겨도 살아야 하는 상태는 workspace 위에 둔다.
- **도구줄 또는 호스트 명령:** [§12.2](#122-analysis-workspace)의 조건 줄에서는 조회 편집기를 열거나 고정해도 도구줄이 같은 위치에 남는다. 그 밖에 단독이면 프리셋 선택(`SegmentedRadio`)·`숨긴 패널 n`(0이면 꺼짐, 누르면 다시 보기 목록)·`기본 배치` 한 줄이 위에 붙고, 줄 끝(`ml-auto`)에 `⋯`(이름·`title` `높이 방식`)가 높이 방식 메뉴(`화면 맞춤`/`아래로 쌓기`, 아래 "높이 방식")를 연다. 좁은 폭에서는 항목이 꺼지고 이유 줄이 메뉴 안에 보인다. `WorkspaceCommandsHost`(`@ap/components/dock`, 호스트 전용) 안이면 도구줄이 없고 같은 명령이 `useWorkspaceCommands()`로 호스트의 메뉴(보드 칸 메뉴)에 간다. 라디오 명령은 `WorkspaceCommand.group`(없으면 프리셋, `'mode'`는 높이 방식)별로 독립 묶음이 되고 도구줄과 칸 메뉴 모두 묶음마다 하나의 라디오 그룹·체크 하나로 그린다(`radioGroupsOf`). 패널 그룹 띠는 보드의 확정 띠(칩 C)와 같다: 최대화 토글과 `<제목> 동작` `⋯`(최대화·복원, 그룹에 패널 둘 이상이면 나누기, `<제목> 묶음으로 옮기기`, `숨기기` — 기본 패널은 없음). 메뉴 항목 계산은 보드와 공유하는 `dockLayoutMenu`다. 이동·나누기·숨기기·다시 보기를 메뉴로 실행하면 메뉴가 닫힌 뒤 포커스는 옮긴 패널의 탭으로(숨기기는 그 그룹에서 활성이 된 탭, 그룹이 없어졌으면 기본 패널의 탭) 간다. `다시 보기`는 기본 패널을 가리지 않는다: 현재 프리셋에서 같은 그룹이던 패널 중 보이는 것의 그룹(그 그룹이 기본 패널의 그룹이면 기본 패널이 활성으로 남는다) → 없으면 읽기 순서 첫 비기본 그룹 → 그것도 없으면 기본 패널 오른쪽 분할. 보드 칸 메뉴에서는 작업 영역 묶음 위에 `화면 배치` 이름표(항목 아님)가 붙는다.
- **추가 패널 삭제 (#3004, #3466):** 메뉴는 사용자가 더한 패널에만 `PanelWorkspacePanel.onRemove?: () => void`를 둔다. 이 패널의 `⋯`에서 `삭제`를 고르면 작업 영역이 도크에 기억한 자리(`departures`·`marked`·`receivers`·패널별 위치 기억)를 지운 뒤 메뉴 콜백을 불러 현재 구성에서 인스턴스를 뺀다. 패널 본문의 닫기 동작은 `useWorkspacePanelRemove()`로 같은 영구 삭제 경로를 탄다. 이 훅은 늘 `{ remove, blocked }`를 돌려준다. `remove(onRemove?)`는 패널을 영구히 없앤다(`onClick={remove}`; `onRemove`를 선언하지 않은 패널은 콜백을 인자로 넘긴다). `blocked`는 삭제가 막힌 이유(`Text`, 메뉴가 번역한다)이고 `null`이면 삭제된다: 작업 영역 패널 밖에서는 `remove`가 `onRemove`만 부르고 `blocked`는 `null`, 기본 패널에서는 기본 패널이라는 사유, `keep` 패널에서는 `keep.reason`이 들어가고 `remove`는 아무 일도 하지 않는다. 메뉴는 `blocked`가 있으면 닫기 버튼을 비활성화하고 그 사유를 버튼에 연결해(`aria-describedby`) 보여준다. 조회·단계 초기화로 여러 패널을 한꺼번에 영구히 없앨 때는 선택 prop `removedPanels?: { ids: readonly string[]; seq: number } | null`로 알린다(유한한 `seq`가 바뀔 때 현재 `panels`에 없는 비기본 ID의 기억된 자리—현재 범위의 저장 기록 포함—와 최대화·미리 보기를 지우고, 비유한 `seq`와 마운트·`persistenceScope` 전환에서는 무시하며, 이 신호 없이 빠진 패널은 단계 전환 부재로 보고 자리를 유지한다). `숨기기`는 배치만 바꾼다. 기본 패널은 콜백을 무시하고, 메뉴가 처음부터 선언한 패널에는 콜백을 두지 않는다. `keep`이 있으면 `숨기기`와 `삭제`(본문 삭제 포함)를 막고 사유를 표시한다. 삭제 뒤 포커스는 숨기기와 같은 규칙을 따른다.
- **분석 선택 칩 끌어 놓기 (#2917):** 메뉴가 받는 패널에 `PanelWorkspacePanel.analysisSelectionDrop`을 선언한다. `reason?: (chip: AnalysisSelectionChip) => Text | undefined`에서 사유를 반환하면 그 선택을 거부하고, 받으면 `onDrop: (chip: AnalysisSelectionChip) => void`를 호출한다. 끄는 동안 보이는 패널 전체를 테두리로 표시하고, 거부하거나 선언이 없는 패널에는 흐린 배경과 사유 배지를 그린다. 스크롤하거나 배치가 바뀌면 현재 포인터 아래의 패널을 다시 표시한다. 같은 탭 묶음에서는 보이는 패널에 놓인다. 놓는 순간 표시된 대상과 실제 포인터 아래 대상이 다르면 취소하고 라이브 상태 영역에 «놓는 위치가 바뀌었습니다. 다시 끌어 놓으세요.»를 표시한다. Esc, 포인터 취소·캡처 상실, 칩 제거, 창 포커스 이탈 또는 거부된 곳에 놓으면 취소한다. 칩이 남아 있으면 포커스를 돌려준다. 일반 클릭은 칩을 편집한다. 선언한 패널의 ⋯에는 현재 칩마다 `분석 선택 붙잡기 · <차원과 값>` 항목을 둔다. 같은 이름은 출처를 붙여 구분하고, 거부된 칩은 해당 사유를 `aria-describedby`로 연결한 비활성 항목으로 보여 준다. 메뉴와 끌기는 같은 판정·콜백을 쓴다. 붙잡은 결과를 저장할 수 없으면 패널 배지와 메뉴에 같은 사유를 표시한다. 선언한 패널이 없으면 칩과 메뉴는 기존 동작을 따른다. 패널 탭 이동과 나누기는 기존 도크 조작을 쓰고, 붙잡은 값은 메뉴가 [Kernel §21.1](kernel.md#211-저장-단위-decided)에 따라 저장한다.
- **좁은 폭:** `compactBelow`보다 좁으면 `compactPreset` 배치를 메모리에서만 그린다(그 사이 한 변경은 저장하지 않고 넓어지면 저장된 배치로 돌아온다). `compactPreset`이 없으면 한 탭 그룹으로 쌓아 보이기만 한다. 쌓여 보이는 동안 프리셋 선택은 꺼지고(`title`·`aria-describedby`·명령의 `disabled`) 이유 `좁은 폭에서는 한 묶음으로 보입니다`를 보인다. `숨긴 패널`·`기본 배치`는 그대로 쓴다. 패널의 `minWidth`·`minHeight`는 separator의 방향키·Home/End 한계에도 쓰인다(묶음의 한계는 탭 중 가장 큰 값).
- **로컬 선호 (#3548, [ADR-0067 결정 20](../adr/0067-dockview-layout-engine-board-v2.md)):** 새 배치는 `platform:workspace:v2:<userId>:<menuId>:<persistKey>`에 `version: 2`로 저장한다. 범위별 저장 키는 같은 키 끝에 `:scopes`를 붙인다. v1 저장값은 읽지 않으며, 첫 실행은 메뉴가 선언한 기본 배치를 사용한다. 범위별 인덱스에는 최근에 저장한 최대 8개 범위를 유지한다. 요청한 범위의 저장값이 없으면 범위 없는 v2 키를 읽고, 해당 값도 없거나 선택한 v2 값을 읽을 수 없으면 선언 기본 배치를 사용한다. 깨진 값은 읽을 때 메모리에서 고치고 저장소에는 다시 쓰지 않는다. 프리셋 ID가 없거나 올바르지 않으면 선언 기본 ID를 쓰고 복원 가능한 배치와 패널 위치는 유지한다. 행 높이 하나가 유효하지 않으면 높이를 모두 버리고 다시 측정한다. 읽기와 쓰기에 같은 높이 상한 1,000,000px를 적용한다(#3539). 같은 범위를 열어 둔 동안 사용자 편집이 한 번이라도 있었으면 패널 선언 변경으로 달라진 배치 선호도 저장하며, 손대지 않은 범위는 저장소에 쓰지 않는다. 마운트 때와 `persistenceScope`가 바뀔 때 읽고(조회 없음) 편집 300ms 뒤 쓰며 언마운트·`pagehide`에는 아직 쓰지 않은 편집을 즉시 쓴다. 저장소 접근 실패 또는 사용자·메뉴 식별자 부재 시에는 메모리에 둔다. 저장소가 쓰기를 거부하면 그 키의 작업 영역이 화면에 있는 동안 거부된 값을 이 탭의 메모리에만 두고 읽기에 반영하며, 같은 키의 다음 쓰기가 받아들여질 때 함께 저장한다. 메모리에 남은 값은 탭을 새로고침하면 사라진다. 이미 저장된 값과 같은 값은 쓰지 않으며 최근 순서도 바꾸지 않는다. 같은 메뉴·키를 보이는 두 칸은 하나를 공유하고 마지막 쓴 쪽이 이긴다. 최대화·peek·좁은 폭 배치는 메모리에 둔다.
- **범위별 로컬 배치 (#3001):** 플랫폼 안에서 `PanelWorkspace.persistenceScope`를 넘기면 사용자·메뉴·`persistKey` 아래에 배치를 범위별로 저장한다. 범위가 바뀌면 전환을 그린 시점의 저장소에 떠나는 범위의 아직 처리하지 않은 편집만 더해 진입 범위의 배치(숨김·너비·위치·높이 모드)를 읽는다. 저장되었거나 메모리에 보관된 편집, 저장값과 같은 편집은 다시 적용하지 않는다. 그 사이 같은 키의 다른 칸이 쓴 값은 그 뒤에 쓴 것으로 본다. 전환과 같은 화면 갱신에서 편집한 내용도 떠나는 범위에 저장한다. 본문과 패널을 유지한 채 배치를 적용하고, 최대화·peek·좁은 폭 겹침은 처음 상태로 돌린다(#3128). 처음 쓰는 범위와 밀려난 범위는 기존 범위 없는 배치로 시작한다. 한 키에서 최근에 **쓴** 8개 범위를 남기며, 범위별 배치를 쓸 때 `preferredSeen`에는 현재 선언한 패널(숨긴 패널 포함)만 남긴다. HW Time은 한 `persistKey`에서 조회 Scope와 현재 패널 구성의 뷰 ID를 범위로 넘긴다.
- **플랫폼 밖 소비(#1953 경계 4):** `PlatformProvider` 없이 `I18nProvider`만으로 그려진다. 세션 사용자·메뉴 ID 대신 독립 앱이 `persistence?: { key, storage? }`로 저장 식별자와 저장소(Web Storage 모양 `getItem`·`setItem`, 기본 `localStorage`)를 넣고, 넣지 않으면 메모리에만 둔다. 저장과 복원에는 `<key>:v2`만 쓴다. v1 저장값은 읽지 않으며, 첫 실행은 메뉴가 선언한 기본 배치를 사용한다. 이 키에 `persistKey`를 붙이지 않으므로 한 화면의 두 작업 영역은 서로 다른 키를 받고, 한 브라우저를 여럿이 쓰면 앱이 사용자를 키에 넣는다. 키가 바뀌면 다시 마운트해 그 키를 읽고, 같은 키에서 저장소만 바뀌면 다음 쓰기부터 새 저장소를 쓴다(다시 읽지 않음). 읽기·쓰기 시점(마운트 1회, 300ms·언마운트·`pagehide`), try/catch, 상태 모양은 위와 같다. `PlatformProvider` 안에서는 `persistence`를 무시한다 — 이유: 플랫폼 키가 세션 사용자와 라우팅된 메뉴를 담아 한 사람의 배치가 다른 사람에게 보이거나 두 메뉴가 키를 나누는 일을 막으므로 메뉴 prop이 이를 바꾸지 못하게 한다(데이터 무결성). Dockview 엔진·`DockLayoutBase`는 그대로 공유하고, `PlatformDataTable`·Saved View·Global Context는 이 경계에 포함하지 않는다.
- **높이 방식 (Decided, 사용자 2026-10-23, #686 C안, [ADR-0077](../adr/0077-workspace-stack-mode-rows-keep-own-height.md); 기본값 [ADR-0130](../adr/0130-workspace-stack-default-and-declared-stack-layout.md)):** 라디오 묶음 `높이 방식`(`아래로 쌓기` 기본 / `화면 맞춤`)을 도구줄 끝 `⋯` 메뉴와 호스트 `⋯` 메뉴에 둔다. 작업 영역마다 고르고 레이아웃과 함께 저장한다. 모드를 바꿔도 패널은 리마운트되지 않고 조회도 없다.
  - **화면 맞춤:** 위 "높이 채움" 그대로다.
  - **줄 모델(쌓기):** 최상위 레이아웃은 줄의 열이다(루트가 열이 아니면 루트 전체가 한 줄). 줄마다 px 높이를 갖고 페이지가 스크롤된다. 작업 영역의 엔진 상자 높이는 줄 px의 합과 줄 사이 간격(아래 "경계")으로 정한다. 최대화하지 않은 상태에서 1–3줄은 간격 배분을 보정해 각 줄을 계산된 px대로 그린다. 4줄 이상은 Dockview 트랙 반올림으로 계산값과 실제 높이가 다를 수 있다(#3531). 이 작업 영역의 탭을 끄는 동안에만 엔진 상자 아래쪽 72px에 겹쳐 띠(`여기에 놓으면 아래에 새 줄`)를 보이고, 상자 아래가 화면 밖이면 보이는 영역 아래에 붙인다(#2508). 띠는 흐름 높이를 더하지 않아(`-mt` 72px) 띠가 나타나도 엔진 상자·위쪽 콘텐츠·페이지 높이(스크롤바)가 바뀌지 않으며, 끌기가 끝나거나 엔진이 배치를 다시 그리면 사라진다. 줄 px가 원본이고 최상위 비율은 그 투영이다. 쌓기로 들어갈 때 줄 px = `round(비율 × max(화면 맞춤 높이, 줄 수 × 360))`(화면 맞춤 높이 = 맞춤 모드가 레이아웃에 주는 높이, 직접 잰 값 또는 마지막으로 잰 값; 쌓기만 본 적 없으면 보이는 영역 − 도구줄로 가늠). 줄 최소 = `max(200, 줄 안 재귀 최소 + 그룹마다 띠 40px)`, 줄 최대 = 보이는 영역 높이(가장 가까운 스크롤 컨테이너 높이 − 같은 페이지에서 그 위에 고정되는 머리 `[data-page-sticky-header]` 높이 − 접힌 조회 조건 줄 `[data-query-bar][data-query-bar-collapsed]` 높이(Apply 페이지는 이 줄이 머리 밖에서 따로 고정된다, 펼치고 접으면 최대도 따라 바뀐다), 보드 칸에서는 둘 다 없는 칸 본문 높이; `visibleArea.ts`, `--page-sticky-offset`과 같은 합). 줄의 최소가 보이는 영역보다 크면 최소를 지키고 넘친다(예외). 쌓기 진입·`기본 배치`·새 줄·크기 조절은 [최소, 최대]로 맞춘다. 복원할 때는 보이는 영역을 처음 잰 순간의 상한으로 화면에 그릴 높이만 줄인다. 저장값은 화면에 맞춰 보여 줄 뿐 고쳐 쓰지 않는다. 탭 선택 등 다른 편집을 저장해도 원래 높이를 유지하며, 더 높은 화면에서 다시 열면 저장된 줄 높이를 표시한다. 이후 창 크기가 바뀌어도 그려진 고정 줄 높이는 유지한다. 그래서 보이는 영역이 줄어든 뒤의 줄은 최대보다 클 수 있고, 그 줄의 경계는 실제 한계로 `max(줄 최대, 지금 px)`를 쓴다(`aria-valuemax`, End, 끌기 한계가 같다). 줄이기는 언제든 된다. `기본 배치`·프리셋은 쌓기에서도 마지막 화면 맞춤 높이로 줄 px를 다시 정하므로 반복해도 높이가 쌓이지 않는다.
  - **경계:** 최상위 줄마다 그 아래에 `role="separator"`가 있다(마지막 줄 아래 포함). 이름은 줄 사이면 `<위 줄 제목> · <아래 줄 제목> 사이 높이`, 마지막 줄 아래면 `<위 패널 제목> 아래 높이`다. 끌기(포인터)와 키가 그 위 줄만 바꾸고 아래 줄은 px를 지키며 작업 영역이 같은 만큼 늘거나 준다. 방향키 ±24px, Home=최소, End=최대, `aria-valuenow`·`min`·`max`는 px다. 엔진 자체의 최상위 가로 sash는 이 모드에서 비활성이다(줄 사이에서 높이를 주고받지 않음). 줄 안 경계는 오늘처럼 비율·5%다. 끄는 도중 건드리지 않은 줄의 px는 변하지 않는다(높이와 비율을 한 프레임에 적용). 작업 영역 상자는 줄 px의 합에 엔진이 최상위 줄 사이에 두는 간격(테마 gap 6px × (줄 수 − 1))을 더한 높이라서 각 그룹이 자기 px로 그려진다. 엔진의 최상위 sash 비활성은 작업 영역 자신의 격자에만 적용되고 패널 안에 중첩된 레이아웃의 sash는 그대로다.
  - **아래 새 줄:** 마지막 줄 아래 띠에 탭 하나를 놓거나(묶음 전체·다른 작업 영역/보드의 탭·바깥 데이터는 거절) 그룹 `⋯`의 `아래 새 줄로 옮기기`(이미 마지막 줄에 혼자면 숨김)를 쓰면 그 패널이 새 마지막 줄이 된다(높이는 줄의 선호 높이를 선언했으면 그 값, 아니면 360px, 줄 경계 안으로 맞춤 — 아래 "선호 높이와 한 줄 시작"). 줄의 마지막 패널이 나가면(이동·숨김) 줄이 사라지고 다른 줄은 px를 지킨다. 줄은 출신으로 맞춘다: 편집이 만든 줄(새 줄로 옮기기·띠에 놓기·위/아래로 나누기, 엔진 끌기로 그룹 가장자리에 놓아 혼자 선 탭)은 항상 새 줄(선호 높이를 선언했으면 그 높이, 아니면 360px, 줄 경계 안으로 맞춤 — 아래 "선호 높이와 한 줄 시작")이고 살아남은 줄의 px를 가져가지 않으며, 같은 패널 구성이 먼저, 그다음 겹침이 큰 순서로 이어받는다. 띠가 하나이므로 놓는 탭이 끌린 것인 경우 띠는 그 드래그를 소비해 위쪽 레이아웃(보드)이 같은 놓기를 받지 않는다. 다시 보기는 줄을 만들지 않는다(기존 규칙대로 묶음에 붙음).
  - **저장 (#3548, [ADR-0067 결정 20](../adr/0067-dockview-layout-engine-board-v2.md)):** 화면 맞춤은 `layout: { mode: 'fit', root }`를 쓴다. 각 분할의 크기는 양의 상대 정수 가중치이며 한 분할의 합은 최대 2²⁶이다. 퍼센트 입력은 0.0001% 단위로 변환하며 저장된 양의 몫은 최소 1단위를 갖는다. 쌓기는 `layout: { mode: 'stack', rows: [{ node, px? }, …] }`를 쓴다. 줄 순서와 정수 px가 원본이고, 자동 높이 줄과 아직 높이를 정하지 않은 줄은 `px`를 생략한다. 줄 안 분할은 같은 상대 가중치를 쓴다. 편집 후에도 남는 줄은 이어받은 px를 유지하며, 자동 줄에 선호 높이 선언이 적용되는 편집에서 고정 높이로 전환될 때도 직전 자동 배치의 실측값을 이어받는다. `preferredSeen`에는 한 번 적용한 패널별 선호 높이를 기록한다.
  - **좁은 폭:** `compactBelow` 미만(compact 배치 또는 한 묶음 표시)에서는 쌓기가 꺼져 화면 맞춤으로 보이고 페이지 흐름·띠도 없으며 모드 라디오는 이유(`좁은 폭에서는 화면 맞춤으로 보입니다`)와 함께 비활성이다. 저장된 모드와 줄 px는 compact 편집에 덮이지 않고 넓어지면 돌아온다.
  - **페이지:** `PlatformPage layout="fill"`에서 쌓기 작업 영역이 보이는 동안 페이지는 흐름 크기(루트 `min-h-full`, 본문 슬롯은 작업 영역 크기)로 바뀌어 main이 스크롤된다. 머리 접기·얇은 띠는 `layout="fill"` 조건 그대로 켜 둔다(ADR-0075). 연결은 내부 등록 컨텍스트이며(공개 prop 없음) 가장 가까운 페이지가 받고, 작업 영역이 쌓기를 멈추거나 사라지면 고정 fill로 돌아온다. dock 패널은 이 연결의 경계다: 패널 안에서 렌더되는 내용은 바깥 페이지의 등록을 받지 않고(안쪽 `PlatformPage`는 자기 것을 낸다), 패널 안 쌓기 작업 영역은 바깥 fill 페이지의 크기를 바꾸지 못한다. 보드 칸 안에서는 칸 본문(이미 `overflow-auto`)이 스크롤된다.
  - **선호 높이와 한 줄 시작 (#701):** 패널 필드 `preferredHeight`(px)는 본문(40px 띠 아래)이 넘치지 않는 높이다. 줄의 선호 높이는 그룹이 선언 최대 + 띠, 가로로 나뉜 줄이 자식 최대, 세로로 나뉜 줄이 자식 합 + 엔진 gap이고 선언 없는 부분은 자기 최소를 낸다. 줄 안 패널이 하나라도 선언했을 때만 새로 정해지는 줄(쌓기 진입, 프리셋, `기본 배치`, 새 줄)이 그 높이를 [최소, 최대]로 맞춰 쓰고, 선언 없는 줄은 위 공식을 쓴다. 쌓기 줄이 선호 높이보다 낮고 그 줄의 패널에 새 선언이나 더 커진 유효한 선언이 있으면, 저장 배치 복원·재대응이나 열린 작업 영역의 패널 변경에서 한 번 올린다(#2786, #2820). 같은 단계에서 높이를 새로 정한 줄에도 올림을 적용한다. 보이는 영역 높이를 아직 모르면 처음 잴 때까지 올림을 미룬다. 프리셋, `기본 배치`, 쌓기 진입은 배치에 사용한 선호 높이 선언을 적용한 것으로 기록한다. 올림은 1,000,000px 저장 상한을 따르며, 복원한 줄에 새 선호를 처음 적용할 때에도 보이는 영역 높이까지 올린다. 열린 작업 영역에서는 현재 보이는 영역 높이를 올림 상한에도 적용하며 이미 더 높은 줄은 유지한다. 줄 최소가 상한보다 크면 최소를 따른다. 선호 높이로 올린 공유 줄은 같은 ID에 저장된 `sharedRows[id].height`가 있을 때 그 값도 갱신한다. 첫 화면의 표시 높이 상한은 이 값에 영향을 주지 않는다. 선언은 다음 저장 때 `preferredSeen`(패널 id → px)에 함께 기록한다. 사용자가 다시 줄인 높이는 같은 선언으로 다시 열어도 유지된다. 이 올림은 쌓기 줄의 유한한 양수 선언에 적용한다. 최상위 줄이 하나이고 선호 높이 선언이 없으면 360 바닥 없이 `oneRow`(스크롤 컨테이너 높이 − 작업 영역 위 오프셋 − 도구줄과 gap − 본문 아래 패딩)를 쓴다. 처음 재거나 프리셋·`기본 배치`로 정한 자동 채움 줄은 사용자가 줄을 편집할 때까지 보이는 높이와 작업 영역의 위치를 따라가고, 저장할 때 각 줄의 `px`를 생략한다(#2518). `placement: 'below'` 패널을 바로 아래에 열면 두 줄이 보이는 높이(줄 간격 제외)를 반씩 나눈다(팀장 결정, #2518: 아래 패널 선호 높이를 먼저 주면 행렬에 행이 거의 남지 않음). 반으로 나눈 높이가 어느 한 줄의 최소보다 작으면 채움 줄은 보이는 높이를, 아래 줄은 선호 높이(미선언 시 360px)를 지켜 페이지가 길어진다. 사용자가 경계로 바꾼 높이는 이 규칙보다 우선한다. 아래 줄을 닫으면 자동 채움 줄이 다시 영역을 채운다. 아래 패널을 연 채 다시 읽어도(줄 px 없는 저장값의 채움 줄 + 선언된 아래 패널 하나뿐인 줄) 같은 자동 두 줄로 잰다. 자동 채움 줄 아래에서 숨긴 아래 패널을 `숨긴 패널`로 다시 보이면, 붙을 같은 프리셋 그룹이 화면에 없을 때 묶음에 붙지 않고 아래 줄로 돌아온다(위 "다시 보기는 줄을 만들지 않는다"의 예외). 표가 패널을 채우려면 `PlatformDataTable fill`을 쓴다.
  - **최대화:** 단독 작업 영역은 도구줄 아래 보이는 영역 높이(보이는 영역 − 도구줄 − gap), 호스트 안이면 보이는 영역 높이를 상자로 쓴다(줄 px는 바꾸지 않는다). 최대화하면 스크롤 컨테이너가 작업 영역 맨 위를 고정 머리 바로 아래에 두고, 복원(버튼·메뉴·Esc)하면 이전 스크롤 위치로 돌아간다. 최대화 중 아래 띠는 숨는다. 복원 버튼은 화면 안에 있다. 최대화 중 화면 맞춤으로 바뀌면 저장해 둔 위치를 버린다.
  - **포커스와 명령 결과:** 프로그램이 준 포커스(도크 탭·Tab 이동·메뉴 닫힘 뒤 복귀)는 `preventScroll` 뒤 작업 영역의 스크롤 컨테이너만 `nearest`로 고정 머리 높이만큼 비워 두고 맞춘다(엔진 내부 컨테이너는 움직이지 않는다). 스크롤 컨테이너 밖(포털 메뉴, 레일)이나 고정 머리 안 요소는 건드리지 않는다. 쌓기에서는 컨테이너의 `scroll-padding-top`도 고정 머리 높이다. `아래 새 줄로 옮기기`와 띠에 놓은 뒤에는 새 줄의 머리가 고정 머리 아래로 스크롤된다.
  - **끌기:** 줄 경계를 끄는 포인터가 보이는 영역 위·아래 가장자리 48px 안이면 페이지가 스크롤되고 줄은 포인터를 따른다(줄 px = 시작 px + 포인터 이동 + 스크롤 이동). 높이와 비율은 같은 프레임에 적용돼 건드리지 않은 줄의 px는 그대로다. 줄이 더 변하지 않거나 스크롤 한계면 멈추고, 놓기·취소·포인터 캡처 상실·언마운트에서 끝난다. `prefers-reduced-motion`이면 일정한 걸음으로 스크롤한다. 탭을 끄는 동안(`dragstart`부터 `dragend`·`drop`) 아래 띠는 보이는 영역 아래에 붙는다(쌓기에서 레이아웃 루트가 `overflow-clip`이다).
  - **하지 않는 것(백로그):** `패널로 이동` 목록·도구줄 고정(UX-13), 줄이 없어질 때 스크롤 보정(UX-12) — `.planning/backlog.md`.

- **높이 채움:** `PlatformPage layout="fill"`이면 페이지가 컨테이너(본 화면 main, 보드 칸 본문) 높이를 채우고 본문이 머리 아래 남은 높이를 차지하되 최소 520px(그림 300px + 카드 머리)을 지킨다(본문 슬롯 `data-platform-page-fill`은 flex 열이라 `flex-1`인 자식, 예: `DrillLayout fill`이 남은 높이를 받는다. 그 안의 `PlatformDataTable` 행 영역은 기본적으로 `tableFit`이 정하는 상한까지만 커진다. 선택 옵션 `fill`을 주면 부모 flex 영역의 남은 높이를 상한으로 쓰되 이 표가 보이는 동안 페이지 본문은 컨테이너 높이로 묶이고(`min-h-0`) 페이지는 스크롤하지 않는다. 행이 적을 때는 내용만큼만 자란다(명시한 `height` 상한도 유지, [components §15](components.md#15-platform-data-table-contract)). 기본 경로에서 본문의 마지막 자식이 이 슬롯이고 표가 그 안에 있으면 `tableFit`은 슬롯의 늘어난 아래 끝이 아니라 표 아래로 이어지는 내용(페이저·형제·패딩)의 자연 끝을 쓰므로, 상한이 슬롯의 남은 높이를 표 아래 내용으로 세어 줄지 않는다. 표가 슬롯 안에 없는 fill 페이지와 flow 페이지의 상한은 그대로다(보드 칸에 연 fill 페이지도 같은 규칙을 따른다), #690k; 머리가 펼쳐져 뷰포트를 채우면 작업 영역이 찌그러지는 대신 페이지가 스크롤된다 — 머리는 아래 접기로 한 줄이 기본이며, 사용자가 펼치거나 펼침 선호를 복원하거나 잘못된 페이지 키 때문에 처음부터 펼쳐질 때 생긴다; `data-page-layout="fill"`, 기본 `flow`는 그대로). 차트의 채움 높이와 바닥값은 [차트 계약 §16](chart.md#16-analysis-chart-contract)을 따른다. 남는 높이가 모자라면 카드가 커지고 패널 본문이 스크롤된다. 패널 안에서는 카드·차트 제목 `<h2>`가 탭과 겹치므로 시각적으로만 숨긴다(`sr-only`, 접근 이름 유지).

- **머리 한 줄 접기 (Decided, 사용자 2026-10-23, #680 B안, [ADR-0075](../adr/0075-page-head-one-line-fold-thin-outcome-strip.md)):** `layout="fill"` 페이지에 `contextExtension`이나 비지 않은 `contextNotes`가 있으면(게이트 없음) 머리 영역(안내 + 확장)이 접기를 갖는다. [§12.2](#122-analysis-workspace)의 접힌 조회 막대에서는 그 절의 페이지 조건 칩·팝오버로 대신한다. 둘 다 없으면 접기도 빈 줄도 그리지 않고, flow 페이지는 접기 없이 그대로다.
  - **접힌 줄(기본):** 왼쪽부터 `queryBarExtension.appliedPageSummary`의 요약 칩(없을 때만 `pageSummary` — 접힌 줄은 결과 위에 있어 초안 라벨이 결과를 설명하면 안 된다), 그리고 줄어들지 않고 잘리지 않는 `미적용 변경 있음`·`확인 필요 N`·`안내 N`·`펼치기`. 넘치면 칩 목록만 줄어든다. 칩은 항목 단위이고, 줄이 칩보다 좁으면 목록이 가로로 스크롤되되 스크롤바는 숨기고 넘칠 때만 오른쪽 가장자리에 페이드를 보인다 — 가장자리가 마지막 항목을 자를 수 있다. 전체 요약은 `title`이고 펼치기 버튼의 `aria-describedby`가 가리킨다(§13, ADR-0029).
  - **버튼:** 펼치기(보이는 글 `펼치기`, 접근 이름 `페이지 머리 펼치기`, `aria-expanded=false`, `aria-controls` → 머리 내용)와 접기(펼친 상태, 내용 아래 오른쪽 정렬, 보이는 글 `접기`, 접근 이름 `페이지 머리 접기`, `aria-expanded=true`). 누르면 포커스가 반대 토글로 간다.
  - **마운트 유지:** 접어도 머리 내용은 `hidden`으로 마운트돼 같은 id와 소비자 상태가 남는다. 토글은 안내하지 않고, 접힌 동안 요약·미적용·확인 필요 표식이 바뀌면 항상 마운트된 polite 영역이 한 번 안내한다(PageFilterBar와 같은 규칙).
  - **기본·기억:** fill 페이지의 기본은 접힘이고 계정·메뉴별 JSON boolean으로 기억한다([브라우저 선호 키](components.md#15-platform-data-table-contract), #2194). 보드 칸도 같은 접기를 그리고 같은 키를 공유한다.
  - **상태를 숨기지 않는다:** (1) 적용된 버킷·분포 칩은 `appliedPageSummary`로 접힌 줄에 칩으로 보인다. 그 해제(×)는 펼친 뒤에 닿는다. 칩 줄을 두 번 그리지 않는다. (2) 이 메뉴의 `pageKeys` 중 하나라도 초안과 적용이 다르면(`queryDraft.dirty`) `미적용 변경 있음`을 보인다 — 전역 Context 변경은 조회 바가 이미 보인다(`적용 안 된 변경 N개`). 즉시 반영 메뉴는 `dirty`가 비어 표식이 없다. (3) `queryBarExtension.issues`가 비지 않으면(잘못된 페이지 키) 접힌 줄에 `확인 필요 N`을 보이고 저장값과 무관하게 펼친 채 마운트한다(저장값은 덮어쓰지 않는다) — 본문 메시지가 가리키는 `페이지 조건 기본값`이 머리 안에 있기 때문이다. §12.2 조건 줄에서는 같은 `확인 필요 N`이 페이지 조건 손잡이의 이름과 글에 붙고 `페이지 조건 기본값`은 그 편집기 안에 있다 — 초안 검사도 issues를 내므로 편집 중에 줄이 예전 머리로 바뀌지 않게 한다. (4) Data Trust(머리)·조회 바·권한/Scope 게이트는 머리 영역 밖이라 그대로다. 응답 오류는 머리 영역 밖(§19)이다.
  - PageFilterBar의 `collapsible`(자기 접기)은 머리 안에서 그대로 쓴다(두 단계).

- **첫 소비자:** 사이클타임 드릴다운(`CycleTimeDrilldown`)이 `PanelWorkspace`(`persistKey="drilldown"`, 프리셋 `balanced`·`focus`·`column`(`세로`: 추세 / 요약 | 분포 / 느린 실행, 쌓기의 자연스러운 시작))를 쓴다(ADR-0067 3b, ADR-0077). `balanced`는 행 `[추세 68, 열[요약 38, 묶음[분포·느린 실행(분포가 앞) ] 62] 32]`로 추세가 작업 영역 전체 높이와 가장 넓은 폭을 갖고, `focus`는 추세 70 | 나머지 한 묶음 30이다. 엔진이 그룹 컨테이너에 다는 `region`·`aria-label`은 지워 패널 안 카드와 이름이 겹치지 않게 하고 그룹의 탭 패널은 탭 이름으로 읽힌다. 보드 칸 안에서는 도구줄 없이 프리셋·숨긴 패널 다시 보기·`기본 배치`가 칸 `⋯` 메뉴의 내용 그룹과 배치 그룹 사이에 붙는다.

### 12.9 입력 폼 배치

입력 폼은 가운데 한 열을 기본으로 둔다. 주 입력이 긴 선택 목록이면 [`FormLayout`의 요약 슬롯](components.md#formlayout--입력-폼-배치)을 쓴다. 공통 입력을 전체 폭에 먼저 두고, `lg` 이상에서는 아래를 목록과 요약으로 2:1로 나눈다. 목록은 본문과 함께 스크롤되고 요약은 페이지 고정 영역(`--page-sticky-offset`) 아래 16px에 붙는다. `lg` 미만에서는 목록 뒤에 요약을 쌓는다. 요약에는 선택한 항목, 나머지 필드, 동작을 이 순서로 둔다. 카드 폭과 간격·표면은 [DESIGN](../../DESIGN.md#입력-폼-화면)을 따른다.

고정 요약 열의 최대 높이는 페이지 스크롤 영역에서 보이는 높이에서 페이지 고정 영역과 위 여백 `1rem`을 뺀 값이다. 내용이 이 높이를 넘으면 요약 열 안에서 스크롤한다. 권한 요청은 선택 칩 영역의 높이를 240px로 제한하고, 넘는 칩은 그 영역에서 스크롤하거나 Tab으로 이동해 확인한다. 나머지 필드와 제출 버튼은 칩 영역 뒤에 둔다.

긴 목록이 필수 입력이면 목록 위의 짧은 블록에 필드 라벨과 오류를 둔다. 빈 목록을 제출하거나 제출 성공 뒤 목록을 초기화하면 이 블록에 포커스를 옮긴다. 블록의 스크롤 여백은 페이지 고정 영역 높이만큼 둔다. 키보드로 요약 칩을 지우면 다음 해제 버튼으로 포커스를 옮긴다. 다음 버튼이 없으면 이전 버튼, 해제할 칩이 하나도 남지 않으면 요약에 남은 첫 입력에 포커스를 둔다.

---

## 25. Responsive Strategy

이 제품은 Desktop-first다. **MVP는 데스크톱 웹만 지원한다(Decided, 2026-09-27, [05](../overview/roadmap-and-open-questions.md#mvp-지원-환경--데스크톱-웹만-decided-2026-09-27)).** 아래 `< 1024px` 항목은 MVP 이후 과제다.

### ≥ 1440px

Full experience.

### 1024–1439px

- Sidebar collapse — 구현 현황: 1200px 미만은 기본 접힘(사용자가 저장한 선택이 있으면 그 값). 기준은 「사이드바를 편 채로 본문 최소 폭이 지켜지는가」다: 레일 52px + 편 사이드바 240px을 빼도 1200px에서 본문 약 908px이 남는다. 1280px 노트북은 편 채로 시작한다.
- 탭 제목(`document.title`): 셸이 경로가 바뀔 때마다 `<메뉴 이름> — <시스템 이름> · <제품 이름>`으로 쓴다(시스템이 없는 화면은 `<메뉴 이름> · <제품 이름>`). 제품 이름은 호스트 조립이 `AppShell productName`(앱 호스트 옵션 `productName`)으로 넘기는 선택 값이며 없으면 붙이지 않는다. 없는 경로·계약 오류·권한 없음 화면은 자기 머리말 이름을 쓴다. 메뉴는 `document.title`을 직접 쓰지 않는다.
- 페이지 머리의 경로: `<시스템> › <섹션(그룹)> › <부모 메뉴> › …`. 섹션 이름이 바로 앞(시스템) 또는 바로 뒤(부모 메뉴, 없으면 현재 메뉴)의 이름과 같으면 한 번만 적는다(팔레트와 같은 규칙).
- 레일 섹션 버튼: 메뉴가 모두 화면 없는 「예정」인 섹션은 흐리게 그리고 접근 이름·툴팁에 「예정」을 붙인다.
- Secondary panel Drawer 전환은 Candidate; DetailDrawer는 이 폭에서도 §13 고정 슬롯 유지
- Grid column 축소

### < 1024px

조회/간단 관리 중심으로 제한할 수 있다.

복잡한 분석 Workspace를 억지로 모바일 UX로 재설계하지 않는다.
