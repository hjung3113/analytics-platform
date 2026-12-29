# @ap/kernel

플랫폼 Kernel 런타임입니다. 메뉴 Registry, 전역 Context, 주소(URL) 계약, 권한과 Scope, 조회 수명주기(`useMenuQuery`)를 맡습니다.

| 진입점 | 내용 |
| --- | --- |
| `.` | Registry(`createRegistry`), `usePlatform`, 조회 훅. 메뉴 화면이 쓰는 진입점 |
| `./host` | 셸·공통 컴포넌트·앱 전용 호스트 진입점(`useHostPlatform` 등). 메뉴와 모듈은 import할 수 없습니다 |
| `./testing` | 시험 도우미 |

- **의존 방향:** `@ap/contracts` 위, `@ap/components` 아래입니다.
- **가져가는 것:** 메뉴 화면은 전역 Context 읽기, 화면별 URL 상태, 다른 메뉴로 이동(`linkTo`), 번역(`useI18n`)을 가져다 씁니다.
- `IsolatedMenuReadProvider`는 짧게 열린 패널 미리보기의 조회와 취소를 미리보기 안에 한정합니다. SDK 패널 선택기가 적용합니다.
- 셸은 `@ap/kernel/host`의 `registerMainScrollReset`으로 메인 스크롤 영역의 초기화 함수를 등록할 수 있습니다. Kernel은 이동을 수락한 뒤 기존 초기화 시점에 이 함수를 실행합니다.
- **알아서는 안 되는 것:** 메뉴 목록과 서버 구현. 둘 다 앱이 넣어 줍니다.

**어디서 시작하나:** 저장소 밖에서 메뉴를 만들 때는 시작 키트 `ap-start-kit-<버전>.tgz`가 시작점이고, 그 안의 `README.md`가 설치부터 첫 화면까지의 순서를 안내합니다.
