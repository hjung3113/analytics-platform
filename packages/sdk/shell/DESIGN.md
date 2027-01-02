# Shell design rules

[Shared platform design](../../../DESIGN.md)

그룹 제목은 탐색 영역의 section label로 기존 대문자 표기를 쓴다.

### Navigation states

| Family | Hover / pressed / selected | Focus / disabled / busy |
| --- | --- | --- |
| Navigation | 공유 hover/selected + 현재 위치 막대/weight | 이름·aria-current·focus 유지; 권한 visibility는 Registry 소유 |

optional breadcrumb는 nested page의 ancestor link와 current page를 구별하고 Context를 보존한다.

## Shell visual rules

셸 구조·치수·본문 여백·gap·sticky 배치의 원본은 [06 §7 Baseline](../../../docs/contract/layout/07-application-shell.md#7-application-shell)과 [07 §4](../../../docs/design/app-shell.md)다. 이 문서는 아래 시각 보완만 소유하며 구조 값을 다시 정의하지 않는다.

- B안 Context 바는 적용 배지를 생략하고 참조/미지원 capability만 배지로 표시한다. control 표면은 유지한다. 넘침 버튼은 숨은 조건을 대신하는 Context 칩이라 이웃 칩과 같은 칩 모양(플랫폼 확장, `packages/sdk/shell/src/context/contextChip.ts`)을 쓰며 숨은 조건 수와 적용 수를 표시하고, 축약된 기간·아이콘 동작은 전체 접근 이름과 title을 제공한다(06 §7, ADR-0015).
- 상세 슬롯은 공유 `surface-detail` 표면과 왼쪽 1px `border-subtle` 구분선으로 본문과 나눈다. 셸 전체 높이를 쓰고 그림자·scrim은 없다. 내부 상세 탭 내용은 독립 스크롤하며 폭은 06 §7 Baseline을 소비한다(ADR-0013).<a name="rule-detail-slot-chrome"></a><!-- cite: 셸 전체 높이를 쓰고 그림자·scrim은 없다 -->
- 공유 `surface-sidebar` 위에 Registry 그룹을 **section label**로 표시한다. 활성 탐색 제목에 `text-disabled`를 쓰지 않는다. 주 메뉴 navigation과 즐겨찾기/최근 section을 구별한다.
- 현재 메뉴/공간은 공유 selected 표면 + text weight + **2px accent 막대**로 구별한다. `aria-current`를 유지하고 hover가 막대를 지우지 않는다. 보조 즐겨찾기/최근 링크에 현재 위치 표식을 중복하지 않는다.
- 탭 선택은 2px `accent-primary` 아래 막대 + `font-semibold`, 비선택은 `text-secondary`, 목록 기준선은 1px `border-subtle`로 표시한다(ADR-0023 개정, #340). `overflow="menu"`의 `더보기` 버튼도 숨은 탭이 선택됐을 때 같은 막대와 `font-semibold`를 쓴다(#1190).<a name="rule-tab-selection"></a><!-- cite: 탭 선택은 2px `accent-primary` 아래 막대 -->
- 한 탭에 화면이 둘 이상 보이면 바닥은 `surface-pane-floor`, 화면 카드의 테두리는 `border-pane`, 카드 사이 손잡이는 `border-control`이다. 바닥이 카드 본문의 `surface-canvas`보다 어두워야 화면끼리 나뉘어 보인다. 지금 쓰는 화면은 2px `accent-primary`로 표시한다. 두 번째 1px은 테두리 바깥의 링이라 화면을 옮겨 다녀도 안의 내용이 움직이지 않는다. 모든 화면 카드가 `SPLIT_CARD` 한 규칙과 `data-working`을 쓰고 부르는 쪽은 색을 더하지 않는다. 카드는 Tab으로 들어가는 자리가 아니며, 화면을 열고 닫을 때 카드가 초점을 받으면 이 표시가 늘 함께 켜지므로 초점 테두리를 겹쳐 그리지 않는다. 강제 색상 모드에서는 링이 사라지므로 `forced-active-outline`이 대신 표시한다. 탭으로 묶인 칸은 같은 테두리와 표시를 칸 전체에 그린다. 혼자 있는 칸은 탭 줄 없이 머리 왼쪽에 손잡이만 보이고, 손잡이가 포커스 테두리를 그린다. 탭을 끄는 동안 놓을 자리는 카드 위에 보인다. 화면이 하나면 바닥도 테두리도 없다(#4523).
- 첫 카드의 ×와 옆 카드의 ×는 같은 버튼을 쓴다. 첫 카드의 버튼은 본문 위에 고정하고, 머리의 끝에 버튼 폭을 비워 «더보기»와 최대화를 가리지 않는다. [첫 화면 닫기](../../../docs/contract/layout/07-side-screen.md)
- hover는 공유 row-hover, focus는 opaque 2px outline과 offset을 사용한다. hover/selected 안의 작은 필수 글자(‘예정’, Scope 상태·room)는 secondary 또는 허용 label로 유지한다.
- 접으면 사이드바 전체가 사라지고 레일만 남는다(06 §7). Scope 선택·검증 상태는 페이지 제목 줄의 Scope 칩이 늘 보인다. 칩의 Tooltip과 accessible description은 이름·상태·room을 보존하고 live announcement는 상태 문자열만 전달한다.
- 즐겨찾기가 생기면 펼친 사이드바에 그 구역을 보인다. 최근 방문은 빈 안내를 유지한다.
- 탭의 `⋯` 자리는 늘 확보한다. 포인터를 올리거나 포커스를 받으면 보이고, hover가 없는 화면에서는 활성 탭에 보인다.
- «이 조건을 모든 칸에 적용»의 날짜는 메뉴 행 오른쪽에 보조 글자로 표시하고, 길면 줄을 바꿔 모두 읽을 수 있게 한다.
- 언어는 개인 설정 창의 radio 묶음에서 고른다. 각 언어 이름은 그 언어로 쓰고, 켜진 radio가 현재 언어를 알린다. 번역 범위와 Context 보존은 06 §23을 따른다.

| token | 역할·사용 | 값 출처 |
| --- | --- | --- |
| `detail-panel-width` | 셸 고정 상세 슬롯 폭 | 공유 토큰; 소비 시 fallback·clamp는 06 §7 |

사용하지 않는 overlay 전용 `width-detail-panel`/`w-detail-panel` 확장은 ADR-0013으로 폐기했다. 상세 슬롯은 공유 `--detail-panel-width`를 직접 소비한다. DetailDrawer는 지원 데스크톱에서 고정 슬롯을 유지한다.

stat/pipeline icon은 compact soft chip, navigation 그룹 icon은 unboxed outline을 사용한다.
[Page header, density and analysis composition](../components/src/archetypes/DESIGN.md#layout-and-analysis-composition)

## Personal settings window

- 개인 설정 창은 보던 화면 전체를 덮는다. 왼쪽 416px 열에 항목, 오른쪽에 미리보기를 둔다. 두 열은 따로 스크롤한다(#4648).
- 항목 한 개는 이름, 설명 한 줄, 고르는 자리 순서다. 기본값과 다르면 이름 줄 오른쪽에 «바꿈»과 «기본값으로»가 나온다.
- 저장 실패와 거절한 색·파일의 이유는 그 항목 안에 `text-danger-label` 글자와 아이콘으로 쓴다. 보이는 영역 밖에 나오면 열을 그만큼 스크롤한다. 테마 저장 실패는 저장하지 못한 테마의 이름을 말하고, 거절한 색의 이유는 다음에 할 일까지 말한다.
- 항목이 보이고 있는 저장 실패는 알림(toast)으로 다시 말하지 않는다. 실패가 남은 채 창을 닫으면 커널이 같은 결과의 실패를 알림 하나로 묶어 항목 이름을 쉼표로 이어 올리고, 그때 창 밖 설정도 저장되지 않은 채 남아 있으면 끝에 «다른 설정»을 붙인다. 떠 있는 동안 언어를 바꾸면 본문과 항목 이름 목록도 함께 바뀐다. 다시 저장하는 중에 창을 닫으면 저장에 성공할 때는 알리지 않고, 실패할 때만 항목 이름을 넣어 한 번 알린다. 창에서 고르지 않은 값의 실패는 창이 열려 있어도 알림으로 말하되, 배경에서 기록하는 최근 방문(`recents`) 실패는 항목이 실패를 알리고 있는 동안 별도 알림을 올리거나 «다른 설정»에 덧붙이지 않는다(#4783).
- 테마 카드의 작은 화면은 `data-theme-scope`로 제 색을 보인다. 고른 카드는 2px `accent-primary` 테두리와 켜진 radio로 구별한다.
- «차트 조작»은 «일반»의 «움직임» 아래 한 줄이다. 쓰는 묶음, 바꾼 키 수와 «바꾸기»를 보인다. 계정이 있고 `chartKeys: true`를 선언한 메뉴를 열 수 있을 때만 나온다([차트 조작 목록](../../../docs/contract/chart/16-16-chart-actions-and-keys.md), #4934).
- «바꾸기»를 누르면 왼쪽 열이 «모든 설정»으로 시작하는 조작 목록으로, 오른쪽이 합성 값을 넣은 실제 시간선 «써 보기»로 바뀐다. 다른 항목은 가린 채 남겨 저장 실패 안내를 잃지 않는다. 열면 초점은 «모든 설정», 돌아오면 «바꾸기»로 간다.
- 누를 키를 기다리는 일과 바꿀지 묻는 일은 목록 전체에서 한 번에 하나다. 끝나면 초점은 그 줄의 «바꾸기»에 남는다. 저장 실패나 다른 탭의 변경으로 초점이 있던 버튼이 없어지거나 꺼져도 그 줄의 «바꾸기»로, «모두 기본값으로»였으면 묶음으로 간다. 사람이 이미 옮긴 초점은 건드리지 않는다.
- 목록이 열렸을 때 Esc는 한 번에 하나씩 끝낸다. ⓘ 도움말과 키를 고르는 메뉴는 열려 있으면 먼저 닫힌다. 도구 줄 단추의 이름표는 같은 Esc에 함께 닫힌다. 창이 받은 Esc의 차례는 이렇다: 기다리는 키나 물음 → «써 보기»의 끌기 → 초점이 시간선에 있을 때 고른 막대나 키보드 자리 → 목록 → 창. 시간선 안의 버튼에 있는 초점도 시간선에 있는 것으로 본다. 누르고 있는 Esc의 반복은 창 전체에서 아무 일도 하지 않고, 그 Esc로 창이 닫혔으면 뒤 화면에도 닿지 않는다.
- 미리보기는 실제 표·버튼·차트에 합성 값을 넣어 그린다. 거기서 고른 행은 덮인 화면에 전해지지 않는다.
- 창이 열리면 명령 팔레트는 닫힌다. 덮인 화면의 알림(toast)은 창 아래에 놓이고, 이동 확인 창은 창 위에 뜬다.
- 창 내용을 받지 못하면 창 안에서 `StateMessage`(`tone="danger"`)로 이유와 «페이지 새로고침»을 보이고, 새로고침하면 저장하지 않은 작업이 사라진다고 먼저 알린다. «돌아가기»는 그대로 쓸 수 있다.
- **알려진 한계:** 두 탭에서 테마를 바꾸거나, 파일을 적용하는 저장이 실패하는 사이에 다른 테마를 고르면 예전 차트 색이 함께 저장될 수 있다. 차트 색을 아직 화면에 쓰지 않아 받아들인 한계이며, 차트 색을 화면에 쓰기 전에 해결한다.
- **알려진 한계:** 색을 끌어 고르는 동안 앞서 고른 테마의 저장이 실패하면, 끌던 색은 저장하지 않고 버린다. 실패 안내가 보이고 색은 다시 고를 수 있다. 남겨 두면 다른 탭에서 저장한 테마를 덮을 수 있어 버리는 쪽을 골랐다.
- **알려진 한계:** 새로고침이나 브라우저 주소창으로 새 문서를 열면 다른 알림과 마찬가지로 넘겨받은 실패 알림도 사라진다. 새로고침하면 마지막으로 저장한 값으로 돌아간다는 점은 항목 옆 안내가 먼저 말한다.
- **알려진 한계:** 응답이 끊겨 저장 여부를 알 수 없는 쓰기도 저장 실패로 알리므로 서버에는 이미 저장됐을 수 있다. 모든 계정 설정에 공통인 동작이며, 구분이 필요한 설정이 생길 때 다룬다.
