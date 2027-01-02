# @ap/ui

UI primitive 층과 디자인 시스템 CSS입니다. 버튼, 입력, 표시 요소 같은 기본 부품과 색·글자 토큰을 담습니다.

| 진입점 | 내용 |
| --- | --- |
| `.` | 기본 부품 |
| `./styles.css` | 앱이 import하는 CSS 진입점(아래 토큰·테마 파일의 순서를 지킵니다) |
| `./styles/tokens.css` | 토큰 |
| `./styles/semantic.css` | 의미 토큰 |
| `./styles/themes.css` | 강조 테마 |
| `./styles/theme.css` | 테마 |
| `./styles/compat.css` | 호환용 |
| `./styles/sources.css` | 소스 스캔 |
| `./theme` | 테마 값과 훅(생성된 테마 값을 읽습니다) |
| `./theme-tokens.json` | 생성된 테마 값 |

- **의존 방향:** 다른 `@ap/*`에 기대지 않는 가장 아래 층입니다(외부 라이브러리만). `@ap/components`가 이 위에 있고, Radix를 import하는 곳은 이 패키지뿐입니다.
- **가져가는 것:** 메뉴는 `.`의 부품과 토큰 클래스를 가져다 쓰고, 앱은 `./styles.css`를 Tailwind 다음에 import합니다.
- 아이콘만 있는 버튼에는 `IconButton`과 `label`을 씁니다. `shortcut`으로 단축키를, `disabledReason`으로 쓸 수 없는 이유를 이름표에 보여 줄 수 있습니다.
- `@ap/ui`의 `motionScroll`은 `scrollTo`와 `scrollBy`에 움직임 설정을 적용합니다. 부드럽게 스크롤하는 중에 움직임 줄이기가 켜지면 같은 목적지로 즉시 이동합니다.
- `motionScroll(element, write)`는 해당 요소의 이전 스크롤 요청을 취소한 뒤 직접 스크롤하는 콜백을 즉시 실행합니다.
- `motionScroll(element, method, position, ownsMotion)`은 움직임 줄이기로 목적지를 다시 적용하기 전에 `ownsMotion()`을 확인합니다. 반환한 함수는 해당 요청의 목적지 재적용을 취소합니다. 현재 위치와 이후 스크롤 요청은 그대로 둡니다.
- `useActionBatch(actions)`는 버튼 하나로 여러 동작을 함께 시작하고, 모두 끝날 때까지 버튼을 바쁜 상태로 두며 다시 누른 것을 받지 않습니다. 각 동작은 진행 중인 일의 `Promise`를 돌려줘야 합니다. 돌려주지 않으면 누르자마자 끝난 것으로 봅니다. 돌려받은 `buttonProps`를 `Button`에 그대로 넘깁니다.
- `rateLimitedMessage(wait, lang)`와 `formatRetryAfterSeconds(seconds, lang)`는 요청이 너무 많을 때의 안내 문장과 기다릴 시간을 만듭니다. 초를 모르거나 0 이하이면 시간은 `undefined`이고, 문장은 «잠시 후»로 안내합니다. 제목만 쓸 때는 `RATE_LIMIT_TITLE`(한국어)을 씁니다.
- **알아서는 안 되는 것:** 플랫폼 개념(Context, Scope, 메뉴), 조회, 권한 판단, 라우팅.
- **주의:** 토큰과 테마 파일 일부는 생성물입니다. 설치본에서는 직접 고치지 않습니다.

**어디서 시작하나:** 저장소 밖에서 메뉴를 만들 때는 시작 키트 `ap-start-kit-<버전>.tgz`가 시작점이고, 그 안의 `README.md`가 설치부터 첫 화면까지의 순서를 안내합니다.
