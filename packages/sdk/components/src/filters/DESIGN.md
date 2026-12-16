# Filters design rules

[Shared platform design](../../../../../DESIGN.md)

### Search and filter states

| Family | Hover / pressed / selected | Focus / disabled / busy |
| --- | --- | --- |
| Search/filter | border-control, 입력 secondary/primary; error label+aria-invalid | read-only/disabled 구별, refresh 때 draft 보존 |

## Reference component bindings

기존 time-control 소비자 링크를 유지하기 위한 절이다. reference recipe는 동작 원본을 재정의하지 않는다.

### Filter bar

Apply-mode QueryBar follows the delegated #553 B groups with C collapsed summary ([06 §11](../../../../../docs/contract/kernel/11-00-global-context-bar.md#11-global-context-bar)). Main editors wrap whole semantic groups; controls and actions remain reachable. Board keeps its 48px row and uses an anchored, viewport-bounded scrolling editor. Full draft/applied values remain accessible beyond the compact summary. The result strip belongs below the normal header, or inside pane content without a duplicate title/header. PageFilterBar draft presentation has no second Apply. Live-mode overflow and immediate behavior below remain unchanged.

전역 기간은 Context bar의 동일한 control 하나다. page-owned 검색·stage/status filter는 content toolbar에 두고 전역 Context를 보존한다. 적용된 조건은 보이며 persistent accessible label을 제공한다. page-owned toolbar는 폭이 부족하면 wrap하고 active filter를 숨기지 않는다. 전역 Context 바는 [06 §7](../../../../../docs/contract/layout/07-application-shell.md#7-application-shell)의 우선순위 넘침을 소비하며 한 줄을 유지한다. 입력/검색 문구가 sunken이면 secondary를 사용한다.

#54의 PageFilterBar B안은 card 표면과 `border-subtle` 경계를 쓰며, 보이는 label을 각 control 위에 둔다. 필드는 한 행에서 시작해 폭이 부족하면 모두 보이도록 줄바꿈한다. `@ap/ui` Input과 Select는 공유 기본 표면·문구·크기(40px)를 쓰고 높이를 덮어쓰지 않으며 경계만 `border-control`로 둔다(접근성 예외, [ADR-0023](../../../../../docs/adr/0023-feedbackops-primitive-shapes-and-sizes.md), [ADR-0037](../../../../../docs/adr/0037-table-filter-consistency.md)). 검색 필드의 아이콘 자리 왼쪽 여백은 이유를 단 예외로 둔다(공유와 같은 처리). Search 아이콘은 검색 필드에만 두며 정확 일치 텍스트와 시각 입력에는 붙이지 않는다. 초기화·적용은 소비 화면이 actions 슬롯에 제공한다. 관리 화면의 `적용`은 바뀐 필드 수를 `적용 (n)`으로 보이고 변경이 없으면 꺼지며, 접힌 필터 버튼은 미적용 변경을 `미적용 n` 글로 표시한다.<a name="rule-filter-label-placement"></a><!-- cite: 보이는 label을 각 control 위에 둔다 --><a name="rule-filter-input-primitives"></a><!-- cite: Input과 Select는 공유 기본 표면 -->

접기(ADR-0029)는 opt-in이며, 접힌 줄은 chevron·`필터`·필드명/값 요약을 담은 secondary 버튼 하나와 오른쪽 독립 초기화다. 요약은 한 줄이 기본이지만 폭이 부족하면 `필드명 값` 항목 단위로 줄바꿈하되 요약은 왼쪽 정렬을 유지하고 구분점 `·`은 다음 항목 앞이 아니라 앞 항목 끝에 붙이며, 긴 값은 단어 내부에서라도 줄바꿈한다 — 말줄임·`+n`·title 전용 치환으로 조건을 숨기지 않는다. 펼친 입력 줄 끝의 `⌃ 접기`는 그 줄 actions 버튼과 같은 크기·variant를 쓰며, 미적용 변경이 있으면 요약 끝에 `미적용 변경 있음`을 함께 보인다.

Live 기간 preset은 `1일 / 7일 / 사용자 지정`; Apply 조회 바의 달력·기간 preset은 06 §6.3을 따른다. rolling wall-clock Δ와 `[from,to)` 물질화는 [06 시간 계약](../../../../../docs/contract/kernel/06-04-time-contract.md#ctx-time)을 따른다. screenshot의 기간 preset을 제품 의미로 복사하지 않는다. segment는 이름 있는 single-select/radio+selected 표식, custom picker는 Apply 때 반영하고 Cancel/Escape는 기존 구간을 보존한다. 현재 적용 구간과 draft를 구별하고 browser now로 기본값을 새로 만들지 않는다. 최초 기본 Δ·shift/business-day는 원본의 Open 상태를 따른다.

### Page condition layer — Candidate (#2339)

선언형 페이지 조건은 기존 요약 자리에 범주당 칩 하나(`라벨: 값`)를 두고 항목 단위로 줄바꿈한다. 생략·`+n`·말줄임을 쓰지 않는다. 칩의 ×와 「모두 지우기」를 구별한다. 본문 시작 가장자리의 레이어는 [`--page-condition-layer-width`](../../../ui/src/styles/tokens.css) 너비를 쓰며 좁은 보드 칸에서는 칸 폭 이하로 제한한다. `surface-card`·`border-subtle`·공유 `shadow-xl`로 콘텐츠 위의 떠 있는 표면을 표시하고 scrim은 두지 않는다. 제목/읽기 전용 Context 요약과 footer는 고정하고 범주 편집기 안에 스크롤 하나를 둔다. 포커스 링·명시적 닫기·비활성 사유는 기존 primitive를 따른다. 배치/쌓임과 키보드 규칙의 원본은 [Layout §8](../../../../../docs/contract/layout/08-00-shell-slots.md#8-shell-slots)·[Components §13](../../../../../docs/contract/components/13-01-page-condition-layer.md#13-shared-component-layers)이다. 소유자가 캡처로 확인하기 전 Candidate다.

[Page condition layer width](../../../ui/src/styles/tokens.css)
[Management table filters](../table/DESIGN.md#tables) · [Shell Context chrome](../../../shell/DESIGN.md#shell-visual-rules)
