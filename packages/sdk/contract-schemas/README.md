# @ap/contract-schemas

플랫폼과 서버가 주고받는 전송 계약 스키마(Zod)와, 거기서 만든 JSON Schema(2020-12) 산출물입니다. 저장소 밖 서버가 같은 계약을 따를 수 있게 하는 것이 목적입니다.

| 진입점 | 내용 |
| --- | --- |
| `.` | 계약 스키마 |
| `./source` | 워크스페이스 안에서 쓰는 소스 진입점 |
| `./share-snapshot-policy` | 공유 스냅샷 규칙(계약 소스를 그대로 컴파일한 것) |
| `./address-state-policy` | 짧은 주소 상태(`?s=`) 규칙(같은 방식) |
| `./saved-view-policy` | 저장된 뷰 규칙(같은 방식) |
| `./app-relative-path` | 앱 상대 경로 규칙(같은 방식) |
| `./data-file-policy` | `data-file` 올리기의 확장자·기록 MIME·내용 판정 규칙(같은 방식) |

- **산출물:** `schemas/*.json`(JSON Schema)과 `endpoints.json`(메뉴 엔드포인트 선언 사본)입니다. `pnpm sdk:schemas`가 둘과 `@ap/contracts`의 어휘 목록을 `contract-schemas-<버전>.tgz`로 묶습니다. 이 패키지 자체는 설치 가능한 tarball로 배포하지 않습니다.
- **의존 방향:** 스키마 코드는 `zod`만 import합니다. 다른 `@ap/*`와 React는 lint가 막습니다.
- **가져가는 것:** 저장소 밖 서버는 묶음의 JSON Schema로 요청·응답 형태를 검증하고, 저장소 안 서버는 규칙 진입점을 런타임에 import합니다.
- **알아서는 안 되는 것:** 메뉴 화면과 엔드포인트별 params·data 모양. 그리고 JSON Schema로 못 쓰는 제한(크기, 개수, 교차 규칙)은 산출물에 없으니 쓰는 쪽이 직접 적용합니다.

**어디서 시작하나:** 저장소 밖에서 메뉴를 만들 때는 시작 키트 `ap-start-kit-<버전>.tgz`가 시작점이고, 그 안의 `README.md`가 설치부터 첫 화면까지의 순서를 안내합니다.
