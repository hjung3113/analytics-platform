#### 선언 예

가장 작은 역할은 `{ title, render }`이다. `title`과 `label`은 `{ ko, en }`이다. 트리 하나, 이름 있는 프리셋 하나, 모드마다 다른 프리셋을 차례로 보인다.

```tsx
import { column, conditional, named, PanelWorkspace, preset, split, tabs, workspace, type WorkspaceAddedRole } from '@ap/components';

const text = (ko: string, en: string) => ({ ko, en });
const Body = ({ name }: { name: string }) => <p>{name}</p>;
const roles = {
  overview: { title: text('개요', 'Overview'), render: () => <Body name="overview" /> },
  detail: { title: text('상세', 'Detail'), render: () => <Body name="detail" /> },
};

// 트리 하나: compare는 detail 옆 탭으로 열리고, 열려 있는 동안 켜져도 같은 자리에 온다.
function DemoTree({ comparing }: { comparing: boolean }) {
  return <PanelWorkspace {...workspace({
    key: 'demo-tree', label: text('데모', 'Demo'), primary: 'overview',
    roles: { ...roles, compare: conditional({ title: text('비교', 'Compare'), render: () => <Body name="compare" /> }, comparing) },
    layout: split([60, tabs('overview')], [40, tabs('detail', 'compare')]),
  })} />;
}

// preset: 프리셋 id와 이름을 정하고, 사용자가 더한 패널과 아래 줄을 받는다.
function DemoPreset({ extras, trend }: { extras: WorkspaceAddedRole[]; trend: boolean }) {
  return <PanelWorkspace {...workspace({
    key: 'demo-preset', label: text('데모', 'Demo'), primary: 'overview', mode: 'fit', added: extras,
    roles: { ...roles, trend: conditional({ title: text('추세', 'Trend'), render: () => <Body name="trend" />, placement: { below: 40 } }, trend) },
    layout: preset('base', text('기본 배치', 'Default'),
      column([60, split([60, tabs('overview')], [40, tabs('detail', '*')])], [40, tabs('trend')])),
  })} />;
}

// named: 화면 맞춤과 아래로 쌓기가 다른 트리로 시작하고, 700px 미만에서는 한 묶음이 된다.
function DemoNamed() {
  return <PanelWorkspace {...workspace({
    key: 'demo-named', label: text('데모', 'Demo'), primary: 'overview', mode: 'fit', roles,
    layout: named({ fit: 'wide', stack: 'tall' }, {
      wide: { label: text('가로', 'Wide'), tree: split([60, tabs('overview')], [40, tabs('detail')]) },
      tall: { label: text('세로', 'Tall'), tree: column([50, tabs('overview')], [50, tabs('detail')]) },
    }),
    compact: { below: 700, layout: tabs('overview', 'detail') },
  })} />;
}
```

훅을 작업 영역 위에서 부르는 메뉴는 그 결과를 `panels`에 준다. 선택 제공자와 알림은 메뉴가 한 번 그린다. `PANELS`, `ORDERS`, `DaysTable`은 메뉴의 것이다.

```tsx
function OrdersWorkspace({ depth, sort }: { depth: number; sort: string }) {
  const panels = useWorkspacePanels(PANELS, { depth });
  const { tx } = useI18n();
  return <AnalysisSelectionInstances instances={panels.selection.instances} publishers={panels.selection.publishers}>
    {panels.notice && <p role="status">{tx(panels.notice)}</p>}
    <DeclaredWorkspace {...ORDERS} panels={panels} settings={{ subject: JSON.stringify([depth, sort]) }} explain
      bodies={{ days: panel => ({ title: panel.mode === 'hold' ? text('유지 중인 날짜', 'Held days') : text('날짜', 'Days'), render: () => <DaysTable reads={panel.reads} /> }) }}
      reason={panel => panel.problem === 'missing' ? <p role="status">{panel.panel}</p> : undefined} />
  </AnalysisSelectionInstances>;
}
```

테스트는 `PanelWorkspace`를 `@ap/kernel`의 `I18nProvider` 안에 렌더링한다. `I18nProvider`의 기본 언어는 한국어라 탭은 한국어 제목으로 찾고, jsdom에는 `ResizeObserver`가 없어 시험에서 대역을 넣는다. 도크 엔진은 늦게 불러오므로 첫 탭은 `findByRole('tab', …)`로 기다린다.

#### 손으로 쓴 작업 영역 옮기기

직접 작성한 `panels`와 `presets`를 작업 영역 선언으로 옮긴다. 저장 키, 프리셋 ID, 패널 ID와 저장 범위를 유지하고 기존 배치 선언을 같은 의미로 옮기면, 기존 저장 배치를 이어서 읽는다.

- **출력:** `placement`를 따로 지정하지 않은 `added` 패널은 `layout` 트리(이름 있는 프리셋 포함)의 `'*'`에 들어가면 `placement: 'preset'`을 받는다. `added`는 항상 `roles` 뒤에 온다. `panels[]`의 값과 순서를 직접 비교하는 시험은 이 두 가지를 새 값으로 고친다.
- **닫힌 역할:** `conditional(역할, false)`도 `title`과 `render`가 있어야 한다. 그릴 것이 없으면 `render: () => null`을 준다. `placement: { row: … }`로 줄을 지정한 조건부 역할은 어느 트리에도 적지 않아도 된다.
- **패널 목록:** `panelSlots`로 연 패널은 변환된 `panels[]`에서 `slot`을 ID로 가진다. `slot`은 열린 패널의 자리를, `패널 추가` 목록의 항목 ID는 목록의 항목을 가리킨다. 두 값이 같을 수도 있다. 이 배열을 읽던 설정 서랍은 `settings: true`로, `패널 추가`는 `panels`·`bodies`와 함께 `add: true`나 `add.items`로 바꾼다. `add.shown`에는 고정 역할이 이미 그리고 있는 항목의 ID만 적는다.
- **본문의 상태:** 같은 패널이 계속 열려 있고 본문의 컴포넌트와 `key`가 같으면, 조회 조건을 바꿔도 본문 상태가 이어진다. 조건이 바뀔 때 초기화하려면 `render`에서 본문에 조건으로 만든 `key`를 준다.
- **시험할 것:** 숨긴 패널을 다시 열 때의 위치 복원은 [작업 영역이 맡으므로](12-08-toolbar-and-panel-removal.md) 메뉴에서 다시 시험하지 않는다.
