## 24. Visual Anti-patterns

### Card Soup

모든 데이터를 독립 Card로 감싸지 않는다.

### Hidden Context

Equipment / 기간 / Metric Version / Scope가 분석 중 사라지지 않아야 한다.

### Silent Drill-down

차트 클릭이 모르게 Global Filter를 바꾸지 않는다.

### Filter Duplication

페이지별 Date Picker / Equipment Selector를 따로 만들지 않는다.

### Domain Leakage into Shell

`if menu === equipment` 같은 Domain 분기를 Shell에 추가하지 않는다.

### Premature Platformization

한 화면에서만 쓰이는 복잡한 도메인 컴포넌트를 범용 프레임워크로 일반화하지 않는다.

**적용 범위(Decided, 2026-09-22):** "실제 소비자 2–3곳에서 반복될 때 승격"은 메뉴에서 나온 패턴을 공통 컴포넌트로 추출할 때의 기준이다. §4 Platform Kernel 책임(App Shell, Menu Registry, 전역 Context, 딥링크, 권한·Scope, 감사, 메뉴 활용률 계측)은 그 정의상 플랫폼 기능이므로 메뉴 반복을 기다리지 않고 Kernel 준비 순서에 따라 판단한다. 도메인을 모르는 범용 조각(특정 제품의 데이터·문구·권한을 박지 않은 부품·동작)도 이 반복 기준의 대상이 아니다 — 재사용 여지가 있으면 지금 필요한 메뉴가 하나뿐이거나 없어도 SDK에 두고, 기존 소비자에 영향 없는 선택 옵션으로 넣는다([ADR-0052](../../adr/0052-rich-content-stays-in-the-sdk.md) 보충 2026-11-01).

### Decorative Visualization

업무 판단에 기여하지 않는 Gauge, Gradient, 3D Chart를 사용하지 않는다. **경계(Decided, 2026-09-22):** 기본값은 분모가 있는 비율(예: 가동률, 완료율)에 한해 donut만 허용하고, 게이지·스피드미터류(3D/그라디언트 포함)는 기본적으로 쓰지 않는다. 전면·영구 금지는 아니다 — 특정 업무 판단에 실제로 기여한다는 근거가 확인되면 케이스별로 예외를 추가할 수 있다.

---

