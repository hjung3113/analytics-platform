##### PageConditionCategories

| 페이지 조건 조각 | 상태 | 경계 |
| --- | --- | --- |
| `PageConditionCategories` (`@ap/components`, #2338) | Candidate | `MenuMeta.pageConditions`의 범주 입력만 렌더링. 선언·codec은 [Kernel §5·§6.4](../kernel/05-00-menu-extension-contract.md#5-menu-extension-contract), 표 필터 모델·FilterLine은 §15. |

`PageConditionCategories`는 `declaration`, S1 `values`(디코딩된 키 맵), `onChange(categoryId, nextDecoded \| null)`을 받는다. callback은 해당 범주 소유 키 맵 전체를 교체하고 `null`은 그 범주의 키를 모두 제거한다(제약 없음). multi·groupedChecks·tree의 마지막 체크 해제는 빈 배열을 남겨 `선택한 항목 없음`으로 보인다. select·multi·search·range·date·groupedChecks·tree 입력, 범주별 `지우기`, 보이는 비활성 사유를 제공한다. 숫자·시각 입력은 미완성 문자열을 내부 입력 버퍼에 보존하고 blur 때 S1 codec과 범위 경계를 검증해 전달한다. 날짜는 기존 표 편집기와 같은 `@ap/ui Input`의 `datetime-local`·초 단위를 사용하며 시간대 변환하지 않는다.

`multi`·`groupedChecks`의 선언 `absent: 'all'`(#2341)은 키 없음을 «모든 옵션 체크»로 보이게 한다. 첫 해제는 전체에서 빼서 목록을 쓰고, 다시 전체가 되면 값 목록 대신 키를 지운다. 사용 불가 사유가 있는 옵션은 «모두»에 넣지 않고, `required`와는 함께 쓸 수 없다(Registry 거부). `~none`은 그대로 빈 선택이며 URL 문법·저장 상태·기본 동작(`absent` 없음)은 바뀌지 않는다.

`loadOptions(category, { signal })`은 S1 옵션 응답을 돌려준다. `inputsKey`는 호출자가 세션 세대·Scope·투영 Context(적용 기준 — 적용 전 draft Context는 옵션 조회를 다시 시작하지 않는다)·엔드포인트 입력·준비 상태를 포함한 전체 입력 정체성으로 제공한다. 변경·unmount 때 요청을 취소하고 이전 옵션을 즉시 가리며 늦은 응답은 버린다. 로딩·빈 목록·실패/재시도는 §19 상태 조각을 쓰고 부분 목록은 명시한다. `usePageConditionOptionsLoader(spec, params)`는 엔드포인트 소유 선언을 확인하고 Kernel `useMenuFetch`의 게이트·signal·서버 outcome을 유지하는 연결 훅이다. 여러 엔드포인트 loader의 선택은 호출자가 조립한다. 응답은 범주 전체의 값 유일성·라벨·선언 목록을 검증한 뒤 표시한다.

`tree`는 `treeSources`의 선언 `kind.source` 엔드포인트 id에 대응하는 `HierarchySource`로 읽는다(#2340, Candidate). 선언형 층에서는 `PlatformPage.pageConditionOptions.treeSources`가 같은 맵을 층까지 전달한다. 머리는 다른 범주와 같은 한 줄(`role=heading` `tabIndex=-1` 라벨·선택 수·지우기)이고 키 없음은 `제약 없음`, `~none`만 `선택한 항목 없음`이다. 독립 조각 `PageConditionTree`도 같은 제어 입력과 `category`, `source`, 선택 `pageSize`를 받는다. 연결한 source는 메뉴가 Kernel 요청 게이트와 서버 권한 판정을 보존해 제공한다. `inputsKey` 변경은 페이지·경로·검색·선택 중인 요청을 취소하고 캐시를 즉시 버린다. 기본 50개·최대 200개 페이지, 필요할 때만 자식 펼치기와 `더 불러오기`, 200ms 검색 지연을 쓴다. 검색 결과와 미로딩 선택값은 `resolveAncestors`와 대상의 부모 페이지로 `A › B › C` 경로를 복원한다. 조상 응답은 대상 자신을 포함하지 않는다. 로딩·실패는 값 부재로 추정하지 않으며 삭제 확인 또는 끝까지 조회한 부모 목록에 없는 값만 `이 화면에서 쓸 수 없는 값`으로 남긴다. `HierarchyFailure`의 권한 없음·삭제·오류는 각 상태와 재시도를 보인다. 노드 `target`은 사용하지 않는다.

- `value: 'nodes'`: 선택한 노드 id 하나가 앞으로 로딩할 자손까지 포함한다. 포함된 자손은 체크 상태와 상위 포함 사유로 표시하며 개별 토글로 상위 선택을 해제하지 않는다. 상위를 선택하면 이미 선택한 것으로 확인된 자손 id를 대체한다. 선택되지 않은 상위에 로딩된 선택 자손이 있으면 `mixed`다.
- `value: 'leaves'`: 선택한 잎 id만 전달한다. 상위 체크는 페이지를 끝까지 순회해 잎을 수집하고 전체 후보를 S1 인코더로 검증한 후 한 번만 전달한다. 범주 50값·메뉴 인코딩 2400자 상한 또는 조회 실패면 현재 값을 보존하고 사유를 안에 표시한다. 자르지 않는다. 선택 중 취소·지우기·입력 변경·unmount 시 늦은 완료는 전달하지 않는다. 로딩된 자손이 일부 체크되면 `mixed`, 모든 자손 페이지가 완성되고 모든 잎이 체크되면 `true`다.
- `role=tree`·`treeitem`, `aria-checked=true/mixed/false`, 논리 `aria-level`·형제 위치·펼침 상태와 로빙 포커스를 제공한다. HierarchyNav와 같은 ↑↓←→·Home·End 이동, Enter 펼치기, Space 체크다. 시각 들여쓰기는 60px에서 멈추며 논리 깊이는 제한하지 않는다. 마지막 값 해제는 빈 배열(`~none`), 범주 `지우기`는 키 제거다. 자체 스크롤·overlay·URL 소유권은 없다.

로드한 옵션에 없는 값은 `이 화면에서 쓸 수 없는 값: <원문>`으로 남겨 개별 제거할 수 있다. 로딩·실패 중에는 부재를 단정하지 않고 `현재 값: <원문>`으로 표시한다. S1 codec이 오류 범주를 반환하지 않으므로 호출자는 `issues`와 원래 `rawPairs`를 함께 전달해 입력 원문·사유를 보존한다. 상한은 S1 인코더로 검사해 사유와 함께 거부하며 자르지 않는다. 범주 선언 순서를 지키고 `sections`는 제목 있는 접기로만 묶는다(비연속 범주는 순서를 유지한 연속 구간별 접기). 컨트롤·그룹은 라벨과 사유 설명을 가지며 선택 토글은 라이브 알림을 만들지 않는다. 자체 overlay·portal·고정 폭·scroll layer·적용 수단은 없고 `PageFilterBar` 내용과 ADR-0160 팝오버의 폭을 따른다.

