## 23. Design Tokens

> 디자인 시스템 원본은 SDK `@ap/ui`가 소유한다([ADR-0043](../../adr/0043-platform-sdk-is-the-app-contract-and-unified-framework.md), [ADR-0046](../../adr/0046-design-system-source-moves-to-platform-whole-package.md)). 기능 화면은 SDK 부품을 `@ap/ui`에서 직접 소비하고, `src/ui`는 기능 도메인 표현 부품을 소유한다.


**한/영 지원 범위(Decided):** UI 문구와 정적 본문만 번역한다. VOC·공지의 사용자 입력 본문, EquipmentID·room_name·분임조 이름 등 마스터 값과 식별자는 번역하지 않는다. 언어 설정은 `PlatformProvider.serverPreferences`를 켠 조립에서 사용자 설정 포트로 서버에 저장한다. 해당 옵션이 없는 조립은 브라우저 localStorage를 사용한다. 저장 포트와 이전 범위는 [Kernel §4](../kernel/04-platform-kernel-responsibilities.md#4-platform-kernel-responsibilities)와 ADR-0098을 따른다. 언어 변경이 Context 값이나 URL 식별자를 바꾸지 않는다. CJK 폰트는 FO ADR-0058의 Inter + Pretendard Variable 소비 계약을 따른다.

**문구 표 (Decided):** 화면에 보이는 한·영 문구는 문구 표에 둔다. SDK 화면이 같이 쓰는 말은 Kernel 사전(`useI18n().t`), 한 패키지(SDK 패키지·메뉴·플랫폼 기능)만 쓰는 문구는 그 패키지의 `messages.ts`(키 → `Text` = `{ ko, en }`)에 두고 `useMessages(표)`나 `formatText(문구, lang, 값)`로 읽는다. 시작 파일 밖의 코드만 읽는 문구는 그 코드 옆의 표(예: `@ap/shell`의 `context/text.ts`)에 둔다. 첫 경로가 그 코드를 일찍 받더라도 같다. SDK 패키지에서 시작 파일의 코드가 읽는 문구는 기본으로 `messages.ts`에 두고, 따로 나눈 표(예: `board/start-text.ts`)에 두어도 된다. 메뉴와 플랫폼 기능의 `messages.ts`와 `pages/`는 시작 파일에 들어갈 수 없으므로 시작할 때 읽는 문구(예: 홈 카드)는 따로 둔 작은 표(예: `platform/improvement-items/src/start-text.ts`, 4KB까지)에 둔다. 값을 끼우는 자리는 `{name}`으로 적는다. 한 파일로 모으지 않는 이유는 Kernel이 메뉴를 알게 되어 의존 방향을 깨기 때문이다. `@ap/ui`는 Kernel을 모르므로 문구를 prop으로 받고 ko/en 표를 내보낸다. 코드 안의 `lang === 'ko' ? '…' : '…'` 삼항은 lint `ap/no-lang-copy-ternary`가 막는다(한 말이 파일마다 다르게 번역되고, 영문 누락을 찾을 수 없으며, 문구를 한곳에서 검수할 수 없다). 문구가 아닌 분기(한국어 조사, 날짜 형식)는 사유를 붙인 `eslint-disable-next-line`으로 남긴다. 시험 파일은 두 언어의 기대 문구를 쓸 수 있다. 규칙은 kernel·shell·components, 모든 메뉴·플랫폼 기능 패키지와 앱(`apps/platform-web`)에 켜져 있다.

한국어 방향 조사가 필요한 자리는 `{name:direction}`으로 적는다. 받침이 ㄹ이거나 받침이 없으면 「로」, 그 밖의 받침에는 「으로」를 붙인다. 한글 음절로 끝나지 않는 값에는 「로」를 붙인다. 조사 판정에는 NFC로 정규화한 값을 쓰고, 표시하는 값은 입력 그대로 둔다. 영어에서는 값만 표시한다.

### Token value source (Decided — ADR-0011)

공유 색·반경·간격·폰트·본문 값의 원본은 플랫폼이다: [tokens.css](../../../packages/sdk/ui/src/styles/tokens.css)·[semantic.css](../../../packages/sdk/ui/src/styles/semantic.css)·[theme.css](../../../packages/sdk/ui/src/styles/theme.css)·[compat.css](../../../packages/sdk/ui/src/styles/compat.css)는 FeedbackOps `a8d768b8`에서 `@ap/ui`로 옮겼고([ADR-0046](../../adr/0046-design-system-source-moves-to-platform-whole-package.md)) 값은 그대로다. 소비 순서·본문·레이어 없는 webfont 규칙은 [FO ADR-0058](../../adr/history/feedbackops/0058-tailwind-v4-css-first-theme.md) §2(이전 시점의 설명)를 따른다. 기능 `src/ui`는 SDK의 토큰·primitive를 소비하며 도메인 배지·선택기·관계 표현을 소유한다. 공유 디자인 토큰의 별도 사본을 소유하지 않는다. 플랫폼이 별도 값 스케일을 만들지 않는다([ADR-0011](../../adr/0011-design-direction-feedbackops-shell.md)).

플랫폼 전용 theme 키·범주 색·`t-*` 역할과 label/control pairing은 [공통 시각 규칙](../../../DESIGN.md#platform-extension-layer) 및 [허용 전경/표면](../../../DESIGN.md#allowed-foregroundsurface-pairs)을 따른다. [차트](../../../packages/sdk/components/src/chart/DESIGN.md#chart-color-roles), [KPI 아이콘과 반응형 배치](../../../packages/sdk/components/src/archetypes/DESIGN.md), [상세 슬롯](../../../packages/sdk/shell/DESIGN.md#shell-visual-rules)은 영역별 가이드를 따른다. 토큰 값의 원본은 [공유 CSS](../../../packages/sdk/ui/src/styles/tokens.css)와 [플랫폼 확장 CSS](../../../packages/sdk/ui/src/styles/platform-tokens.css)다. 제거된 어두운 navigation 확장은 다시 도입하지 않는다.

### Semantic Colors

Component에서 Tailwind primitive 색을 직접 의미로 사용하지 않는다. 의미 토큰의 매핑은 [theme.css](../../../packages/sdk/ui/src/styles/theme.css)와 [index.css](../../../packages/sdk/ui/src/styles/index.css), 사용 규칙은 [공통 시각 규칙](../../../DESIGN.md#platform-extension-layer)에서 확인한다.

Shadow보다 Border를 기본으로 하고 Shadow는 Popover/Dropdown/Drawer/Modal 같은 floating surface에 제한한다.
