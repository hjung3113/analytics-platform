### 12.8 PanelWorkspace — 고정 작업 영역 선언 API (#4493)

[PanelWorkspace](12-08-panelworkspace.md)의 정적 패널 구성은 `@ap/components` 루트의 선언 빌더(`workspace`, `tabs`, `split`, `column`, `preset`, `named`)와 타입(`WorkspaceRole`, `WorkspaceTree`)으로 작성한다. 메뉴가 역할·기본 패널·배치 트리(또는 단일 프리셋·`fit`/`stack` 기본이 다른 이름 붙은 프리셋)·`mode`·`compact` 규칙만 선언하면 `workspace(...)`가 `PanelWorkspaceProps`를 직접 돌려준다(`<PanelWorkspace {...workspace({ ... })} />`).

- **빌더:**
  - `tabs(...roles)`: 비어 있지 않은 탭 그룹.
  - `split([weight, tree], ...)`: 가로 분할(자식 2개 이상).
  - `column([weight, tree], ...)`: 세로 분할(자식 2개 이상).
  - `preset(id, label, tree)`: 이름 있는 단일 프리셋.
  - `named({ fit, stack }, presets)`: 이름 있는 여러 프리셋과 모드별 기본 프리셋.
  - `workspace({ key, label, roles, primary, layout, mode?, compact? })`: 선언을 `PanelWorkspaceProps`로 변환한다.
- **변환 규칙 (`workspace`):**
  - `key` → `persistKey`, `mode` → `initialMode`, `compact.below` → `compactBelow`, `compact.layout` → `compactLayout`. 생략된 선택 필드는 출력 객체에서 뺀다.
  - `roles`의 선언 순서대로 `panels`를 만든다. `role.height`는 `preferredHeight`로, `primary`와 일치하는 역할에만 `primary: true`를 붙인다. `icon`·`minWidth`·`minHeight`·`badge`는 있을 때만 넘긴다.
  - 맨 트리는 단일 프리셋 `default`로, `preset`은 그 `id`로, `named`는 JavaScript 고유 키 열거 순서(배열 인덱스 같은 정수형 ID가 오름차순으로 먼저 오고, 나머지 문자열 키는 삽입 순서)대로 `presets`를 만든다. `named`의 `defaults.fit`은 `initialPreset`이고, `defaults.stack`은 `defaults.fit`과 다를 때만 `stackPreset`에 넣는다.
- **검사:** 런타임에서는 타입만으로 막을 수 없는 무결성만 검사한다. 타입이 있는 호출자도 같은 역할을 한 트리에 두 번 넣거나 선언한 역할을 트리에서 빼먹을 수 있으므로 각 프리셋 트리와 `compact.layout`에서 중복 역할과 누락 역할을 예외로 거부하며, `named`에서는 `defaults.fit`·`defaults.stack`이 방출된 프리셋 ID에 없는 경우(빈 프리셋 맵 포함)도 예외로 거부한다. 빈 `roles`, 선택 키가 있는 `roles`, 알 수 없는 `primary`·역할·`named.defaults`, 빈 `tabs`, 자식 2개 미만 분기는 타입이 컴파일 시점에 막고(넓은 맵 등으로 타입을 우회한 `named.defaults`는 위 런타임 검사가 거부한다), ID 형식·크기·가중치는 `PanelWorkspace`가 원래 예외로 검사하지 않으므로 선언 계층에서 중복 검사하지 않는다.
- **호환성:** 저장 키, 프리셋 ID, 패널 ID, `data-workspace-primary` 표식, 저장 바이트 형식, 900px 기본 `compactBelow`와 읽기 시 무쓰기 규칙은 직접 `PanelWorkspaceProps`를 넘길 때와 같다.
