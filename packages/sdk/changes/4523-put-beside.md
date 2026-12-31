| 다음 릴리스 (#4523) | `@ap/kernel` | 숨은 탭의 화면과 맡긴 작업, 표시 상태를 현재 탭 옆으로 한 번에 옮긴다. 옆에 열 수 있는 화면만 옮긴다. | 호스트는 `useMainTab().putBeside(tab, places, { onWritten })`을 쓰고 수락 뒤 받은 옆 화면 id 순서대로 탭 배치를 갱신한다. `@ap/kernel/host`의 `admitPaneScreen`으로 화면의 주소와 보드 지원을 확인하고, `canMountPaneScreen`으로 권한도 확인할 수 있다. |
| 다음 릴리스 (#4523) | `@ap/shell` | 숨은 탭의 메뉴에서 «지금 탭 옆에 놓기»를 고르면 화면을 현재 탭에 더하고 원래 탭을 최근 닫은 탭에 남긴다. | 셸을 쓰는 호스트는 별도 연결 없이 메뉴를 제공한다. |
| 다음 릴리스 (#4523) | `@ap/components` | `@ap/components/dock`을 쓰는 호스트가 `onInterruptedResize`로 중단된 경계 끌기의 너비를 받을 수 있다. | 화면 묶음별로 배치를 기억하는 호스트는 끌기를 시작한 묶음에만 너비를 기록할 수 있다. |
