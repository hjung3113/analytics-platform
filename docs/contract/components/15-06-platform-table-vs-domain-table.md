### Platform Table과 Domain Table의 경계

Platform이 소유:

- interaction
- loading/error
- column preference
- selection model
- toolbar layout

Domain이 소유:

- column definition
- cell business meaning
- row actions
- domain filter

페이지 조건의 초안 막대와 입력 primitive는 `PageFilterBar`(초안·접이식)가 공통화한다. 관리 화면의 필터 초안·적용(`useFilterDraft`·`useManagementFilters`·`FilterApplyButton`)은 한 표 필터 모델(ADR-0105)로 바뀌어 지웠고, 지표 카탈로그도 같은 모델로 옮겨 `PageFilterBar`의 행 모드(비접이식·`onApply` form)는 소비처가 없어 삭제됐다(ADR-0112). 메뉴는 필터 의미·URL page key·초기화 키 목록을 소유한다. 이 경계는 표 툴바의 컬럼·복사·내보내기 동작을 바꾸지 않는다(ADR-0016).

---

