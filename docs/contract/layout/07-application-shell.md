## 7. Application Shell

Desktop-first를 기본으로 한다.

구조는 기능 AppFrame을 따른다(Decided, [ADR-0011](../../adr/0011-design-direction-feedbackops-shell.md)). 셸은 플랫폼 `@ap/shell`이 그리며 기능 앱 코드를 가져오지 않는다.

셸 배치도(레일·사이드바·페이지 머리·Context 바·콘텐츠 슬롯, 상세가 열린 상태 포함)는 [07 §4](../../design/app-shell.md#4-wireframe-decided-구조-2026-10-04--adr-0011)에 하나만 둔다.

- **레일** (위 → 아래): `시스템 및 플랫폼 메뉴` 전환기(맨 위, §9.1, ADR-0070) → 현재 시스템의 섹션 버튼(그룹 단위, 공간 밖 화면에서는 비어 있음) → 공통 도구(명령 팔레트 §10) → 앱이 주입하는 도구 슬롯(`topBarTools`, ADR-0009 이름 유지), 도움말, 사용자 메뉴(`언어`를 품는다, ADR-0070; `기능 전체` 링크는 없앴다, ADR-0081 결정 6 p2). 공통 도구는 시스템을 바꿔도 같은 자리다. 배치·치수 원본은 [15 §3.2](../../design/multi-workspace-ui.md#32-시스템별-레일-decided-2026-10-19-adr-0042), 방향은 [ADR-0042](../../adr/0042-system-switcher-and-system-owned-rail.md)다.
- **사이드바**: 머리에 공간 이름과 현재 섹션 이름(같으면 한 줄)과 접기. 그 아래 공간의 `scopeControl`(있을 때만), 현재 섹션(그룹)의 메뉴, «내 메뉴»(Kernel §21.2), 공간의 내비 영역(있을 때만), 즐겨찾기·최근이 이어진다(§9). 접으면 사이드바가 사라지고 레일 52px만 남는다(56px 접힘 모드 없음). 레일 섹션 버튼은 현재 섹션이면 사이드바를 접고·펴고, 다른 섹션이면 그 섹션의 첫 열 수 있는 메뉴로 가며 접혀 있으면 편다. 버튼은 `aria-expanded`(현재 섹션이고 펼침일 때 true)와 펼침일 때 `aria-controls="platform-sidebar"`를 가진다. 펼친 사이드바는 본문을 밀어내며 덮지 않는다. 전역 화면의 레일에는 플랫폼 사이드바를 접고 펴는 `홈` 버튼 하나가 있다. `[` 단축키와 머리 접기 버튼, 저장된 접힘 선호(`platform:sidebar-collapsed`)는 그대로다. 미등록 경로·공간 진입 거부의 fallback 사이드바는 레일 섹션 버튼이 없어 접은 뒤에는 `[`로만 다시 연다. 미등록 경로·공간 진입 거부의 fallback 사이드바는 접근 가능한 공간의 모든 그룹을 그대로 그린다.
  메뉴가 `navTree`를 선언하면 고정 메뉴 목록 끝, 그 선언 메뉴가 속한 그룹 안에 제목 있는 `role="group"` 구역을 그린다(업무 시스템·플랫폼 사이드바 모두). 제목은 기존 그룹-title 클래스의 `<p>`이며 섹션 이름이 머리에 있어 기존 그룹 제목을 숨긴 경우에도 보인다. 데이터 노드와 고정 메뉴의 선택 표시는 함께 남는다. 240px 사이드바에서 남은 공간을 쓰는 목록이다(접힌 사이드바에는 `navTree`를 그리지 않는다). 데이터·제한은 [§13 HierarchyNav](../components/13-05-hierarchynav.md#hierarchynav), 선언 검증은 [§5](../kernel/05-04-dynamic-sidebar-hierarchy.md)가 소유한다.
- **상단 바는 없다.** 페이지 머리는 한 줄에 위치·제목·설명·동작을 둔다(§8 슬롯).

Scope는 개념적으로 Global Context에 포함되지만 선택기는 **주 화면 페이지 머리 제목 줄 맨 앞(breadcrumb 앞)의 Scope 칩 하나만** 둔다(옆 화면이 있으면 아래 규칙대로 카드마다 하나). 셸이 `@ap/components`의 `PlatformPageTitleLead` 컨텍스트로 칩을 주입하고 `PlatformPage`가 그린다. 분할 칸(pane)에는 제목 줄이 없어 칩이 없다. 전역 화면, `scopeControl`을 가진 공간(그 컨트롤은 사이드바에 남는다), `scopePresentation: 'hidden'` 공간에는 칩이 없다. 칩은 좁은 머리에서 머리 글자 배지와 펼침 표시까지 줄어든다. Context Bar에 두 번째 Scope 선택기를 만들지 않는다. 예외: 분석 보드([16](../../design/analysis-board.md))에는 업무 시스템 사이드바가 없으므로, 보드 Context 바의 Scope가 **선택된 칸의 Scope이자 그 화면의 유일한 Scope 선택기**다(§6.5, [ADR-0051](../../adr/0051-analysis-board-pane-header-signal-chips-numbered-selection.md)). 구체 셸 배치는 `../design/app-shell.md`를 따른다.

### 옆 화면이 있을 때 (Decided, [ADR-0190](../../adr/0190-tabs-reuse-board-model-with-two-lifetimes.md))

본 화면 옆에 화면 하나를 더 두면 콘텐츠 영역을 카드 둘로 나눈다. 여는 곳은 차트에서 고른 구간의 «옆에 열기»뿐이고 페이지 메뉴에는 두지 않는다.

- **옆에 열기:** 시간 축이나 날짜 축에서 구간을 고르면 [«다음 분석» 줄과 분석 선택 칩의 `⋯`](../chart/16-12-analysis-selection-feed.md#분석-선택-전달-decided-adr-0175)에 나온다. 목록은 분석 보드에 넣을 수 있고 그 사람이 열 수 있는 메뉴다. 이름 아래에 기간을 적용하는 메뉴는 적용할 구간을, 아닌 메뉴는 «구간을 쓰지 않는 화면»을 적는다. 구간은 연 화면의 기간에만 들어간다. 날짜 축의 구간은 양 끝 날을 온전히 포함한다. 적용 기간 밖이거나 날짜로 읽을 수 없는 구간, 보드 칸, 저장된 뷰 미리보기에는 나오지 않는다.
- **너비:** 반씩 시작하고 가운데 경계로 조절한다. 끄는 중에 Escape를 누르면 끌기 전 비율로 돌아간다. 창이 좁아 최소 폭이 비율을 잠시 제한하고 있어도 사용자가 정한 비율이 남는다(분석 보드의 경계도 같다). 조절한 비율은 두 화면이 보이는 동안만 남는다. 한쪽이 보드 칸의 최소 폭보다 좁아지면 위아래로 쌓고 경계를 없앤다. 쌓인 영역의 스크롤바 폭은 이 판단에서 빼지 않는다.
- **사이드바:** 두 화면이 보이는 동안 접힌 채로 시작한다. 이때 펴고 접는 것은 저장된 접힘 선호를 바꾸지 않는다.
- **지금 쓰는 화면:** 포커스나 누름이 마지막으로 있던 카드의 테두리로 표시한다. 새로 연 화면은 포커스를 받는다. 같은 메뉴를 새 구간으로 다시 열 때도 같고, 옆 화면 안에서 조건을 고치는 것은 여는 것이 아니다. 닫으면 포커스가 본 화면으로 돌아간다. 두 화면이 보이는 동안 본 화면의 landmark도 메뉴 이름을 갖는다.
- **머리:** 조회 조건 줄이 있는 페이지는 제목 줄을 없애고 이름과 Scope 칩을 그 줄 앞에, 페이지 `⋯`를 끝에 둔다. 주 동작, Data Trust, 작업 영역 도구, 조회 조건 동작은 `⋯` 안에 있다. 적용하지 않은 조회 조건이 있으면 그 동작은 줄에 남는다. 조건을 글 한 줄로 적는 페이지는 제목 줄을 유지한다. 옆 화면의 제목은 `h2`다.
- **가져온 구간:** 옆 화면의 기간이 열 때 고른 구간인 동안 기간 칩 대신 «선택»과 구간을 적고 지우기 버튼을 둔다. title에 구간을 고른 메뉴와 전체 표기를 적는다. 언제까지 가져온 구간인지는 [§6.5](../kernel/06-06-analysis-context-cell.md)가 정한다.
- **Scope 칩:** 카드마다 그 화면이 속한 공간의 규칙을 따른다. 페이지의 «Scope 선택» 요청은 본 화면의 칩만 답한다. 두 화면일 때 확인된 Scope의 칩은 머리글자 배지를 빼고 그 자리를 이름에 준다. 확인 중이거나 쓸 수 없는 Scope의 아이콘은 남긴다.
- **승인 검토:** 검토가 열려 있는 동안 콘텐츠 영역을 혼자 쓴다. 옆 화면과 거기 쓰던 내용은 숨은 채 남는다.

### Context 바 우선순위 넘침 (Decided, [ADR-0015](../../adr/0015-context-bar-priority-overflow.md))

- 독립 Context 바와 보드 칸의 Context 바는 모든 폭에서 **한 줄 48px**을 유지한다. 본 화면의 live 조건 줄은 [§12.2](12-02-analysis-workspace.md#122-analysis-workspace)를 따른다. 뷰포트가 아닌 바 자체 폭을 측정해 상세 슬롯·사이드바 변화에도 반응하며, 측정용 레이어는 inert·접근성 제외·중복 데이터 조회 없음으로 유지한다. 재측정 조건 등 구현 세부는 [ADR-0015](../../adr/0015-context-bar-priority-overflow.md)를 따른다.
- 독립 Context 바와 보드 칸의 Context 바에서는 기간이 항상 보인다. Context 바는 "전역 Context" 라벨을 region의 접근 이름으로 쓴다(Decided). 날짜 입력과 단축 범위는 모든 폭에서 기간 팝오버에 둔다. 기간 버튼은 축약할 수 있으나 전체 범위를 접근 이름과 title로 제공한다.
- 기간 표기는 `@ap/contracts`의 `formatPeriod(from, to, lang)` 하나다(`YYYY-MM-DD → YYYY-MM-DD (7일)`, 영어는 `7d`, 열린 끝은 `—`이고 길이 생략). 각 끝은 `formatWallClock`의 날짜 부분과 같은 `YYYY-MM-DD`로 연도를 항상 적어 다른 해의 같은 달·날짜가 같게 읽히지 않는다(#4386). 날짜 단위 구간의 요약과 편집기는 Kernel §6.3의 포함 종료일을 쓴다. 고른 구간처럼 시각까지 알아야 하는 곳은 `formatExactPeriod`를 쓴다(`YYYY-MM-DD 07:00~22:00`, 하루 단위면 `formatPeriod`와 같다). Context 바 기간 버튼의 글자·접근 이름·title과 `querySummaryItems`의 기간 항목이 이 표기를 쓴다.
- 기간 다음에 [대상 단추](../kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)를 둔다([ADR-0164](../../adr/0164-target-picker-dialog-and-custom-groups.md)). 적용 가능한 공정·Line·PRC 그룹·Condition·Selection은 이 단추 하나로 편집한다. 이어서 참조만·미지원 전달값을 `roomNames → line → prcGroup → condition → selection → lot → ppid → recipe → metric` 순서로 남기며 뒤쪽부터 하나의 넘침 팝오버로 옮긴다. 예외인 참조만·미지원 capability만 배지로 표시하고 적용 상태 배지는 생략한다. 넘침에서도 같은 대상 대화창을 열며 편집 중 위치가 바뀌어도 초안을 유지한다.
- 넘침 버튼은 `조건 N개 더` / `N more`다. 숨은 키 중 기본값이 아닌 값이 M개 있으면 ` · M개 적용 중` / ` · M applied`를 붙이고 M=0이면 생략한다. 명시적 빈 선택은 기본값과 다르므로 센다.
- 좁을 때 링크 복사·초기화는 아이콘만 보이고 접근 이름과 title을 유지한다. 편집·초기화·링크·URL·권한·미지원 보존 의미는 §6을 그대로 따른다.

### Baseline (Decided)

```text
Rail                 52px   (--rail-width)
Sidebar expanded    240px   (--sidebar-width)
Sidebar collapsed      0px   (사이드바 없음, 레일만)
Detail slot         440px   (--detail-panel-width; 미제공 시 440px, 360–520px clamp; 비어 있으면 0)
Top header           없음
Page header          50px   (--toolbar-height)
Standalone/pane Context bar  48px
Content padding      기능 PageShell 기준 (좌우 32px / 위 28px / 아래 36px); PlatformPage 페이지는 기본 밀도 compact 16/12/16px(§12)
Section gap          24px
Component gap        12~16px
```

치수 값의 단일 원본은 `packages/sdk/ui/src/styles/tokens.css`의 레이아웃 토큰이다. 셸은 이 토큰과 같은 값을 쓴다(페이지 머리 50px·독립 및 보드 칸 Context 바 48px는 코드 리터럴). DESIGN은 [셸 시각 보완](../../../packages/sdk/shell/DESIGN.md#shell-visual-rules)만 소유하며 이 Baseline을 재정의하지 않는다.

50px 페이지 머리와 live 모드 Context Bar는 스크롤되는 main 안에서 하나의 sticky 래퍼로 유지한다. Apply 모드는 페이지 머리만 이 래퍼에 두며 조회 영역이 sticky이면 머리 바로 아래에 둔다. Sticky offset에는 머리와 조회 영역의 높이를 더한다. 분석 작업 영역과 live 화면의 40px 조건 줄 및 고정 편집기 배치는 [§12.2](12-02-analysis-workspace.md#122-analysis-workspace)를 따른다. 본문은 기능 `PageShell`의 여백을 사용하며 분석 페이지에 폭 제한은 추가하지 않는다.

페이지 머리는 한 줄을 유지한다. 머리 폭이 줄면 설명 → 제목 말줄임(최소 폭 유지) → Data Trust 문제명 → 로직 버전 혼재 배지 → 잠정 배지 순으로 필요한 만큼 접는다. 폭이 다시 늘면 여유를 두고 역순으로 펼쳐 경계에서 접고 펼치기를 반복하지 않게 한다. 자리가 없는 이동 경로는 숨긴다. 주 동작은 그대로 두고 보조 동작은 ⋯ 팝오버의 이름 있는 동작 그룹에 둔다.

1280px 이상에서는 상세 패널을 열어도 가로 스크롤 없이 주 동작에 닿는다. 모든 단계를 접어도 자리가 모자랄 때(예: 1024px + 펼친 사이드바 + 상세 패널)만 머리를 가로로 스크롤한다. 스크롤바를 표시하고 Tab으로 고른 동작은 보이는 범위로 옮긴다. [페이지 머리 넘침 시각 규칙](../../../packages/sdk/components/src/archetypes/DESIGN.md#page-header-overflow) · [ADR-0035](../../adr/0035-page-header-yield-order.md)

분석 페이지에는 임의의 좁은 `max-width`를 적용하지 않는다.

---

