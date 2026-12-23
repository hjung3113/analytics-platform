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

테스트는 `PanelWorkspace`를 `@ap/kernel`의 `I18nProvider` 안에 렌더링한다. `I18nProvider`의 기본 언어는 한국어라 탭은 한국어 제목으로 찾고, jsdom에는 `ResizeObserver`가 없어 시험에서 대역을 넣는다. 도크 엔진은 늦게 불러오므로 첫 탭은 `findByRole('tab', …)`로 기다린다.
