# 긴 조건 링크는 공유 스냅샷으로 발급한다

상태: **Decided (2026-11-29)**
- 결정자: 소유자 — [#1869](https://github.com/hjung3113/analytics-platform/issues/1869), 시안 A.
- 계약: [Kernel §6.4·§11](../contract/kernel.md), [공유 링크와 VOC 재현 링크](../contract/cross-menu-links.md#공유-링크와-voc-재현-링크-decided-961-노드-961f-1869).

## 포트와 권한

- `ShareSnapshotStore`는 저장된 뷰와 같이 조립부가 플랫폼에 주입하는 독립 포트다. `PlatformAdapter`에 넣으면 짧은 링크를 제공하지 않는 배포까지 공통 서버 계약을 맞춰야 한다. 주입은 선택이며 접근 지점은 호스트에만 둔다([ADR-0076](0076-kernel-host-entry-narrow-menu-platform.md)).
- 서버는 세션과 workspace, 만료·폐기 여부, `href` 모양을 확인한다. 발급자와 같은 workspace의 `console:access` 보유자가 폐기할 수 있다. Kernel은 저장된 경로가 등록된 메뉴 ID와 맞는지와 현재 세션이 그 메뉴를 열 수 있는지 확인한 뒤 이동한다. Scope·room·데이터 권한은 실제 데이터 요청에서 판정한다([ADR-0099](0099-server-saved-view-persistence.md)의 권한 분리).
- 같은 workspace에서 메뉴 권한이 없는 사람이 응답으로 조건을 받을 수 있는 범위는 기존 v1 링크와 같다. 새 노출 범위가 생기지 않으며, 이 경우 Kernel은 조건을 주소에 쓰거나 화면에 그리지 않는다. 서버의 미등록·만료·폐기·다른 workspace 응답과 권한 없는 폐기는 모두 `{ ok: false, reason: 'unavailable' }`이다. 메뉴 경로·권한 확인 실패도 화면에는 같은 «열 수 없음»으로 나타난다.

## 저장과 응답

- 저장 내용은 발급 시점의 적용 조건을 직렬화한 v1 경로·쿼리와 메뉴 ID다. 발급·만료 시각은 epoch ms다. 만료 30일, `href` UTF-8 64 KiB, 발급자별 유효 스냅샷 10,000건은 되돌릴 수 있는 기본값이다. ID는 난수로 만든 base62 16자리다. 발급 상한의 `conflict`는 일반 발급 실패 문구로 안내한다.
- 서버 전송은 `POST /api/v1/platform/share-snapshots/commands`에 `{ version: 1, op, … }`를 보내며, 세션 쿠키·CSRF와 `Cache-Control: no-store`를 적용한다. 도메인 실패는 HTTP 200의 해당 명령 결과다. 열기에서 `unavailable`을 HTTP 404로 구분하지 않는다. 열기 전송 실패는 reject로 옮겨 다시 시도할 수 있게 한다. 발급·폐기의 전송 실패는 `unavailable`로 옮긴다. HTTP 구현은 서버 PR에서 붙인다.
- 짧은 링크를 열면 Kernel은 일반 이동 경로를 통해 등록 메뉴 주소로 바꾼다. 도착 안내는 Kernel 메모리에서 경로가 일치하는 도착에 한 번 건네며, 새로고침하면 사라진다. 자세한 공유 동작은 Kernel §11에 둔다.
