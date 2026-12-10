# 긴 조건 링크는 공유 스냅샷으로 발급한다

상태: **Decided (2026-11-29)**
- 결정자: 소유자 — [#1869](https://github.com/hjung3113/analytics-platform/issues/1869), 시안 A.
- 계약: [Kernel §6.4·§11](../contract/kernel.md), [공유 링크와 VOC 재현 링크](../contract/cross-menu-links.md#공유-링크와-voc-재현-링크-decided-961-노드-961f-1869).

## 포트와 권한

- `ShareSnapshotStore`는 저장된 뷰와 같이 조립부가 플랫폼에 주입하는 독립 포트다. `PlatformAdapter`에 넣으면 짧은 링크를 제공하지 않는 배포까지 공통 서버 계약을 맞춰야 한다. 주입은 선택이며 접근 지점은 호스트에만 둔다([ADR-0076](0076-kernel-host-entry-narrow-menu-platform.md)).
- 서버는 세션과 workspace, 만료·폐기 여부, `href` 모양을 확인한다. 발급자와 같은 workspace의 `console:access` 보유자가 폐기할 수 있다. Kernel은 저장된 경로가 등록된 메뉴 ID와 맞는지와 현재 세션이 그 메뉴를 열 수 있는지 확인한 뒤 이동한다. Scope·room·데이터 권한은 실제 데이터 요청에서 판정한다([ADR-0099](0099-server-saved-view-persistence.md)의 권한 분리).
- 같은 workspace에서 메뉴 권한이 없는 사람이 응답으로 조건을 받을 수 있는 범위는 기존 v1 링크와 같다. 새 노출 범위가 생기지 않으며, 이 경우 Kernel은 조건을 주소에 쓰거나 화면에 그리지 않는다. 서버의 미등록·만료·폐기·다른 workspace 응답과 권한 없는 폐기는 모두 `{ ok: false, reason: 'unavailable' }`이다. 메뉴 경로·권한 확인 실패도 화면에는 같은 «열 수 없음»으로 나타난다.

## 저장 범위와 계약

- 발급 시점의 적용 조건만 고정한다. 조회 결과는 저장하지 않으며, 메뉴에 도착하면 받은 사람의 권한으로 다시 조회한다. 이 결정으로 두 사람이 조건을 공유하면서 각자의 조회 권한을 적용할 수 있다.
- 저장 형식·만료·한도와 HTTP 명령은 [공유 스냅샷 API](../architecture/platform-api/api/share-snapshots.md), 어댑터의 결과 변환은 [전송 형식](../integration/http-adapter-contract.md), 열기·도착 안내는 [Kernel §11](../contract/kernel/11-00-global-context-bar.md#11-global-context-bar)이 소유한다.
