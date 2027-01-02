# analytics-platform-design

**alpha**

Platform visual extensions and data-workspace patterns on the shared design system.
Shared tokens, fonts and primitives are owned by the platform (@ap/ui, ADR-0043/0046;
tokens, utils and primitives moved from FeedbackOps a8d768b8 in #441, other groups follow);
shell structure and behavior remain owned by the platform UI contract.

## Overview

> 디자인 시스템 결정과 공유 토큰·폰트·primitive의 원본은 플랫폼 `@ap/ui`다([ADR-0043](docs/adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md), [ADR-0046](docs/adr/0046-design-system-source-moves-to-platform-whole-package.md)). 본문의 "공유 원본" 표기는 도입 당시 값의 출처를 뜻한다. 현행 값과 변경 제안은 `packages/sdk/ui/`를 기준으로 한다.

이 문서는 **공유 디자인 시스템 위에 얹는 플랫폼 디자인 확장**의 원본이다. 공유 디자인 시스템을 다시 정의하지 않는다. [ADR-0010](docs/adr/0010-feedbackops-design-system-shared-on-tailwind-v4.md)의 직접 소비 방식과 [ADR-0011](docs/adr/0011-design-direction-feedbackops-shell.md)의 승인된 프로토타입 C안을 따른다. #193의 토큰 이행과 #194의 밝은 셸 규칙을 반영한다. 이 문서 갱신은 새 프로토타입 승인이나 런타임 검증 기록이 아니다.

메뉴 화면은 Kernel·공통 컴포넌트·차트 계약·Page Archetype·메뉴간 연결을 검증하는 Consumer다. 화면마다 새 팔레트나 부품 체계를 만들지 않는다. 행동·권한·Context·상태 의미는 [06](docs/contract/platform-ui-contract.md)이 우선한다.

이 문서와 지금 화면은 출발점이다. 더 나은 모양이 있으면 크고 대담하게 제안한다. 한 화면만 다르게 만들지 않고, 이 문서를 바꿔 플랫폼 전체를 옮기는 시안으로 낸다. 모양은 소유자가 시안을 보고 고르며([AGENTS.md §UI](AGENTS.md#ui)), 그 전까지는 지금 규칙을 따른다. 권한, 데이터 보호, 접근성, 공개 계약은 시안에서도 지킨다.

| 소유자 | 소유하는 규칙 | 이 문서의 관계 |
| --- | --- | --- |
| 플랫폼 [tokens.css](packages/sdk/ui/src/styles/tokens.css)·[semantic.css](packages/sdk/ui/src/styles/semantic.css)(FeedbackOps `a8d768b8`에서 이전, ADR-0046), 기능 화면 [tokens.md](packages/feature/screens/docs/tokens.md)(이전 시점 설명) | 공유 색·표면·간격·반경·폰트·본문 타이포·AA 의미 label 쌍 | 원본은 플랫폼; 값 스케일을 복제하지 않고 semantic token을 소비 |
| 플랫폼 `@ap/ui`(원본, ADR-0046). 기능 화면 [ui-design-system.md](packages/feature/screens/docs/ui-design-system.md)·[ADR-0058](docs/adr/history/feedbackops/0058-tailwind-v4-css-first-theme.md)는 이전 시점(`a8d768b8`)의 참고 문서 | primitive의 모양·상태, CSS-first 소비·폰트 로딩 계약. 이전 뒤 변경은 `@ap/ui`에서 한다 | `@ap/ui`를 통한 공개 primitive·CSS 소비 |
| [06 §7–9](docs/contract/layout/07-application-shell.md#7-application-shell), [07](docs/design/app-shell.md) | 셸 구조·치수·슬롯·navigation IA·시나리오 | 구조를 복사하지 않고 플랫폼 시각 보완만 정의 |
| DESIGN.md | 플랫폼 확장 token의 역할·값 출처, 허용 전경/표면, 분석·KPI·표·차트 시각 패턴 | 공통 규칙은 아래 정의가 원본. 분석·KPI·표·차트는 [시각 규칙의 소유 문서](#시각-규칙의-소유-문서)를 따른다. |
| [플랫폼 확장 CSS](packages/sdk/ui/src/styles/platform-tokens.css), [매핑·역할 유틸리티](packages/sdk/ui/src/styles/index.css) | 확장 구현 | 문서와 대조; 불일치는 별도 보고 |

## 시각 규칙의 소유 문서

| 시각 규칙 | 소유 문서 |
| --- | --- |
| Charts | [Charts](packages/sdk/components/src/chart/DESIGN.md) |
| Tables | [Tables](packages/sdk/components/src/table/DESIGN.md) |
| Page Archetypes | [Page Archetypes](packages/sdk/components/src/archetypes/DESIGN.md) |
| Shell | [Shell](packages/sdk/shell/DESIGN.md) |
| Forms | [Forms](packages/sdk/ui/src/forms/DESIGN.md) |
| Filters | [Filters](packages/sdk/components/src/filters/DESIGN.md) |
| Design system history | [Design system history](docs/design/design-system-history.md) |
| Round result workbench | [Log Lifecycle §12.1](docs/design/features/log-lifecycle/README.md#121-결과-중심-round-workbench-1809) |

## 문구

- 제목·상태·필터는 핵심 명사부터 쓰고, 제목을 되풀이하는 설명은 지운다.
- 페이지 제목 줄에는 이름과 필요한 상태를 두고 메뉴 설명은 메뉴 검색에서 보여 준다.
- MCC 강조 창은 검색 칸, 후보 목록, 순서가 있는 강조 줄을 위에서 아래로 두고 되돌리기 아이콘을 창 머리에 둔다. FAQ는 준비 상태와 «VOC 남기기»만 표시한다.
- 오류·복구·손실 경고는 짧고 완전한 문장으로 쓴다. 제목과 오류를 가운뎃점으로 잇지 않는다.
- 함수·필드·어댑터 같은 내부 이름을 쓰지 않는다([ADR-0034](docs/adr/0034-user-facing-copy-no-contract-vocabulary.md)). 낱말은 [GLOSSARY.md](GLOSSARY.md)를 따른다.
- 막힌 조작에는 이유를, 순서가 있는 선택에는 결과를 함께 쓴다(«A → B → C 선택 시 표시»). 지원하지 않는 것과 잠깐 실패한 것을 구분한다.
- 줄일 때도 단위, 비교 기준, 되돌릴 수 없다는 경고는 남긴다. ‘~합니다’를 ‘~함’으로 바꾸기만 하지 않는다.

## 홈과 업무 대시보드

홈의 할 일은 최근 방문 옆에 행 전체가 링크인 한 목록으로 두고, 빈 최근 방문과 즐겨찾기 카드는 생략한다. 업무 대시보드에서는 건수와 이름을 같은 행 링크에 놓고, 0건은 읽을 수 있는 보조색으로 표시하며 설명은 링크 옆의 `InfoTip`에 둔다.

## Platform extension layer

아래 `--*`는 CSS 변수명이다. 공유 palette 참조는 공유 원본을 따르며, literal은 플랫폼이 소유한다. raw palette를 컴포넌트에서 직접 쓰지 않는다. `tokens.css`는 RGB triple을 사용한다.
플랫폼 색·간격·반경 값은 [tokens.css](packages/sdk/ui/src/styles/tokens.css)·[platform-tokens.css](packages/sdk/ui/src/styles/platform-tokens.css), 테마별 값은 [themes.css](packages/sdk/ui/src/styles/themes.css), 색 메타데이터는 [theme-tokens.json](packages/sdk/ui/src/theme/theme-tokens.json), 역할과 매핑은 [index.css](packages/sdk/ui/src/styles/index.css)를 따른다.

### Colours and surfaces

| 플랫폼 token | 역할·사용 시점 |
| --- | --- |
| `accent-primary` | 주요 동작·현재 위치·focus 계열의 일관된 강조 |
| `text-link` | 본문 링크 글자. `RichContentRenderer`는 hover에서 밑줄 표시 |
| `accent-primary-hover` | primary 동작 hover |
| `accent-primary-soft` | 선택 요약·강조의 옅은 배경; 선택 표식 동반 |
| `accent-primary-label` | 강조색의 옅은 배경(`accent-primary-soft`, `accent-primary/10`~`/16`) 위에 놓는 강조색 글자·icon. 파랑에서는 `accent-primary`와 같다 |
| `accent-info` / `accent-success` / `accent-warn` / `accent-danger` | 의미 dot·icon·tint; 작은 의미 글자에 쓰지 않음 |
| `accent-info-soft` | 정보 의미 배경·badge fill; 강조색 테마를 따르지 않는다 |
| `accent-success-soft` | 긍정 의미 배경·delta/badge fill |
| `accent-warn-soft` | 경고 의미 배경 |
| `accent-danger-soft` | 오류 의미 배경 |
| `accent-neutral` / `accent-neutral-soft` | 미평가·보조 상태의 dot 및 배경 |
| `scrim-modal` / `scrim-palette` | 대화상자·서랍 / Command Palette 뒤를 덮는 면. 투명도까지 든 색이라 `/80` 같은 투명도를 붙이지 않는다 |
| `border-control` | 입력·select·checkbox 등 식별에 필요한 interactive 경계 |
| `surface-pane-floor` / `border-pane` | 한 탭에 화면을 둘 이상 놓을 때의 바닥 / 화면 카드의 테두리([규칙](packages/sdk/shell/DESIGN.md#shell-visual-rules)) |
| `surface-sunken` | 표 열 머리·검색 배경·progress track·recessed 보조 영역 |
| `cat-purple` / `cat-teal` / `cat-amber` | 범주 tag·series 구분; 성공·실패 판정이나 CTA에 쓰지 않음 |

작은 의미 label은 공유 시스템 소유의 `--text-{success,info,warning,danger}-label` 쌍과 `text-text-{success,info,warning,danger}-label` 유틸리티를 사용한다. 플랫폼은 이를 다시 별칭으로 선언하지 않는다. `text-text-success-label` 같은 label 유틸리티는 공유 vivid 의미 색 `text-text-success`와 구별한다. 표면·경계 유틸리티는 `bg-surface-sunken`, `border-border-control`; 구조 구분선은 공유 `border-border-subtle`이다.

### Typography roles

[tokens.css](packages/sdk/ui/src/styles/tokens.css)가 크기를, [index.css](packages/sdk/ui/src/styles/index.css)가 역할을 정의한다. 라틴·한글은 `--font-sans`(Inter + Pretendard)를, 기술 문자열은 `--font-mono`를 쓴다. 한국어 UI 문구는 단어 단위로 줄을 바꾼다(`break-keep`, #1167). 사람이 쓴 평문은 `@ap/ui`의 `user-text`가 줄바꿈 보존·낱말 단위·긴 낱말 줄바꿈을 한 번에 준다([components §13](docs/contract/components/13-09-richeditor-richcontentrenderer.md#richeditor--richcontentrenderer-decided-adr-0127)).

| 역할 | 크기 / 굵기 | 글자색 | 사용 |
| --- | --- | --- | --- |
| `t-page-title` | CSS | primary | 화면 제목 |
| `t-section-title` | CSS | primary | 분석·목록 섹션 제목 |
| `t-card-title` | CSS | primary | 카드·차트·패널·도킹 탭 제목 |
| `t-body` | CSS | primary | 본문·표 셀 |
| `t-table-header` | CSS | secondary | 표 열 머리 |
| `t-caption`, 차트 축 | CSS | secondary | 보조 설명·단위·출처, 축 이름·눈금 |
| `t-stat`, `t-stat-2` | CSS | primary, 보조 값은 secondary | KPI 값은 라벨 아래 시작 정렬, tabular-nums(표의 숫자 열만 오른쪽 정렬) |
| `t-chart-tool` | CSS | secondary | 차트 도구 버튼 |
| `t-mono` | CSS | primary | ID·기술 값·correlation ID |
| `t-delta` | CSS | 의미 label | 비교 기준이 있는 증감 값 |
| `t-badge`, `t-nav-group` | CSS | 역할에 맞는 토큰 | 상태 라벨·탐색 그룹 제목 |

수치 열은 오른쪽으로 정렬하고 `tabular`를 적용한다. 글자 크기에 10px을 쓰지 않는다. 예외는 [작은 다중 차트의 상태 기호](packages/sdk/components/src/chart/DESIGN.md#rule-chart-status-glyph)다.

실제 시점은 목록에서는 로컬 절대 시각, 요약에서는 짧은 로컬 시각, 알림과 활동 피드에서는 상대 시각과 전체 시각 `title`로 표시한다. [Kernel §6.3](docs/contract/kernel/06-04-time-contract.md)의 표기 함수를 쓴다.

### Radius and layout extensions

| token | 역할·사용 | 값 출처 |
| --- | --- | --- |
| `radius-xs` | 작은 inline chip/아이콘 버튼의 compact 반경 alias | `index.css`의 `var(--radius-sm)` → 공유 반경; 별도 literal 아님 |
| `rounded-inset-md` (utility) | 2px 여백을 둔 `rounded-md` 틀 안쪽 칸(segmented·filter toggle)의 반경 | `compat.css`의 `calc(var(--radius-md) - 2px)`; 별도 literal 아님 |
| `scrollbar-panel` (utility) | 테두리 상자 안 스크롤 영역의 얇은 스크롤바(트랙 없음). `shell-scroll`은 별칭 | `compat.css`; `--border-strong` 색 |

반응형 정책의 상태·MVP 범위는 [06 §25](docs/contract/layout/25-responsive-strategy.md#25-responsive-strategy)와 [05](docs/overview/roadmap-and-open-questions.md#mvp-지원-환경--데스크톱-웹만-decided-2026-09-27)를 따른다.

### Shared primitive appearance

공유 반경·primitive 모양은 공유 원본을 따르며 버튼·input을 독자적으로 재설계하지 않는다. 크기도 공유 variant로 고른다 — 작은 동작 버튼 `size="toolbar"`, 아이콘 버튼 `icon-xs`/`icon-sm`, 그 밖 `sm`; 켜고 끄는 도구 버튼(`aria-pressed`)은 `variant="toggle"`로 켜진 상태를 선택 면·선택 테두리로 표시한다(#2720); 팝오버·드롭다운·툴팁은 공유 표면, segmented 선택은 공유 segmented `RadioGroup`([ADR-0023](docs/adr/0023-feedbackops-primitive-shapes-and-sizes.md)). 공유에 없는 모양은 아래 접근성 예외를 제외하면 플랫폼에서 덮어쓰지 않고 공유 variant로 제안한다. 예외는 접근성 하한 넷 — 입력·select·체크박스 경계의 `border-control`, `aria-disabled` 버튼의 비활성 모양, 메뉴 항목 키보드 포커스 링, `@ap/ui`가 정의하는 탭 선택 표식(ADR-0023 개정) — 뿐이다. 소비자는 primitive 모양을 덮어쓰지 않는다. 카드 그림자를 겹치지 않고, floating surface의 공유 처리는 06 §23을 따른다.<a name="rule-floating-elevation"></a><!-- cite: 카드 그림자를 겹치지 않고 --><a name="rule-primitive-no-override"></a><!-- cite: 소비자는 primitive 모양을 덮어쓰지 않는다 --><a name="rule-primitive-shape"></a><!-- cite: 버튼·input을 독자적으로 재설계하지 않는다 --><a name="rule-shared-variant-sizes"></a><!-- cite: 크기도 공유 variant로 고른다 -->

## Accessibility pairing rules

[06 §26](docs/contract/platform-ui-contract/26-accessibility-baseline.md#26-accessibility-baseline)의 색+shape/text, visible focus, 차트 대체 경로 의무를 소비한다. 아래는 플랫폼의 구체 token pairing 규칙이다. 작은 일반 글자는 최소 4.5:1, 의미 있는 control 경계는 최소 3:1을 확보한다. **필수 글자에 opacity fade를 적용하지 않는다.** `text-disabled`는 실제 비활성 표현에만 쓰고 그룹 제목·현재 Scope·도움말·상태·단위에 쓰지 않는다.

### Allowed foreground/surface pairs

`surface-popover`는 sunken과 같은 공유 palette를 쓰므로 동일 제한을 받는다.

| 전경 | 허용 표면 / 대비 | 제한·적용 예 |
| --- | --- | --- |
| `text-primary`, `text-secondary` | canvas/card/sidebar/sunken/hover/selected | 필수 제목·검색 입력·열 머리·popover 설명. |
| `text-muted` | canvas/card/sidebar | opaque 보조 문구·section label; fade 금지 |
| `text-muted` | sunken/hover/selected | selected에서 필수 작은 글자에 금지. 상태 변화에도 읽기 여유를 유지하도록 hover/selected 행의 작은 메타 글자는 `text-secondary`로 — 목록 행은 `data-list-row`(선택 중 `data-selected`)를 달고 메타 글자에 `row-meta`를 쓴다 <a name="rule-row-meta-contrast"></a><!-- cite: 목록 행은 `data-list-row` --> |
| 공유 `text-text-success-label` | card/success-soft/canvas/sunken/hover/selected | 작은 성공 의미 글자; vivid success는 dot/icon/tint로 분리 |
| 공유 `text-text-info-label` | card/info-soft/canvas/sunken/hover/selected | 작은 정보 의미 글자 |
| `accent-primary-label` | primary-soft와 canvas/card/sunken/hover/selected 위의 `accent-primary/10`~`/16` | 강조색 배경 위의 작은 강조색 글자. 이 자리에 `text-accent-primary`를 쓰지 않는다 |
| 공유 `text-text-warning-label` | card/warn-soft/canvas/sunken/hover/selected | 작은 경고 의미 글자 |
| 공유 `text-text-danger-label` | card/danger-soft/canvas/sunken/hover/selected | 작은 오류 의미 글자 |
| `text-secondary` (neutral label) | sunken/neutral-soft | 중립 배지·필수 미평가 설명 |
| `border-control` | card/canvas/sunken/hover/selected/sidebar/pane-floor | interactive control 식별 경계로 모두 ≥3:1; text-muted와 독립된 중립 색 |
| `border-subtle` | 구조 divider·card·행 구분 | 입력/checkbox의 유일한 식별 경계로 사용 금지 |
| `border-pane` | 화면 카드의 테두리 | 바닥·카드와 3:1이 되지 않는다. 입력 경계, 손잡이나 상태 표시에 쓰지 않는다 |
| 공유 `focus-ring` / 플랫폼 `accent-primary` | sidebar/hover/selected | opaque focus/current 막대; 색 외 형태 단서 동반 |

[#193/#194/#210 대비 측정](docs/design/design-system-history.md#allowed-foregroundsurface-pairs)

허용 표에 없는 새 fill·opacity 조합은 자동 허용하지 않고 실제 전경/표면을 계산한다. vivid dot/icon 역시 의미를 단독 전달하면 비텍스트 대비를 확인해야 한다. 차트 palette의 알려진 부족과 후속 구현은 [Chart stroke 결정](docs/design/design-system-history.md#chart-stroke-contrast--decided-b-2026-10-04) 및 #203에서 추적한다.

### 표면 위계·선택 표시 — Decided (#2456)

- 기본 `ToggleGroup`의 켠 항목은 `surface-row-selected` 바탕, `border-selected` 테두리, `text-primary` 및 `font-semibold`를 쓴다 (#2950). `appearance="swatch"`는 그 짝이 아니다. 켠 색 원은 링 하나이고 테두리를 같이 쓰지 않는다 (#2762).
- `ColorPalette`의 견본은 24px 이상이며 선택 링과 채움 경계를 분리한다. 채움 경계는 `border-control`이다. 사용 중인 색의 점은 견본과 선택 링 아래에 간격을 두고 둔다.
- `FloatingWindow`의 `window`와 `fill`은 `h-10` 제목줄, `text-sm` 제목과 호출자가 건넨 동작을 공유한다 (#2950).
- 제목 서식을 지원하지 않는 `RichEditor`의 기본 도구줄은 `surface-band` 바탕과 아래 `border-chrome` 선의 한 줄이다 (#2950).

### 표면·선·그림자 v3 — Decided (#2722)

캔버스 띠와 셸 크롬에는 `surface-band`·`surface-sidebar`, 캔버스와 만나는 선(페이지 sticky 머리 아래 포함)에는 `border-chrome`을 쓴다. 최상위 카드와 도킹 그룹은 `elevation-panel`로 분리한다. 카드 안 보조 표면은 `surface-sunken-in-card`, 카드 안 선과 표 행 선은 각각 `border-subtle`과 `border-row`다. 열린 상세 서랍과 팝오버의 L3 표면은 흰색이며 각각 `shadow-xl`과 `shadow-md`를 쓴다. 입력 경계 `border-control`은 3:1 하한을 지킨다.

v3 표면·선·그림자 역할과 값은 [tokens.css](packages/sdk/ui/src/styles/tokens.css)·[compat.css](packages/sdk/ui/src/styles/compat.css)에 있다. [#2722 적용 당시 값과 대비](docs/design/design-system-history.md#표면선그림자-v3--decided-2722)

**강조색 테마 (#2723).** 기본은 파랑이다. 루트에 `data-theme="violet"`이나 `"green"`을 달면 [`themes.css`](packages/sdk/ui/src/styles/themes.css)가 정한 `accent-primary`를 쓴다. 사람이 고른 테마는 `applyTheme`(`@ap/ui/theme`)만 루트에 쓴다. 직접 만든 강조색은 변수를 먼저 쓰고 `data-theme`을 마지막에 써서 한 번만 다시 그린다. 직접 만든 강조색은 저장하기 전에 `checkTheme`으로 대비와 상태 색과의 거리를 검사한다. 선택 행 위의 본문 글자, 그리고 옅은 강조색 배경·선택 행·옅게 물든 모든 표면 위의 강조색 글자(label)도 검사한다. hover·soft·label, `text-link`, 선택 행·선택 경계·focus·`scrim-palette`도 강조색 테마를 따른다. 표면·상태·정보 배경(`accent-info-soft`)과 차트 색은 그대로이고, 차트의 선택선 `chart-selection-outline`도 어느 테마에서나 같은 파랑이다(#4639). 강조색으로 채운 면 위의 글자는 흰색을 직접 쓰지 않고 `text-on-accent`를 쓴다. 화면 한 부분에만 다른 테마를 보일 때는 그 요소에 `data-theme-scope`를 달고, 직접 만든 강조색이면 `themeVariables`(`@ap/ui/theme`)의 변수를 함께 쓴다(#4648). 옅은 강조색 면 위의 강조색 글자는 `text-accent-primary-label`이다. 캔버스에 토큰 색을 직접 그리는 부품은 `useThemeRevision()`(`@ap/ui/theme`)을 다시 그리는 의존성에 넣는다.

## Status & Badges

[SeverityIndicator 사용 규칙](docs/contract/components/13-08-ui-primitive.md#ui-primitive)

`StatusBadge` vocabulary는 **success / warning / danger / neutral / info**다. 실제 데이터 판정은 [06 §19](docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy)의 원천·관측 시각에 근거한다. success는 확인된 긍정, warning은 확인된 주의, danger는 확인된 실패, neutral은 미평가/보조, info는 정보 전달의 시각 역할이다. unknown·permission 제한·미수집을 화면 임의로 success/failure로 바꾸지 않는다. 업무 흐름 상태 배지(`StatusBadgeFrame`, 마일스톤·설문·군집·Finding)는 이 vocabulary에 `internal-*` tone을 더한 같은 tone 표에서 라벨·점 색을 받는다(`muted` = neutral); 배경은 배지마다 다르다(#3923). 선택한 행에서 배지 글자색은 [StatusBadgeFrame 계약](docs/contract/components/13-08-ui-primitive.md)을 따른다.<a name="rule-status-vocabulary"></a><!-- cite: `StatusBadge` vocabulary는 --><a name="rule-status-unknown"></a><!-- cite: unknown·permission 제한·미수집을 화면 임의로 -->

작은 badge text는 공유 `text-text-*-label`, neutral은 secondary이며 soft fill/dot은 별도 vivid accent를 쓴다. text+icon/shape로 의미를 함께 전달한다. 평범한 label에 새 상태 색을 만들지 않는다. 범주/제품 milestone label은 성공 판정과 다르다. 새로운 Tone은 플랫폼 디자인 결정으로 다룬다.<a name="rule-badge-category-tone"></a><!-- cite: 범주/제품 milestone label은 성공 판정과 다르다 --><a name="rule-badge-no-new-color"></a><!-- cite: 평범한 label에 새 상태 색을 만들지 않는다 --><a name="rule-status-text-and-shape"></a><!-- cite: text+icon/shape로 의미를 함께 전달한다 -->

목록에서 평범한 상태는 점과 글자로 보인다. 바탕을 칠한 배지는 «다시 처리 중», «담당자 없음»처럼 살펴야 할 것에만 쓴다. 번호, 시스템, 시각 같은 평범한 사실은 글자로 적는다.

작은 배지 글자는 실제 화면의 표면(hover 포함) 위에 배지 틴트를 합성한 색과 4.5:1 이상 대비를 확보한다. 목록 안에서는 가장 가까운 목록 행이 배경과 배지의 선택 글자색을 정한다.

`Badge`의 `secondary`는 `bg-surface-sunken` 바탕과 `border-border-subtle` 테두리를 쓴다. Hover는 `hover:bg-surface-sunken/80`으로 표시한다.

`SeverityIndicator` 미지정 표시는 막대 폭에 맞춘 `min-w-4` 안에 가운데 정렬한 줄표(—)다. `text-sm`, `leading-tight`, `text-text-secondary`를 쓴다.

outline family는 Lucide 결정이며 icon-only 동작에 이름을 붙이고 장식 icon은 숨긴다. 실제 profile/bulk action inventory는 계정 capability를 따르고 screenshot에서 발명하지 않는다.

## Shared interaction and data states

탭은 바로 바뀌고, 팝오버·선택기·대화상자는 위치를 유지하며 나타난다. 상세 서랍은 열릴 때 10px 이동하고 닫으면 바로 사라진다. 범위 손잡이는 놓을 때 가까운 날짜에 짧게 맞추며, 직접 구간을 끌어 순서가 바뀐 표 행은 현재 위치에서 다시 움직인다. 숫자는 바로 최종 값을 표시한다. 공유 효과는 [움직임 설정](docs/contract/platform-ui-contract/26-accessibility-baseline.md)을 따른다. 사용자 메뉴로 여는 «개인 설정» 창의 **움직임** 항목에서 현재 설정을 확인하고 바꿀 수 있다.
모션 시간은 [tokens.css](packages/sdk/ui/src/styles/tokens.css)의 motion token을 따른다.

primitive 상태·keyboard 동작의 원본은 `@ap/ui`(ADR-0046)이고, [공유 UI 계약](packages/feature/screens/docs/ui-design-system.md)은 이전 시점의 참고 문서다. 플랫폼 조합에서는 아래 역할을 연결한다.

초점 테두리는 입력받는 곳 하나에만 표시한다. 초점 테두리는 그 요소의 라운드를 따른다. 둥근 버튼·입력 칸·옵션 행은 그 반경을 따라 둥글게 표시하고, 탭 패널이나 구분선에 맞닿는 창·밑줄 탭·표 셀처럼 요소 자체의 모서리가 직각인 요소는 그 모서리를 따라 직각 초점 테두리를 유지한다. 팝업 안의 검색 필드는 양옆을 안으로 들이고 아래 목록 행과 좌우 여백·모서리 반경을 같게 맞추며, 스크롤바 유무와 관계없이 양쪽 여백을 똑같이 유지하고 얇은 스크롤바는 행의 오른쪽 여백 안에 둔다.

| Family | Hover / pressed / selected | Focus / disabled / busy |
| --- | --- | --- |
| Button·toolbar·icon trigger | 공유 neutral hover/pressed, primary는 primary-hover; open trigger의 상태 표시 | opaque focus, 실제 disabled와 이유, busy width+spinner/label 유지·중복 제출 방지 |
| [Navigation](packages/sdk/shell/DESIGN.md#navigation-states) | | |
| Range·checkbox | 공유 hover + radio/checked/mixed shape | native semantics·focus 유지 |
| [Search/filter](packages/sdk/components/src/filters/DESIGN.md#search-and-filter-states) | | |
| Menu | hover/keyboard highlight + 선택 check | primitive managed focus·Escape·trigger 복귀 |
| [Table](packages/sdk/components/src/table/DESIGN.md#table-states) | | |
| [Chart·linked KPI](packages/sdk/components/src/chart/DESIGN.md#chart-and-linked-kpi-states) | | |

첫 load는 reserved geometry와 region `aria-busy`를 유지하며 fabricated 값을 만들지 않는다. 공유 Skeleton의 기본 fill은 공유 UI 계약이 소유하며, 플랫폼 호출부(PlatformDataTable·StateView·EChart lazy)는 크기만 지정하고 fill을 덮어쓰지 않는다(ADR-0023). 동일 Context refresh는 값+Refreshing을 유지할 수 있다. Context/Scope가 바뀌면 이전 결과를 새 결과처럼 표시하지 않고 권한을 재검증한다(06 §11). 부분 실패는 해당 widget에 국한하고 정상 panel을 유지한다.<a name="rule-loading-geometry"></a><!-- cite: 첫 load는 reserved geometry와 --><a name="rule-skeleton-fill"></a><!-- cite: 크기만 지정하고 fill을 덮어쓰지 않는다 -->

Empty/error는 원인 설명·허용된 다음 행동·추적 번호를 읽을 수 있게 표시한다. [06 §19](docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy)의 no-match/not-collected/delayed/coverage/forbidden/too-large/unknown을 하나로 합치지 않는다. 조회 0건에서 수집/파서 지연을 추론하지 않는다. 실제 비활성·busy도 필요한 이유를 opacity로 숨기지 않는다.<a name="rule-disabled-reason-visibility"></a><!-- cite: 실제 비활성·busy도 -->

[EmptyState 사용 규칙](docs/contract/components/13-08-ui-primitive.md#ui-primitive)

`live-dot`은 기본 static이다. pulse는 **Candidate**로 실제 live freshness source가 확인될 때만 허용하며 label/layout을 움직이지 않는다. reduced-motion에서는 animation을 끄고 freshness가 사라지면 Updated/Data through/Unknown으로 전환한다. Live는 completeness의 증거가 아니다.

### Shared outcome banner and compact widget state

[06 §19](docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy)의 A안(#2535). 원인과 복구 값이 같은 위젯이 두 개 이상이면 본문 상단에 띠 하나를 둔다. 집계 불가·오류·시간 초과는 danger-soft와 danger-label, 권한 없음·조회 한도는 warn-soft와 warning-label, 0건은 sunken과 control border를 쓴다. 원인 또는 [§19의 설비 대수 요약](docs/contract/components/19-02-shared-widget-response.md)과 허용된 복구 동작을 띠에 두며 원인을 해소하는 동작 하나까지 강조한다. 긴 문구는 한 줄로 줄일 수 있고 「자세히」에서 전체 문구와 소속 위젯 이름을 볼 수 있다. 그룹 상태는 scope의 기존 live 채널에서 한 번 안내한다.

그룹 위젯은 sunken 표면에 이름, 안내 한 줄(문구는 [06 §19](docs/contract/components/19-01-rules.md#19-loading--empty--error-taxonomy)), 접힌 「기술 정보」를 표시하며 `aria-describedby`로 띠와 연결한다. 기술 정보에서 위젯별 추적 번호와 서버 원문을 읽을 수 있다. 안내는 secondary 글자를 쓰고 opacity로 흐리게 하지 않는다. 위젯이 하나면 인라인 카드를 쓴다. 오류 카드(`StateMessage tone="danger"`)는 danger-soft 배경과 danger-label 경계선·제목, danger 아이콘, secondary 본문·추적 번호를 쓴다.

마운트된 페이지의 렌더 오류는 머리와 기간·대상을 보존하고 본문과 같은 여백에 오류 카드를 둔다. 추적 번호·다시 시도·홈을 제공하며, 사용 가능한 VOC 목적지가 있을 때 「이 오류 신고」를 제공한다. 예정 메뉴는 공통 `Panel` 한 곳에서 준비 중인 메뉴 이름과 현재 열 수 있는 화면 링크를 보여 준다.

### 공유 화면 참고 설계

스케줄러 경고는 아이콘·메시지·시각·동작으로 읽을 수 있게 하고 장식용 전체 행 강조를 피한다. 대기열의 건수는 같은 분모를 쓰고 처리 구간은 원천 시각을 쓴다. 수명주기의 완료·대기·미확인은 체크·빈 표식·라벨을 병행한다. 제품 단계의 의미와 배치는 해당 화면에서 정한다.

## Do's and Don'ts

| Do | Don't |
| --- | --- |
| 공유 semantic token/primitive를 `@ap/ui`로 소비 | 공유 palette·본문·반경을 이 문서나 메뉴에 다시 정의 <a name="rule-shared-primitives"></a><!-- cite: 공유 semantic token/primitive를 `@ap/ui`로 소비 --> |
| primary 강조를 주요 동작·위치·focus에 집중 | 범주 palette로 두 번째 brand CTA 제작 <a name="rule-primary-accent"></a><!-- cite: primary 강조를 주요 동작 --> <a name="rule-single-brand-cta"></a><!-- cite: 두 번째 brand CTA --> |
| 필수 sunken 문구 secondary, 의미 문구 공유 `text-text-*-label` | muted-on-sunken을 4.5:1로 반올림하거나 opacity로 fade |
| control 경계 border-control, 구조선 border-subtle | 모든 divider를 진하게 하거나 input 경계를 hairline만으로 식별 <a name="rule-control-border-examples"></a><!-- cite: 모든 divider를 진하게 하거나 --> <a name="rule-control-border"></a><!-- cite: 구조선 --> |
| 색+shape/weight/text로 선택·상태 표시 | 색만으로 현재 위치·성공·실패 전달 <a name="rule-selection-redundancy"></a><!-- cite: 색만으로 현재 위치·성공·실패 전달 --> |
| KPI→차트→동일 데이터 표/근거로 추적 | unknown을 0으로 만들거나 screenshot 숫자·Live를 제품 사실로 사용 <a name="rule-data-traceability"></a><!-- cite: unknown을 0으로 만들거나 --> |
| 공유 표면/반경·일관된 numeric alignment | 카드마다 그림자 스택·pill 버튼·hero KPI 추가 |
| 플랫폼 공통 계약 우선, 반복된 Consumer 패턴만 승격 | 메뉴 화면을 목적으로 연속 제작하거나 도메인 queue/lifecycle을 조기 범용화 |
| 동작 버튼 하나는 옆 줄 끝에: 편집기 고정·고정 해제 아이콘은 첫 입력 줄 오른쪽 끝, 댓글 전송은 글자 수 줄 끝, 선택기 연결 버튼은 그 줄 끝(Decided, #3753, 소유자 2026-12-07) | 버튼 하나만 든 줄을 따로 만들기 |

Feature-screen references: [tokens](packages/feature/screens/docs/tokens.md) (Pack 17 light, FO ADR-0021), [component behavior](packages/feature/screens/docs/ui-design-system.md), and runtime R G B triples in `@ap/ui/styles/tokens.css`. These pointers share the platform visual authority above.
