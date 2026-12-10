### 채움 높이 (`fillMin`)

`size="fill"`의 측정 전 기본 높이는 320px이다. 측정 전 TopN 막대는 `max(120, 행 수 × 28 + 24)`px를 쓴다. 측정 뒤 `AnalysisChart`는 컨테이너의 남은 높이를 쓰며, `full`·`minimal` 크롬은 320px을 바닥으로 둔다. `standard` 도넛은 아래 [도넛 높이 맞춤](16-05-interaction-by-chart-type.md#종류별-상호작용)을 따른다.

`AnalysisChartFrame`의 선택 `fillMin`은 측정 전 높이와 측정 뒤 그림 상자의 바닥을 지정한다. 160px보다 작은 값은 축과 라벨의 가독성을 위해 160px로 올리고 개발 중 경고한다. 값을 생략하면 `full`·`minimal`의 바닥은 320px, `standard`의 측정 뒤 바닥은 160px이다. `standard` Frame은 측정 뒤 요약·주석 행을 제외한 남은 높이에 맞추되 이 바닥을 지킨다(#2869).

