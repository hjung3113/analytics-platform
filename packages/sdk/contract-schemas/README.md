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

## 업로드 응답 스키마

서버가 파일 올리기에 성공했을 때 답하는 `data`는 그 경로의 프로필 스키마로 검증합니다. 이 스키마는 서버가 지킬 엄격한 형식이라 모르는 키도 거부합니다. HTTP 어댑터는 필수 필드나 값이 스키마에 맞지 않는 성공 응답을 `unknown`(`invalid_response`)으로 처리하고, 모르는 키는 [어댑터 계약 §8.1](../../../docs/integration/http-adapter-contract.md#81-서버가-답에-더한-것)대로 버리고 받습니다.

| 올리는 경로 | 산출물 | `size` 상한 | `sha256` | `archiveEntries` |
| --- | --- | --- | --- | --- |
| `POST /api/v1/platform/files` | `uploadedFileDefault.json` | 32 MiB | 선택 | 없음 |
| `POST /api/v1/platform/files/data-file` | `uploadedFileDataFile.json` | 64 MiB | 필수 | 없음 |
| `POST /api/v1/platform/files/log-archive` | `uploadedFileLogArchive.json` | 32 MiB | 필수 | 필수 |

코드에서는 `uploadedFileSchemaByProfile[profile]`을 씁니다. `uploadedFile.json`(`uploadedFileSchema`)은 세 프로필의 응답을 모두 받는 공통 형태이며 이름과 내용이 전과 같습니다. 이 파일만으로는 프로필별 크기 상한과 필수 항목을 확인할 수 없습니다.

`logArchiveInspection.json`, `uploadedFile.json`, `uploadedFileLogArchive.json`은 엔트리 이름에 경로·제어 문자 제한을 적용합니다. JSON Schema의 `maxLength`는 코드 포인트를 세므로, 이름을 파일 참조에 붙이기 전에 런타임에서 UTF-16 코드 단위 길이도 확인해야 합니다. 엔트리 이름의 중복 금지, 배열 위치와 1부터 시작하는 `order`의 일치, 줄 수와 압축 해제 바이트 수의 비교, 전체 압축 해제 바이트 합계 한도도 런타임에서 확인합니다.

**어디서 시작하나:** 저장소 밖에서 메뉴를 만들 때는 시작 키트 `ap-start-kit-<버전>.tgz`가 시작점이고, 그 안의 `README.md`가 설치부터 첫 화면까지의 순서를 안내합니다.
