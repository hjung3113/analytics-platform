## 19. Loading / Empty / Error Taxonomy

`No Data` 하나로 합치지 않는다.

최소 상태:

```text
Idle (not yet queried / required conditions missing)
Loading
Refreshing same context
No matching result
Not collected
Processing delayed
Insufficient coverage
Permission restricted
Query too large
Query timed out
Partial widget failure
Server error
Unknown
```

### 규칙

- QueryState는 idle/loading/refreshing/done과 response, missing, completedAt(number|null), refetch를 제공한다.
  `cancel`은 게이트가 열린 조회가 진행 중이거나 연결이 끊겨 대기하는 동안에만 제공한다. 조회가 끝났거나 게이트가 닫혔거나 이 관찰자가 취소했으면 없다. 같은 조회를 함께 쓰는 관찰자는 각자 `cancel`을 받는다.
  `done`인데 `cancel`이 있으면 표시한 응답은 이전 응답이고 더 새로운 조회가 연결을 기다리는 중이다. 표시할 응답이 없는 첫 조회는 대기하는 동안에도 `loading`이다.
  Apply 게이트의 idle은 중립적인 “아직 조회하지 않았습니다”와 번역된 누락 사유 목록이며 skeleton·empty·오류가 아니다.
  같은 페이지의 조회 바가 모든 누락 사유(같은 `key`)를 표시하고 본문에 표시할 초안 조건이나 편집기 열기 버튼이 없으면 제목만 표시한다. 칸에서도 같은 규칙을 적용한다.
  바가 일부 사유만 표시하거나 바가 없으면 목록을 표시한다. 초안에만 있는 기간과 대상의 문구는 [Components §13.10.5](13-10-05-query-bar.md#펼친-조회-바)를 따른다.
  이전 결과·시각을 즉시 가리고 진행 요청을 취소하며 늦은 응답을 버린다.
- `refetch()`와 `usePlatformQuery`의 `refreshEpoch` 변경은 비활성화·idle 게이트에서 요청을 보내지 않는다. 사용자가 조회를 취소한 상태에서는 둘 다 조회를 재개한다.
  `useMenuQuery`의 `refetchAndWait()`도 같은 게이트를 따르며, 시작하거나 합류한 조회가 끝날 때 완료된다. 오프라인 대기도 조회 수명에 포함한다.
- `usePlatformQuery`의 `refreshEpoch`는 조회 신원에 포함되지 않는다. 값이 바뀔 때 진행 중인 요청이 있으면 끝까지 기다린 뒤 새 요청을 한 번 시작한다. 같은 요청이 진행되는 동안 값이 여러 번 바뀌어도 후속 요청은 하나다.
  같은 신원에 표시할 응답이 있으면, 마지막 값 변경 이후 시작한 요청의 응답이 올 때까지 `refreshing`으로 보인다.
  `useProtectedPlatformQuery`([§17 보호된 단일 조회](../kernel/17-permission-aware-ux.md#17-permission-aware-ux-contract))는 예외로, 응답을 공유 캐시에 두지 않고 활성화·입력 복귀·`refreshEpoch` 변경·`refetch`마다 직전 응답을 같은 렌더에서 가린 뒤 진행 중이던 요청을 중단하고 새 활성화를 시작하며, 현재 활성화의 요청이 종결될 때까지(오프라인 대기 포함) `loading`을 반환한다.
- 첫 조회 로딩 표면: 페이지 바탕(캔버스·목록 바탕) 위의 `QueryView`는 로딩 뼈대를 카드 표면에 그리고, 이미 칠한 표면(`Card`, `Panel`, 대화상자, 시트, 팝오버 등) 안에서는 그 표면을 그대로 써 카드를 겹치지 않는다. 표면의 배경이 반투명이어도 같다. Dock 엔진을 불러오는 동안의 대기도 카드 표면에 뼈대로 표시한다.
  **예외(opt-in, ADR-0114):** `useMenuQuery(spec, params, { keepPrevious: true })`는 같은 훅이 받아들인 마지막 `ok`·`empty` 결과를, *그 엔드포인트의 페이지 입력 `params`만* 바뀌고 세션 세대·투영 Context(Scope·기간 포함)·엔드포인트·게이트(열림, idle 아님)가 같은 동안, 새 응답이 올 때까지 `refreshing`으로 남긴다.
  `params`가 또 바뀌면 그 사이 요청의 응답은 보이지 않고 마지막 요청만 받아들인다.
  새 `params`의 응답이 오면 오류·금지·시간 초과·너무 큼을 포함해 `response`를 바로 대체한다. `QueryView`의 선언 패널은 아래 규칙에 따라 별도 `previousResult`를 표시할 수 있다.
  남긴 동안 `completedAt`은 *남긴 결과를 받아들인 시각* 그대로라 신선도 표시가 정직하고, 새 응답이 오면 새 시각이 된다.
  옵션이 없으면(기본) 위 규칙 그대로 즉시 가린다.
  `keepPrevious`를 켠 `useMenuQuery`의 결과는 추가 선택 필드 둘을 갖는다: `resultParams`(지금 보이는 결과를 불러온 `params`; 보이는 결과가 없으면 `undefined`; `useMenuQuery<P,T>`의 반환 타입 `MenuQueryState<P,T>`에서는 엔드포인트의 `P`로 타입이 정해지고, 다른 훅의 `QueryState<T>`에서는 `unknown`이다)와 `showingPrevious`(남긴 결과의 `params`가 지금 `params`와 다르면 `true`, 라이브 결과면 `false`; 비교는 조회 키와 같은 구조 비교).
  옵션이 꺼졌거나(없음·`false`) 다른 훅이면 두 필드 모두 `undefined`다(`false`가 아니다) — 화면은 이 값으로 옵션을 켠 조회와 아닌 조회를 구분하고, 켜지 않은 조회의 모양·동작은 이전과 같다.
  남긴 결과가 보이는 동안 화면의 제목·설명·드릴/클릭 핸들러·내보내기·쓰기 동작은 현재 선택이 아니라 `resultParams` 기준으로 만들거나 `showingPrevious`일 때 막는다(데이터는 이전 `params`의 것이다).
  남긴 결과는 `QueryView`의 `refreshing` 표시(상태 라벨 `role=status`+접근 가능한 이름, 영역 `aria-busy`)와 함께만 보이고, `showingPrevious`이면 라벨은 「이전 선택의 결과 · 갱신 중」(en `Previous selection · updating`), 같은 `params`의 재조회이면 「같은 조건으로 갱신 중」이다.
  옵션을 나중에 켜면(이미 받아들인 결과가 있는 상태) 그 결과가 바로 남길 범위로 갱신되어 첫 `params` 전환부터 남는다.
  기존 enabled=false·Scope 검증·live 의미는 유지한다.
  신원이 바뀌면 *이전 신원의* 결과를 즉시 가린다.
  같은 신원의 결과가 메모리(5분 이내)에 남아 있으면 다시 읽는 동안 `refreshing`으로 보인다(공유 키를 가진 메뉴·목적지 조회만, ADR-0086).
  `enabled=false`인 인스턴스는 자기가 열려 있을 때 수락한 결과만 보인다. Scope·기간·화면 준비 게이트가 닫히면 노출을 멈춘다. 관찰을 다시 열면 새 요청의 결과를 기다린다.
  세션 세대(어댑터·revision·사용자)가 바뀌면 이전 세대의 결과는 보이지도 남지도 않는다.
  같은 키(메뉴 조회는 엔드포인트·투영 Context·입력, 목적지는 ref)의 열린 인스턴스는 요청 하나를 나눈다. Scope 검증으로 보호하는 메뉴 조회는 현재 검증 세대도 키에 포함한다. 조회 컴포넌트를 다시 마운트해도 이전 검증 세대의 결과는 보이지 않는다. 조회 중(오프라인 대기 포함)에 같은 키의 열린 인스턴스가 하나도 남지 않으면 진행 요청을 취소한다.
  `PanelAddMenu`의 실시간 미리보기는 `@ap/kernel`의 `IsolatedMenuReadProvider`에서 그린다. 이 Provider 안의 조회는 일반 조회와 같은 엔드포인트, 투영 Context, 세션, 권한 및 Scope 검증을 사용한다.
  응답과 거부는 미리보기 안에서만 사용하고 바깥 조회의 캐시와 계층에는 반영하지 않는다. 행을 떠나면 진행 중인 미리보기 조회를 취소한다. 미리보기가 닫히거나 세션 또는 Scope 검증이 바뀌면 이전 `useMenuFetch` 콜백은 요청을 보내지 않는다.
  쓰기의 `ok`·`conflict`·`unknown` 및 `invalidatesOnRefusal`에 맞는 거절 응답에서 `invalidates`에 든 엔드포인트의 진행 중 읽기(첫 읽기 포함)를 취소하고 다시 읽는다. 현재 열린 일반 조회와 미리보기 조회 모두에 적용한다([ADR-0054](../../adr/0054-write-port-declared-actions-idempotency-version.md)·ADR-0086).
- **갱신 표시 띠(ADR-0114):** `QueryView`는 `status=refreshing`인 동안에만(남긴 결과 `showingPrevious=true`와 같은 `params` 재조회 모두) 조회 구역 아래쪽 가장자리에 **겹쳐 띄우는 전체 폭 띠** 하나를 그린다(`absolute inset-x-0 bottom-0`, 24px 고정 높이, `pointer-events-none`이라 아래 결과의 클릭을 막지 않는다). 문구는 「이전 선택의 결과 · 갱신 중」 또는 「같은 조건으로 갱신 중」이고 `text-xs`·secondary 글자·sunken 배경·위 경계선을 쓰며 글자 대비는 4.5:1 이상이다. 긴 문구는 한 줄 말줄임하되 전체 문구를 접근 가능한 이름으로 유지한다. 띠는 흐름 밖이라 평상시에도 갱신 중에도 행·padding·차트 트랙을 예약하거나 더하지 않는다: 본문 위치, 차트 크기, 제목 줄과 차트 도구 줄은 갱신 전후로 같고 띠가 제목·도구 줄 위에 놓이지 않는다. 화면 밀도(compact)·분석 구역 종류(차트·KPI·breakdown)·패널에 따라 위치를 바꾸지 않는다. 띠는 보이는 결과의 맨 아래 24px(표의 마지막 행·pagination 일부)를 갱신 동안 덮을 수 있다. 남긴 본문에만 옅은 tint를 겹친다. 옵션이 꺼진 조회(`showingPrevious=undefined`)는 결과 감싸개를 더하지 않고 기존처럼 본문을 바로 그린다. 옵션이 켜진 조회(`showingPrevious=false | true`)만 실제 레이아웃 상자인 결과 컨테이너를 유지해 라이브↔이전 결과 전환에 본문을 재마운트하지 않으며, `display: contents`를 쓰지 않아 부모의 형제 간격을 유지한다. **옵션은 첫 렌더부터 켠다(turn the option on from the first render).**
  나중에 켜거나 끄면(`undefined`↔정의된 메타데이터) 결과 컨테이너가 생기거나 사라져 본문이 한 번 재마운트되고 본문 로컬 상태·포커스가 초기화될 수 있다. 나중에 켜도 Kernel은 이미 받아들인 결과를 첫 `params` 전환부터 남긴다. `refreshNotice?: 'visible' | 'hidden'`(기본 `visible`)은 같은 전환을 다른 구역이 이미 알릴 때 중복 띠만 숨기며 `aria-busy`·tint를 없애지 않는다. 띠에는 `role=status`와 문구 전체의 접근 가능한 이름을 주고 spinner는 reduced-motion에서 정지한다.
- **선언 패널:** `QueryView`의 `panel`에 `title`, 본문 `height`(px), `kind`(`kpi`·`chart`·`table`·`chart-table`)를 선언한다. `kpi`는 상태 화면에도 남길 `columns` 이름을 받는다. 제목과 메뉴, 본문 순서를 유지한다. 그린 결과의 Data Trust 버튼은 조회 상태 안내가 있어도 남는다(워크스페이스 패널은 푸터, 페이지 흐름 패널은 머리). 선언 높이는 본문 최솟값이다. 더 큰 결과는 페이지 흐름에서 본문을 늘린다. `kpi`는 결과를 그린 뒤 이 최솟값을 두지 않고 KPI 격자의 높이를 쓴다. 조회 중·빈 결과·오류처럼 결과가 없는 상태는 선언 높이를 유지한다. 페이지 흐름에서만 `fill: true`를 선언한 패널은 부모가 준 높이까지 늘어나고, `height`를 본문 최솟값으로 두면서 `size="fill"` 차트와 조회 중·빈 결과·오류 화면에 남은 높이를 넘긴다. 조회 중에는 종류별 중립 뼈대를 사용한다. 갱신 안내는 제목 옆에 두고 3초부터 경과 시간, 10초부터 「조건 좁히기」와 조회가 지원할 때 「취소」를 보여준다. 머리 폭이 좁으면 두 동작은 패널 더보기에 둔다. `refreshNotice="hidden"`은 갱신 중 제목 안내를 숨기고, 지원되는 「취소」는 10초부터 더보기에 둔다. 첫 오류의 복구 동작도 머리 폭이 좁으면 더보기에 둔다. 오류명은 머리의 오류 상세 버튼에 남긴다. `emptyAction`은 빈 결과에서 표시한다. `cancel`은 이 조회 관찰을 멈추고 같은 요청을 보는 다른 관찰자가 없으면 전송을 취소한다. `refetch`는 정지한 관찰을 다시 시작한다. 취소하면 선언 패널은 «조회 취소됨»을 스크린 리더에 한 번 알린다.
  KPI 결과, 로딩 뼈대와 결과 없는 자리표시는 같은 격자를 쓴다. 패널 본문 폭이 34rem 이상이면 한 행에 놓고, 16rem 이상 34rem 미만이면 최대 두 열, 16rem 미만이면 한 열에 행 순서대로 놓는다. 구분선은 같은 행의 이웃 칸 사이와 둘째 행부터 각 칸의 위에 둔다.
  페이지 흐름 패널의 제목, 설명(ⓘ), 더보기(⋯)는 첫 줄에 둔다. 폭이 모자라면 제목을 말줄임하고, 실패·취소 안내와 그 복구 버튼은 다음 줄로 내린다. 한 줄에 들어갈 공간이 부족하면 Data Trust 아이콘과 배지를 함께 다음 줄로 내려 모든 배지를 표시한다.
- `@ap/contracts`의 `isLostRead(response)`는 조회한 내용을 더 보여 줄 수 없는 응답인지 판정한다. `forbidden`, `too_large`, 그리고 `recovery.retryable`이 `false`인 `error`와 `timeout`이 해당한다. `recovery`나 `retryable`이 없는 실패는 해당하지 않는다.
  이전 응답에서 옮겨 둔 값이 있는 화면은 이 응답을 받으면 그 값을 거둔다. 다음 조회가 진행 중이거나 일시 오류로 끝나도 되살리지 않고, 읽을 수 있는 응답을 받은 뒤에만 다시 보여 준다. 사용자가 입력한 값은 거두는 대상이 아니다.
  `QueryState.previousResult`는 옮겨 둔 값이 아니다. 현재 열린 조회 신원 안에서는 권한 거부, 게이트 닫힘, 송신 전 차단만 이 값을 비운다. 패널은 시각과 함께 회색으로 표시하고, 렌더 함수가 `{ stale }`로 그 결과에 대한 동작을 막는다.
- 일반 오류의 `recovery.retryable`이 `false`이면 «다시 시도해도 결과가 같습니다. 관리자에게 추적 번호를 전달하세요.»를, 다시 시도 근거(`retryable: true`, 설비·기간 복구 없음)가 없으면 «관리자에게 추적 번호를 전달하세요.»를 표시한다. `recovery`와 상관없이 다시 시도 단추를 스스로 두는 화면은 `errorGuidance`에 `retryable: true`를 넘기고, `action`이 `stateErrorAction`일 때만 단추를 둔다. 번호 없는 일반 오류와, 패널 미리보기의 오류·시간 초과에는 까닭만 적는다. 원인을 아는 오류의 행동 문구는 그대로다.
- 오류·시간 초과에서만 `previousResult`를 쓸 수 있다. 그 값은 같은 세션과 조회 신원에서 받아들인 마지막 `ok` 응답과 완료 시각을 담는다. `keepPrevious`를 켠 메뉴 조회는 기존 투영 Context 범위 안에서 보존하며 해당 결과의 `params`도 제공한다. 게이트 닫힘, 권한 거부, 송신 전 차단은 이 기록을 비운다. 게이트가 열린 뒤 시작한 요청부터 다시 수락한다. 취소한 관찰자도 현재 키의 권한 거부와 송신 전 차단을 반영하고 수락한 결과를 폐기한다. 선언 패널은 이전 결과를 회색으로 낮추고 제목 옆에 시각을 표시한다. 값과 표는 계속 읽을 수 있다. 렌더 함수의 세 번째 인자 `{ stale }`로 이전 결과에 대한 내보내기·드릴·쓰기 동작을 막고, 현재 조회 입력은 `panel.controls`로 결과 바깥에 둔다. 일반 조회 화면은 현재 `response`를 표시한다.
- 선언 패널의 `DataTrustIndicator`는 현재 조회를 직접 받아 「확인 중」·「확인 불가」·「결과 없음」을 표시한다. 정상 응답에 Trust가 있으면 [신뢰 버튼](18-data-trust.md)을 그린다. 차트가 패널과 같은 결과를 표시하면 신뢰 버튼은 패널에 한 번만 둔다. 0건의 원인이 선택임이 확인된 호출만 `panel.selection`에 선택 이름과 지우기 동작을 제공한다. 공유 안내는 원인별 띠 하나로 묶고, 좁으면 패널 이름과 버튼을 자르거나 가로로 스크롤하지 않고 여러 줄로 놓는다. 띄어쓰기 없는 긴 이름은 띠 안에서 끊는다. 이름 버튼으로 해당 패널에 포커스를 옮기고 「모두 다시 시도」를 제공한다. 공유 안내가 있을 때만 본문 상단에 띠 공간을 쓴다.
- `QueryView.panel`은 페이지 흐름에서 패널 프레임을 소유한다. 작업 영역에서는 패널 하나의 본문에 선언 조회 하나를 둘 수 있다. 탭 제목은 `PanelWorkspacePanel.title`을 쓰고, 상태 칩과 너비에 맞춘 복구 동작은 활성 패널의 머리와 기존 더보기에 둔다. 같은 조건을 다시 조회할 때도 남긴 결과를 흐리게 표시한다. 본문은 작업 영역이 할당한 높이를 쓴다(페이지 흐름의 `panel.height`는 위 선언 패널 문단). 작업 영역에서는 꼬리말에 Data Trust를 표시하고 페이지 흐름에서는 패널 머리에 표시한다. 차트와 패널의 신뢰 버튼 합치기와 도킹 머리의 확대 잠금은 [차트 계약](../chart.md)의 도킹 차트 머리·차트 도구 줄이 정한다. `panel`을 생략한 일반 `QueryView`에는 기존 조회 화면을 표시한다.
- completedAt은 현재 identity에 수락한 모든 종결 응답(오류·timeout·클라이언트 합성 오류 포함)의 클라이언트 epoch ms이며 trust.updatedAt(원천 갱신 시각)과 다르다. 동일 identity refresh는 이전 결과·시각을 유지하고 완료 때 갱신한다. 다시 마운트한 인스턴스가 메모리에 남은 같은 신원의 결과를 보일 때도 그 결과의 `completedAt`(원래 수락 시각)을 보이고 다시 읽은 응답으로 갱신한다. identity 교체·idle에서는 둘 다 null이고 취소·stale 응답은 시각을 찍지 않는다. 초안 편집만으로 적용 결과·시각을 무효화하지 않는다.
- `Not collected`, `Processing delayed`, `Insufficient coverage` 등 원인을 주장하는 상태는 Backend/status source가 현재 요청 Context에 대해 그 원인을 확인한 경우에만 표시한다. 상태 원천과 관측 기준시각을 연결할 수 있어야 하며, UI가 행 수만으로 원인을 추론하지 않는다.
- 성공한 조회가 0건이라는 사실만 확인되면 `No matching result`를 표시한다. 원인/가용성 상태를 확인할 수 없으면 `Unknown`으로 표시한다. **0건 ≠ 수집 중단·미수집·파서 지연**이다. 권한 제한 역시 서버가 확인한 경우에만 그 사유를 표시한다.
- 상태 원천이 아직 없거나 원천 조회에 실패했다면 원인을 단정하지 않는다. taxonomy의 존재가 해당 상태 판정 기능의 구현을 뜻하지 않는다.

**사용자 문구 (Decided, [ADR-0034](../../adr/0034-user-facing-copy-no-contract-vocabulary.md)):** 사용자에게 보이는 문구에는 계약 상태어(Candidate·Open·Deferred), 상태 enum 원문(`unknown`·`source_unavailable`·`clear`·`unsupported`·`apply`), 수식 표기(`[from, to)`, 초 정렬), 계약 문장(세션값을 자동 적용하지 않는다, 다른 Scope로 조용히 대체하지 않는다)을 쓰지 않는다. 이미 있는 번역 라벨(참조만, 이 화면에서 미사용)을 쓴다. 서버 `message`는 본문에 넣지 않고 추적 번호(`추적 번호`, 영어 `Trace ID`; 표 내보내기 파일의 `Correlation ID` 열 이름은 파일 형식이라 그대로) 옆의 접힌 「기술 정보」 안(펴면 접근 가능한 이름 `서버 세부`)에만 보인다. 본문은 계약 오류 코드별 원인과 행동이며, 매핑되지 않는 코드는 일반 오류 문구다. 이 문단은 문구 원칙이고 §19 상태 분류와 `outcome` 분기는 바꾸지 않는다.

