# Forms design rules

[Shared platform design](../../../../../DESIGN.md)

### 입력 폼 화면

입력 폼 화면은 `@ap/ui`의 `FormLayout`을 쓴다. 기본은 가운데 한 열(최대 896px, 간격 단위 224)이다. 주 입력이 긴 선택 목록이면 본문 전체 폭에 목록과 요약을 나눈다. 열 비율·고정 위치·읽기 순서는 [입력 폼 배치](../../../../../docs/contract/layout/12-09-form-placement.md#129-입력-폼-배치)를 따른다.

- 카드 한 장에 `elevation-panel`·`surface-card`·`radius-card`. 간격 단위는 4px. 카드 안 여백·필드와 섹션 사이 4단위, 라벨과 입력 사이 2단위.
- 폼 안 선택 목록은 안 여백 4단위, `GroupedSelectionList`의 `comfortable` 밀도. 행 위아래 여백 각각 3단위, 행 사이 2단위.
- 기본 폼은 마지막 동작 줄 위에 `border-subtle`. 선과 동작 사이 4단위, 동작은 오른쪽 정렬. 긴 목록 폼의 동작은 요약 열 끝에 배치.
- 요약 열은 `surface-sunken`, 안 여백 4단위와 항목 간격 2단위. 권한 그룹처럼 한 줄짜리 내부 섹션도 `surface-sunken`, 안 여백 3단위와 항목 간격 2단위.

입력·수정의 동작 규칙(제자리 편집, 저장 시점, 서식 문서, 되돌리기·확인, 저장하지 않은 변경, 키보드, 제출·검증)은 [입력·수정 계약](../../../../../docs/contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183)이 소유한다. 이 문서는 그 규칙의 모양만 정한다.

- **면 고르기:** 있는 값 고치기는 제자리, 짧은 만들기는 대화상자, 긴 글이 있는 만들기는 비모달 상세 패널의 «새로 만들기» 상태나 `FormLayout` 화면, 입력이 필요한 결정은 그 자리의 인라인 패널. 대화상자 위 대화상자, 드로어 위 드로어는 그리지 않는다.
- **필수 표시:** 필수 칸에 글자 «필수»(`requiredMark="text"`), 선택 칸에는 표시가 없다. 별표는 쓰지 않는다.
- **제자리 편집의 모양:** 읽기 모양과 편집 모양은 같은 상자 치수를 써서 화면이 움직이지 않는다. 편집 권한이 없으면 마우스를 올려도 상자와 연필이 나오지 않는다. 연필·테두리의 표현은 실제 화면 시안으로 정한 안을 따른다.
- **토스트:** 성공 토스트는 약 4초 뒤(되돌리기가 있으면 8초) 스스로 닫히고, 동시에 두 개까지 보인다. 오류는 입력 가까이에 두고 토스트에만 두지 않는다.

[Toast rules](../../../../../docs/contract/components/13-19-07-undo-and-confirmation.md) · [Submission and validation](../../../../../docs/contract/components/13-19-10-submit-validate-show.md#제출검증표시) · [Disabled reason placement](../../../../../docs/contract/components/13-19-09-formsurface.md#formsurface)
