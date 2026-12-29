### 차트 조작 목록과 단축키 (Decided)

> 구현 상태. `Timeline`의 조작과 도움말이 이 목록 및 개인 설정을 읽는다. 목록은 `@ap/components` 내부(`packages/sdk/components/src/chart/input/`)에 있고 공개하지 않는다. 단축키 설정 화면은 아직 없다.

차트의 휠·끌기·키 조작을 하나의 목록으로 선언한다. 휠·끌기·키 입력 처리, 도움말 안내, 단축키 설정은 모두 이 목록을 기준으로 삼는다.

#### 조작 목록과 기본 묶음

기본 묶음은 **Ctrl 묶음**(`ctrl`, 기본값)과 **글자 묶음**(`letters`) 둘이다.

| id | 이름 | 받는 꼴 | Ctrl 묶음(기본) | 글자 묶음 |
| --- | --- | --- | --- | --- |
| `time.zoom` | 시간 확대·축소 | `wheel` | `Mod+Wheel` | `KeyX+Wheel` |
| `rows.zoom` | 행 높이 | `wheel` | `Mod+Shift+Wheel` | `KeyY+Wheel` |
| `both.zoom` | 시간과 행 함께 | `wheel` | 없음 | `KeyZ+Wheel` |
| `time.pan` | 좌우 이동 | `wheel` | `Shift+Wheel` | `Shift+Wheel` |
| `range.pick` | 구간 고르기 | `drag` | `Drag` | `Drag` |
| `view.drag` | 끌어서 이동 | `drag` | `Shift+Drag` | `Shift+Drag` |
| `time.zoomIn` | 확대 | `key` | `Plus` | `Plus` |
| `time.zoomOut` | 축소 | `key` | `Minus` | `Minus` |
| `rows.taller` | 행 높게 | `key` | `Shift+ArrowUp` | `Shift+ArrowUp` |
| `rows.shorter` | 행 낮게 | `key` | `Shift+ArrowDown` | `Shift+ArrowDown` |
| `view.all` | 전체 시간 | `key` | 없음 | 없음 |

#### 표기와 정규화

- **정규 문자열 순서:** `[Mod+][Shift+][Alt+][KeyA..KeyZ+](Wheel|Drag|<물리 키 코드>)`. 누른 글자(`KeyA`~`KeyZ`)는 `wheel`과 `drag`에만 붙는다.
- **보조 키 `Mod`:** Ctrl과 Mac의 ⌘(`ctrlKey || metaKey`)를 하나로 본다. 표시할 때는 플랫폼 규칙에 따라 `⌘` 또는 `Ctrl`로 적는다.
- **물리 위치 기준:** 키 입력은 문자가 아니라 자판의 물리 위치(`KeyboardEvent.code`)로 읽으므로 한글 입력기 상태가 영향을 주지 않는다. 조합 중인 키 입력(`isComposing` 또는 `keyCode === 229`)은 무시한다.
- **별칭과 숫자판:** `Equal`과 `NumpadAdd`는 Shift 유무와 관계없이 Shift 없는 `Plus`로 정규화한다. `Minus`와 `NumpadSubtract`는 `Minus`로 정규화한다. 그 밖의 숫자판 키(`Numpad0`~`Numpad9`, `NumpadMultiply`, `NumpadDivide`, `NumpadDecimal`, `NumpadEnter`)는 주 자판 키와 구분되도록 표시 이름에 숫자판 접두어(`숫자판 ` / `Num `)를 붙인다. 국제 자판 키(`IntlBackslash`, `IntlRo`, `IntlYen`)도 고를 수 있다. 지원 물리 키 목록에 없는 코드는 고를 수 없고 해석하지 않는다.

#### 거부하는 입력과 까닭

아래 입력은 사용자가 고를 수 없고, 저장된 값에 들어 있으면 읽을 때 그 조작만 건너뛴다.

- **차트 탐색 고정 키:** 방향키(`ArrowUp`·`ArrowDown`·`ArrowLeft`·`ArrowRight`), 구간 조절(`Shift+ArrowLeft`·`Shift+ArrowRight`), `Home`, `End`, `Enter`, `NumpadEnter`, `Escape`, `Tab`, `Shift+Tab`, `ContextMenu`, `Shift+F10`. **까닭:** 키보드만으로 작업하는 사람이 언제나 차트에 들어가고 빠져나올 수 있어야 하기 때문이다. `Shift+ArrowUp`과 `Shift+ArrowDown`은 행 높이 조작의 기본 키로 허용한다.
- **플랫폼 예약 키:** `Mod+KeyZ`, `Mod+KeyK`, `Mod+KeyC`, `BracketLeft`.
- **브라우저 우선 키:** `Mod+Digit0`, `Mod+Numpad0`, `Mod+Plus`, `Mod+Minus`, `Mod+KeyW`·`T`·`N`·`L`·`R`·`P`·`F`, `Alt+ArrowLeft`, `Alt+ArrowRight`, `F1`~`F12`.
- **보조 키·누른 글자 없는 휠(`Wheel`):** 화면 스크롤에 쓰이므로 거부한다.
- **형식 불일치와 Shift+Plus:** 조작이 받는 꼴(`wheel`·`drag`·`key`)과 맞지 않는 바인딩, 지원 목록 밖의 키 코드, Shift가 붙은 `Plus`(`Shift+Plus`, `Mod+Shift+Plus`, `Shift+Alt+Plus` 등)는 거부한다. `Equal`과 `NumpadAdd`가 모두 Shift 없는 `Plus`로 정규화되므로 Shift가 붙은 `Plus`는 일치할 수 없다.

#### 충돌 해결

- 사용자가 직접 고른 바인딩이 묶음의 기본 바인딩보다 우선한다.
- 두 사용자 선택이 같은 바인딩을 가리키면 위 조작 목록에서 앞선 조작이 이긴다.
- 충돌에서 진 조작은 비활성화(`null`)되며, 어느 조작에 밀렸는지 함께 기록한다.

#### 트랙패드 핀치 규칙

- 휠 이벤트는 누른 글자까지 포함한 정확한 바인딩을 먼저 찾는다.
- 일치하는 바인딩이 없고 `ctrlKey`만 눌렸을 때(`metaKey`·`shiftKey`·`altKey` 없음)는 트랙패드 두 손가락 벌리기(핀치)로 본다. 이때는 글자를 누르고 있든 없든 `Mod+Wheel`을 가진 조작의 id를 돌려주고, 그런 조작이 없으면 `time.zoom`을 돌려준다. `time.zoom`을 다른 키로 바꾸거나 꺼도 같다.
- 매핑 함수(`actionOf`)는 조작 id 또는 `null`을 돌려준다. 조작을 실행하고 그 휠 이벤트의 기본 동작을 막는 일(`preventDefault`)은 부르는 쪽이 한다. 막지 않으면 브라우저가 페이지를 확대한다.

#### 저장 형식과 하위 호환

- 개인 설정([ADR-0098](../../adr/0098-adapter-preferences-people-notices-ports.md))의 `chartKeys` 키에 `{ v: 1, set: 'ctrl' | 'letters', own?: Record<string, string | null> }` 모양으로 저장한다. 묶음과 다른 항목만 `own`에 적고 `null`은 끔을 뜻한다.
- 더 새 버전이 적은 알 수 없는 조작 id는 현재 키맵에는 쓰지 않되, 값이 문자열 또는 `null`이면 읽은 값에 그대로 남겨 다시 저장할 수 있게 한다. 조작 id는 이 목록의 id처럼 `<대상>.<동작>` 꼴로 짓는다.
- 읽을 수 없거나 거부되는 바인딩은 그 조작만 묶음 기본값으로 되돌린다. `v`가 다르거나 전체 모양이 맞지 않으면 전체를 기본(`ctrl` 묶음)으로 읽는다.

#### 시간선의 고정 조작과 누른 글자

- 시간 축을 끌면 시간 확대·축소, 행 이름을 끌면 행 높이 조절이다. 구간 고르기를 끄거나 키를 옮겨도 막대는 클릭으로 고를 수 있다.
- 시간선 안의 컨트롤이 키 이벤트의 기본 동작을 이미 막았으면 시간선은 그 키를 처리하지 않는다.
- 전체 기간 띠에 초점이 있으면 방향키로 현재 길이의 ¼만큼 창을 옮긴다. `Shift+ArrowLeft`와 `Shift+ArrowRight`로 시작을, `Shift+Comma`와 `Shift+Period`로 끝을 조절한다. 이 두 문장부호 키는 띠 안에서만 고정되며 차트 설정은 다른 곳에서 그대로 쓴다. 시간 확대·축소와 좌우 이동 휠은 차트 설정을 따르고, 시간과 행을 함께 확대하는 휠은 시간만 조절한다.
- **보기 되돌리기(`view.back`)**는 고정 키 Ctrl+Z(맥에서는 ⌘Z)를 쓴다. 예전 개인 설정에 남은 `view.back`은 알 수 없는 조작 ID로 보존한다.
- 시간선이나 그 도구 줄에 초점이 있으면 Ctrl 또는 ⌘ 하나와 물리 Z 키로 보기를 한 걸음 되돌린다. Shift·Alt, 연속 입력, 글자 조합 중 입력과 끌기 중 입력은 이 조작에 쓰지 않는다. 시간선 안의 편집 필드, 메뉴, 목록 상자, 대화상자에 초점이 있으면 해당 요소가 키를 받는다.
- 보기를 되돌렸을 때만 키의 기본 동작을 막는다. 되돌릴 보기가 없으면 [분석 선택 되돌리기](16-12-analysis-selection-feed.md)가 이어서 처리할 수 있다. 두 기록은 따로 있으므로 분석 선택을 나중에 했어도 보기부터 되돌린다.
- 누른 글자는 물리 키로 읽는다. 편집 필드 또는 Ctrl·⌘를 누른 상태에서 누른 글자는 세지 않는다. 글자 키를 떼거나 ⌘를 누르거나 떼면 글자를 놓는다. 창의 초점이 빠지거나 문서가 숨겨지면 모든 키를 놓는다.
- 휠 조작에 해당하는 조합을 200ms 동안 누르고 포인터 또는 초점이 시간선 안에 있으면, 플롯 구석에 조작 이름을 보인다.
- [`AnalysisChartFrame`](16-00-analysis-chart-contract.md), [`LaneTimeline`](16-05-interaction-by-chart-type.md), [`OrderedIntervalTrack`](16-09-orderedintervaltrack.md)은 각각의 기존 키를 쓴다.

#### 보기 되돌리기

`Timeline`은 사람의 조작 전 시간, 행 높이, 맨 위 행 ID를 30걸음까지 남긴다. 한도를 넘으면 가장 오래된 걸음부터 버린다. 코드가 옮긴 보기는 기록하지 않는다.

| 상황 | 규칙 |
| --- | --- |
| 이어진 휠 | 멈출 때까지 한 걸음 |
| 단추, 키 | 누를 때마다 한 걸음. 누르고 있는 키는 뗄 때까지 한 걸음 |
| 플롯 이동, 시간 축·행 이름 끌기 | 놓을 때 한 걸음 |
| 보기를 잡고 있는 동안 Esc, 창의 초점이 빠짐, 문서가 숨겨짐, 두 번째 포인터나 단추, 포인터 캡처를 잃음, 조작 표면이 사라짐 | 잡기 전 보기로 돌아가며 걸음을 남기지 않음. 띠에서 누르고 있는 조절 키에도 같은 규칙을 적용함 |
| 끌기 중 코드의 `view.set` 또는 성공한 `view.revealBar` | 보기를 끌고 있으면 Esc처럼 취소한 뒤 옮김. 구간을 고르고 있으면 계속 고름. 끌기 중 `run: 'wheel'` 호출은 무시함 |
| 행만 스크롤 | 걸음 없음. 되돌릴 때 그 걸음의 맨 위 행을 복원 |
| 선택 구간 확대, 막대에 맞춤, 전체 시간, 모든 행 보기 | 각각 한 걸음 |
| 사람의 이어진 `view.revealBar` | 첫 성공 직전 보기와 끝의 보기가 다를 때만 한 걸음. 첫 호출에서 보기가 그대로여도 그 직전 보기부터 비교함. 다른 보기 조작, 막대 탐색, 되돌리기 또는 페이지를 떠날 때 끝남 |
| 막대나 그 행을 찾지 못한 `view.revealBar` | `false`를 돌려주며 움직임을 알리거나 진행 중인 조작을 끝내지 않음 |
| 확대·축소 한도 등으로 보기가 같음 | 걸음 없음. 시간 비교 허용 오차는 구간 폭의 백만분의 일과 0.001ms 중 큰 값 |
| 되돌릴 걸음 없음 | 단추는 초점을 유지하고 비활성 이유를 보임. 진행 중인 조작이 있으면 그 조작의 끝만 알림 |
| 되돌린 뒤 새로 확대 | 돌아온 보기부터 새 기록. 다시 앞으로 가는 기록 없음 |

탭, 조회 기준, 패널을 열 때의 처리는 [되돌리기 기록의 수명](16-08-timeline-view-and-hits.md#되돌리기-기록의-수명)을 따른다.

플롯이나 띠가 보기를 잡고 있으면 어느 표면에서도 휠과 되돌리기가 동작하지 않는다. 이어진 휠 조작은 마지막 휠 입력 뒤 150ms에, 누른 키의 조작은 키를 놓을 때 걸음으로 기록한다. 이어진 휠이나 플롯 키 조작이 끝나기 전에 되돌리기 단추를 누르면 조작을 먼저 끝낸 뒤 되돌린다. `onMove`는 되돌리기를 사람이 한 움직임으로 알린다.
