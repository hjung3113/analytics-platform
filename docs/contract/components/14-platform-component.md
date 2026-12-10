## 14. Platform Component Promotion Rule

플랫폼 개발에서 가장 위험한 것은 **너무 늦은 공통화와 너무 이른 공통화** 둘 다다.

아래 규칙을 기본값으로 한다.

### 플랫폼이 소유하는 책임 (구현 시점과 별개)

플랫폼 계약에 해당하는 것:

- Page Header
- Navigation
- Global Context
- Permission Guard
- Data Trust
- Saved View Entry (§21 Decided, ADR-0092; 구현 #1011, mock 범위)
- Error / Empty / Loading

### 메뉴에서 생긴 도메인 패턴: 2개 이상 메뉴에서 확인 후 공통화

도메인을 모르는 범용 SDK 조각은 이 반복 기준의 대상이 아니다. 편입 기준은 [06 §24 적용 범위](../platform-ui-contract/24-visual-anti-patterns.md#24-visual-anti-patterns), 결정 이유는 [ADR-0052 보충](../../adr/0052-rich-content-stays-in-the-sdk.md)을 따른다.

- Table Toolbar 패턴
- 특정 Filter 조합
- Analysis Drill-down 패턴
- Detail Summary Layout

### 반복 수요 검증 전까지 Deferred로 둔다

범용 엔진·빌더·플러그인 체계는 처음부터 만들지 않는다(06 §1). 도메인을 모르는 개별 부품(예: 주석 편집기)은 위 범용 SDK 조각 기준을 따른다.

- 자유 배치 Widget Framework
- Dashboard Builder
- 외부 설치형 Plugin SDK

공통화를 위해 Domain 요구를 왜곡하지 않는다.

---

