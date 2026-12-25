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

`PanelWorkspace`의 `panels`를 직접 쓰던 메뉴를 선언으로 옮길 때 달라지는 것이다. 저장 키, 프리셋 ID, 패널 ID를 그대로 두면 저장된 배치도 그대로 열린다.

- **출력:** 자리를 따로 적지 않고 `'*'`에 들어가는 패널은 `placement: 'preset'`을 받고, `added`는 항상 `roles` 뒤에 온다. `panels[]`를 그대로 견주던 시험은 이 두 가지를 새 값으로 고친다.
- **닫힌 역할:** `conditional(역할, false)`도 `title`과 `render`가 있어야 한다. 그릴 것이 없으면 `render: () => null`을 준다. `{ row }`를 선언한 조건부 역할은 어느 트리에도 적지 않아도 된다.
- **패널 목록:** 변환된 `panels[]`에는 배치 자리의 id가 들어간다. 설정 서랍과 `패널 추가`가 이 배열을 읽고 있었다면 `declaredWorkspace`의 `settings: true`와 `add.shown`으로 바꾼다.
- **본문의 상태:** 조회 조건이 바뀌어도 본문은 다시 마운트되지 않는다. 처음부터 다시 시작해야 하는 본문은 메뉴가 `render` 안에서 조건으로 만든 `key`를 준다.
- **시험할 것:** `숨기기`와 `다시 보기`의 자리는 선언이 아니라 [작업 영역이 기억](12-08-toolbar-and-panel-removal.md)하므로 메뉴에서 다시 시험하지 않는다.
