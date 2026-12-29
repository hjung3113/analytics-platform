<a id="ctx-time"></a>
<a id="63-시간-계약-decided-tz-값다중-사업장-같은-날짜는-open-domain-decision"></a>
### 6.3 시간 계약 (Decided; 다중 사업장 같은 날짜·교대일/영업일은 Open domain decision)

> **참조 `CTX-TIME` — 이 절이 전역 Context·URL 시간 계약의 원본이다.** 문서 탐색용 식별자이며 공개 API 버전이 아니다. 결정 상태·예외·미결은 아래 해당 문단을 읽는다. 위 두 anchor는 안정 참조와 과거 제목 링크 호환용이며 제목 변경 때도 유지한다.
>
> **의존:** [03 시간 계약](../../architecture/backend-stack.md#시간-계약-중요--2차-리뷰에서-발견된-실수)의 원천 wall-clock, §6.1의 초 정렬·원천 정밀도 및 §6.2의 Scope, [01 R/H 정책 원본](../../architecture/architecture-and-data-contract.md#late-arrival-policy). `defaultRangeTo`의 의미는 이 절, `R`/`H`의 의미는 01이 소유한다.

기간은 파서 원본과 같은 시간대 없는 설비 wall-clock으로 전달하며 임의로 UTC로 변환하지 않는다. 시간의 원천 의미는 `../architecture/backend-stack.md`를 따른다. 아래는 이 wall-clock 계약 위에서 **메커니즘 수준으로 확정한** 항목이다. TZ 실제 값은 한국(Asia/Seoul) 단일값으로 우선 확정했다(해외 사업장인 중국 시안·미국 오스틴 실존은 확인됐으나 확장은 아직 미착수). 다중 사업장이 실제로 편입될 때의 "같은 날짜" 의미와 교대일/영업일 의미는 여전히 Open domain decision이다.

**구간 경계와 datetime 문자열 (Decided):** 공통 조회 경계는 half-open `[from, to)`이며 `from < to`를 요구하고 잘못된 날짜는 보정하지 않고 거부한다. v1 URL의 `from`/`to`는 정확히 `YYYY-MM-DDTHH:mm:ss`(naive, `Z`/offset·소수초·날짜-only는 형식 오류)다. 원천값·조인 키·occurrence anchor의 정밀도는 축소하지 않으며, 경계 비교는 원천 전체 정밀도로 한다(`to=10:00:00`이면 `10:00:00.000`과 `10:00:00.500` 모두 제외). v1의 초 단위 입력 제한은 원천 정밀도 축소가 아니라 **신규 제품 제한**이다.

**날짜만 선택한 경우 (Decided):** URL에는 datetime만 허용한다. 달력에서 고른 양끝 포함 구간 `[D1, D2]`는 UI에서 `[D1T00:00:00, (D2+1일)T00:00:00)`으로 변환해 URL에 쓴다("다음 날"은 naive 달력 연산이지 UTC instant+24시간이 아니다). 교대일·영업일·다중 사업장 같은 날짜 의미는 이 결정 밖(Open domain decision)이다.

**원천 시간대 미확인 시 처리 (Decided):** 단일 설비, 또는 동일 wall-clock 기준이 확인된 설비 집합은 절대 TZ를 몰라도 naive 범위로 조회할 수 있다. 임의의 기본 TZ를 가정하거나 URL `from`/`to`를 UTC 필터로 바꾸거나 확인 안 된 다른 시간역과 축을 병합하지 않는다. TZ 미확인은 Data Trust에 표시한다. 확인된 TZ 이름이 있어도 DST 등으로 변환이 항상 가능한 것은 아니므로, 확인된 이름 ≠ 변환 가능이다. 이 결정이 향후 별도 UTC 분석 API 자체를 영구 금지하는 것은 아니다.

**복수 설비 시간축 병합 가드 (Decided):** 서로 다른 설비를 같은 시간축/버킷으로 병합하는 조회는 **서버 소유 assertion**이 있을 때만 허용한다(비보장을 "경고 후 허용"으로 약화하지 않는다). `scopeId`나 클라이언트가 보낸 시간역 id는 증명이 아니다. 최소 assertion 계약: `(equipmentId, timeDomainId, validFrom, validTo)`, 범위 `[validFrom, validTo)`(해당 설비의 naive wall-clock, 내부 정밀도 유지 — 지금 특정 테이블·마이그레이션을 요구하지 않는다). 실제 조회 대상 설비 전체에 대해 요청 `[from, to)` 전체가 빈틈없이 덮이고, 그 구간들의 `timeDomainId`가 모두 같을 때만 병합을 허용한다(한 설비가 요청 중간에 도메인을 바꿔도 v1 병합은 거절). 덮이지 않은 구간이 있으면 `time_domain_unverified`, 확인된 도메인 불일치가 있으면 `time_domain_mismatch`이며, 둘 다 `outcome=error`(요청 검증 오류, correlation id)로 처리하고 `empty`/`unknown`/경고 후 병합으로 위장하지 않는다. 이력 없는 현재 스냅샷으로 과거 구간을 소급 증명하지 않는다. 서로 다른 시간역의 **분리** 조회는 계속 허용한다. **Site 전체 보증 (Decided, [ADR-0172](../../adr/0172-site-wide-time-domain-guarantee.md)):** 배포가 `(site, timeDomainId, validFrom, validTo)`로 «그 Site의 모든 설비가 이 구간에 한 시간 기준»을 보증하면, 그 Site 안 모든 설비의 위 최소 assertion을 같은 값으로 낸 것과 같다. 위 최소 계약보다 약하지 않다: 덮임·단일 도메인·반개구간·소급 금지 규칙은 그대로 적용하고, 다른 Site의 보증은 증명이 아니다.
보증을 새 설비·원천 변경·창 갱신에 맞게 유지하는 책임은 배포에 있으며, Site id 자체는 여전히 증명이 아니다. 개별 설비의 시계 틀어짐은 원천 데이터 품질로 이 가드의 범위 밖이다. 코어 서버의 판정 위치·선언 표기·등록 조건은 [실서버 체크리스트 §3](../../integration/real-server-checklist.md#3-menuquery-판정-순서) 7단계가 원본이다.

**메뉴 선언 설비 한도 (Decided, #4057):** 엔드포인트가 `limits.maxEquipment`를 선언하면 요청이 직접 고른 `selection` 수를 먼저 검사한다. 해석 설비 수(조건·room·Line·선택을 적용한 결과, 선택이 없어도 같다)는 설비 집합을 해석하는 경로가 판정한다. 코어가 응답을 만드는 SQL·HTTP `mapped`는 직접 고른 수만 검사한다([실서버 체크리스트 §3 5단계](../../integration/real-server-checklist.md#3-menuquery-판정-순서)). 고른 수는 조건과 겹치기 전에 센다. 검사한 수가 한도 이하면 통과한다. 한도를 넘으면 데이터 없이 `too_large`로 답하고 `message`에 `fixed_equipment_limit: <수>/<한도>`를 쓴다. 먼저 한도를 넘은 수를 `<수>`에 넣는다.

**고정 설비 한도 응답 (Decided):** 고정 선택이 배포의 설비 한도를 넘으면 `too_large`와 `message` 값 `fixed_equipment_limit: <선택>/<한도>`로 답한다. 영향 설비를 제외하면 시간축 병합이 가능해지지만 남은 설비를 고정 선택하면 배포 한도를 넘는 경우에만 `error`의 기존 시간 도메인 코드 뒤에 ` · fixed_equipment_limit: <선택>/<한도>`를 붙인다. 이때 `<선택>`은 제외 후 남은 설비 수다. 응답을 만드는 서버는 `recovery.affectedEquipmentIds`와 `recovery.authorizedEquipmentIds`를 모두 생략하고, 별도로 검증한 `maxHours`가 있으면 유지한다. 두 수를 양의 안전한 정수로 읽을 수 없거나 선택 수가 한도 이하면 `too_large`는 기본 조회 과대 안내를, `error`는 앞 코드의 기본 오류 안내를 표시한다.

**Apply 모드 기본 기간 예외(Decided, ADR-0061):** 기간 양쪽이 없는 유효 주소에서는 기본 기간을 초안에 넣는다(§11). `query.autoApplyDefault`를 선언한 메뉴는 §5의 첫 진입 조건을 충족할 때 같은 시계와 범위 계산으로 기본 기간을 적용 주소에 반영한다. live 메뉴의 URL 물질화는 유지한다. 부분·잘못된 기간은 두 모드 모두 오류로 거부하며 보정하지 않는다.

**기본 구간 물질화 시계 `defaultRangeTo` (Decided):** 브라우저 로컬 now, 서버 UTC 문자열 절단, "watermark = now = Data through" 등식은 모두 쓰지 않는다. 서버가 해당 시간역·데이터셋의 기본 조회 상한 `defaultRangeTo`(배타적 초 경계, wall-clock)를 제공한다. `defaultRangeTo`는 half-open 구간의 상한이므로 그 값 자체는 §6.3의 경계 규칙에 따라 항상 제외된다. 서버가 이 값을 정할 때 "포함"이 뜻하는 것은 **포함하려는 마지막 실제 데이터 시각이 `defaultRangeTo`보다 항상 이전이 되도록**(그 시각이 필터로 잘리지 않도록) 상한을 잡는다는 것이지, 상한 이전 데이터가 모두 도착했거나 집계가 완전하다는 뜻이 아니다 — 예를 들어 포함하려는 마지막 시각이 `10:00:00.000` 또는 `10:00:00.500`이면 `defaultRangeTo`는 최소 `10:00:01`이어야 한다. 포트는 `defaultRangeTo(): string | null`이며 서버 wall-clock 달력 날짜 D를 고르는 데 쓴다. 기간 없는 최초 진입의 기본 구간은 어제 하루 `[D−1 00:00:00, D 00:00:00)`이다. live URL, 기본값 자동 적용, Apply 초안과 초기화에서 같은 구간을 쓴다. 산출할 수 없으면 기간 선택을 요구한다. 한 번 기록한 URL 기간은 데이터가 갱신돼도 자동으로 이동하지 않는다.

**메뉴별 기본 기간(Decided):** `MenuMeta.defaultPeriodHours?: number`를 선언하면 그 양의 정수 시간 길이 Δ를 기존대로 `[defaultRangeTo − Δ, defaultRangeTo)`에 적용한다. 정수로 제한하는 이유는 계산한 경계가 항상 초에 정렬되도록 하기 위해서다. `context.time !== 'apply'`인 메뉴의 선언이나 0·음수·소수·비유한 값은 Registry가 거부한다. live·자동 적용과 Apply 초안·초기화가 같은 옵션을 읽으며, 주소에 명시된 유효 기간은 바꾸지 않는다. 날짜 입력에 표시하는 방법은 아래와 같다.

**모듈의 적용 시간 쓰기(Decided):** 계약 1의 선택 능력 `ModuleHost.setTime?(range: { from: string; to: string }): void`는 `context.time === 'apply'`이고 `query.mode !== 'apply'`인 화면에만 제공한다. 값은 이 절의 naive 초 경계이며 공개 URL codec으로 검증한 뒤 `setGlobal`로 from/to만 쓴다. 거부된 값은 `RangeError`이고 아무것도 쓰지 않으며, 활성 상태가 아닌 화면도 쓰지 않는다. 능력이 없는 호스트에서는 Context 바로 안내한다. Apply 화면은 소비자가 생길 때 초안 경로로 잇는다. 저장된 뷰와 다른 Context 키의 쓰기는 이 능력에 포함하지 않는다([ADR-0053 개정](../../adr/0053-host-module-contract-v1.md)).

**`defaultRangeTo`가 `null`일 때(Decided, [ADR-0098](../../adr/0098-adapter-preferences-people-notices-ports.md)):** 서버에 기준점이 없다는 뜻이다. 브라우저 now·시간대 변환·epoch·지어낸 날짜로 채우지 않는다. 명시한 기간은 그대로 동작하고 상대 기본 기간은 물질화되지 않아 필수 기간 게이트(ADR-0061)가 설명한다. 상대 저장 뷰는 `unavailable`로 실패하고 절대 뷰는 복원된다. 오늘·어제·최근 7일은 비활성화된다. 기간이 없으면 입력은 비어 있고, 날짜를 직접 입력하면 기준일과 직접 범위를 쓸 수 있다. HTTP 부트스트랩의 `null`은 유효하며 새로고침 전까지 고정이다.

**기간 날짜 편집(Decided):** 조회 바, 전역 Context 바, 보드 Context 바는 시작일과 포함 종료일을 받는다. 오늘은 서버 기준 날짜 D, 어제는 D−1, 최근 7일은 D−6부터 D까지다. 기준일은 시작일 하루를 고르고, 직접 범위에서는 두 날짜를 편집한다. 예를 들어 09-19부터 09-25까지를 고르면 7일 구간이고 포함 종료일은 09-25이다. 요약에 적는 표기(연도를 포함한 날짜와 길이)는 [Layout §7](../layout/07-application-shell.md#7-application-shell)가 정한다. URL, 저장값, 조회와 API에는 `from`에 09-19 자정, 배타적 `to`에 09-26 자정을 쓴다. 날짜 산술에 브라우저 현재 시각이나 UTC 변환을 쓰지 않는다.

기존 링크와 저장된 뷰의 시각 단위 구간도 요약 표기는 [Layout §7](../layout/07-application-shell.md#7-application-shell)를 따른다. 날짜 단위 구간(종료가 자정이며 시작이 자정 또는 열림)의 요약은 포함 종료일을 표시한다. 날짜 단위 구간에서 시작이 종료와 같거나 더 늦으면 요약에 저장된 두 날짜를 표시한다. 편집기는 시작 시각의 날짜와 포함 종료일을 표시한다. 도착·표시·열기·취소는 URL이나 적용된 조회를 바꾸지 않는다. 날짜를 편집한 뒤 적용할 때 두 자정 경계를 기록한다. 기간 이외의 조건만 적용하면 기존 기간을 유지한다.

`defaultRangeTo`와 자동 재집계 창의 원천 진행 경계 `R`(정의는 [01 지연 완료 허용 시간](../../architecture/architecture-and-data-contract.md#late-arrival-policy) 참조)은 서로 다른 계약 필드이며 항상 같은 값은 아니다. **`R`이 존재할 때만** 같은 시간역·대상 조건에서 `defaultRangeTo ≤ R`인 경우에만 그 기본 구간을 자동 물질화하고, 만족하는 값이 없으면 마지막 점을 버리거나 `R`을 올리지 않고 기간 선택을 요구한다(L2). `R`이 아직 없는 경우(첫 mart 세대 생성 전, 워커 일시 중단 등)에는 이 비교를 적용하지 않는다 — `defaultRangeTo`가 독립적으로 유효하면 그대로 자동 물질화하고, 자동 재집계만 보류한다([01 정책](../../architecture/architecture-and-data-contract.md#late-arrival-policy) 참조).

**실제 시점은 wall-clock이 아니다 (Decided):** 설비 업무 시각이 아닌 실제 시점(epoch·timestamptz — 예: 메뉴 활용률 마지막 사용, 기능 VOC 접수 시각)은 이 절의 wall-clock 계약 대상이 아니다. 화면의 기본 표기는 `@ap/kernel`의 다음 함수가 정한다(Decided). 사용자의 시간대를 기본으로 쓰며 원본 UTC 문자열은 화면에 표시하지 않는다. 누락·잘못된 시점과 시간대는 `—`로 표시한다.

- `formatListTime`은 비교할 수 있는 표·목록 시각 `YYYY-MM-DD HH:mm`을 반환한다.
- `formatSummaryTime`은 상세·요약에 쓸 `M월 D일 HH:mm`(영어 `Mon D HH:mm`)을 반환한다. 사용자의 시간대에서 현재와 해가 다르면 연도를 붙인다.
- `formatFeedTime`은 알림과 활동 흐름에 쓸 `text`와 전체 로컬 시각 `title`을 반환한다. 상대 시각이나 `어제 HH:mm`, `M월 D일`을 표시하고 같은 요소에 `title`을 붙인다.
- `useTimeNotation()`은 세 함수를 현재 `useI18n()` 언어에 묶은 `{ list, summary, feed }`를 반환한다. 언어가 바뀔 때까지 같은 객체다. 화면에 표기를 넘기는 호스트(seam `time`)는 세 함수를 직접 묶지 않고 이것을 쓴다.

실행 시간대 같은 벽시계 설정은 시점이 아니므로 자기 시간대로 보이고 그 시간대 이름을 함께 쓴다. 그 설정과 비교하라고 옆에 두는 시점은 `formatListTime(at, { timeZone })`으로 그 설정의 시간대에 표시한다.

`@ap/contracts`의 `formatInstant`는 오프셋 없는 문자열을 거부하는 저수준 포매터다. 설비 wall-clock, 차트 축, 정밀 입력, URL과 CSV 형식은 각 계약을 따른다.

