# 계층 행과 평면 열의 서버 윈도 행렬은 독립 SDK 부품으로 제공한다

상태: **Decided (2026-11-18)**.
- 결정자: 사용자 — #2434, #1768.

한 단계 서버 그룹을 갖는 `PlatformDataTable`에 여러 단계 트리·행 전체 그룹 표면·셀 단위 2차원 선택을 덧붙이면 표의 행 선택·쪽 넘김·접근성 의미가 달라진다. 새 부품은 선택 사용이며 기존 표를 고치지 않는다. 세부 행동·타입·접근성의 소유 문서는 [Components §13 TreeMatrix](../contract/components/13-11-treematrix.md#treematrix--서버-윈도-트리-행렬-decided-adr-0169-1768)다.

## 결정

- `@ap/components`의 `TreeMatrix`를 계층 축 하나(행) × 평면 축 하나(열)의 독립 부품으로 제공한다. 업무 이름·비교·판정·탐색·개수·조회는 소비자와 서버가 정한다. SDK는 렌더러, 고정 열, 톤, 가상 여백, 셀 선택·키보드·활성화와 범용 제어를 소유한다.
- `@ap/contracts`에 축 중립 `MatrixNode`, `MatrixColumn`, `MatrixWindowQuery`, `MatrixWindow<N>`를 둔다. 브라우저에는 서버가 평탄화한 한 윈도만 전달하고 전체 필터 결과의 개수는 서버가 제공한다. 기존 필터 모델·editor·URL codec과 표 크기를 가져오되 표 파일은 바꾸지 않는다.
- 활성화 제스처는 소비자 선언 `activateOn`이다. 기본은 Enter이며 click/doubleClick을 골라도 Enter는 항상 활성화한다. 모든 소비자에게 동등한 키보드 경로를 보장하려는 이유다. 선택·클릭으로 Global Context를 바꾸지 않는다.
- 행별 강조는 값/범위 규칙, 채움 없는 점선, 일치 열의 합집합 좁히기를 제공한다. chart zoom과 같은 일시적 상태로 두고 URL·Saved View에 저장하지 않는다. 단계 순서와 필터는 소비자의 page key다.
- 평면 엔터티를 행에 놓는 보기는 계층의 잎을 표의 열로 조립한다. 표에 열 가상화가 없으므로 DOM 크기, 머리글 가독성, 스크린리더 탐색을 고려한 열 한도는 소비자가 선언한다. 현행 조립 방식과 Configuration 한도는 [Components §13 TreeMatrix](../contract/components/13-11-treematrix.md#treematrix--서버-윈도-트리-행렬-decided-adr-0169-1768)를 따른다.

## Considered Options

- **(A) PlatformDataTable 확장:** 채택하지 않음. 기존 한 단계 그룹, 행 단위 선택, 표 접근성 모델을 다단 트리·셀 그리드로 바꾸며 기존 소비자의 회귀 범위를 넓힌다.
- **(B, 채택) 독립 선택형 TreeMatrix + 기존 범용 조각 재사용:** 서버 윈도와 셀 그리드 의미를 분리하고 필터·크기·primitive를 공유한다. 다른 도메인의 동일 축 구조도 소비할 수 있다.
- **(C) 메뉴 안에 프로토타입 유지:** 채택하지 않음. 도메인을 모르는 완결된 부품은 소비자 수와 관계없이 SDK에 둔다는 [ADR-0052](0052-rich-content-stays-in-the-sdk.md)를 따른다.
- **(D) 전체 데이터를 받아 클라이언트 트리/필터 계산:** 채택하지 않음. 데이터량에 따라 브라우저 비용이 커지며 전체 결과의 서버 개수·권한·필터 의미와 갈라진다.

## 결과

- 기존 표·화면의 기본 동작을 바꾸지 않는 새 export다. MARS Configuration이 메뉴별 CFG 비교·조회·URL·항목 탐색을 연결한다(#2434, PR #2504).
- `fill`은 공통 page-bound 등록을 사용하므로 프로토타입의 페이지 높이 측정 우회를 가져오지 않는다. 빗금은 기존 색 변수만 쓰는 유틸리티다.
