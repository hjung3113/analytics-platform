# 공통 컴포넌트

> Scope: PlatformDataTable·DetailDrawer·DataTrustIndicator 등 공통 컴포넌트 계약과 디자인 토큰.  
> 포함 절: §13, §14, §15, §18, §19, §20, §23  
> 색인과 「절 → 문서」 대응표: [06. Platform UI Contract](platform-ui-contract.md)  
> 상태 표기(Decided / Candidate / Open / Deferred): [문서 소유권과 결정 상태](platform-ui-contract.md#문서-소유권과-결정-상태)

절마다 파일 하나다. 절이 20 KB를 넘으면 주제 제목에서 나눴고, 이어지는 파일도 주제별 이름과 색인 행을 가진다. 아래 표에서 절의 파일을 찾는다.

| § | 제목 | 파일 |
| --- | --- | --- |
| §13 (1) | 페이지 조건 레이어 (Candidate, #2339) | [13-01-page-condition-layer.md](components/13-01-page-condition-layer.md) |
| §13 (2) | PanelWorkspace menu-declared panel actions | [13-02-panelworkspace-menu-declared-panel-actions.md](components/13-02-panelworkspace-menu-declared-panel-actions.md) |
| §13 (3) | Panel recipe | [13-03-panel-recipe.md](components/13-03-panel-recipe.md) |
| §13 (4) | PanelWorkspace edge collapse, peek and float | [13-04-panelworkspace-edge-collapse-peek-float.md](components/13-04-panelworkspace-edge-collapse-peek-float.md) |
| §13 (5) | HierarchyNav | [13-05-hierarchynav.md](components/13-05-hierarchynav.md) |
| §13 (6) | ObjectLinks (Decided, #1930) | [13-06-objectlinks.md](components/13-06-objectlinks.md) |
| §13 (7) | PermissionBlockedPanel (#2534) | [13-07-permissionblockedpanel.md](components/13-07-permissionblockedpanel.md) |
| §13 (8) | UI Primitive | [13-08-ui-primitive.md](components/13-08-ui-primitive.md) |
| §13 (9) | RichEditor / RichContentRenderer (Decided, ADR-0127) | [13-09-richeditor-richcontentrenderer.md](components/13-09-richeditor-richcontentrenderer.md) |
| §13 (10).1 | FileAttachButton (#3807) | [13-10-01-fileattachbutton.md](components/13-10-01-fileattachbutton.md) |
| §13 (10).2 | FileAttachButton 끌어놓기 영역 (#3933) | [13-10-02-fileattachbutton-drop-zone.md](components/13-10-02-fileattachbutton-drop-zone.md) |
| §13 (10).3 | 업로드 행 (#3807) | [13-10-03-upload-row.md](components/13-10-03-upload-row.md) |
| §13 (10).4 | FileAttachmentRegion / useFileAttachments (#3808) | [13-10-04-fileattachmentregion-usefileattachments.md](components/13-10-04-fileattachmentregion-usefileattachments.md) |
| §13 (10).5 | FileLink (#3807) | [13-10-05-filelink.md](components/13-10-05-filelink.md) |
|  | FileLink — AnalysisSelectionChipZone | [13-10-05-analysis-selection-chips.md](components/13-10-05-analysis-selection-chips.md) |
|  | FileLink — 플랫폼 컴포넌트별 비고 | [13-10-05-component-notes.md](components/13-10-05-component-notes.md) |
|  | FileLink — Inspector | [13-10-05-inspector.md](components/13-10-05-inspector.md) |
|  | FileLink — PageConditionCategories | [13-10-05-page-condition-categories.md](components/13-10-05-page-condition-categories.md) |
|  | FileLink — ViewSelector·FacetedSetDialog | [13-10-05-view-selector-and-faceted-set-dialog.md](components/13-10-05-view-selector-and-faceted-set-dialog.md) |
|  | FileLink — 펼친 조회 바 | [13-10-05-query-bar.md](components/13-10-05-query-bar.md) |
|  | FileLink — PageFilterBar | [13-10-05-page-filter-bar.md](components/13-10-05-page-filter-bar.md) |
|  | FileLink — AuditTimeline | [13-10-05-audit-timeline.md](components/13-10-05-audit-timeline.md) |
| §13 (11) | TreeMatrix — 서버 윈도 트리 행렬 (Decided, ADR-0169, #1768) | <a id="treematrix--서버-윈도-트리-행렬-decided-adr-0169-1768"></a>[13-11-treematrix.md](components/13-11-treematrix.md) |
| §13 (12) | GroupedSelectionList — 분류된 선택 목록 (Decided, ADR-0155) | [13-12-groupedselectionlist.md](components/13-12-groupedselectionlist.md) |
| §13 (13) | OrderedIntervalTrack — 선언과 상태 (Decided, ADR-0121) | [13-13-orderedintervaltrack.md](components/13-13-orderedintervaltrack.md) |
| §13 (14) | DetailDrawer — docked shell slot (Decided, ADR-0013) | [13-14-detaildrawer.md](components/13-14-detaildrawer.md) |
|  | DetailDrawer — 페이지 형태 `DetailRegions`와 상세 슬롯 공유 | [13-14-detaildrawer-regions.md](components/13-14-detaildrawer-regions.md) |
| §13 (15) | ActivityStream / RichCommentComposer (#3763) | [13-15-activitystream-richcommentcomposer.md](components/13-15-activitystream-richcommentcomposer.md) |
| §13 (16) | FilePreview (#3807) | [13-16-filepreview.md](components/13-16-filepreview.md) |
| §13 (17) | RowReferenceChip (#3807) | [13-17-rowreferencechip.md](components/13-17-rowreferencechip.md) |
| §13 (18) | PanelSettingsDrawer (Decided, #2762) | [13-18-panelsettingsdrawer.md](components/13-18-panelsettingsdrawer.md) |
| §13 (19) | 입력·수정 계약 (Decided, ADR-0183, #3764) | [13-19-00-input-edit-contract.md](components/13-19-00-input-edit-contract.md) |
| §13 (19).1 | 면 고르기 | [13-19-01-surface-choice.md](components/13-19-01-surface-choice.md) |
| §13 (19).2 | InlineEdit | [13-19-02-inline-edit.md](components/13-19-02-inline-edit.md) |
| §13 (19).3 | 서식 문서 (`document`) | [13-19-03-document.md](components/13-19-03-document.md) |
| §13 (19).4 | 스프레드시트 오가기 | [13-19-04-spreadsheet-navigation.md](components/13-19-04-spreadsheet-navigation.md) |
| §13 (19).5 | PastedRowsInput — 여러 행 입력 | [13-19-05-pasted-rows-input.md](components/13-19-05-pasted-rows-input.md) |
| §13 (19).6 | 변경 사유 | [13-19-06-change-reason.md](components/13-19-06-change-reason.md) |
| §13 (19).7 | 되돌리기와 확인 | [13-19-07-undo-and-confirmation.md](components/13-19-07-undo-and-confirmation.md) |
| §13 (19).8 | 저장하지 않은 변경 | [13-19-08-unsaved-changes.md](components/13-19-08-unsaved-changes.md) |
| §13 (19).9 | FormSurface | <a id="formsurface"></a>[13-19-09-formsurface.md](components/13-19-09-formsurface.md) |
| §13 (19).10 | 제출·검증·표시 | [13-19-10-submit-validate-show.md](components/13-19-10-submit-validate-show.md) |
| §13 (19).11 | 사람이 입력하던 키의 대체 | [13-19-11-replacing-typed-keys.md](components/13-19-11-replacing-typed-keys.md) |
| §13 (20) | FormLayout — 입력 폼 배치 | [13-20-formlayout.md](components/13-20-formlayout.md) |
| §13 (21) | FormField — 라벨·입력·도움말·오류 (Decided, #1890, ADR-0161) | [13-21-formfield.md](components/13-21-formfield.md) |
| §13 (22) | StatusChangeControl (Decided, #3763) | [13-22-statuschangecontrol.md](components/13-22-statuschangecontrol.md) |
| §13 (23) | ActorName (#3763) | [13-23-actorname.md](components/13-23-actorname.md) |
| §13 (24) | EntityPicker (#3764) | [13-24-entitypicker.md](components/13-24-entitypicker.md) |
| §13 (25) | PersonPicker (#3764) | [13-25-personpicker.md](components/13-25-personpicker.md) |
| §13 (26) | Domain Component | [13-26-domain-component.md](components/13-26-domain-component.md) |
| §14 | 14. Platform Component Promotion Rule | [14-platform-component.md](components/14-platform-component.md) |
| §15 (1) | Static Table selection (#2192) | <a id="15-platform-data-table-contract"></a>[15-01-static-table-selection.md](components/15-01-static-table-selection.md) |
| §15 (2) | PlatformDataTable features | [15-02-platformdatatable-features.md](components/15-02-platformdatatable-features.md) |
|  | PlatformDataTable features — Filter line and editor | [15-02-platformdatatable-filter-line.md](components/15-02-platformdatatable-filter-line.md) |
|  | PlatformDataTable features — Toolbar line and result line | [15-02-platformdatatable-toolbar-and-result-line.md](components/15-02-platformdatatable-toolbar-and-result-line.md) |
|  | PlatformDataTable features — Given rows | [15-02-platformdatatable-given-rows.md](components/15-02-platformdatatable-given-rows.md) |
| §15 (3) | 열 묶음 (Decided, ADR-0166, #2418) | [15-03-column-groups.md](components/15-03-column-groups.md) |
| §15 (4) | 표 내보내기·복사 구현 계약 | [15-04-table-export-copy.md](components/15-04-table-export-copy.md) |
| §15 (5) | 메뉴 선언 Workbook 내보내기(#860) | [15-05-menu-declared-workbook-export.md](components/15-05-menu-declared-workbook-export.md) |
| §15 (6) | Platform Table과 Domain Table의 경계 | [15-06-platform-table-vs-domain-table.md](components/15-06-platform-table-vs-domain-table.md) |
| §18 | 18. Data Trust Contract | [18-data-trust.md](components/18-data-trust.md) |
| §19 (1) | 규칙 | <a id="19-loading--empty--error-taxonomy"></a>[19-01-rules.md](components/19-01-rules.md) |
| §19 (2) | 공유 위젯 응답 (Decided, #2535 A안) | [19-02-shared-widget-response.md](components/19-02-shared-widget-response.md) |
| §19 (3) | 가공 상태 원천과 트레이스 노출 수준 (Decided, 2026-09-26) | [19-03-derived-state-provenance.md](components/19-03-derived-state-provenance.md) |
| §19 (4) | 응답 스키마 형태 (Decided; 필드명·enum 문자열은 Candidate) | [19-04-response-schema-shape.md](components/19-04-response-schema-shape.md) |
| §20 | 20. Detail Surface Contract | [20-detail-surface.md](components/20-detail-surface.md) |
| §23 | 23. Design Tokens | <a id="23-design-tokens"></a>[23-design-tokens.md](components/23-design-tokens.md) |
