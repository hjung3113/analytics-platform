### 차트 조작 목록과 단축키 (Decided)

> 구현 상태: 조작 목록, 바인딩 표기·거부·표시 규칙, 키맵 해석과 이벤트 매핑은 `@ap/components` 내부(`packages/sdk/components/src/chart/input/`)에 구현돼 있다. 아직 어떤 차트, 설정 화면, 공개 패키지 내보내기(`index.ts`)도 이 목록을 쓰지 않는다. «보기 되돌리기»(`view.back`)의 최종 기본 키는 **Open**(소유자 결정 대기, 현재 임시 값은 `Shift+KeyZ`)이다.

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
| `view.back` | 보기 되돌리기 | `key` | `Shift+KeyZ`(임시, Open) | `Shift+KeyZ`(임시, Open) |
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
- 매핑 함수(`actionOf`)는 id만 돌려준다. 조작을 실행하고 그 휠 이벤트의 기본 동작을 막는 일(`preventDefault`)은 부르는 쪽이 한다. 막지 않으면 브라우저가 페이지를 확대한다.

#### 저장 형식과 하위 호환

- 개인 설정([ADR-0098](../../adr/0098-adapter-preferences-people-notices-ports.md))의 `chartKeys` 키에 `{ v: 1, set: 'ctrl' | 'letters', own?: Record<string, string | null> }` 모양으로 저장한다. 묶음과 다른 항목만 `own`에 적고 `null`은 끔을 뜻한다.
- 더 새 버전이 적은 알 수 없는 조작 id는 현재 키맵에는 쓰지 않되, 값이 문자열 또는 `null`이면 읽은 값에 그대로 남겨 다시 저장할 수 있게 한다. 조작 id는 이 목록의 id처럼 `<대상>.<동작>` 꼴로 짓는다.
- 읽을 수 없거나 거부되는 바인딩은 그 조작만 묶음 기본값으로 되돌린다. `v`가 다르거나 전체 모양이 맞지 않으면 전체를 기본(`ctrl` 묶음)으로 읽는다.
