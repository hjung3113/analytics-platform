# SDK TopN·Lane 차트

`@ap/components`는 `AnalysisChart`의 `TopNBarSpec`과 독립 `LaneTimeline`을 공개한다([ADR-0064](../../../../docs/adr/0064-topn-bar-and-lane-timeline.md), [06 §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)). 두 부품은 플랫폼의 `I18nProvider` 아래에 놓는다. `AnalysisChart`도 `PlatformProvider` 없이 `I18nProvider`만으로 그려진다(#1953 B). 플랫폼 밖에서는 `exportActions: { exportAllowed: true }`일 때 CSV와 선언된 이미지 동작을 표시한다. Frame과 Top N은 내보내기 팝오버에 모으며, 플랫폼 안에서는 메뉴 `features.export`가 표시 여부를 결정한다. `AnalysisChartFrame`은 `PlatformProvider` 없이도 순수 차트 동작을 쓴다(아래 «플랫폼 밖의 Chart Frame»).

## Chrome

`AnalysisChartFrame`·`AnalysisChart`는 선택 `chrome?: 'full' | 'standard' | 'minimal'`을 받는다. 명시값이 우선하며 생략하면 카드·보드 pane은 기존 `full`, 작업 영역 패널은 `standard`다. 수준별 동작은 [차트 계약 §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)을 따른다. `ChartChrome`·`ChartChromeOptions` 타입도 공개한다.

`standard`에서는 메뉴가 다음 선택 prop을 패널마다 선언한다. `full`·`minimal`에서는 무시한다. URL은 SDK가 읽지 않는다.

| Prop | 기본값 | 동작 |
| --- | --- | --- |
| `legendPlacement?: 'top' \| 'bottom' \| 'side'` | `top` | 플롯 위/아래 가로 줄(좁으면 줄바꿈, 최대 80px. 낮은 패널에서는 한 줄까지 줄고 나머지는 «+N»에서 연다) 또는 오른쪽 세로 목록 |
| `toolsReveal?: 'always' \| 'hover'` | `always` | 상시 표시 또는 차트 hover/focus-within 때 표시. 키보드·AT 접근을 유지하며 더보기가 열려 있는 동안에도 표시. 카드 안에 도구 줄을 두는 Frame에서 `headingInToolbar`를 켜거나 `toolbarStart`를 주면 도구 줄은 상시 표시 |
| `legendCaption?: ReactNode` | 없음 | 위/아래 범례 줄 끝, 오른쪽 범례 목록 아래에 캡션 표시 |

카드 안 도구 줄에서 `headingInToolbar`는 제목을 도구 줄에, `toolbarStart`는 패널 설정 같은 컨트롤을 도구 앞에 놓는다. 도킹 머리의 설정과 도구 표시 방식은 [차트 계약 §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)을 따른다. `extraActions`는 `full`에서도 더보기에 놓인다. 지점 선택·추가는 더보기에서 할 수 있다. `full`에서 드릴·지점 동작·상태·세로 경계를 제공하면 지점 선택기는 도구 줄 아래에 있다. `pointClickHint`는 소스 호환용이며 SDK가 가능한 조작을 안내한다.

## Chart Frame

`fillMin?: number`는 `size="fill"`에서 그림의 최소 높이를 정한다. 160px보다 작은 값은 160px로 올린다. 생략하면 `full`·`minimal`은 320px을 쓰고, `standard`는 최소 높이 없이 패널에 맞춘다. 이때 패널이 낮으면 안내, «선택 없음», 범례 순으로 자리를 줄인다. `standard`에서 `fillMin`을 적으면 그 높이와 둘레의 글자를 모두 지키고 패널이 스크롤한다. 자세한 규칙은 [채움 높이](../../../../docs/contract/chart/16-03-fill-height.md)가 소유한다.

`AnalysisChartFrame`의 `horizontal.emptyCategoryLabel`(가로 범주 막대의 빈 행 문구) 규칙은 [차트 계약 §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)이 소유한다.

지점의 «나누기»와 나누기 기준 선택에 page 키를 함께 쓰려면 `nextAnalysisPointDrill.options(value)`에서 `{ page }`를 돌려준다. 경로 바는 `DrillLayout` 또는 `DrillPath`의 `stepOptions(trail)`에서 같은 옵션을 받는다. [단계 쓰기와 복원 규칙](../../../../docs/contract/kernel/06-05-navigation-and-restore.md)은 Kernel이 소유한다.

## TopN

```tsx
import { AnalysisChart, type TopNBarSpec } from '@ap/components';

const spec: TopNBarSpec = {
  kind: 'topNBar',
  items: [
    { id: 'a', label: 'Alpha', value: 12, colorToken: 'chart-series-1' },
    { id: 'b', label: 'Beta', value: 0, colorToken: 'chart-series-2' },
  ],
  topN: 8,
  defaultExpanded: true,
  legend: [{ label: 'Group A', colorToken: 'chart-series-1' }],
  onItemClick: id => showDetails(id),
};
<AnalysisChart chartId="rank" title="Ranking" unit="count" spec={spec} />;
```

`items: TopNBarItem[]`는 소비자가 집계한 전체 목록이다. SDK는 입력을 바꾸지 않고 값 내림차순으로 안정 정렬한다. `expanded`/`onExpandedChange`로 펼침을 제어하거나 `defaultExpanded`(기본 false)를 사용한다. 빈 프레임까지 숨기려면 `hideWhenEmpty`를 지정한다. 클릭은 로컬 선택이며 `onItemClick`은 요약·표의 명시적 상세 버튼에서만 실행된다. 표·CSV는 표시된 TopN의 같은 순서·값을 사용한다. Export는 메뉴 manifest의 `features.export`가 켜진 경우만 제공한다.

## Lane

```tsx
import { useMemo, useRef } from 'react';
import { LaneTimeline, type LaneTimelineHandle, type TimelineLane } from '@ap/components';

const lanes: TimelineLane[] = [{ id: 'a', label: 'Lane A', segments: [
  { id: 'segment-a', start: 1792540800000, end: 1792540860000,
    depth: 1, rank: 'high', startBoundary: 'orphan', endBoundary: 'open' },
] }];
const timeline = useRef<LaneTimelineHandle>(null);
<LaneTimeline ref={timeline} ariaLabel="Intervals" lanes={lanes} height={360}
  densityInstants={[1792540800000]} outlineWidthsByRank={{ high: 3, mid: 2, low: 1.5 }}
  outlineMode="strong" onSelectedChange={id => showSelection(id)} />;
// Explicit consumer actions:
timeline.current?.revealById('segment-a');
timeline.current?.reveal(0);
timeline.current?.resetZoom();
```

`overlays`는 메뉴가 시각·구간·구간 집합을 표시하는 선언형 선택 prop이다(SDK는 의미를 모른다). 배열은 `useMemo`로 고정한다: 인라인 배열은 값이 같아도 매 렌더 오버레이 층을 한 번 다시 그린다. 쌓는 순서는 구간 < 오버레이(range < instant < segments, 같은 종류 안에서는 배열 순서) < 선택 윤곽이다.

```tsx
import type { TimelineOverlay } from '@ap/components';

const overlays = useMemo<TimelineOverlay[]>(() => [
  { kind: 'instant', id: 'e1', time: 1792540830000, label: '알림', dash: true },
  { kind: 'range', id: 'r1', start: 1792540800000, end: 1792540860000, laneId: 'a', label: '점검' },
  { kind: 'segments', id: 's1', segmentIds: ['segment-a'], style: 'outline' },
], []);
<LaneTimeline ariaLabel="Intervals" lanes={lanes} overlays={overlays} />;
```

유한하지 않거나 Date 범위(±8.64e15)를 넘는 시각·`start > end`·중복 `id`는 제외되고 개발 진단이 남는다. `label`이 있는 `instant`·`range`는 화면 읽기용 요약에 나온다.

`TimelineSegment.start/end`는 시간대 없는 설비 wall-clock을 UTC getter 기반 epoch ms로 인코딩한 값이며 `start <= end`다. 화면에는 `YYYY-MM-DD HH:mm:ss` 형식으로 시간대 없이 표시한다. `depth`는 0 기반 레이아웃 입력이다. `rank`는 소비자 문자열이며 SDK가 뜻을 추론하지 않는다. `paletteTokens`는 기본 네 series 색을 대체하고 `neutralColorToken`은 neutral 구간의 대체색이다. `colorToken`이 구간에 있으면 우선한다. `legend?: { label: string; colorToken: ThemeColorToken }[]`를 주면 선언 순서대로 범례 줄과 밀집 묶음 호버 이름·동률 우선순위에 쓴다(무효·중복 토큰 제외, 생략 시 소비자 상태 항목만 생략). 보이는 양수 길이 구간의 폭 중앙값이 4px 미만인 행은 축 기준 8px 묶음(가장 긴 상태 색, 클릭 시 해당 묶음으로 확대)으로 표시한다. `outlineMode`는 strong/weak/off이고 선택 테두리는 독립이다.

`description`으로 설명을 제공하고 응답의 `trust`와 `assessments`를 넘겨 신뢰 버튼을 표시한다. 기존 `{ source, updated, coverage }` 문자열은 버튼의 상세에서 읽는다. 응답 Trust도 있는 소비자는 문자열 객체의 `trust`에 응답 Trust를 전달할 수 있다.

`selectedId: string | null`과 `onSelectedChange`로 선택을 제어한다. 없으면 `defaultSelectedId`에서 시작한다. region에 Tab으로 진입해 방향키/Home/End로 구간을 탐색하고 Enter로 선택, Escape로 해제한다. 포커스된 구간의 lane·시작/종료 시각·`depth`·`rank`·시작/종료 경계 의미는 DOM 요약으로 읽을 수 있다. `formatTooltip(segment, lane)`는 안전한 텍스트를 반환하며 의미 경계와 기본 시간 요약이 덧붙는다. `formatTick(time)`으로 축 표시를 바꾸어도 좌표는 epoch ms를 유지한다. `표로 보기` 표와 `내보내기 CSV`의 상태 칸은 선택 `formatState(segment, lane)` 글자(없으면 `rank`)다. 열·게이트·CSV 규격은 [06 §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract) «캔버스 차트의 표로 보기·내보내기»(#2792).

Ctrl/⌘+wheel·+/−·확대 버튼으로 확대하고 plot drag로 이동한다. modifier 없는 wheel은 세로 스크롤이다. 축은 고정되고 구간 canvas는 가시 행만 그린다. 352px 미만 컨테이너에서는 내부 가로 스크롤한다. reveal 순서는 **유효한** lanes→segments 입력 순서이며 중복/무효 입력을 제외한 순서다. 재정렬될 수 있으면 `revealById`를 사용한다.

### 구간 끌어 고르기 (`rangeBrush`, `useRangeBrush`)

`LaneTimeline`에 선택 `rangeBrush`를 주면 도구줄에 `구간 선택` 토글이 생긴다. 켜진 동안 plot drag는 이동 대신 시간 구간을 고르고(epoch ms, 구간과 같은 좌표), 클릭은 구간을 선택하지 않는다. Shift+←/→는 구간 끝을 보이는 창의 1/20씩 옮기고(구간이 없으면 보이는 창의 시작부터) 토글을 켠다. 선택 요약은 `선택 구간: 시작–끝`(`formatTick`, 없으면 `YYYY-MM-DD HH:mm:ss`)과 `선택 구간 확대`를 보인다. Escape와 `확대 초기화`가 구간을 지운다. 생김새와 키는 `OrderedIntervalTrack`의 구간 선택과 같다(플롯 높이 전체의 2px `chart-selection-outline` 테두리와 같은 색 불투명도 0.1 채움, #2736). 주지 않으면 토글이 없고 drag·키·요약이 지금과 같다.

```tsx
const [range, setRange] = useState<AxisRange | null>(null);
<LaneTimeline ariaLabel="Intervals" lanes={lanes} rangeBrush={{ value: range, onChange: setRange }} />;
// 제어하지 않을 때: rangeBrush={{}} 또는 rangeBrush={{ onChange }} (메모이즈하지 않아도 된다)
```

차트 밖 표면(메뉴가 직접 그린 띠·canvas)은 같은 상태와 키보드 대체 입력을 `useRangeBrush({ value?, defaultValue?, onChange?, minSpan? })`로 쓴다. 반환값의 `mode`·`setMode`는 토글, `select(from, to)`는 끝난 drag(순서 무관, 축 값), `keyDown(event, view)`는 Shift+←/→를 처리했으면 true(React와 DOM 키 이벤트 모두 받는다, 구간 시작이 보이는 창 밖이면 창의 시작부터 다시 잡는다), `clear()`는 Escape·초기화다. 포인터 좌표를 축 값으로 바꾸는 일과 그리기는 표면 몫이며, 3px(`RANGE_BRUSH_DRAG_THRESHOLD`)보다 짧은 누름은 클릭으로 본다. 구간은 Chart Local State라 URL·전역 Context를 바꾸지 않는다.

### 순서 기반 유사 구간 찾기 (`findSequenceMatches`, `findRepeatedSequences`)

시간을 빼고 순서만 같은 구간을 찾는 계산 조각이다(#1861). 화면은 그리지 않는다. 메뉴는 레인마다 항목을 순서대로 넘기고(`SequenceLane<T> = { id, items }`, 정렬은 메뉴 몫), `symbol(item)`으로 항목이 뜻하는 단계를 문자열로 선언한다. 같은 문자열이면 같은 단계다. SDK는 단계에 뜻을 붙이지 않는다(동작·상태·설비 의미는 메뉴 몫). 일치는 정확 일치다(빈칸·치환 없음).

- `findSequenceMatches(lanes, pattern, { symbol, collapseRuns? })`: 단계가 `pattern`과 같은 곳을 모두 찾는다. 레인 순서, 레인 안 위치 순서로 돌려준다. 한 레인 안에서는 겹치지 않는다(왼쪽부터, 먼저 시작한 것). 빈 `pattern`은 아무것도 찾지 않는다.
- `findRepeatedSequences(lanes, { symbol, collapseRuns?, minLength? = 3, maxLength? = SEQUENCE_MAX_LENGTH(32), minCount? = 2 })`: 모든 레인에 걸쳐 `minCount`번 이상(겹치지 않게) 나오는 단계열을 찾는다. 최대인 것만 남긴다: 같은 횟수의 더 긴 결과 하나가 모든 나타남을 품으면 뺀다. 정렬은 단계 수(긴 것 먼저), 나타난 횟수(많은 것 먼저), 첫 위치 순이다. 단계열은 아직 `minCount`번 나오는 동안만 한 단계씩 늘리므로 일은 찾은 반복만큼이고 최대 단계 수 × `maxLength`다(1만 항목에서 무작위·주기·잡음 섞인 주기 단계 모두 0.1초 안). `maxLength`는 이 성능 경계일 뿐이다. 더 긴 반복은 그 안의 `maxLength` 단계 창 하나하나(서로 겹침)가 각각 결과로 나온다. 바뀐 입력에서만 다시 부르게 `useMemo`에 둔다. `minLength`·`maxLength`·`minCount`가 유한하지 않으면 기본값을 쓴다.
- `collapseRuns: true`: 이웃한 같은 단계를 한 단계로 본다(레인과 `pattern` 모두). 일치 범위는 그 연속 전체를 덮는다.
- 결과 `SequenceMatch<T> = { laneId, from, to, items }`: `from`·`to`는 레인 `items`의 포함 색인이고 `items`는 그 사이 항목이다. 그리기는 메뉴가 고른다(예: `LaneTimeline` `overlays`의 `segments`에 `items`의 id를 준다).
- `useRangeBrush`와 잇기: `itemsInRange(items, range, span)`는 구간 안에 다 들어간 항목을 순서대로 돌려주고, `sequenceSteps(items, { symbol, collapseRuns? })`는 그 단계열(`pattern`)을 만든다.

```ts
// stepOf는 모듈 범위의 안정된 함수, source는 메뉴가 고른 기준 레인(예: 선택한 레인)이다. 구간 선택은 시간 구간만 주고 레인은 정하지 않는다.
const seqLanes = useMemo(() => lanes.map(l => ({ id: l.id, items: l.segments })), [lanes]);
const pattern = useMemo(() => (range && source ? sequenceSteps(itemsInRange(source.segments, range, s => [s.start, s.end]), { symbol: stepOf }) : []), [range, source]);
const matches = useMemo(() => findSequenceMatches(seqLanes, pattern, { symbol: stepOf }), [seqLanes, pattern]);
const overlays = useMemo((): TimelineOverlay[] => [{ kind: 'segments', id: 'same-order', segmentIds: matches.flatMap(m => m.items.map(s => s.id)), style: 'outline' }], [matches]);
```

### 시간선 행 배치·색·구간 집계 (`placeTimelineBars`, `paintTimelineBars`, `sumTimelineRange`)

조각 단위 시간선 데이터(`TimelineChunk`) 위에서 행 배치, 막대 색 번호, 반열린 구간 `[from, to)`의 행별 집계를 계산하는 순수 함수다(#4934). 메뉴가 종류나 구성원 번호 표를 만들어 넘기며, SDK는 도메인 이름을 모른다. 그 결과를 그리는 부품은 [`Timeline`](#분석용-시간선-timeline-usetimelineview)이다.

- `placeTimelineBars(columns, basis)`: `{ placement, unplaced }`를 돌려준다. `placement`는 `by: 'kind'`이면 짧은 꼴 `{ row }`, `by: 'member'`이면 막대 순서의 목록 꼴 `{ bar, row }`다. `unplaced`는 어느 행에도 없는 막대 수다. 한 막대의 구성원 둘이 같은 행을 가리키면 한 번만 넣는다. 표 밖 번호, 없는 `members`, `TIMELINE_NO_ROW`는 행 없음이다.
- `paintTimelineBars(columns, colorOfKind)`: 막대 종류를 팔레트 색 번호(`Uint8Array`)로 바꾼다. 표 밖 종류는 `0`을 칠한다.
- `sumTimelineRange(chunks, columnsByKey, basis, range)`: 행마다 `started`(`from <= start < to`), `carriedIn`(`start < from && end > from`), `ms`(구간에 잘라 겹친 시간 합)를, 그리고 물은 구간을 `range`로 돌려준다. `from >= to`이면 세 합계가 모두 0이다. 앞 조각에서 이어진 막대(`index < carried`)는 시작 조각이 있으면 건너뛰고(시작 조각의 열이 없어도 같다), 없으면 시간 순서상 첫 조각에서만 `barId`로 한 번만 센다. 누구의 막대인지는 번호 열과 구간의 시작을 보기 전에 정하므로, 첫 조각의 열이 아직 없어도 뒤 조각이 대신 세지 않는다. 같은 막대는 어느 조각에서나 id, 시작, 끝이 같아야 한다. 조각의 `[from, to)`는 비어 있지 않고 서로 겹치지 않아야 하며, 어기면 `RangeError`를 던진다. 빈 구간은 조각을 보기 전에 0으로 답한다. 이어지지 않은 막대에는 `barId`를 부르지 않는다. 막대의 시각은 정수 ms다. `Timeline`에서 끌어 고른 구간의 끝은 소수일 수 있고, 그때 `ms`의 끝자리는 반올림 때문에 조금 다를 수 있으므로 합끼리는 오차를 두고 비교한다. 조각, 열, 기준은 객체도 배열도 넘긴 뒤 바꾸지 말고, 호출 사이에 같은 객체를 유지한다(새 객체를 넘기면 다시 계산한다). `Timeline`은 행 배치가 온 조각만으로 막대를 그리므로, 그림에 맞춰 세려면 `Timeline`에 넘긴 바로 그 `data`와 `rows`로 센다. `data.chunks` 가운데 `rows.placements`에 있는 조각과 그 조각의 열, 그 행 배치를 만든 `basis`를 넘기고, `basis`의 행 번호는 `rows`의 행 목록과 수와 순서가 같아야 한다. 열이 없는 조각의 막대는 세지 않는다. 조각에 담을 막대의 규칙은 [시간선 계산 조각](../../../../docs/contract/chart/16-08-timeline-calculations.md)에 있다.

```ts
const basis: TimelineRowBasis = { by: 'kind', rowOf: Uint32Array.from([0, 1, TIMELINE_NO_ROW]), rowCount: 2 };
const { placement } = placeTimelineBars(columns, basis);
const colors = paintTimelineBars(columns, Uint8Array.from([1, 2, 0]));
// data, rows: Timeline에 넘긴 값. 행 목록은 basis의 행 번호 순서이고, placements는 이 basis로 만들었다.
const drawn = data.chunks.filter(chunk => rows.placements.has(chunk.key));
const sums = sumTimelineRange(drawn, columnsByKey, basis, [from, to]);
```

### 시간선 조각 해독 (`decodeTimelineChunk`)

열 묶음 조각 응답(`ColumnarRows`) 하나를 `TimelineChunk`·`TimelineColumns`·창에 자른 `gaps`로 바꾸는 순수 함수다(#4934). 고정 열은 `type`(사전: `bar`·`gap`·`unknown`), `id`, `start`, `end`(정수 ms)이며, `count: 0`과 빈 열 객체는 유효한 빈 조각이다. `bar`는 응답 순서대로 typed array에 담고 `start < from`인 앞쪽 막대 수(끝이 정확히 `from`인 막대 포함)를 `carried`로 센다. `gap`·`unknown`은 막대에서 빼고 `[from, to)`로 잘라 돌려주므로 여러 조각에 걸친 결측이 겹치지 않는다. 받아들인 `gap`·`unknown` 행은 행마다 구간 하나를 내므로 `end === from`이라 잘랐을 때 길이가 없는 행도 `from === to`인 구간으로 돌아온다. 길이가 없는 구간은 메뉴가 `Timeline`에 넘기기 전에 뺀다(해칭·범례·표가 `gaps`를 읽는다). `kindOf`는 사전 번호 조합마다 한 번만 부른다. `barId`는 id 열만 잡아 전체 응답을 붙잡지 않는다.

다음 입력은 깨진 조각이 빈 시간으로 보이지 않게(훅이 실패 조각으로 다루도록) 데이터 값을 되풀이하지 않고 규칙과 행 번호를 담아 예외를 던진다: 열 누락·모양·길이 불일치, 알 수 없는 `type`, 막대 `id` 누락·중복, 비정수 시각, `end < start`, 비단조 `start`, 창 `[from, to)`에 닿지 않는 행(`start < to && end >= from` 밖), `kindOf`가 `undefined`이거나 `0..65535` 정수가 아닌 값.

## 플랫폼 밖의 Chart Frame (`AnalysisChartFrame`, #1953 C)

`PlatformProvider` 없이 `I18nProvider`와 `@ap/ui` CSS만으로 `AnalysisChartFrame`을 그린다. Zoom·Brush·로컬 선택·지점 선택(`pointActivation`·`pointActions`·`isPointSelectable`)·툴팁·같은 데이터 표·`selectionActions`·`초기화`는 플랫폼 안과 같다. Compare는 숨기고 Annotate와 `분석 구간으로 적용`은 비활성화 사유를 표시한다. 구간 선택은 Chart Local State라 페이지가 `selectionActions`로 자기 동작을 붙인다.

- `exportActions={{ exportAllowed: true, notify? }}`일 때 `내보내기` 팝오버에서 CSV를 받을 수 있다. CSV 머리줄의 `from`·`to`는 `period`에서 읽고, `imageCopy`·`imagePrint`를 선언하면 같은 팝오버에 해당 동작을 추가한다. 기본은 꺼짐이고, 결과 문구는 `notify(text, tone?)`로, 없으면 버튼 옆 `role=status` 한 줄로 전한다.
- `period?: { from?: string | null; to?: string | null }`: 시리즈가 덮는 기간(점과 같은 `YYYY-MM-DDTHH:mm:ss` wall-clock, 변환하지 않는다 — ADR-0064). `Z`·오프셋·날짜만 같은 다른 형식은 쓰지 않고 개발 경고를 낸다. `to`가 있으면 시간축에 키보드 구간 선택(시작·끝 선택, 1시간·4시간·전체)이 생긴다. 없으면 끌기만 된다. 값이 바뀌면 로컬 선택이 초기화된다(플랫폼 안의 전역 Context 변경과 같다).
- `PlatformProvider` 안에서는 두 prop을 읽지 않는다: 메뉴 manifest `features.export·compare·annotate`와 전역 기간이 결정하고, prop으로 메뉴 권한을 넓히지 못한다.

```tsx
<I18nProvider>
  <AnalysisChartFrame chartId="flow" title="처리량" unit="ea" series={series}
    period={{ from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }}
    imageCopy exportActions={{ exportAllowed: true, notify: text => myToast(text) }}
    selectionActions={sel => <Button size="toolbar" onClick={() => filterTable(sel)}>표 거르기</Button>} />
</I18nProvider>
```

### 분석용 시간선 (`Timeline`, `useTimelineView`)

```tsx
const view = useTimelineView({ initial: { time: [from, to] }, tabKey: 'motions' });
<Timeline ariaLabel="Motions" data={data} rows={rows} paint={paint} view={view} range={range} onRangeChange={setRange} />;
```

- `data`·`rows`·`paint`는 메모이즈한다. 행 기준만 바꾸면 `rows`만, 색만 바꾸면 `paint`만 새로 준다.
- `overview`를 켜면 전체 기간 띠에서 창을 옮기거나 양 끝을 조절할 수 있다. 창과 양 끝의 선은 실제 시각을 표시한다. 본 시간선과 다른 행 순서나 배치를 쓰려면 `overview={overviewRows}`에 `TimelineRows`를 넘긴다. [띠의 그림과 상태 표시](../../../../docs/contract/chart/16-08-timeline-view-and-hits.md)는 각 그림에 넘긴 행 배치를 따른다.
- `timeMark`를 켜면 시간축에 눌렀다 놓거나 키보드를 써서 [시각 선](../../../../docs/contract/chart/16-08-timeline-view-and-hits.md#시각-선)을 놓을 수 있다. 글자를 끌어 옮기고 «지우기» 또는 Esc·Delete·Backspace로 지운다. 시간선의 전체 기간 띠와 같은 보기를 따르는 시간 축 산점도에도 시각 선이 나타난다. 다른 시간선에 전달한 공유 보기가 새 시간선에 연결되면 기존 시간선과 그 띠는 확정된 시각을 자체 보기에 유지하고, 산점도는 전달받은 보기를 따른다.
- 같은 `view`에 새 시간선을 연결하면 이전 시간선의 띠와 도구는 자체 보기를 조절한다. 연결한 산점도는 공유 보기를 따른다.
- 패널 머리 통합, 높이 맞춤, 행 제어 자리와 전체 기간 띠는 [Chart §16.8](../../../../docs/contract/chart/16-08-timeline-view-and-hits.md)을 따른다.
- `paint.palette[]`의 색마다 강조 색에는 `emphasis: true`, 일반 색에는 `emphasis: false`를 적는다. 범례 항목은 한 줄 높이를 유지하며 일반 항목(또는 «전체»), 데이터 없음·읽기 상태, 강조 항목(위에 그리는 줄 먼저) 순으로 적고, 넘치는 항목은 누르기·키보드로 여는 «+N» 팝오버와 보조 기술 안내로 묶는다(`legendNote`는 별도 줄바꿈을 유지한다). 같은 픽셀에 겹칠 때의 순위는 [Chart §16.8](../../../../docs/contract/chart/16-08-topn-lane-timelines.md)을 따른다.
- `useTimelineView({ initial: { rowHeight: 40 }, timeOf: view })`는 `view`와 시간과 되돌리기 기록을 공유하고 각 보기의 행은 따로 유지한다. 처음 시간은 공유하는 원래 보기에 지정한다.
- `barActions`에 `label`, `title`, `items`를 주면 우클릭, Shift+F10, 선택 요약 단추(`summaryButton: false`로 숨길 수 있음)로 같은 메뉴를 연다. `onOpen`은 막대 위치를 받고, `onClose`에서 메뉴가 쓰던 읽기를 놓을 수 있다. 동작의 `revision`이 바뀌면 메뉴를 닫는다. `selectionActions`에는 선택 요약의 추가 제어를, `toolbarStart`에는 제목 바로 뒤의 선택 제어를 둔다.
- `view.recordUndo?.(undo, signal, id)`의 `id`는 선택 값이다. 주어진 `symbol`로 `view.undoRecorded?.(id)`를 호출하면 그 걸음만 되돌리고, 걸음이 없으면 `false`를 돌려준다. `view.undo?.()`는 가장 최근의 소비자 동작이나 보기 이동을 한 걸음 되돌린다. [기록의 순서와 수명](../../../../docs/contract/chart/16-08-bar-actions.md)을 따른다. 막대를 탐색할 때는 기본 `view.revealBar(id)`로 기록 없이 이동한다.
- 사람이 고른 팔레트 색은 `colorHex`로 넘긴다. `colorVariable`은 공백으로 나눈 0~255 정수 세 개를 담는다. [막대 동작 계약](../../../../docs/contract/chart/16-08-bar-actions.md)의 우선순위, 연한 색, 고른 색과 바탕의 구별을 적용한 RGB 값은 `timelinePaletteRgb`로 읽는다.
- `tabKey`는 화면의 시간선마다 다른 이름이다. 주 탭을 바꿔도 그 탭이 살아 있는 동안 보기와 되돌리기 기록을 보존한다. 생략하면 훅을 부른 컴포넌트와 함께 끝난다.
- 따라가는 패널은 `view.subscribe(listener, { when: 'settled' })`를, 이동 기록은 `view.onMove(({ phase, by, state }) => …)`를 쓴다. 변경이 끝난 뒤 받는 알림에서 `view.set`을 호출하는 방법은 [보기 알림](../../../../docs/contract/chart/16-08-timeline-view-and-hits.md#보기-알림)을 따른다.
- 시간 축 산점도(`TimeScatterSpec`)는 `timeView: view`를 넘기면 React 렌더링 없이 멈춘 뒤의 기간을 따른다. 전체 기간 띠의 창을 끌 때는 움직이는 기간을 따른다. 휠을 한 눈금만 돌리면 밝기를 유지한다. 옛 기간을 그리는 상태가 이어지면 투명도가 0.4로 낮아진다. 동작 줄이기를 켜면 전환 효과 없이 밝기가 바뀐다.
- 산점도와 시간선의 왼쪽과 폭이 같으면 두 플롯에서 같은 시각이 같은 가로 위치에 놓인다. 눈금 글의 가운데를 눈금선에 맞춘다. 플롯이 캔버스 오른쪽 끝에 닿아 마지막 글이 잘릴 때만 글의 오른쪽 끝을 눈금선에 맞춘다. 시간선이 있으면 산점도 플롯 위의 휠(`time.zoom`·`both.zoom`·`time.pan`, 개인 `chartKeys` 포함)로 같은 보기를 움직인다. 두 차트에서 이어서 돌린 휠은 한 걸음으로 되돌린다. 세로축, 표·CSV·요약은 모든 점을 기준으로 한다.
- `ScatterSpec`에 `onSelectedChange`를 주면(`markSelection` 없을 때) `selectedId`만 선택 주인이며 Brush를 제공하지 않고 초기화는 `null`을 알린다. `timeView`가 있는 산점도는 묶음이 다섯 이상이어도 선언한 색을 지키고, 범례 옆 설명에 남은 폭을 다 쓴다. `chrome`이 `standard`이고 패널에 혼자 있으면 도구와 설명·힌트를 패널 머리에, `metricVersion`을 바닥글에 둔다.
- 다른 화면 요소에서 막대를 찾아갈 때는 `view.revealBar(id)`를 쓴다. 특정 행의 복사본을 찾으려면 `{ row: rowId }`를 준다. 단추를 누를 때마다 되돌리기 한 걸음을 남기려면 `{ by: 'person', step: true }`를 준다. 읽지 못한 막대를 고르면 선택 요약에 그 상태를 표시한다. [행 위치 복원](../../../../docs/contract/chart/16-08-timeline-view-and-hits.md#행-위치-복원).
- 다른 차트의 휠을 이으려면 `view.set(next, { by: 'person', run: 'wheel' })`을 쓴다. 다음 휠에 쓸 보기는 그리기 전에도 `view.get()`으로 읽을 수 있다.
- `leastSpan`(ms)은 보기가 가장 짧아질 수 있는 시간이다. 데이터보다 잘게 확대하면 빈 화면만 보이므로 데이터에 맞춰 준다. `view.set`으로 더 짧은 시간을 주면 가운데를 지키며 이만큼 넓힌다. 기본은 1ms다.
- `gestureOf={(event, part) => …}`는 휠 한 번이나 누르기 하나가 무엇을 하는지 정한다. `part`는 `'plot'`·`'axis'`·`'names'`다. `'time.zoom'` 같은 `TimelineGesture`를 돌려주면 그 조작을 하고, `null`이면 페이지에 넘기며, `undefined`면 시간선의 기본 조작을 쓴다. 휠은 막대와 이름 위에서만 묻는다. `'press'`는 플롯에서 움직이지 않고 포인터를 놓을 때 막대를 고른다. 휠에서 `'press'`는 `null`과 같아서 보기를 움직이지 않고 스크롤을 넘긴다.
- [차트 조작 목록](../../../../docs/contract/chart/16-16-chart-actions-and-keys.md)의 기본 키와 개인 설정을 읽는다. 개인 설정 창에서 키를 바꾸게 하려면 메뉴가 `chartKeys: true`를 선언한다([Kernel §5](../../../../docs/contract/kernel/05-00-menu-extension-contract.md#5-menu-extension-contract)). 도구 줄에서 현재 키와 보기 되돌리기를 제공한다. 시간 축과 행 이름을 끄는 동작과 되돌리기 키는 [시간선의 고정 조작](../../../../docs/contract/chart/16-16-chart-actions-and-keys.md#시간선의-고정-조작과-누른-글자)을 따른다.
- `rows.groups`에 `{ id, label }`을 주면 `rows[].group`이 같은 행 위에 머리 줄(id `group:<id>`)이 생기고 접을 수 있다. 접으면 머리 줄에 모인 막대도 다른 행과 같은 규칙으로 줄을 나눈다. 같은 묶음의 행은 이어서 주고, 만들어질 머리 줄 id가 원본 행 id와 겹치지 않게 한다. 접힌 묶음은 시간선이 스스로 갖는다. 저장하는 화면은 `collapsedGroups`(묶음 id의 `Set`, 메모이즈)와 `onCollapsedGroupsChange`를 준다. 지금 없는 묶음의 id는 아무 일도 하지 않고 돌려주는 `Set`에 남는다.
- `selectedBarId`와 `range`는 주지 않으면 시간선이 스스로 갖는다. `onRangeChange`는 끄는 동안에도 불린다. `onRangeSettle`은 끌기나 구간을 바꾸는 키를 떼어 구간이 달라졌을 때와 확정된 구간을 선택 요약의 «구간 지우기»로 비웠을 때 한 번 불린다. 이때 `range`에는 확정된 구간만 주면 되고, 고르는 중의 값은 `onRangeChange`로 읽기만 한다([계약](../../../../docs/contract/chart/16-08-timeline-labels.md)). `view.showRange?.(range)`로 밖에서도 선택 요약 확대와 같게 구간을 맞출 수 있다. `rangeSnap="bars"`를 주면 끌기로 잡는 구간 양끝이 포인터 행의 보이는 막대 시작·끝(8 CSS px 안)에 반올림 없이 붙으며, Alt로 잠깐 끌 수 있다([차트 조작 목록](../../../../docs/contract/chart/16-16-chart-actions-and-keys.md#시간선의-고정-조작과-누른-글자)).
- 오른쪽에 행 값을 보이려면 `rowValues={{ name, of }}`를 준다. `of`는 행 ID에서 `{ text, share?, mark? }`를 찾는 `ReadonlyMap`이다. 숫자로 길이를 줄 값을 `share`에 0~1로 주고, 짧은 선이나 빗금이 필요하면 `mark`에 `'none'` 또는 `'unknown'`을 준다. 묶음 머리 값은 `group:<id>`로 찾는다. 값이 바뀔 때 새 객체와 맵을 넘긴다.
- 이름 있는 자리를 보이려면 `ticks={(view, width) => …}`에서 `{ time, text }`를 돌려준다. 좌표에 맞는 구간 텍스트는 `formatTimes={(from, to) => …}`로 정한다. `gapName`은 결측 이름을 바꾸고, `segments`의 `dash`는 윤곽의 점선을 정한다.
- 행 사이에서 같은 자리를 찾으려면 `rowKey={barId => …}`를 준다. 같은 키가 있는 행으로 ↑↓가 이동한다. 막대 선택이 있으면 첫 이동은 그 자리에서 시작한다.
- 규칙은 [Chart §16.8](../../../../docs/contract/chart/16-08-topn-lane-timelines.md)이 맡는다.

## 변경 기록

2026-10-21 / #541: `ChartPoint`, `ChartPointAction` 추가. `AnalysisChartFrame`에 `pointActivation`, `pointActions`, `orientation`, `visibleSeriesIds`, `onVisibleSeriesChange` 추가. `AnalysisChart` 반환 타입이 `JSX.Element`에서 `JSX.Element | null`로 바뀌었다(`topNBar.hideWhenEmpty`, 호환성 변경).

2026-10-21 / #576: `TopNBarItem`, `TopNBarSpec`, `LaneTimeline`, `LaneTimelineProps`, `LaneTimelineHandle`, `TimelineLane`, `TimelineSegment` 추가. `ChartSpec`에 `topNBar` 추가, 카탈로그 `topNBar`·`lane` 소비 예 추가. 배포 태그는 릴리스 단계에서 정한다.

2026-11-10 / #1657: 선택 옵션 추가(기본 동작 불변). `ChartSeries.axis?: 'left' | 'right'`와 `AnalysisChartFrame`의 `rightAxis?: { unit; valueFormat? }`로 세로 비누적 차트에 오른쪽 값 축을 둔다(가로·누적은 무시하고 개발 중 경고; 툴팁·표·CSV는 시리즈별 단위; `markLines`는 왼쪽). `AnalysisChartFrame`·`AnalysisChart`·`LaneTimeline`에 `imageCopy?: boolean`을 추가한다 — `이미지 복사` 버튼은 prop이 true이고 메뉴 `features.export`가 켜졌을 때만 보이며, PNG를 클립보드에 복사하거나(보안 컨텍스트가 아니면 다운로드) 결과를 토스트로 알린다. 소비자 조치 없음. 규칙은 `docs/contract/chart.md` §16.

2026-11-10 / #1665: 선택 옵션 추가(기본 동작 불변). `AnalysisChartFrame`·`AnalysisChart`·`LaneTimeline`의 `imagePrint?: boolean`은 `imageCopy`와 같은 PNG를 차트 제목과 함께 인쇄한다(`features.export`가 켜진 메뉴에서만 표시).

2026-11-11 / #1746: 선택 옵션 추가(기본 동작 불변). `LaneTimelineProps.overlays?: TimelineOverlay[]`와 타입 `TimelineOverlay`(`instant`·`range`·`segments`) 추가. 렌더러는 마운트마다 한 번 만들어지고, 선택·오버레이 변경은 오버레이 층만 다시 그린다. `LaneTimelineHandle`은 그대로다.

2026-11-15 / #1861: 추가(기존 동작 불변). 순서 기반 유사 구간 찾기 계산 조각 `findSequenceMatches`·`findRepeatedSequences`·`sequenceSteps`·`itemsInRange`·`SEQUENCE_MAX_LENGTH`와 타입 `SequenceLane`·`SequenceMatch`·`SequenceMatchOptions`·`RepeatedSequence`·`RepeatedSequenceOptions`.

2026-11-15 / #1860: 선택 옵션 추가(기본 동작 불변). `LaneTimelineProps.rangeBrush?: RangeBrushOptions`(구간 끌어 고르기)와 차트 밖 표면용 `useRangeBrush`·`AxisRange`·`RangeBrush`·`RangeBrushOptions`·`RangeBrushKey`·`RANGE_BRUSH_DRAG_THRESHOLD` 추가. `OrderedIntervalTrack`의 구간 선택이 같은 훅을 쓴다(동작 같음).
2026-11-15 / #1953 C: 선택 옵션 추가(기본 동작 불변). `AnalysisChartFrame`이 `PlatformProvider` 없이 그려진다(순수 차트 동작만, Compare·Annotate·`분석 구간 적용` 없음). `exportActions?: ChartExportActionsPolicy`(내보내기·이미지, 기본 꺼짐)와 `period?: { from?, to }`(키보드 구간 선택의 끝) — 둘 다 플랫폼 안에서는 무시. 슬라이스 A의 `imageActions`·`ChartImageActionsPolicy`는 미배포라 별칭 없이 `exportActions`·`ChartExportActionsPolicy`로 이름을 바꿨다(CSV까지 덮으므로). 소비자 조치 없음.

2026-11-15 / #1953 A: 선택 옵션 추가(기본 동작 불변). `LaneTimeline`의 `exportActions?: ChartExportActionsPolicy`(`{ exportAllowed, notify? }`) — `PlatformProvider` 없이 `I18nProvider`만으로 `imageCopy`·`imagePrint`를 쓰려면 `exportAllowed: true`를 준다(기본 꺼짐, 결과는 `notify` 또는 버튼 옆 상태 줄). 플랫폼 안에서는 무시되고 메뉴 `features.export`가 결정한다. 소비자 조치 없음. 규칙은 `docs/contract/chart.md` §16.

2026-11-15 / #1953 B: 선택 옵션 추가(기본 동작 불변). `AnalysisChartProps.exportActions?: ChartExportActionsPolicy`(`LaneTimeline`·`AnalysisChartFrame`과 같은 prop·타입) — `AnalysisChart`(topNBar·donut·scatter·pareto·heatmap·boxPlot)가 `PlatformProvider` 없이 `I18nProvider`만으로 그려진다. 플랫폼 밖에서는 `exportAllowed: true`일 때만 `내보내기`(CSV, 맥락은 비어 있다)·`imageCopy`·`imagePrint`가 보이고(기본 꺼짐) 결과는 `notify` 또는 버튼 옆 상태 줄로 전한다. 플랫폼 안에서는 무시되고 메뉴 `features.export`와 토스트가 그대로 결정한다. 소비자 조치 없음. 규칙은 `docs/contract/chart.md` §16. 다운로드가 실패하면 `warning`으로 전한다. 플랫폼 안에서는 무시되고 메뉴 `features.export`가 결정한다. 소비자 조치 없음. 규칙은 `docs/contract/chart.md` §16.

2026-11-22 / #2700: `AnalysisChart` 범주 차트의 `초기화`·`구간 선택` 도구와 히트맵 발산 범례의 선택 `scale.pivotLabel`은 [Chart Contract §16](../../../../docs/contract/chart/16-00-analysis-chart-contract.md#16-analysis-chart-contract)을 따른다.

2026-12-28 / #4934: 추가(기존 동작 불변). 시간선 데이터 타입 `TimelineChunk`·`TimelineData`·`TimelinePlacement`·`TimelineRows`·`TimelinePaint`·`TIMELINE_NO_ROW`와 순수 계산 함수 `placeTimelineBars`·`paintTimelineBars`·`sumTimelineRange` 및 타입 `TimelineColumns`·`TimelineRowBasis`·`TimelineRangeSums`.

2026-12-28 / #4934: 추가(기존 동작 불변). 열 묶음 시간선 조각 해독 함수 `decodeTimelineChunk`와 타입 `TimelineChunkDecodeSpec`·`TimelineChunkGap`·`DecodedTimelineChunk`.
