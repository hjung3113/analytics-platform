### FormLayout — 입력 폼 배치

`@ap/ui`의 `FormLayout({ header?, children, actions, summary? })`을 화면의 `form` 안에 둔다. `header`에는 전체 폭의 제목이나 공통 입력, `children`에는 주 입력을 넣는다. 기본은 **주 입력 → 동작** 순서다. `summary`를 넘기면 주 입력 뒤에 요약 열(`data-form-layout-summary`)을 두고 동작을 그 열 끝에 넣는다. `GroupedSelectionList`가 페이지와 함께 스크롤되면 목록을 감싼 요소에 `--grouped-selection-sticky-top`으로 고정 시작점을 지정할 수 있다(기본 0). 화면이 제출과 검증을 맡는다. [레이아웃 §12.9](../layout/12-09-form-placement.md#129-입력-폼-배치)

