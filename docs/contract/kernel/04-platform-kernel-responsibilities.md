## 4. Platform Kernel Responsibilities

Platform Kernel이 소유해야 하는 UI 책임:

- Application Shell
- Workspace 전환(권한 기반 노출, §9.1)
- Menu Registry
- Route/Search Parameter Contract
- Global Context
- Permission / Scope Context
- Breadcrumb 생성
- Command Palette
- Favorite / Recent Menu
- Saved View 진입점
- Page-level Action Slot
- Data Trust 표시 표준
- 라우트 Error Boundary. 마운트된 `PlatformPage`의 본문 렌더에 실패하면 페이지 머리와 기간·대상을 유지하고 본문 폭에 맞는 카드에 추적 번호·다시 시도·홈을 표시한다. 페이지 머리를 그리기 전 실패는 바깥 라우트 경계가 처리한다. 보고는 어댑터 `reportClientError`에 식별 필드만 전달한다. 사용 가능한 VOC 목적지가 있을 때 「이 오류 신고」가 `useErrorReport`로 VOC 드로어를 열고 추적 번호를 보낸다([VOC 등록 드로어](../layout.md)).
- 셸 조각의 실패는 그 조각에 갇힌다: 메뉴 화면 밖에서 셸이 올리는 조각(알림 팝오버 본문, 사이드바 구역, 슬롯, 보드)은 각자 경계 안에서 그리므로, 한 조각의 렌더 실패나 낡은 청크(배포 뒤 404)가 레일·메뉴 목록·현재 화면을 비우지 않는다. 낡은 청크의 «다시 시도»는 새로 고침이다(거절된 import를 React가 캐시하므로 다시 가져올 방법이 새로 고침뿐이다). 어느 경계에도 걸리지 않은 청크 실패(`vite:preloadError`, 처리되지 않은 청크 import 거절)는 호스트(`startAppHost`)가 화면을 막지 않는 안내 하나와 새로 고침 단추로 알린다. 시작 주소나 링크에서 화면 코드를 미리 받다가 난 실패(§5 `preload`)만 예외다: 미리 받기 하나의 실패는 알림 한 번만 뺀다. 같은 때 다른 청크가 실패하거나, 지금 필요한 화면이 같은 파일 때문에 함께 실패하면 안내가 뜬다. 자동으로 새로 고치지 않는다: 작성 중인 초안을 지우기 때문이다. 오류 문구·주소·스택은 보이지 않는다. 작업 영역의 패널(`PanelWorkspace`·도크)도 같다: 패널 내용의 렌더 실패는 그 패널 자리에만 «데이터를 불러오지 못했습니다»와 Correlation ID·«다시 시도»로 그려지고, 같은 보고(`reportShellError`)로 Kernel에 알리며, 다른 패널과 작업 영역은 그대로다. 코드 분할 조각(차트·도크 엔진)의 청크 경계는 청크 로드 실패만 잡고 그 밖의 렌더 오류는 다시 던져 가장 가까운 화면·패널 경계가 보고한다. 청크 실패 판정(`isChunkLoadFailure`)은 `@ap/kernel/host`의 한 벌이다.
- 분석 보드가 통째로 실패하면 열린 보드 자리에는 메뉴 화면과 같은 오류 카드(추적 번호·다시 시도·홈)를, 창으로 띄운 보드 자리에는 추적 번호가 있는 한 줄을 그리고, 최소화한 보드는 아무것도 그리지 않는다. 보드는 메뉴가 아니므로 보드 자체의 실패(칸의 틀 포함)는 열린 보드·창·최소화 어느 모양이든, 뒤쪽 주소가 무엇이든 예약된 값(`menuId: 'board'`·`path: '/board'`·`spaceId: null`)으로 보고하고, Registry는 이 값을 메뉴 id와 물러난 메뉴 id로 받지 않는다. 누구의 실패인지는 주소가 아니라 그린 쪽이 정한다: 칸 안의 메뉴 화면은 그 메뉴로 보고하고, 보드 주소에서 보드 밖의 셸 조각(레일 등)이 실패하면 보고하지 않는다.
- 미저장 변경 이동 가드: 메뉴가 선언한 dirty 상태가 있으면 Kernel이 `commit`·Back/Forward 한 곳에서 이동을 보류하고 확인을 요청한다(§6.4, [ADR-0115](../../adr/0115-kernel-navigation-guard-for-unsaved-edits.md))
- Toast / Modal infrastructure (확인 대화상자 헬퍼는 후보)
  - Toast: 톤은 `info`·`warning`·`danger`, 동시에 최대 두 개를 표시한다. 자리가 차면 가장 오래된 안내·경고 토스트를 밀어낸다. 둘 다 오류라면 새 오류만 가장 오래된 오류를 밀어낼 수 있다. 자동으로 닫히지 않는 오류 두 개가 자리를 차지하면, 자리가 날 때까지 새 안내·경고는 표시하지 않는다. 이 밀어내기와 표시 생략은 액션 토스트에도 적용한다. 목록이 커밋되어 토스트가 표시될 때 자동 닫힘을 예약하고, 목록에서 빠지거나 세션이 바뀌거나 Provider가 내려가면 타이머도 정리한다. 자동 닫힘은 기본 5초다(`durationMs`는 본질적 시간 제한에만). 액션 토스트는 `durationMs`가 없으면 자동으로 닫히지 않는다. `toast(text, options?)`(`ToastOptions`: `tone?`·`detail?`·`action?`·`durationMs?`)는 표시를 생략한 경우에도 id를 돌려준다. 표시 중인 토스트는 호출자가 `dismissToast(id)`로 닫을 수 있다. 선택 `action`은 `{ label, onAction }` 버튼 하나이며 누르면 한 번 실행하고 토스트를 닫는다. 모든 토스트는 포커스나 포인터가 안에 있는 동안 자동 닫힘을 멈추고 벗어나면 남은 시간만 센다. 포커스가 아직 토스트에 닿지 않은 사용자는 이 멈춤을 쓰지 못하므로, 소비자는 액션을 토스트 밖에서도 할 수 있게 하거나 제한 시간이 본질적이어야 한다(미뤄 둔 커밋의 되돌리기 창 등, WCAG 2.2.1 essential 예외 — 이때만 `durationMs`를 준다). 다리로 붙은 화면의 되돌리기·다시 불러오기·링크 토스트를 위한 것이다.
    - 위치: 스택은 뷰포트가 아니라 **콘텐츠(main) 열**의 아래 가운데에 놓인다(폭은 열 폭 − 32px와 420px 중 작은 값, 아래 여백 16px). 상세 aside·VOC 드로어는 열 밖이라 가려지지 않는다. 좁은 열(1280 + 내비 펼침 + 상세 ≈ 548px)에서도 가로로 넘치지 않고, 톤과 관계없이 새 토스트가 맨 아래, 오래된 것이 위인 한 목록이다. 분석 보드의 되돌리기 알림도 이 스택으로 올린다(`toast(text, { action, durationMs: 8000 })` — 8초는 본질적 되돌리기 창이다). 보드와 셸 알림이 한 곳·한 순서로 쌓이므로 서로 겹치지 않고, 보드는 자기 sonner `Toaster`를 두지 않는다. 열 아래에 붙는 막대·칩 줄이 있는 화면은 그 높이만큼 스택의 아래 여백을 올려 토스트가 그것을 가리지 않게 한다 — 분석 보드는 시트 띠(41px) 위로 아래 여백 56px이다. 낭독 문구는 토스트가 뜰 때의 언어로 한 번 정해지고, 뒤에 언어를 바꿔도 이미 낭독한 문구는 바뀌지 않는다. 스택은 보드 dock 칸 경계선 위에 놓인다(`z-[100]`). 동작·닫기·밀어내기로 토스트가 사라질 때 포커스가 그 안에 있으면 main으로 간다. 보드 되돌리기와 다리는 `@ap/kernel`의 `UNDO_WINDOW_MS`(8초)를 같이 쓴다. 이 시간은 토스트가 표시 목록에 남아 있는 동안에만 적용된다. 기능이 시간 없이 보낸 동작 토스트(되돌리기)는 다리에서 이 창을 받고, `Infinity`(계속 둠)는 Kernel 기본값을 따른다.
    - 낭독: 스택은 한 번 만든 뒤 레이아웃이 바뀌어도 다시 마운트하지 않는다. 보이는 목록에는 `aria-live`·`role`이 없다. 낭독은 시각적으로 숨긴 지속 라이브 영역 둘(`aria-live="polite"` — info·warning, `aria-live="assertive"` — danger)이 맡고, 토스트가 올라오는 때 한 번 그 톤 이름(`알림`·`경고`·`오류`)과 본문·세부를 받는다(버튼은 제외). 레이아웃 변화나 닫힘은 다시 낭독하지 않는다.
  - ListToolbar: 탭과 액션이 한 줄(50px)에 들어가면 한 줄이고, 툴바 **자신의 폭**(뷰포트 아님)이 탭 블록 최소 폭(22rem)과 액션을 함께 담지 못하면 액션이 탭 줄 아래 오른쪽 정렬 둘째 줄(줄마다 50px, 두 줄 100px)로 감싼다. 액션 줄도 툴바 폭을 넘지 않으며, 그래도 넘치는 액션은 그 줄 안에서 감싸 높이가 늘어난다(가로 스크롤·잘림 없음 — 소비자는 액션 묶음을 `flex-wrap`으로 둔다). 아래 규칙선은 border가 아니라 1px 오버레이라 줄 높이가 더해지는 값 그대로다. 툴바에는 높이를 적지 않는 고정 표지 `data-list-toolbar`만 두고(두 줄이면 고정 `50`이 거짓이 되고 측정값을 읽는 곳도 없다) `role="toolbar"`는 쓰지 않는다.
  - ListTabs `maxVisible`: 계약은 [components.md §UI Primitive](../components/13-08-ui-primitive.md#ui-primitive)가 소유한다.
- Theme / Design Token
- 공통 Keyboard Shortcut: ⌘/Ctrl+K 명령 팔레트, `[` 사이드바 접기/펼치기(입력 중 제외), Esc로 상세 패널(패널 안)·팝오버 닫기. 셸은 본문 바로가기 링크를 제공한다
- 메뉴 활용률 계측(진입·체류 이벤트는 어댑터로 전송하고, 콘솔은 집계만 읽는다)

화면 없는 「예정」 메뉴(`component`도 `moduleScreen`도 없음)는 최근 방문과 공간의 마지막 화면(`space-last`, 홈의 「이어서」)에 기록하지 않는다. 예전 빌드가 저장한 값도 읽기에서 걸러 `useRecentLinks`·`recentHref`·`spaceResume`·`spaceEntry`에서 제외하고, `navHidden` 메뉴는 즐겨찾기 목록(`favorites`) 읽기에서 제외한다. 저장 목록 자체는 지우지 않으며 직접 주소는 그대로 연다. 화면이 있는 `navHidden` 상세 메뉴의 최근 방문은 그대로 노출한다.

현재 구현: 즐겨찾기·최근 방문(12건)·마지막 Scope 제안·사이드바 접힘·언어·움직임·테마·표 열 설정은 브라우저 localStorage에 저장된다(기기 간 동기 없음).
조립이 `PlatformProvider serverPreferences`를 켜면(실서버 조립) Kernel이 사이드바 접힘을 뺀 이 값을 서버 포트로 읽고 쓰며 위 1회 이전을 실행한다(이전 후보·원본 보존·알려진 한계는 [ADR-0098 §6](../../adr/0098-adapter-preferences-people-notices-ports.md)).
서버 모드의 최근 방문은 메뉴에 들어갈 때 바로 저장하고, 같은 메뉴 안의 주소 변경은 1초 뒤 한 번만 저장한다(화면은 바로 최신 목록을 읽는다).
그 1초 안에 탭을 닫으면 메뉴 항목은 남고 마지막 주소 변경은 남지 않는다(`pagehide` 전송 없음 — 포트에 keepalive가 없다).
**계약(Decided, [ADR-0098](../../adr/0098-adapter-preferences-people-notices-ports.md))**: 즐겨찾기·최근·마지막 Scope·언어·움직임·테마·표 열(`favorites`·`recents`·`lastScope`·`lang`·`motion`·`theme`·`columns:<preferenceKey>`)은 서버가 사용자별로 보존한다. 움직임 설정은 브라우저의 `platform:motion` 또는 계정의 `motion`에 `follow`·`on`·`reduce`로 저장한다. 계정 값이 아직 없으면 브라우저 값을 사용한다.
테마(#4639)는 브라우저의 `platform:theme` 또는 계정의 `theme`에 기본 제공 이름(`blue`·`violet`·`green`)이나 직접 만든 테마 객체(`version: 1`, `from`, `accent`·`name`·`chart`는 선택)로 저장한다. 값의 형태와 읽기 규칙은 `@ap/contracts`의 `parseThemePreference`가 정한다. 읽지 못하는 값은 기본 테마로 보이고, 사용자가 다시 고를 때까지 저장된 값을 바꾸지 않는다.
첫 화면용 복사본 `platform:theme-last`에는 서버가 확인했거나 브라우저에서 고른 테마를 사용자 id와 함께 둔다. 저장 중인 테마는 쓰지 않고, id가 없으면 읽지 않으며, 계정으로 가져오지 않는다. 운영 빌드는 `apps/platform-web/scripts/last-theme.ts`의 스크립트로 세션 확인 전에 누구의 값이든 적용하고, 확인되면 다른 사용자의 테마를 걷어낸다.
`revertOnFailure` 실패는 확인 값으로 되돌리고 나머지를 다시 보낸다. 없으면 두고 재시도한다. 컨트롤러는 어댑터·계정당 하나다. `useToldPreferenceFailures`로 맡은 실패는 빼고, 인계한 실패는 커널이 결과별로 묶어 항목 이름과 함께 알린다. 그동안 `recents` 실패는 뺀다.
포트 `readPreferences`·`patchPreferences`(키 패치, `null`은 값·`remove`는 삭제, 겹침 거부)·`importPreferences`(1회 원자 가져오기: 서버 값이 이기고 없는 키만, `importedAt`이 완료 확인, 완료 뒤 영구 no-op)가 `PlatformAdapter`에 있고 mock·HTTP 어댑터가 구현한다.
가져오기는 인증된 첫 읽기 성공 뒤 일반 쓰기 전에 하고, 확인 전에는 로컬 데이터를 지우지 않으며 다른 사용자 키를 가져오지 않는다.
탭 안 상태(공간 마지막 화면·활용 세션, `sessionStorage`)와 보드 레이아웃·데이터·필터·이력은 서버 설정이 아니다.
사람 정확 조회 `lookupPeople`(`GroupMember[]`)과 공지 관리 포트 `listNotices`·`saveNotice`·`deleteNotice`도 같은 포트에 있다. 앱 조립이 `saveNotice`·`deleteNotice` 뒤 `home.notices`만 `refreshEpochs.bump`로 목표 갱신한다 — Kernel은 메뉴 이름을 모르고 `adapter.subscribe`의 전체 무효화는 쓰지 않는다.
공지 화면은 `@ap/menu-notice-voc`가 이 포트로 그린다.
메뉴의 사람 이름과 사람 찾기: `@ap/kernel`의 `lookupPeopleNames(adapter, ids, signal)`가 `lookupPeople`을 `PEOPLE_LOOKUP_MAX`개씩 나눠 묻고, 실패한 묶음은 버리되 성공한 묶음에서 읽을 수 있는 이름(`@ap/contracts` `personFallbackLabel` 기준, 빈 값·공백·자기 ID·bare UUID 제외)만 남긴다. 셸과 메뉴가 같은 구현을 쓴다. 훅 `usePeopleNames(ids)`는 같은 id 집합(순서·중복 무관)을 한 번만 묻고, 답이 오는 대로 채워지는 `ReadonlyMap<string, string>`을 돌려준다. id·세션이 바뀌거나 언마운트되면 진행 중인 요청을 중단하고 늦은 답은 버린다. 실패하면 가진 이름만(비어 있을 수 있음) 돌려준다. 사람 표시가 필요한 화면은 직접 id로 대체하지 않고 아래 `useActorLabels` 규칙을 쓴다.
화면 하나가 이름을 한 번에 묻게 하려면 `PeopleNamesScope`로 감싼다. 그 아래의 `usePeopleNames` 호출은 스스로 묻지 않고 자기 id를 범위의 조회 하나에 더하며, 범위의 같은 맵을 받는다(행마다 불러도 요청은 범위마다 하나). 범위는 세션(어댑터·revision·사용자)마다 아직 묻지 않은 id만 묻는다. 줄어든 집합은 묻지 않고, 늘어난 집합은 새 id만 묻는다. 요청은 id를 바꾼 렌더 연쇄가 끝난 뒤(마이크로태스크) 나가서, 포털이나 같은 연쇄의 다음 커밋이 붙인 호출도 같은 요청에 든다. 범위 안의 범위는 바깥 범위에 합쳐진다. 사람을 보이는 화면은 `useActorLabels(ids)`가 돌려주는 `(id) => 문구` 하나를 쓴다: 읽을 수 있는 이름이 있으면 이름, 세션 사용자는 «나», 조회가 진행 중이면 «…»(이미 아는 이름은 유지), 조회가 끝난 뒤에도 이름이 없으면 «이름 확인 불가»(문구는 Kernel 사전 `personSelf`·`personUnnamed`). 메뉴와 셸(저장된 뷰 관리·내 메뉴)은 대체 문구를 따로 두지 않는다.
사람 이름을 글자로 보이는 자리는 이 규칙 위의 `@ap/components` `ActorName`을 쓴다([components §13](../components/13-23-actorname.md#actorname)). 셸의 저장된 뷰 표면(목록·뷰 관리)은 세션 사용자를 «나» 대신 세션 이름으로 보인다. 이 훅은 `usePeopleNames`를 거치므로 범위 안에서는 범위의 조회 하나에 합쳐진다. `usePlatform().searchPeople`은 호스트에 저장된 뷰 저장소가 있으면 그 `searchPeople`(`PeopleSearch`, 저장소마다 한 식별자)이고 없으면 `undefined`다. 없으면 메뉴는 이미 아는 사람만 고르게 한다. 새 시각 부품은 없다: 메뉴가 `@ap/ui` 콤보박스와 `@ap/components`의 `usePeopleSearch`·`personLabel`을 조립한다. `usePeopleSearch`는 검색어나 출처가 바뀌면 이전 후보를 즉시 숨긴다.
**범용 파일 올리기(Decided, [ADR-0140](../../adr/0140-generic-file-upload-port.md))**: 같은 포트에 선택 메서드 `uploadFile?({ file: Blob, name, idempotencyKey, profile?, onProgress? }, signal?)`가 있다.
기본값 `default`는 32 MiB까지 허용하고 닫힌 MIME 집합에 속하는 `file.type`을 요구한다. `data-file`은 64 MiB까지 허용하며, 선언한 MIME이 비어 있어도 서버가 확장자(`.csv`, `.tsv`, `.txt`, `.log`, `.xlsx`, 대소문자 무관)와 내용으로 형식을 판정한다. 받은 로그 프로필 `log-archive`는 압축 파일당 32 MiB까지 허용한다. 서버는 대소문자와 무관하게 `.gz`·`.zip` 확장자와 마법 바이트가 일치하는지 검사하고, 공통 `platform:view`와 함께 Round 관리 권한(`lifecycle:round-manage`)을 요구한다.
사전 점검에는 `UPLOAD_FILE_MAX_BYTES_BY_PROFILE`을 쓴다. `UPLOAD_FILE_MAX_BYTES`는 기본 프로필의 상한이다. 크기·형식·이름·권한의 최종 판정은 서버가 하며, 판정된 실패는 `invalid`·`forbidden`·`error` 등 해당 결과로 답한다.
답은 `ActionResponse<UploadedFile>`(`{ id, name, size, mimeType, sha256?, archiveEntries? }`)이다. `data-file`과 `log-archive`의 성공 응답에는 저장한 바이트의 SHA-256(소문자 16진수 64자리)이 포함된다. `log-archive`는 해제한 항목마다 `{ name, order, sha256, inflatedBytes, lineCount }`를 담은 `archiveEntries`도 제공한다. `order`는 1부터 시작한다. 경로와 시간 제한은 [HTTP 어댑터 계약](../../integration/http-adapter-contract.md), 검사와 저장 규칙은 [첨부 API](../../architecture/platform-api/api/attachments.md#received-log-upload-3933)를 따른다.
`onProgress(sentBytes, totalBytes)`는 전체 전송량을 아는 어댑터가 전송 바이트 수를 알릴 때 쓴다. 전송을 마쳐도 저장은 성공 응답으로 확인한다. HTTP 어댑터는 XHR로 확인한 전송 바이트 수를 보고한다. 전송량을 알 수 없는 어댑터는 콜백을 생략할 수 있다. 선택한 파일마다 UUIDv4 키를 발급하고, 같은 파일의 재시도에는 처음 키를 쓴다. 호출자는 `AbortSignal`로 대기 중인 업로드를 중단할 수 있다.
올린 파일은 연결되지 않은 첨부라 올린 사용자만 내려받고 24시간 뒤 지워지므로, id를 받은 쪽이 그 안에 서버에서 읽거나 연결한다.
목록·삭제·연결·이어 올리기는 없다.

**파일 내려받기 링크**: 같은 포트의 선택 메서드 `fileDownloadHref?(fileId): string | null`은 저장된 파일 하나를 브라우저가 직접 따라가 읽는 URL을 돌려준다(동기, 요청 없음). 링크는 권한을 싣지 않는다. 서버가 요청마다 그 파일을 읽을 권한을 판정하고, 파일 종류가 요구하면 열람을 감사한다. UUID가 아닌 id는 `null`이다. 메서드가 없는 환경(mock)에서는 메뉴가 파일 이름을 평문으로 보인다. 크기 표기는 Kernel의 `formatFileSize(bytes)`(`0 B`·`1.5 KB`·`12.3 MB`·`1.2 GB`, 1024 단위)가 맡는다.

**첨부 미리보기**는 `@ap/contract-schemas`의 `attachmentPreviewRequestSchema`와 `attachmentPreviewSchema`를 공유한다. 첨부 ID와 시작 행을 받아 최대 500행, 행당 200열, 셀당 2,000자를 답한다. 응답에는 파일 SHA-256, 형식·인코딩·구분자·시트 정보, 다음 창의 시작 행과 잘림 여부가 들어간다. 텍스트 형식은 인코딩(`utf-8`·`utf-8-bom`·`cp949`)과 구분자를 싣고 시트는 `null`이다. 시트 형식은 시트 이름(128자 이하)을 싣고 인코딩·구분자는 `null`이다. 응답의 인코딩은 요청에 그대로 다시 보낼 수 있다.
행 번호는 헤더를 포함해 원본의 1부터 센다. 각 행의 `row`는 그 레코드가 시작하는 물리적 줄이어서, 여러 줄에 걸친 CSV 레코드는 첫 줄 번호를 싣는다. `nextFrom`은 다음 창을 요청할 때 `from`에 넣을 값을 서버가 정해 답한 것이고, 남은 행이 없으면 `null`이다. 거절 코드는 `ATTACHMENT_PREVIEW_ERROR_CODES`로 제공한다.


### Kernel이 소유하지 않는 것

- Equipment-specific business logic
- 특정 지표 계산 로직
- 특정 분석 차트 configuration
- VOC 상태 전이 규칙
- 개별 메뉴만 사용하는 Form schema

Domain logic이 Kernel로 역류하지 않도록 한다.

---

