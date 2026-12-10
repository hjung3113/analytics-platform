### PanelWorkspace menu-declared panel actions

Decided (#2432). `PanelWorkspaceProps.panelMenuItems?: (panelId: string) => readonly { id: string; label: Text; onSelect: () => void }[]` lets a menu declare actions for each active panel. Translated items follow **all** platform items (collapse/float included), preceded by one separator. Absent or empty results leave the existing menu unchanged. The SDK does not filter primary panels: the menu decides by returning items or an empty list. Items use the existing dropdown keyboard selection, close and trigger-focus return behavior. Selection calls `onSelect`; the SDK owns no menu content or panel presentation state.

`PanelWorkspaceProps.analysisPanelAddition?: AnalysisPanelAddition` (#2734)는 `PanelAddItem` 목록과 `onAdd(draft: AnalysisPanelDraft)`를 받는다. 작업 영역은 이미 표시하거나 접거나 띄운 패널을 제외하고, 차트는 현재 메뉴에서 분석 선택 키를 읽는 패널을 고른다. 추가 요청은 `{ source: '<menuId>/<panelId>', inputs: { [outputKey]: AnalysisSelection } }`다. 작업 영역을 조립하는 메뉴는 이 요청으로 패널을 열고, 패널은 URL의 선택 입력을 따라간다. 이 옵션을 생략하면 차트에서 패널을 추가할 수 없다.

