# @ap/components

메뉴가 조립해 쓰는 플랫폼 공통 컴포넌트입니다. 페이지 틀(`PlatformPage`와 Page Archetype 골격), 표(`PlatformDataTable`), 차트 틀과 공통 상호작용, 상태 화면(`QueryView`), 상세 서랍 등이 있습니다.

| 진입점 | 내용 |
| --- | --- |
| `.` | 공통 컴포넌트. 메뉴가 쓰는 진입점 |
| `./host` | 호스트 전용 차트 엔진 진입점 |
| `./dock` | 호스트 전용 도크 레이아웃 |
| `./styles.css` | 컴포넌트 스타일 |
| `./testing` | 시험 도우미 |
| `./testing/engines` | 시험 파일 전용 엔진 모의 등록. 운영 코드는 import할 수 없습니다 |

- **의존 방향:** `@ap/kernel`·`@ap/ui` 위, `@ap/shell` 아래입니다. 메뉴는 `.`와 `./styles.css`만 import합니다.
- **가져가는 것:** 메뉴는 로딩·오류·데이터 신뢰도 같은 공통 상태와 접근성 의무를 페이지에서 다시 만들지 않고 여기서 가져갑니다.
- **알아서는 안 되는 것:** 메뉴의 도메인(설비, 라인 등)과 그 조회. 차트 클릭으로 전역 Context를 바꾸지 않고 콜백만 노출합니다.

**어디서 시작하나:** 저장소 밖에서 메뉴를 만들 때는 시작 키트 `ap-start-kit-<버전>.tgz`가 시작점이고, 그 안의 `README.md`가 설치부터 첫 화면까지의 순서를 안내합니다.

릴리스 tarball을 직접 조립하는 소비자는 같은 릴리스 시작 키트의 `pnpm-workspace.yaml`에 있는 `echarts@6.1.0` 패치 선언과 `patches/echarts@6.1.0.patch`를 설치에 함께 사용합니다. 이 패치가 이어 그리기에서 custom 시리즈의 `leaveTo` 퇴장과 복귀를 처리합니다.
