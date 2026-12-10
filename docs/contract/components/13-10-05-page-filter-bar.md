##### PageFilterBar

`PageFilterBar`는 메뉴가 전달한 검색·정확 일치 텍스트·분류 선택·맞춤형 필드를 라벨과 함께 한 줄에 배치하고 공간이 부족하면 줄바꿈한다. 입력은 `@ap/ui` `Input`(40px), 분류 값은 `Select`를 사용하며 높이를 덮어쓰지 않는다. 막대는 초안(draft) 표시 전용이고 자체 적용 수단이 없다 — `onApply`와 submit `<form>`([ADR-0112](../../adr/0112-catalog-joins-table-filter-model-analysis-bar-keeps-apply-once.md)에서 제거)은 없으며, 적용 경계는 소비 화면이 소유한다(표 조건은 §15의 조건마다 적용, 분석 조회는 초안 + 적용 한 번). `mode="draft"`는 조회 초안(ADR-0037) 제어 필드의 표식이고 동작을 바꾸지 않는다. 필드 의미·URL page key·값 변경·초기화·draft 적용은 소비 화면이 소유하며, 알 수 없는 현재 Select 값은 선택 가능한 표시값으로 남긴다(ADR-0016). 선택 `defaultCollapsed?: boolean`(기본 false)은 저장된 선호가 없을 때만 초기 접힘을 정한다. 저장된 사용자 선호가 항상 우선한다.

막대는 접이식 하나뿐이다(ADR-0029): 행 모드(비접이식, `onApply` form)는 소비처가 없어 두지 않고([ADR-0112](../../adr/0112-catalog-joins-table-filter-model-analysis-bar-keeps-apply-once.md)) 접기가 기본이자 유일한 형태다. 접힘 줄은 소비자가 제공한 `summaryItems`(필드명+현재값) 전체를 담은 펼치기 버튼 하나와 독립된 접힘 액션이며, 공통 부품은 조건을 생략·요약하지 않는다(말줄임·`+n` 금지, 폭이 부족하면 항목 단위 줄바꿈). 요약값은 펼친 입력과 같은 표시 모델에서 만들고 잘못된 값·미확정 상태도 사실대로 보인다. 접힘 기억(`preferenceKey`별 저장)·펼침/접힘 포커스 이동·disclosure aria는 공통 부품이 소유한다.

선택 옵션 `appliedChips`(`PageFilterAppliedChip` — `PageFilterSummaryItem`에 `title?`·`onClear?`·`clearLabel?`)은 적용된 조건의 칩 줄 하나를 입력 영역 아래 경계선과 함께 더한다(ADR-0112). 칩은 소비자가 계산한 적용 상태에서 파생되고 초안을 반영하지 않으며, 상태와 지우기 소유권은 소비자다. `onClear`가 있는 칩만 × 지우기 버튼을 갖고(`clearLabel` 기본은 번역된 `<라벨> 필터 지우기`), 값은 28자 폭에서 줄여 보이고 전체 라벨·값은 칩의 `title`과 접근 이름에 남는다 — 소비자 `title`이 있으면 툴팁만 대신한다. 줄은 `적용됨`(`Applied`) 머리 글자와 `적용된 조건`(`Applied conditions`) 그룹 이름을 갖고 접힌 상태에서도 보인다. 칩 모양·지우기 버튼은 표 필터 칩과 같은 어휘를 쓰고 표 출력은 바뀌지 않는다. prop을 빼거나 비우면 기존 DOM이 그대로다.

