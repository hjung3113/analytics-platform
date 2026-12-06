# 주소 상태 (Address States)

[ADR-0180](../../../adr/0180-address-bar-state-id.md)의 `AddressStateStore` 실서버 계약이다.

`POST /api/v1/platform/address-states/commands`에 세션 쿠키, `Content-Type: application/json`, 같은 세션의 bootstrap에서 받은 `X-CSRF-Token`을 보낸다. 서버는 actor와 workspace를 세션에서 읽는다. 명령 버전은 `1`이며 응답은 `Cache-Control: no-store`를 사용한다.

| 명령 본문 | 성공 값 | 거부 사유 |
| --- | --- | --- |
| `{ "version": 1, "op": "put", "href": "/mars/report?v=1", "id": "<예상 ID>" }` | `{ id }` | 잘못된 주소 또는 예상 ID는 `invalid`. 쓰기 한도 초과 또는 같은 ID의 다른 주소는 `conflict`. |
| `{ "version": 1, "op": "open", "id": "<ID>" }` | `{ href }` | 잘못된 ID, 미등록, 만료, 다른 workspace 모두 `unavailable`. |

예상 ID는 선택 항목이다. 서버는 원본 href의 UTF-8 바이트에서 ID를 다시 계산한다: SHA-256 값을 부호 없는 big-endian 정수로 읽어 `0-9A-Za-z` 순서의 base62로 바꾸고, 필요하면 왼쪽을 `0`으로 채운 뒤 처음 16자를 쓴다. 쿼리 쌍의 순서는 입력대로 유지하고 fragment는 ID와 저장 대상에서 뺀다. Kernel은 열 때 저장 경로와 표시 경로를 별칭 해석 뒤 비교하고, 앱 Registry에서 메뉴를 찾아 접근 권한을 확인한다. 메뉴 데이터 요청은 사용자의 Scope와 데이터 권한을 검사한다.

성공과 도메인 거부는 모두 HTTP 200이다. 성공은 `{ "ok": true, "value": … }`, 거부는 `{ "ok": false, "reason": … }` 형식이다. 명령 형식 위반은 422, 세션 없음은 401, CSRF 검증 실패는 403이다. 일반 요청 제한에 걸리면 429다. 전송 실패와 응답 형식 오류는 두 명령에서 Promise를 reject한다. 호출자의 신호가 취소되면 fetch를 중단하고 Promise를 reject한다.

## 크기와 수명

- 앱 상대 href에 `v=1`이 한 번 있어야 하며 UTF-8 기준 상한은 64 KiB다. 주소 상태 참조 `s`는 저장할 href에 넣지 않는다. 페이지 조건 예산은 Kernel codec이 검사한다.
- 행은 workspace와 ID로 구분한다. 저장소는 href, 생성 시각, 마지막 사용 시각을 보관한다. 살아 있는 행을 다시 저장하거나 열면 마지막 사용 시각을 갱신한다. 만료된 href를 다시 저장하면 생성 시각도 새로 기록한다.
- 마지막 사용 후 400일이 되면 행을 만료 처리한다. 열기는 workspace의 유효한 행 한 건만 갱신한다. 일일 정리 작업은 만료 행을 workspace별 최대 1,000건씩 지우고 각 배치를 커밋한다.
- 실서버와 mock의 쓰기 한도는 workspace 안에서 사용자당 1시간에 600회다. 실서버의 별도 쓰기 구간은 인증과 CSRF 검증을 통과한 첫 쓰기 요청에서 시작한다. 열기, 인증·CSRF에서 거부된 쓰기, 본문 처리 단계에서 거부된 요청(본문 크기 초과 등)은 일반 요청 한도를 사용한다. 주소 상태 저장과 열기는 감사 행을 추가하지 않는다.
