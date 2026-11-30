# 주소 상태 (Address States)

[ADR-0180](../../../adr/0180-address-bar-state-id.md)의 `AddressStateStore` 실서버 계약이다.

`POST /api/v1/platform/address-states/commands`에 세션 쿠키, `Content-Type: application/json`, 같은 세션의 bootstrap에서 받은 `X-CSRF-Token`을 보낸다. 서버는 actor와 workspace를 세션에서 읽는다. 명령 버전은 `1`이며 응답은 `Cache-Control: no-store`를 사용한다.

| 명령 본문 | 성공 값 | 거부 사유 |
| --- | --- | --- |
| `{ "version": 1, "op": "put", "href": "/mars/report?v=1", "menuId": "report", "id": "<예상 ID>" }` | `{ id }` | 잘못된 주소, 메뉴 ID 또는 예상 ID는 `invalid`. 쓰기 한도 초과 또는 같은 ID의 다른 주소는 `conflict`. |
| `{ "version": 1, "op": "open", "id": "<ID>" }` | `{ menuId, href }` | 잘못된 ID, 미등록, 만료, 다른 workspace 모두 `unavailable`. |

예상 ID는 선택 항목이다. 서버는 원본 href의 UTF-8 바이트에서 ID를 다시 계산한다. HTTP 어댑터는 앱 Registry에서 경로의 메뉴 ID를 읽어 보낸다. 서버는 배포 선언에 공간 메뉴가 있으면 그 메뉴의 정규 경로 접두사를 대조한다. Kernel은 열 때 저장 경로와 표시 경로를 별칭 해석 뒤 비교하고, 메뉴 등록과 접근 권한을 확인한다. 메뉴 데이터 요청은 사용자의 Scope와 데이터 권한을 검사한다.

성공과 도메인 거부는 모두 HTTP 200이다. 성공은 `{ "ok": true, "value": … }`, 거부는 `{ "ok": false, "reason": … }` 형식이다. 명령 형식 위반은 422, 세션 없음은 401, CSRF 검증 실패는 403이다. 일반 요청 제한에 걸리면 429다. 전송 실패와 응답 형식 오류는 두 명령에서 Promise를 reject한다. 호출자의 신호가 취소되면 fetch를 중단하고 Promise를 reject한다.

## 크기와 수명

- 앱 상대 href에 `v=1`이 한 번 있어야 하며 UTF-8 기준 상한은 64 KiB다. 주소 상태 참조 `s`는 저장할 href에 넣지 않는다. 페이지 조건 예산은 Kernel codec이 검사한다.
- 행은 workspace와 ID로 구분한다. 저장소는 메뉴 ID와 href, 생성 시각, 마지막 사용 시각을 보관한다. 같은 href를 다시 저장하거나 열면 마지막 사용 시각을 갱신한다.
- 마지막 사용 후 400일이 되면 행을 만료 처리한다. 만료 행을 열면 해당 행을 지우고, 저장할 때는 같은 workspace의 만료 행을 함께 지운다. 일일 정리 작업도 만료 행을 지운다.
- 실서버와 mock의 쓰기 한도는 workspace 안에서 사용자당 1시간에 600회다. 실서버의 별도 쓰기 구간은 첫 요청에서 시작하며, 열기는 일반 요청 한도를 사용한다. 쓰기와 열기 모두 감사 행을 추가하지 않는다.
