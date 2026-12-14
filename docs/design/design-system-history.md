# Design system history

[Current platform visual rules](../../DESIGN.md) · [Current decision statuses](../overview/roadmap-and-open-questions.md)

당시 시안·측정·결정의 기록이다. 현행 토큰과 규칙은 위의 디자인 가이드를 따른다.

### Allowed foreground/surface pairs

label 행은 #210(공유 원본 값), 나머지 행은 #193/#194 UI/UX 리뷰의 opaque sRGB token 계산이다. 렌더 검증을 대신하지 않는다.

| 전경 | 허용 표면 / 대비 | 제한·적용 예 |
| --- | --- | --- |
| `text-primary`, `text-secondary` | canvas/card/sidebar/sunken/hover/selected | 필수 제목·검색 입력·열 머리·popover 설명. secondary는 sunken 9.23:1, sidebar/hover/selected 9.310/8.909/8.218:1 |
| `text-muted` | canvas 4.931:1, card 5.536:1, sidebar 5.001:1 | opaque 보조 문구·section label; fade 금지 |
| `text-muted` | sunken 4.960:1, hover 4.785:1, selected **4.414:1** | selected에서 필수 작은 글자에 금지. 상태 변화에도 읽기 여유를 유지하도록 hover/selected 행의 작은 메타 글자는 `text-secondary`로 — 목록 행은 `data-list-row`(선택 중 `data-selected`)를 달고 메타 글자에 `row-meta`를 쓴다 |
| 공유 `text-text-success-label` | card 5.877:1, success-soft 5.191:1; canvas/sunken/hover/selected 포함 최저 4.686:1 | 작은 성공 의미 글자; vivid success는 dot/icon/tint로 분리 |
| 공유 `text-text-info-label` | card 5.674:1, primary-soft 4.639:1; 동일 표면 집합 최저 4.523:1 | 작은 정보 의미 글자 |
| 공유 `text-text-warning-label` | card 6.088:1, warn-soft 5.195:1; 동일 표면 집합 최저 4.854:1 | 작은 경고 의미 글자 |
| 공유 `text-text-danger-label` | card 6.700:1, danger-soft 5.560:1; 동일 표면 집합 최저 5.342:1 | 작은 오류 의미 글자 |
| `text-secondary` (neutral label) | sunken/neutral-soft 9.23:1 | 중립 배지·필수 미평가 설명 |
| `border-control` | card/canvas/sunken/hover/selected 4.988/4.442/4.469/4.311/3.977:1; sidebar 4.505:1 | interactive control 식별 경계로 모두 ≥3:1; text-muted와 독립된 중립 색 |
| `border-subtle` | 구조 divider·card·행 구분 | 입력/checkbox의 유일한 식별 경계로 사용 금지 |
| 공유 `focus-ring` / 플랫폼 `accent-primary` | sidebar/hover/selected 10.304/9.859/9.095:1 | opaque focus/current 막대; 색 외 형태 단서 동반 |

### 표면·선·그림자 v3 — Decided (#2722)

캔버스 `#eceff3`, 크롬(사이드바·레일·캔버스 띠) 흰색 `surface-band`·`surface-sidebar`, 크롬과 캔버스가 만나는 선 `border-chrome` `#e3e7ec`(페이지 sticky 머리 아래 포함). 최상위 카드와 도킹 그룹은 `elevation-panel`이 `border-card` `#dce1e7`·`radius-card` 10px·두 겹 `shadow-sm`을 주고, 카드 안 보조 면은 `surface-sunken` `#f6f8fa`다(`elevation-panel`·도킹 그룹이 `surface-sunken`을 `surface-sunken-in-card`로 바꾼다). 카드 안 선 `border-subtle` `#e5eaf0`, 표 행 선 `border-row` `#eef1f5`, 열린 상세 서랍과 팝오버는 L3 `shadow-xl`/`shadow-md`, 그 표면은 흰색이다. `text-muted` `#5b6678`은 캔버스에서 5.03:1. 입력 경계 `border-control`은 3:1 하한 때문에 프로토타입의 `#cbd5e1`(1.48:1) 대신 기존 값을 유지한다.

[Current chart palette authority](../../packages/sdk/ui/src/styles/platform-tokens.css)

산업 로그 분석 reference는 5개 KPI → pipeline 왼쪽/operations 오른쪽(약 64/36) → lifecycle 왼쪽/quality 오른쪽(약 47/53) → 전체 폭 equipment table의 구성이었다. quality는 **3개 ring + 1개 bar**이며 네 번째 donut을 만들지 않는다. pipeline-status가 첫 주요 행의 넓은 focal region이라는 판단은 **Candidate**다. 실제 사용자 과제가 예외 처리를 우선하면 재검토한다. 모든 메뉴의 필수 배치가 아니다.


### Reference chart recipe

reference quality recipe는 coverage→blue, traceability→teal, consistency→green, missing/untraced→이름 있는 remainder, inconsistent→cat-amber다. 분자·분모를 detail/table에서 제공하며 donut/gauge의 기본 허용 범위는 [06 §24](../contract/platform-ui-contract/24-visual-anti-patterns.md#decorative-visualization)를 따른다. defect bar는 zero baseline·정수 ticks·날짜·단위를 갖고 max는 데이터로 산정한다. queue/progress는 완료율과 성공률을 분리하고 분모 없는 회색 remainder를 만들어내지 않는다. pipeline/queue/lifecycle의 도메인 의미는 Consumer 후보이며 반복 확인 전 범용 플랫폼 컴포넌트로 승격하지 않는다.

### Other reference recipes

scheduler recipe는 queue+processing-window 두 보조 영역과 전체 폭 alert list다. alert는 icon/message/time/action을 읽을 수 있게 배치하며 장식 full-row tint로 모든 항목을 강조하지 않는다. queue total/running/pending/remainder의 일관된 분모와 processing-window의 원천 시각이 필요하다. lifecycle complete/pending/unknown은 checked/hollow/label을 병행하며 제품 milestone의 의미는 도메인 소유다.

## Sources

| Source | 보존한 원칙·증거 | 현재 권한 / 대체된 부분 |
| --- | --- | --- |
| 공유 tokens.md / tokens.css / UI system / ADR-0058 | 제품 UI 기반·공유 typography·primitive·소비 계약 | **공유 디자인 원본**; 이전 플랫폼 공유 값/독자 font/primitive 설명을 대체 |
| ADR-0010 / ADR-0011, 승인 prototype `prototype/52-fops-design` (.agents/reports/design/shots/52-fops/, 원격 브랜치 `prototype/52-fops-design`의 커밋에만 있다) | 직접 소비, 프로토타입 C안의 밝은 AppFrame | **Decided**; 이전 어두운 navigation·상단 구성·shell 측정값을 대체 |
| 06 / 07 | 플랫폼 행동·상태·접근성 및 셸 구조 | **계약 원본**; reference navigation·시간·권한보다 우선 |
| #193 UIUX-193-03/04/05, #194 P3-D1·수용된 shell 수정 | label/control pairing·sunken 제한·stroke 대비·현재 위치·collapsed 규칙 | 이 문서의 pairing 및 chart 결정 배경; 렌더/동작 통과를 새로 주장하지 않음 |
| `.agents/references/design-md/`의 linear.app | 단일 강조·중립 hierarchy | 원칙만 보존; brand 값·독자 공유 token·marketing layout은 공유로 대체/미채택 |
| 같은 참고자료의 clickhouse | flat hierarchy·shadow stack 회피 | 원칙만; 독자 radius와 전역 shadow 금지는 공유 primitive/06 규칙으로 대체 |
| 같은 참고자료의 supabase | ink hierarchy·기술 도구의 절제 | 원칙만; font·surface·radius literal은 공유로 대체 |
| 같은 참고자료의 mongodb | 범주색은 series/tag에 제한 | 원칙만; dark hero·pricing·pill CTA 미채택 |
| Industrial Log Analytics screenshot, 1672×941, 기존 업로드 ID `00521d63-05d6-4f35-b771-a2b8bc1da6b7/0f3b051c-image.png` | KPI/pipeline/queue/lifecycle, 3 rings+bar, equipment table 구성의 provenance | 역사적 시각 입력; shell/폰트/색 측정값은 공유로 대체. 원본은 저장소 밖이며 이번 작업에서 재검증하지 않음 |
| interface-design / ui-ux-pro-max의 당시 review | focal region·numeric alignment·visible focus | 검토 provenance; 계약을 덮어쓰지 않음 |

posthog와 sentry(Sentry 스타일) 자료는 당시 illustration/mascot 중심 marketing 방향이라 미채택했다. 원본 raster에서 exact CSS·source font·animation·business priority를 확정하지 않는다. Reference 배치는 Consumer 후보이며 새로운 플랫폼 API나 도메인 화면 구현을 승인하지 않는다.

## Design Decisions

### Detail panel — Decided (B, 2026-10-04)

상세 패널은 셸 소유 고정 슬롯(B)으로 컨펌됐다. [ADR-0013](../adr/0013-detail-panel-shell-docked-slot.md)이 ADR-0011에서 남긴 별도 결정을 닫는다. 배치·동작 원본은 06 §7·§13, 표면·경계는 [Shell visual rules](../../packages/sdk/shell/DESIGN.md#shell-visual-rules)를 따른다.

### Chart stroke contrast — Decided (B, 2026-10-04)

v2 팔레트에서 카드 위 thin line mark의 `chart-blue`는 **2.79:1**, `chart-teal`은 **2.98:1**이며 `chart-purple` bar는 **3.25:1**이다(#193 리뷰). 2px 선에서 blue/teal은 의미 있는 비텍스트 mark의 3:1 기준에 부족하다. solid/dashed legend와 동일 데이터 table은 series 구분/대체 경로를 제공하지만 선 자체 대비를 높이지 않는다.

| 선택지 | 효과·비용 |
| --- | --- |
| A. 현재 palette 유지 | 승인 palette/범주 identity 유지; 선 대비 부족은 남고 contrast-safe outline 또는 다른 표현의 별도 검증이 필요 |
| B. thin line mark용 더 진한 stroke alias 추가, category fill 유지 | 범주 identity·soft fill을 보존하며 line/outline 대비를 조정; 새 alias와 표면별 ≥3:1 검증 필요 |
| C. palette 자체 변경 | 모든 mark의 일관된 재조정 가능; 승인 palette·category fill·legend 소비자까지 영향과 prototype 재확인 필요 |

**B 구현 — 사용자 결정, 2026-10-04.** [ADR-0012](../adr/0012-chart-thin-line-stroke-aliases.md)에 따라 thin line/outline 전용 stroke alias를 추가했고 category fill·기존 palette는 유지한다. 아래 표는 v2 팔레트에서 사용자가 확인한 B2 값과 각 표면 대비다. 현행 값은 표 아래 v3 문단이 정한다.

| Stroke alias | 값 | 카드 `#ffffff` | 캔버스 `#eef2f9` | Sunken `#edf3fb` |
| --- | --- | ---: | ---: | ---: |
| `chart-blue-stroke` | `#2577cc` | 4.58:1 | 4.08:1 | 4.10:1 |
| `chart-teal-stroke` | `#008090` | 4.68:1 | 4.17:1 | 4.19:1 |
| `chart-purple-stroke` | `#8154ce` | 5.13:1 | 4.57:1 | 4.60:1 |
| `cat-amber-stroke` | `#b45309` | 5.02:1 | 4.47:1 | 4.50:1 |

**v3 팔레트(#2724)** 이후 stroke 별칭은 fill과 같은 값이며 모두 3:1을 넘는다: 카드 / 캔버스 `#eceff3` / sunken `#f8fafc` 기준 blue `#2e6bd9` 4.97 / 4.31 / 4.75, teal `#0b7f75` 4.88 / 4.23 / 4.66, 주황 `#c8690a`(`chart-series-3`·amber 자리) 3.83 / 3.32 / 3.66. `chart-green` `#57822b`는 흰 글자 4.53:1을 넘도록 정한 값이다.

### Chart legend and series encoding — Decided (B, 2026-10-04)

사용자는 #207의 실제 차트 화면 `?variant=` 프로토타입에서 B를 선택했다. [ADR-0014](../adr/0014-chart-legend-period-grouping.md)에 기록한다.

- 사이클타임 상세의 이전 P50/P95는 각각 현재 대응 시리즈의 `dashed` 선언을 따른다. 생산성 개요의 P95도 점선으로 맞추며 해당 manifest의 Compare 기능은 바꾸지 않는다.

### Round result workbench — Decided (2026-11-12)

2026-11-12 수정 A의 결과 문구 기록. 현행 범위와 상태는 [Log Lifecycle §12.1](features/log-lifecycle/README.md#121-결과-중심-round-workbench-1809)

모델·SW/개발 건·Round와 실행/판정을 짧게 표시하고, 규칙 결과 아래에 서버가 제공한 미해결 결함을 둔다.

## Open Decisions

### Remaining decisions and reference limits

- Dark mode는 [05 상태 추적](../overview/roadmap-and-open-questions.md)의 **Deferred**, 현재 light design을 단순 invert하지 않는다.
- 차트 렌더러는 ECharts Canvas로 Decided([ADR-0021](../adr/0021-echarts-canvas-renderer.md), 04 기술 스택·[05 결정 상태](../overview/roadmap-and-open-questions.md)와 같다). 이 문서가 새로운 chart theme 구현을 뜻하지 않는다.
- 언어 번역 범위는 06 §23의 **Decided**, 계정 저장 선호는 **Candidate**다. Lucide는 기존 **Decided**를 유지한다.
- pipeline focal priority·live pulse·reference queue/lifecycle의 domain 의미는 **Candidate/Open**이며 원천이 확인되기 전 실제 운영 데이터로 주장하지 않는다.

### Token rollout values

| 플랫폼 token | 역할·사용 시점 | 적용 시점 값 |
| --- | --- | --- |
| `chart-series-1` / `chart-series-2` / `chart-series-3` / `chart-series-4` / `chart-series-5` | 기본 범주 색 순서 | 1–4는 `#2e6bd9` / `#0b7f75` / `#c8690a` / `#a23e8c` (#2724), 5는 `chart-green` 별칭 (#2945) |
| `chart-blue` / `chart-teal` / `chart-green` | series 정체성; 의미 있는 얇은 선 대비는 Chart stroke 결정 참고 | 플랫폼 literal `#2e6bd9` / `#0b7f75` / `#57822b` (3번째 주황은 `chart-series-3`; `chart-purple`은 sdk-v0.48.0에서 제거, #2796) |
| `chart-blue-stroke` / `chart-teal-stroke` / `cat-amber-stroke` | 얇은 line/outline mark와 해당 line legend 전용; fill과 작은 글자에는 쓰지 않음 | v3 literal `#2e6bd9` / `#0b7f75` / `#c8690a` (fill과 같은 값) |
