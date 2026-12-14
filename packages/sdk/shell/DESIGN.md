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
- hover는 공유 row-hover, focus는 opaque 2px outline과 offset을 사용한다. hover/selected 안의 작은 필수 글자(‘예정’, Scope 상태·room, 언어)는 secondary 또는 허용 label로 유지한다.
- 접으면 사이드바 전체가 사라지고 레일만 남는다(06 §7). Scope 선택·검증 상태는 페이지 제목 줄의 Scope 칩이 늘 보인다. 칩의 Tooltip과 accessible description은 이름·상태·room을 보존하고 live announcement는 상태 문자열만 전달한다.
- 펼친 사이드바는 즐겨찾기·최근 section과 빈 안내를 유지한다. 빈 안내는 가짜 링크가 아니다.
- 언어 동작의 접근성 이름은 현재 언어와 다음 전환 목적을 함께 전달한다. 번역 범위와 Context 보존은 06 §23을 따른다.

| token | 역할·사용 | 값 출처 |
| --- | --- | --- |
| `detail-panel-width` | 셸 고정 상세 슬롯 폭 | 공유 토큰; 소비 시 fallback·clamp는 06 §7 |

사용하지 않는 overlay 전용 `width-detail-panel`/`w-detail-panel` 확장은 ADR-0013으로 폐기했다. 상세 슬롯은 공유 `--detail-panel-width`를 직접 소비한다. DetailDrawer는 지원 데스크톱에서 고정 슬롯을 유지한다.

stat/pipeline icon은 compact soft chip, navigation 그룹 icon은 unboxed outline을 사용한다.
[Page header, density and analysis composition](../components/src/archetypes/DESIGN.md#layout-and-analysis-composition)
