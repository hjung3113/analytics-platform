## 13. Shared Component Layers

| 컴포넌트 | 역할 |
| --- | --- |
| `ApprovalReviewPanel` (`@ap/components`, #2765) | 신청자·시간·공유 대상, 공식 등록 신청 내용 또는 승인본과의 차이, 저장된 지표 버전, 시스템 승인 단계, 승인본 전환을 그린다. `ApprovalReviewFrame` (`@ap/shell`)은 검토 머리와 승인·반려·신청 거두기를 맡는다. [진입·복원 계약](../kernel/21-00-saved-view-contract.md#21-saved-view-contract). |

### 페이지 조건 레이어 (Candidate, #2339)

`PageConditionLayer`는 `PageConditionCategories`의 선언 순서·범주별 「지우기」·section 접기를 담는 비모달 편집 표면이다. 제목은 「페이지 조건」이며 전역 Context(기간·Scope·Condition·Selection 등)는 읽기 전용 요약과 「조회 조건에서 바꾸기」 진입으로만 제공한다. 전역 편집은 기존 Context 바에서 한다. body overlay의 위치·폭·쌓임은 [Layout §8](../layout/08-00-shell-slots.md#8-shell-slots)이 소유한다. 적용 모드에서 층이 열려 있는 동안 조회 줄의 「적용」은 같은 자리에서 비활성이 되고(`QueryBarExtension.applyHint`, 툴팁·보조 설명) 층 바닥 「적용」이 하나뿐인 적용 동작으로 남는다(같은 draft·같은 `apply`). 층 머리의 전역 Context 요약은 적용 대기 중인 조회 조건 변경 건수를 함께 알린다. 둘 다 시안 단계의 Candidate이며 소유자 확인으로 되돌릴 수 있다.

`PlatformPage`가 메뉴 선언을 읽어 자동 조립한다. 메뉴는 동적 옵션이 있으면 S2의 `usePageConditionOptionsLoader` 결과(`loadOptions`, `ready`)와 옵션 입력 신원(`inputsKey`)만 `pageConditionOptions`로 전달한다. SDK가 세션 세대·Scope·Context와 합쳐 옵션 요청을 취소/재시작한다. 선언 키의 요약은 S1 파생 함수가, 나머지 키의 요약은 메뉴의 `queryBarExtension`이 소유한다. 동적 요약에서 확인되지 않은 옵션은 원래 id를 보존한다.

트리거는 `aria-expanded`·`aria-controls`를 가지고, 범주별 칩 ×와 「모두 지우기」는 레이어 소유 page key만 지운다. Apply 메뉴에서는 초안만 바꾸고 「미적용 변경 있음」을 남긴다. 전역 Context와 패널 필터는 지우지 않는다. 여러 키를 가진 date/groupedChecks도 범주당 칩 하나다. `~none`은 「선택한 항목 없음」이고 제약 없음과 다르다.

레이어는 `role=dialog`, `aria-modal=false`, 제목 연결을 가지며, 열 때 제목으로 포커스를 옮긴다. 필수 범주 누락이나 codec 문제가 있으면 자동으로 열고 첫 문제 범주로 포커스를 옮긴다. 그 밖에는 닫힌 채 시작한다. 바깥 클릭으로 닫히지 않으며 결과를 읽거나 Tab으로 레이어 밖으로 나갈 수 있다. Esc는 포커스가 안에 있을 때만, 내부 Select/popover가 먼저 받은 뒤 한 단계씩 닫는다. 닫으면 트리거로 복귀한다. 닫힌 동안 적용 요약이 바뀐 경우만 마운트된 polite 영역에서 한 번 알리고, 열기·닫기 자체는 알리지 않는다.

Apply footer의 「적용」·「되돌리기」는 Context 바와 같은 `useQueryDraft` 동작이다([Kernel §11](../kernel/11-00-global-context-bar.md#11-global-context-bar)). live 메뉴는 footer Apply가 없고 변경마다 `setPage`로 반영한다. 한 번 연 세션의 첫 변경만 push하고 나머지는 replace하여 뒤로가기 한 번으로 진입 전 조건으로 돌아간다. 열림 상태는 저장하지 않는다. pin·전역 편집은 범위 밖이다. 시각은 소유자 캡처 확인 전 Candidate다.

> 디자인 시스템 원본은 SDK `@ap/ui`가 소유한다([ADR-0043](../../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md), [ADR-0046](../../adr/0046-design-system-source-moves-to-platform-whole-package.md)). 기능 화면은 SDK 부품을 `@ap/ui`에서 직접 소비하고, `src/ui`는 기능 도메인 표현 부품을 소유한다.


컴포넌트는 세 층으로 나눈다.

```text
UI Primitive
    ↓
Platform Component
    ↓
Domain Component
```

예:

```text
Button
  ↓
PageActionButton
  ↓
EquipmentDeactivateButton
```

