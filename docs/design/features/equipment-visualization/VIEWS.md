# 분석 화면 모드 v0.4

**상태:** Focus와 Journey는 구현됨(`@eqv/views` `FocusView`, Studio Journey 페이지, 플랫폼 어댑터 화면). Aggregate와 Compare는 **Dropped**(소유자 2026-10-26, EV#177) — 아래 두 절은 설계 기록으로만 남긴다(설계 grilling 확정, 2026-10-14). 용어는 [`GLOSSARY.md`](GLOSSARY.md). 사용자·과업 우선순위는 [DESIGN-v0.4 §1](DESIGN-v0.4.md#1-제품-목표--비목표).

| 모드 | 사용자 과업 | 진입 키 | 구현 순서 |
|---|---|---|---|
| **Focus** | Occurrence 한 건의 앞뒤 맥락 확인 (공정·생산성 엔지니어) | `equipmentId` + (`entityType`, `anchor`) — `job` + Record Sequence 문자열(analytics-platform ADR-0094), Studio는 `occurrence` + id | 1 (M2) |
| **Aggregate** | 기간 집계 지표를 공간 위에서 (설비 엔지니어) | `equipmentId` + `from`/`to` + metric | 2 |
| **Journey** | wafer 한 장의 경유 hop 추적 (수율 엔지니어) | `equipmentId` + wafer anchor | 3 |
| Compare (2차) | 같은 Template 장비·기간 비교 | 여러 `equipmentId` 또는 여러 period | 후속 |

애니메이션 replay는 별도 모드가 아니라 Focus 안의 재생 기능이다. 실시간 모니터링은 없다.

대화형 Top View에서 보이는 Component는 각각 키보드로 선택할 수 있다. 부모의 좌표 변환은 자식에게 적용하지만 부모 버튼과 자식 버튼은 서로 포함하지 않는다.

## Focus

```text
┌ Top View (선택 Component·Material 강조, facet별 Evidence 표시) ────────┐
├ Gantt: Component lane × 시간 (Holding Site lane으로 펼침) ─────────────┤
│ pm-a ▓▓▓▓▓░░░▓▓▓▓    ▓ observed  ░ derived  ╳ unknown  │ 커서 │
│ ll-a ▓▓  ▓▓   ▓▓                                        │     │
├ [Occurrence 목록] [Data Quality] [근거 상세] ──────────────────────────┤
```

- 구성 위치: 위 화면(재생 구간 한 줄 요약과 `변경`으로 여는 폼·재생 컨트롤·Top View·Gantt·탭)은 packages/views의 `FocusView`(`@eqv/views`)가 props만으로 그린다. 입력은 `ReplayInput`·notices(진입 안내와 합쳐 Top View 패널 본문 맨 위에 하나의 status 줄로 표시; 줄바꿈 허용)·선택 `trust`(Top View 패널 머리 첫 상태; 패널이 없는 Replay 오류·구간 없음에서는 notices와 함께 뷰 맨 위에 유지)·진입 키(`entityType`, `anchor`; `entityType`이 `job`이면 anchor는 Record Sequence 문자열(analytics-platform ADR-0094, 문자열 동등으로만 맞춤), 그 외에는 Occurrence id이고, batch에서 그 키가 가리키는 Occurrence(`entryOccurrence`)가 그 Occurrence가 진입 시 선택되어 근거 상세가 바로 열린다)·`resetKey`(호스트의 load 정체성; 바뀌면 구간·커서·선택·모드가 초기화된다)이고, 선택 `range`(`{ value, onChange }`; 주면 적용한 재생 구간을 호스트가 들고 있다 — 플랫폼 어댑터는 page key `rangeFrom`/`rangeTo`에 써서 새로고침·링크 복사 후에도 구간이 남는다. 없으면 뷰가 직접 들고 있다(Studio). 진입 키가 바뀔 때 비우는 일은 호스트 몫이다)이고, 탭 영역에서 Escape를 누르면(표 행에 포커스가 있어도) 선택한 Occurrence의 근거 상세가 닫힌다. `변경` 폼은 기본으로 접혀 있고 성공한 적용은 폼을 접고 `변경`에 포커스를 돌린다. 실패하면 오류와 함께 열린 채로 둔다. 접기·펼치기는 draft를 보존하고 진입 키·`resetKey` 변경은 폼을 접는다. 한 줄 요약은 draft가 아닌 적용 구간과 길이를 표시한다. 화면에 보이는 시각은 `YYYY-MM-DD HH:mm:ss`이고 밀리초는 `.000`이 아닐 때만 붙는다(표시용 절단이며 값은 바뀌지 않는다). 호스트 이음새는 `renderDetail(detail | null)`(주면 Occurrence 선택 시 근거 상세를 호스트에 넘기고 인라인 "근거 상세" 탭을 뺀다. `null`은 슬롯 비우기(리셋·유효 상태 없음·선택 없음·제거·언마운트)이며, 콜백은 안정적이어야 한다 — `useCallback` 또는 state setter, 새 identity는 다시 게시한다. 이때 탭 값 `detail`은 목록 탭으로 보인다), `links.journey`(선택한 wafer Occurrence의 "Journey 열기" 컨트롤; 없으면 컨트롤 없음), `links.actions`(Top View 패널 액션 영역에 Journey 컨트롤 뒤로 그려지는 호스트 컨트롤), 제어형 `tab`/`onTabChange`(`tab`을 주면 `onTabChange`도 필수; 호스트가 다시 마운트돼도 탭을 유지), 예산(`timelineBudget`, `ganttSpanLimit`)이다. `Page`·breadcrumb·router·`WindowPicker`·loader는 호스트(Studio `FocusPage`)에 남는다. Mapping Version·Layout 내용 검사(`checkBindingMapping`, `checkBindingLayout`)는 `@eqv/core`에 있다.
- Top View 재생 레이어의 Material 표시: 커서 시점에 위치가 있는 Material은 지름 12 px 디스크(wafer·reticle은 원, 그 외는 둥근 사각형)로 Component의 화면상 bounding box 안쪽 아래에 똑바로 세워 그린다(Component 회전 프레임이 아님). 화면상 bbox 높이가 48 px 미만인 작은 Component는 본체 라벨을 가리지 않도록 디스크 줄(과 id 라벨)을 bbox 바깥 아래, 활동·점유 충돌 테두리를 비켜 그린다(본체 라벨이 bbox 아래 `outside`면 그 라벨 상자 아래로 더 내린다). 안쪽 줄 자리에 설비 아이콘(primitive glyph)이나 본체 라벨이 있는 Component도 겹치지 않는 자리로 옮기고, 자리가 없으면 같은 바깥 줄에 그린다. 바깥 줄이 Layout viewBox 가장자리를 넘으면 그 줄은 안쪽 아래에 그린다. Holding Site별로 묶음(클러스터)을 나누어 layout의 Holding Site 순서대로 놓고(두 blade·두 slot이 별개 객체로 보임), Site가 없거나 layout에 없는 Site의 Material은 마지막 묶음에 둔다. Holding Site에 `position`(Component-local, EV ADR-0016)이 있으면 그 Site의 Material 디스크는 그 점 중심에 똑바로 세워 그리고(순서 줄·`+N` 상한 밖, 같은 Site의 둘은 겹쳐 둔다), 없으면 이 자리는 표시용 순서일 뿐 Holding Site 좌표가 아니다. Component당 4개 이하면 각 디스크에 Material id를 라벨로 붙이고(익명은 라벨 없음), 5개 이상이면 앞 3개와 "+N" 칩(title에 숨은 id)만 그린다. 활동이 기록된 Component는 본체에 옅은 틴트와 링을 얹고 강도는 activity Evidence를 따른다(observed 틴트+실선 링, derived 절반 틴트+파선(`6 4`) 링, unknown 틴트 없이 점선(`2 3`) 링).
- Top View · Gantt · 목록이 **하나의 커서**를 공유한다. Gantt가 진단의 주 도구, Top View는 공간 맥락·선택.
- Gantt 막대는 Occurrence 종류로 색, Evidence는 패턴(빗금 등)으로 구분 — 색만으로 구분하지 않는다. Time Anomaly·Watermark 이후·Binding 경계는 lane 전체에 걸친 마커.
- 기본 구간 = 진입 Occurrence 구간 + 앞뒤 여유, 사용자 조정 가능. 재생 커서 `at`은 page-local 상태이며 호스트 Focus는 page key `cursor`에 미러링한다. 일시정지·정지·개별 이동·구간 적용 때 주소를 `replace`로 갱신하고, 재생 프레임마다 쓰지 않는다. URL 커서가 진입 구간 밖이면 배치 안에서 구간을 넓혀 그 시각을 유지한다.
- 재생(play/pause/speed/step, sequence 단위 디버그 step)은 [`REPLAY-CONTRACT.md`](REPLAY-CONTRACT.md) 규칙을 따른다.
- 목록의 원본 참조는 `recordRef`(segment, 파일, Record Sequence)까지. 원본 줄 열람은 플랫폼 Debug/RawSource 권한이 채우는 링크 슬롯.

## Aggregate

- 지표는 이 저장소 밖(플랫폼 mart; context_recognized_parser docs/23 제안 1 점유, 2 이송 분포, 5 신뢰도)에서 계산해 **Component Metric**으로 받는다.
- Component Metric은 원천 alias(또는 from/to alias 쌍) 기준으로 들어오고, core가 Binding의 Mapping Version으로 Component / Holding Site / Transfer Capability에 대응시킨다. 대응 안 되는 지표는 "미매핑 지표" 패널.
- 인코딩: Component는 heatmap 채움, Transfer Capability는 선 굵기(건수) + 라벨(P95). 표본 수가 적거나 품질(`exactRatio` 낮음, `unlinkedRatio` 높음)이 나쁜 값은 빗금 처리하고 수치와 함께 품질을 툴팁에 표시.

```ts
type ComponentMetric = {
  equipmentId: string;
  period: { from: SiteWallClock; to: SiteWallClock; timeDomain: string };
  target:
    | { kind: 'alias'; moduleAlias: string; slotAlias?: string }
    | { kind: 'transfer'; from: { moduleAlias: string; slotAlias?: string }; to: { moduleAlias: string; slotAlias?: string } };
  metricId: string;            // 예: 'physical-occupancy-ratio', 'transfer-duration-p95'
  value: number; unit: string;
  sampleSize: number;
  quality: { exactRatio?: number; unlinkedRatio?: number };
};
```

`equipmentId`와 `period`가 행마다 있어 Compare 모드(여러 장비·여러 기간)를 계약 변경 없이 받는다.

## Journey

- wafer journey 하나의 경유지를 레이아웃 위 **이산 hop**(번호 붙은 점)으로 표시하고 목록을 병기. 경로 궤적·이동 애니메이션은 그리지 않는다.
- Handler 위 구간은 Handler Component에 hop으로 표시(`derived`).
- 물리 경유 순서(Visit, arrival Record Sequence)와 실행 이력(FNC/PostProcess 포함)은 다른 시퀀스다 — 목록에서 탭으로 분리.
- 진입 키: `equipmentId` + anchor. anchor는 wafer를 실은 Occurrence id이고(Focus·[INTEGRATION.md](INTEGRATION.md)와 같은 뜻) 그 Occurrence의 `material`(kind `wafer`, id 있음)이 Journey의 대상이다. 한 Sample Window 안에서만 본다. window를 주지 않으면 anchor를 담은 가장 늦은 window를 고른다.
- hop 규칙: 대상 wafer의 위치가 있는 Occurrence를 `start` Record Sequence 순으로 읽고, 각 지점의 Location은 reducer의 Scene State(`sceneStateAt`)에서 얻는다(규칙을 복제하지 않는다). 연속한 지점의 alias·Location·Layout 정체(`layoutId`와 있으면 `layoutRevision`)가 모두 같을 때만 한 hop으로 합친다 — Layout Revision이 바뀌면 id가 같아도 새 hop이다(EV ADR-0011). hop의 위치 근거·식별 근거는 합쳐진 지점 중 가장 낮은 값이고, 도착은 첫 지점의 start, 떠남은 합쳐진 Occurrence 중 하나라도 `end`가 없으면 `열림`(null)이고, 아니면 합쳐진 Occurrence의 end 중 Record Sequence가 가장 큰 Boundary(그 `at`·근거, illustrative는 unknown으로 읽음)다 — 중첩된 PROCESS의 end가 더 긴 VISIT의 떠남을 대신하지 않는다. 실행 이력의 `end` 값은 그대로다. 매핑되지 않은 alias의 hop은 alias와 `unknown`으로 목록에만 있고 그리지 않는다.
- 표시: hop은 해당 Component의 bbox 위쪽 가장자리 안쪽에 번호 원 배지로 그린다(material 원판은 아래쪽). 화면상 bbox 높이가 48 px 미만인 작은 Component는 배지 줄을 bbox 바로 바깥 위에 그린다(그 줄이 Layout viewBox 위쪽 가장자리를 넘으면 안쪽 위에 그린다). 테두리 선 모양이 위치 근거(관측 실선 · 파생 `6 4` 점선 · 미확인 `2 3` 점선)이고, 선택한 hop은 굵은 테두리와 채움으로 강조한다. Component당 배지는 4개까지이고 그 이상이면 앞 3개와 `+N`이다. 화면에 있는 Layout(Binding이 가리키는 Layout 정체)에 속하지 않는 hop은 목록에만 있다. hop 사이 선·애니메이션은 없다.
- 탭: `물리 경유`(hop 목록)와 `실행 이력`(PROCESS·POST_PROCESS·FUNCTION, 위치가 없거나 무시된 행 포함 — 위치가 없는 행은 이전 위치를 빌리지 않는다).
- 구현: Studio `/journey/:equipmentId` (EV#152)

## Compare (2차)

같은 Template 장비는 Component ID가 같으므로(`pm-a`는 어느 장비에서나 `pm-a`) small multiples·기간 차이를 Component 단위로 바로 정렬할 수 있다. 구현은 Aggregate 이후.
