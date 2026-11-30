# 주소 상태 (Address States)

[ADR-0180](../../../adr/0180-address-bar-state-id.md)의 `AddressStateStore`를 위한 실서버 계약이다. 슬라이스 1은 포트와 mock을 제공한다. HTTP 명령은 슬라이스 2에서 구현한다.

`POST /api/v1/platform/address-states/commands`에 세션 쿠키, `Content-Type: application/json`, 같은 세션의 bootstrap에서 받은 `X-CSRF-Token`을 보낸다. 서버는 actor와 workspace를 세션에서 읽는다. 명령에 `version: 1`을 쓰고 응답에 `Cache-Control: no-store`를 둔다.

| 명령 본문 | 성공 값 | 거부 사유 |
| --- | --- | --- |
| `{ "version": 1, "op": "put", "href": "/mars/report?v=1", "id": "<예상 ID>" }` | `{ id }` | 주소나 ID 불일치 `invalid`, 쓰기 한도 초과 또는 같은 ID의 다른 주소 `conflict` |
| `{ "version": 1, "op": "open", "id": "<ID>" }` | `{ menuId, href }` | 잘못된 ID, 미등록, 만료, 다른 workspace 모두 `unavailable` |

성공은 `{ "ok": true, "value": … }`, 거부는 `{ "ok": false, "reason": … }` 형식이다. 전송 실패는 포트의 Promise를 reject한다. 예상 ID는 선택 항목이며 서버는 언제나 원본 href에서 ID를 다시 계산한다.

## 크기와 수명

- 앱 상대 href에 `v=1`이 한 번 있어야 하며 UTF-8 기준 상한은 64 KiB다. 주소 상태 참조 `s`는 저장할 href에 넣지 않는다. 페이지 조건 예산은 Kernel codec이 검사한다.
- 행은 workspace와 ID로 구분한다. 저장소는 메뉴 ID와 href, 생성 시각, 마지막 사용 시각을 보관한다. 같은 href를 다시 저장하거나 열면 마지막 사용 시각을 갱신한다. 마지막 사용 후 400일이 지나면 삭제한다.
- mock의 쓰기 한도는 workspace 안에서 사용자당 시간대별 600회다. 사용 중인 다른 사용자의 주소는 밀어내지 않는다. 일반 조회의 적용마다 발생하는 put은 감사 행을 추가하지 않는다.
- Kernel은 표시 경로와 저장 경로를 별칭 해석 뒤 비교하고, 메뉴 등록·접근 권한을 확인한다. 메뉴 데이터 요청은 받는 사람의 Scope와 데이터 권한을 검사한다.
