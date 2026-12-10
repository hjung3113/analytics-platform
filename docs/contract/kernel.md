# Kernel 기능

> Scope: Menu Registry·전역 Context·URL 계약·권한·Scope·Audit 등 Kernel이 소유하는 책임과 규칙.  
> 포함 절: §4, §5, §6, §9, §10, §11, §17, §21  
> 색인과 「절 → 문서」 대응표: [06. Platform UI Contract](platform-ui-contract.md)  
> 상태 표기(Decided / Candidate / Open / Deferred): [문서 소유권과 결정 상태](platform-ui-contract.md#문서-소유권과-결정-상태)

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
- 라우트 Error Boundary(#606, #2535). 마운트된 `PlatformPage`의 본문 렌더에 실패하면 페이지 머리와 기간·대상을 유지하고 본문 폭에 맞는 카드에 추적 번호·다시 시도·홈을 표시한다. 페이지 머리를 그리기 전 실패는 바깥 라우트 경계가 처리한다. 보고는 어댑터 `reportClientError`에 식별 필드만 전달한다. 사용 가능한 VOC 목적지가 있을 때 「이 오류 신고」가 `useErrorReport`로 VOC 드로어를 열고 추적 번호를 보낸다([VOC 등록 드로어](layout.md)).
- 셸 조각의 실패는 그 조각에 갇힌다: 메뉴 화면 밖에서 셸이 올리는 조각(알림 팝오버 본문, 사이드바 구역, 슬롯, 보드)은 각자 경계 안에서 그리므로, 한 조각의 렌더 실패나 낡은 청크(배포 뒤 404)가 레일·메뉴 목록·현재 화면을 비우지 않는다. 낡은 청크의 «다시 시도»는 새로 고침이다(거절된 import를 React가 캐시하므로 다시 가져올 방법이 새로 고침뿐이다). 어느 경계에도 걸리지 않은 청크 실패(`vite:preloadError`, 처리되지 않은 청크 import 거절)는 호스트(`startAppHost`)가 화면을 막지 않는 안내 하나와 새로 고침 단추로 알린다. 자동으로 새로 고치지 않는다: 작성 중인 초안을 지우기 때문이다. 오류 문구·주소·스택은 보이지 않는다(#1876, #1981). 작업 영역의 패널(`PanelWorkspace`·도크)도 같다: 패널 내용의 렌더 실패는 그 패널 자리에만 «데이터를 불러오지 못했습니다»와 Correlation ID·«다시 시도»로 그려지고, 같은 보고(`reportShellError`)로 Kernel에 알리며, 다른 패널과 작업 영역은 그대로다. 코드 분할 조각(차트·도크 엔진)의 청크 경계는 청크 로드 실패만 잡고 그 밖의 렌더 오류는 다시 던져 가장 가까운 화면·패널 경계가 보고한다. 청크 실패 판정(`isChunkLoadFailure`)은 `@ap/kernel/host`의 한 벌이다(#2025).
- 미저장 변경 이동 가드: 메뉴가 선언한 dirty 상태가 있으면 Kernel이 `commit`·Back/Forward 한 곳에서 이동을 보류하고 확인을 요청한다(§6.4, [ADR-0115](../adr/0115-kernel-navigation-guard-for-unsaved-edits.md))
- Toast / Modal infrastructure (확인 대화상자 헬퍼는 후보)
  - Toast: 톤은 `info`·`warning`·`danger`, 동시에 최대 두 개를 표시한다. 자리가 차면 가장 오래된 안내·경고 토스트를 밀어낸다. 둘 다 오류라면 새 오류만 가장 오래된 오류를 밀어낼 수 있다. 자동으로 닫히지 않는 오류 두 개가 자리를 차지하면, 자리가 날 때까지 새 안내·경고는 표시하지 않는다. 이 밀어내기와 표시 생략은 액션 토스트에도 적용한다. 목록이 커밋되어 토스트가 표시될 때 자동 닫힘을 예약하고, 목록에서 빠지거나 세션이 바뀌거나 Provider가 내려가면 타이머도 정리한다. 자동 닫힘은 기본 5초다(`durationMs`는 본질적 시간 제한에만). 액션 토스트는 `durationMs`가 없으면 자동으로 닫히지 않는다. `toast(text, options?)`(`ToastOptions`: `tone?`·`detail?`·`action?`·`durationMs?`)는 표시를 생략한 경우에도 id를 돌려준다. 표시 중인 토스트는 호출자가 `dismissToast(id)`로 닫을 수 있다. 선택 `action`은 `{ label, onAction }` 버튼 하나이며 누르면 한 번 실행하고 토스트를 닫는다. 모든 토스트는 포커스나 포인터가 안에 있는 동안 자동 닫힘을 멈추고 벗어나면 남은 시간만 센다. 포커스가 아직 토스트에 닿지 않은 사용자는 이 멈춤을 쓰지 못하므로, 소비자는 액션을 토스트 밖에서도 할 수 있게 하거나 제한 시간이 본질적이어야 한다(미뤄 둔 커밋의 되돌리기 창 등, WCAG 2.2.1 essential 예외 — 이때만 `durationMs`를 준다). 다리로 붙은 화면의 되돌리기·다시 불러오기·링크 토스트를 위한 것이다(#761 k2, #595).
    - 위치(#886): 스택은 뷰포트가 아니라 **콘텐츠(main) 열**의 아래 가운데에 놓인다(폭은 열 폭 − 32px와 420px 중 작은 값, 아래 여백 16px). 상세 aside·VOC 드로어는 열 밖이라 가려지지 않는다. 좁은 열(1280 + 내비 펼침 + 상세 ≈ 548px)에서도 가로로 넘치지 않고, 톤과 관계없이 새 토스트가 맨 아래, 오래된 것이 위인 한 목록이다. 분석 보드의 되돌리기 알림도 이 스택으로 올린다(`toast(text, { action, durationMs: 8000 })` — 8초는 본질적 되돌리기 창이다). 보드와 셸 알림이 한 곳·한 순서로 쌓이므로 서로 겹치지 않고, 보드는 자기 sonner `Toaster`를 두지 않는다. 열 아래에 붙는 막대·칩 줄이 있는 화면은 그 높이만큼 스택의 아래 여백을 올려 토스트가 그것을 가리지 않게 한다 — 분석 보드는 시트 띠(41px) 위로 아래 여백 56px이다. 낭독 문구는 토스트가 뜰 때의 언어로 한 번 정해지고, 뒤에 언어를 바꿔도 이미 낭독한 문구는 바뀌지 않는다. 스택은 보드 dock 칸 경계선 위에 놓인다(`z-[100]`). 동작·닫기·밀어내기로 토스트가 사라질 때 포커스가 그 안에 있으면 main으로 간다. 보드 되돌리기와 다리는 `@ap/kernel`의 `UNDO_WINDOW_MS`(8초)를 같이 쓴다(#946 Q8). 이 시간은 토스트가 표시 목록에 남아 있는 동안에만 적용된다. 기능이 시간 없이 보낸 동작 토스트(되돌리기)는 다리에서 이 창을 받고, `Infinity`(계속 둠)는 Kernel 기본값을 따른다.
    - 낭독: 스택은 한 번 만든 뒤 레이아웃이 바뀌어도 다시 마운트하지 않는다. 보이는 목록에는 `aria-live`·`role`이 없다. 낭독은 시각적으로 숨긴 지속 라이브 영역 둘(`aria-live="polite"` — info·warning, `aria-live="assertive"` — danger)이 맡고, 토스트가 올라오는 때 한 번 그 톤 이름(`알림`·`경고`·`오류`)과 본문·세부를 받는다(버튼은 제외). 레이아웃 변화나 닫힘은 다시 낭독하지 않는다.
  - ListToolbar(#886): 탭과 액션이 한 줄(50px)에 들어가면 한 줄이고, 툴바 **자신의 폭**(뷰포트 아님)이 탭 블록 최소 폭(22rem)과 액션을 함께 담지 못하면 액션이 탭 줄 아래 오른쪽 정렬 둘째 줄(줄마다 50px, 두 줄 100px)로 감싼다. 액션 줄도 툴바 폭을 넘지 않으며, 그래도 넘치는 액션은 그 줄 안에서 감싸 높이가 늘어난다(가로 스크롤·잘림 없음 — 소비자는 액션 묶음을 `flex-wrap`으로 둔다). 아래 규칙선은 border가 아니라 1px 오버레이라 줄 높이가 더해지는 값 그대로다. 툴바에는 높이를 적지 않는 고정 표지 `data-list-toolbar`만 두고(두 줄이면 고정 `50`이 거짓이 되고 측정값을 읽는 곳도 없다, #946 Q9) `role="toolbar"`는 쓰지 않는다.
  - ListTabs `maxVisible`(#1291): 계약은 [components.md §UI Primitive](components.md#ui-primitive)가 소유한다.
- Theme / Design Token
- 공통 Keyboard Shortcut: ⌘/Ctrl+K 명령 팔레트, `[` 사이드바 접기/펼치기(입력 중 제외), Esc로 상세 패널(패널 안)·팝오버 닫기. 셸은 본문 바로가기 링크를 제공한다
- 메뉴 활용률 계측(진입·체류 이벤트는 어댑터로 전송하고, 콘솔은 집계만 읽는다)

화면 없는 「예정」 메뉴(`component`도 `moduleScreen`도 없음)는 최근 방문과 공간의 마지막 화면(`space-last`, 홈의 「이어서」)에 기록하지 않는다(#1944). 예전 빌드가 저장한 값도 읽기에서 걸러 `useRecentLinks`·`recentHref`·`spaceResume`·`spaceEntry`에서 제외하고, `navHidden` 메뉴는 즐겨찾기 목록(`favorites`) 읽기에서 제외한다(#3689). 저장 목록 자체는 지우지 않으며 직접 주소는 그대로 연다. 화면이 있는 `navHidden` 상세 메뉴의 최근 방문은 그대로 노출한다.

현재 구현: 즐겨찾기·최근 방문(12건)·마지막 Scope 제안·사이드바 접힘·언어·표 열 설정은 브라우저 localStorage에 저장된다(기기 간 동기 없음).
조립이 `PlatformProvider serverPreferences`를 켜면(실서버 조립, #1104b) Kernel이 즐겨찾기·최근·마지막 Scope·언어·표 열을 서버 포트로 읽고 쓰며 위 1회 이전을 실행한다(이전 후보·원본 보존·알려진 한계는 [ADR-0098 §6](../adr/0098-adapter-preferences-people-notices-ports.md)).
사이드바 접힘은 아직 브라우저에 있다.
서버 모드의 최근 방문은 메뉴에 들어갈 때 바로 저장하고, 같은 메뉴 안의 주소 변경은 1초 뒤 한 번만 저장한다(화면은 바로 최신 목록을 읽는다).
그 1초 안에 탭을 닫으면 메뉴 항목은 남고 마지막 주소 변경은 남지 않는다(`pagehide` 전송 없음 — 포트에 keepalive가 없다).
**계약(Decided 2026-10-28, #1096·[ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md), 구현됨 — 서버 #1104a·Kernel 배선·이전 #1104b)**: 즐겨찾기·최근·마지막 Scope·언어·표 열(`favorites`·`recents`·`lastScope`·`lang`·`columns:<preferenceKey>`)은 서버가 사용자별로 보존한다.
포트 `readPreferences`·`patchPreferences`(키 패치, `null`은 값·`remove`는 삭제, 겹침 거부)·`importPreferences`(1회 원자 가져오기: 서버 값이 이기고 없는 키만, `importedAt`이 완료 확인, 완료 뒤 영구 no-op)가 `PlatformAdapter`에 있고 mock·HTTP 어댑터가 구현한다.
가져오기는 인증된 첫 읽기 성공 뒤 일반 쓰기 전에 하고, 확인 전에는 로컬 데이터를 지우지 않으며 다른 사용자 키를 가져오지 않는다.
탭 안 상태(공간 마지막 화면·활용 세션, `sessionStorage`)와 보드 레이아웃·데이터·필터·이력은 서버 설정이 아니다.
사람 정확 조회 `lookupPeople`(`GroupMember[]`)과 공지 관리 포트 `listNotices`·`saveNotice`·`deleteNotice`도 같은 포트에 있다(사람 조회 화면 연결은 #1105. 공지는 #1106에서 실서버가 구현했고 앱 조립이 `saveNotice`·`deleteNotice` 뒤 `home.notices`만 `refreshEpochs.bump`로 목표 갱신한다 — Kernel은 메뉴 이름을 모르고 `adapter.subscribe`의 전체 무효화는 쓰지 않는다.
공지 화면은 #1290의 `@ap/menu-notice-voc`가 이 포트로 그린다).
메뉴의 사람 이름과 사람 찾기(#3763): `@ap/kernel`의 `lookupPeopleNames(adapter, ids, signal)`가 `lookupPeople`을 `PEOPLE_LOOKUP_MAX`개씩 나눠 묻고, 실패한 묶음은 버리되 성공한 묶음의 이름은 남기며 빈 이름은 뺀다. 셸과 메뉴가 같은 구현을 쓴다. 훅 `usePeopleNames(ids)`는 같은 id 집합(순서·중복 무관)을 한 번만 묻고, 답이 오는 대로 채워지는 `ReadonlyMap<string, string>`을 돌려준다. id·세션이 바뀌거나 언마운트되면 진행 중인 요청을 중단하고 늦은 답은 버린다. 실패하면 가진 이름만(비어 있을 수 있음) 돌려주므로, 이름이 없는 id는 호출자가 자기 표시(id 등)로 대신한다. 화면 하나가 이름을 한 번에 묻게 하려면 `PeopleNamesScope`로 감싼다. 그 아래의 `usePeopleNames` 호출은 스스로 묻지 않고 자기 id를 범위의 조회 하나에 더하며, 범위의 같은 맵을 받는다(행마다 불러도 요청은 범위마다 하나). 범위는 세션(어댑터·revision·사용자)마다 아직 묻지 않은 id만 묻는다. 줄어든 집합은 묻지 않고, 늘어난 집합은 새 id만 묻는다. 요청은 id를 바꾼 렌더 연쇄가 끝난 뒤(마이크로태스크) 나가서, 포털이나 같은 연쇄의 다음 커밋이 붙인 호출도 같은 요청에 든다. 범위 안의 범위는 바깥 범위에 합쳐진다. 사람을 보이는 화면은 `useActorLabels(ids)`가 돌려주는 `(id) => 문구` 하나를 쓴다: 이름이 있으면 이름, 없으면 세션 사용자는 «나», 그 밖은 «사용자 <id 앞 8자>»(문구는 Kernel 사전 `personSelf`·`personUnnamed`). 메뉴와 셸(저장된 뷰 관리·내 메뉴)은 대체 문구를 따로 두지 않는다. 사람 이름을 글자로 보이는 자리는 이 규칙 위의 `@ap/components` `ActorName`을 쓴다([components §13](components.md#actorname-3763)). 셸의 저장된 뷰 표면(목록·뷰 관리)은 세션 사용자를 «나» 대신 세션 이름으로 보인다. 이 훅은 `usePeopleNames`를 거치므로 범위 안에서는 범위의 조회 하나에 합쳐진다. `usePlatform().searchPeople`은 호스트에 저장된 뷰 저장소가 있으면 그 `searchPeople`(`PeopleSearch`, 저장소마다 한 식별자)이고 없으면 `undefined`다. 없으면 메뉴는 이미 아는 사람만 고르게 한다. 새 시각 부품은 없다: 메뉴가 `@ap/ui` 콤보박스와 `@ap/components`의 `usePeopleSearch`·`personLabel`을 조립한다. `usePeopleSearch`는 검색어나 출처가 바뀌면 이전 후보를 즉시 숨긴다.
**범용 파일 올리기(Decided 2026-11-11, #1741·[ADR-0140](../adr/0140-generic-file-upload-port.md), 프로필 #3807·#3933)**: 같은 포트에 선택 메서드 `uploadFile?({ file: Blob, name, idempotencyKey, profile?, onProgress? }, signal?)`가 있다.
기본값 `default`는 32 MiB까지 허용하고 닫힌 MIME 집합에 속하는 `file.type`을 요구한다. `data-file`은 64 MiB까지 허용하며, 선언한 MIME이 비어 있어도 서버가 확장자(`.csv`, `.tsv`, `.txt`, `.log`, `.xlsx`, 대소문자 무관)와 내용으로 형식을 판정한다. 받은 로그 프로필 `log-archive`는 압축 파일당 32 MiB까지 허용한다. 서버는 대소문자와 무관하게 `.gz`·`.zip` 확장자와 마법 바이트가 일치하는지 검사하고, 공통 `platform:view`와 함께 Round 관리 권한(`lifecycle:round-manage`)을 요구한다.
사전 점검에는 `UPLOAD_FILE_MAX_BYTES_BY_PROFILE`을 쓴다. `UPLOAD_FILE_MAX_BYTES`는 기본 프로필의 상한이다. 크기·형식·이름·권한의 최종 판정은 서버가 하며, 판정된 실패는 `invalid`·`forbidden`·`error` 등 해당 결과로 답한다.
답은 `ActionResponse<UploadedFile>`(`{ id, name, size, mimeType, sha256?, archiveEntries? }`)이다. `data-file`과 `log-archive`의 성공 응답에는 저장한 바이트의 SHA-256(소문자 16진수 64자리)이 포함된다. `log-archive`는 해제한 항목마다 `{ name, order, sha256, inflatedBytes, lineCount }`를 담은 `archiveEntries`도 제공한다. `order`는 1부터 시작한다. 경로와 시간 제한은 [HTTP 어댑터 계약](../integration/http-adapter-contract.md), 검사와 저장 규칙은 [첨부 API](../architecture/platform-api/api/attachments.md#received-log-upload-3933)를 따른다.
`onProgress(sentBytes, totalBytes)`는 전체 전송량을 아는 어댑터가 전송 바이트 수를 알릴 때 쓴다. 전송을 마쳐도 저장은 성공 응답으로 확인한다. HTTP 어댑터는 XHR로 확인한 전송 바이트 수를 보고한다. 전송량을 알 수 없는 어댑터는 콜백을 생략할 수 있다. 선택한 파일마다 UUIDv4 키를 발급하고, 같은 파일의 재시도에는 처음 키를 쓴다. 호출자는 `AbortSignal`로 대기 중인 업로드를 중단할 수 있다.
올린 파일은 연결되지 않은 첨부라 올린 사용자만 내려받고 24시간 뒤 지워지므로, id를 받은 쪽이 그 안에 서버에서 읽거나 연결한다.
목록·삭제·연결·이어 올리기는 없다.

**파일 내려받기 링크(#3808)**: 같은 포트의 선택 메서드 `fileDownloadHref?(fileId): string | null`은 저장된 파일 하나를 브라우저가 직접 따라가 읽는 URL을 돌려준다(동기, 요청 없음). 링크는 권한을 싣지 않는다. 서버가 요청마다 그 파일을 읽을 권한을 판정하고, 파일 종류가 요구하면 열람을 감사한다. UUID가 아닌 id는 `null`이다. 메서드가 없는 환경(mock)에서는 메뉴가 파일 이름을 평문으로 보인다. 크기 표기는 Kernel의 `formatFileSize(bytes)`(`0 B`·`1.5 KB`·`12.3 MB`·`1.2 GB`, 1024 단위)가 맡는다.

**첨부 미리보기(#3807)**는 `@ap/contract-schemas`의 `attachmentPreviewRequestSchema`와 `attachmentPreviewSchema`를 공유한다. 첨부 ID와 시작 행을 받아 최대 500행, 행당 200열, 셀당 2,000자를 답한다. 응답에는 파일 SHA-256, 형식·인코딩·구분자·시트 정보, 다음 창의 시작 행과 잘림 여부가 들어간다. 텍스트 형식은 인코딩(`utf-8`·`utf-8-bom`·`cp949`)과 구분자를 싣고 시트는 `null`이다. 시트 형식은 시트 이름(128자 이하)을 싣고 인코딩·구분자는 `null`이다. 응답의 인코딩은 요청에 그대로 다시 보낼 수 있다.
행 번호는 헤더를 포함해 원본의 1부터 센다. 각 행의 `row`는 그 레코드가 시작하는 물리적 줄이어서, 여러 줄에 걸친 CSV 레코드는 첫 줄 번호를 싣는다. `nextFrom`은 다음 창을 요청할 때 `from`에 넣을 값을 서버가 정해 답한 것이고, 남은 행이 없으면 `null`이다. 거절 코드는 `ATTACHMENT_PREVIEW_ERROR_CODES`로 제공한다.


### Kernel이 소유하지 않는 것

- Equipment-specific business logic
- 특정 지표 계산 로직
- 특정 분석 차트 configuration
- VOC 상태 전이 규칙
- 개별 메뉴만 사용하는 Form schema

Domain logic이 Kernel로 역류하지 않도록 한다.

---

## 5. Menu Extension Contract

초기에는 외부 설치형 플러그인이 아니라 **코드 내부 선언형 Menu Registry**로 시작한다.

메뉴·그룹이 선언하는 개념적 정보(Decided — 그룹 표시 행만 Candidate):

| 정보 | 책임 |
| --- | --- |
| 식별자·그룹·이름·경로·아이콘 | 메뉴 탐색과 현재 위치 표시 |
| 필요한 권한·Scope | 플랫폼의 노출 판단과 서버의 접근 검증 |
| 지원 Context | 기간·설비·Equipment Group의 두 층·room_name·Lot·PPID·Recipe·지표 버전의 지원 여부 명시 |
| 페이지 유형 | overview / analysis / management / catalog / workflow |
| 선택 기능 | 내보내기·저장된 뷰·주석·비교 지원 여부 |
| 조회 엔드포인트 (2026-10-01) | 메뉴가 부르는 서버 조회마다: 식별자·소유 메뉴·허용 입력 키·데이터 접근 권한(메뉴 권한과 달라도 됨)·Scope 요구·적용 Context(메뉴가 적용하는 키의 부분집합)·적용 assessment kind(§19)·조회 한도·시간역 병합 가드 적용 여부(`mergeTimeDomain`, §6.3). 요청에는 적용 Context와 입력만 실리고, 서버는 요청이 아니라 자기 선언 사본으로 권한·kind·한도를 판정한다. 선언과 다른 요청 모양(적용하지 않는 Context 키, 적용 키 누락, 선언 밖 입력 키)은 오류다. Scope를 요구하지 않는 조회는 site에 묶인 Context(room_name·Condition·Selection·Lot·Recipe·PPID, §22)를 적용할 수 없다 |
| 쓰기 동작 (2026-10-20) | 서버 쓰기는 메뉴가 동작마다 선언하고(`ActionSpec`: 식별자·소유 메뉴·허용 입력 키·권한·Scope 요구·동시성 방식 `none`/`version`·성공 뒤 다시 읽을 조회) 포트의 범용 `menuAction` 하나로 보낸다. 요청에는 동작 id·`scopeId`만 든 `context`·`input`·멱등 키·(버전 방식이면) `expectedVersion`이 실린다. 답은 조회 `ApiResponse`가 아니라 쓰기 전용 `ActionResponse`(`outcome` `ok`·`invalid`·`conflict`·`forbidden`·`not_found`·`error`·`unknown`, 필드 오류, `replayed`)다. 서버 판정 순서·멱등 기록·버전 충돌은 [ADR-0054](../adr/0054-write-port-declared-actions-idempotency-version.md)와 [실서버 체크리스트](../integration/real-server-checklist.md) §3. 구현 형식(Candidate): `packages/sdk/contracts/src/adapter/action.ts`. Kernel 훅은 #502. |
| 링크 목적지 (`linkTargets`, 선택) | 이 메뉴가 링크를 거는 다른 메뉴의 id. 필수 목적지의 조립 시점 검사와 없는 목적지의 처리는 [§22](cross-menu-links.md#22-cross-menu-context-link) |
| 여는 객체 (`opensObject`, 선택) | 목적지가 받을 객체 종류와 id 입력 위치. 검증·목록 규칙은 [§22](cross-menu-links.md#22-cross-menu-context-link) |
| 대상 연결 목록 (`subjectLinks`, 선택) | 출발 메뉴가 종류별 머리 목록을 opt-in. `true`는 subjectPageKeys, `{ param }`은 경로 값. [§22](cross-menu-links.md#22-cross-menu-context-link) |
| Sidebar 그룹 표시 (`hideLabelWhenSingle`, Candidate) | 그룹이 선언하면 확장된 사이드바에서 보이는 메뉴가 하나일 때 섹션 제목을 생략한다. 기본값은 생략하지 않음 |

**열린 메뉴 어휘(Decided, [ADR-0072](../adr/0072-open-menu-vocabulary-app-declared-branded-ids.md)):** 그룹 id·공간 id·메뉴 권한은 `@ap/contracts`의 브랜드 문자열이고(`groupId('…')`·`spaceId('…')`·`menuPermission('…')`로 만든다), SDK는 그 값 목록을 갖지 않는다. 닫힌 목록은 앱이 선언한다 — 공간·그룹은 `SPACES`·`GROUPS`, 메뉴 권한은 `createRegistry({ permissions })`에 넘기는 목록이다. `createRegistry`는 선언되지 않은 그룹·공간·권한과 모양이 틀린 id를 `RegistryError`로 거부하고, Kernel 고유 권한(`KERNEL_PERMISSIONS`)과 앱이 선언한 권한의 `:` 앞부분을 모듈 id가 쓸 수 없는 예약 네임스페이스로 본다. 전체 목록은 `registry.permissions`다. 새 그룹·공간·권한은 계약 패키지가 아니라 앱 조립 파일을 고친다. 모듈(ADR-0053)도 자기 엔드포인트·쓰기 권한을 `menuPermission('<모듈 id>:<이름>')`으로 적는다. 엔드포인트·쓰기 spec의 `permission` 타입은 넓히지 않고 클라이언트는 이를 판정에 쓰지 않으며, 최종 판정은 서버다([#492](https://github.com/hjung3113/analytics-platform/issues/492)).

**메뉴 권한 합성(Decided, 2026-10-29, #1099a):** 메뉴는 `permission` 하나(주 권한)에 선택적 `additionalPermissions`(읽기 전용 `Permission[]`)를 더해 선언할 수 있고, 열려면 둘을 **모두(AND)** 가져야 한다. OR·식·합성 권한은 없다. 순수 함수 `menuPermissions(menu)`(`@ap/contracts`)가 `[permission, …additionalPermissions]`를 돌려주고, 모든 메뉴 접근 판정(`canOpen`·사이드바/전역 목록·`resolveLink().allowed`·직접 URL·`RouteOutlet`·활용률·최근 방문·저장된 뷰 포트)이 이 목록 전체를 `every`로 본다. `createRegistry`는 빈 배열, 주 권한을 되풀이하거나 중복된 항목, 모양이 틀리거나 플랫폼 어휘(Kernel + 앱 선언)에 없는 권한, 모듈 메뉴의 `additionalPermissions`(ADR-0053은 모듈 메뉴에 권한 하나)를 `RegistryError`로 거부한다. 두 권한은 서로를 넓히거나 함의하지 않으며, 표시 판정일 뿐 서버 권한 판정은 그대로 최종이다. 공간 진입 권한(§9.1)은 이와 별개로 앞에서 함께 적용된다. 기능 권한은 Kernel 권한 `features:access`다(이전 `feedbackops:access`는 별칭 없이 제거).

메뉴와 그룹이 선언하고 Shell이 소비한다. 필드명·TypeScript 타입·등록 방식은 구현 설계에서 구체화한다(그룹 표시 행의 필드명 `hideLabelWhenSingle`은 Candidate). 조회 엔드포인트 선언의 구현 형식(Candidate)은 `packages/sdk/contracts/src/menu/menu-query.ts`의 `EndpointSpec`이고, 결정과 이유는 [ADR-0019](../adr/0019-menu-query-endpoint-declaration.md)다.

페이지 키(`pageKeys`·`contextResetKeys`), 상세 경로(`parent`·`navHidden`), Scope 필요 여부(`requiresScope`), 지표 초기화(`initializesMetric`), 그룹 대표(`primary`, 그룹당 정확히 하나)도 메뉴가 선언한다. `createRegistry`가 시작 시 중복·충돌·공간 규칙을 검증한다([패키지 경계](../integration/platform-packages.md) §5). 필드명은 Candidate다.

드릴 단계의 대안 나누기 기준은 `DrillLevel.bases`에 `{ id, label }` 목록으로 선언한다([ADR-0178](../adr/0178-drill-alternative-basis.md)). `label`은 문자열 또는 언어를 받아 문자열을 돌려주는 함수다. Registry는 목록이 비어 있지 않으면 `basisKey`를 요구하며, 단계 안에서 비어 있거나 중복된 id를 거부한다. 마지막 대안을 제거한 뒤에도 기준 키를 등록해 두면 옛 링크와 저장된 뷰에서 한 단계 위로 복구할 수 있다. 기준 키는 보이는 단일 `pageKeys` 및 `contextResetKeys` 항목이며 단계 값 키도 보여야 한다. 기준 키는 단계 값 키·다른 기준 키·`returnTo`·반복 키·분석 선택 키·페이지 조건 키·Condition 프리셋 키·`drill.resetKeys`와 겹칠 수 없다.

**기능 메뉴의 조회 권한(#2641):** 선택 필드 `MenuMeta.requiredCapability`의 `id`에 앱의 조회 권한을 선언한다. Registry는 선언을 메뉴에 담아 전달하고, 메뉴 진입은 `permission`·`additionalPermissions`로 판정한다. 서버가 각 요청의 접근을 판정한다. 기능 다리는 메뉴에 `managedSystem` 페이지 키가 있으면 이 권한으로 목록 범위의 «범위 밖»을 표시한다. `requiredCapability.scopePicker: 'page'`는 메뉴 본문이 범위 선택기를 그릴 때 선언한다. `requiredCapability.requestOnMenuDenial: { label, roleRequired }`는 메뉴의 주 권한(`permission`)이 진입을 막을 때 그 메뉴가 선언한 권한의 요청 가능 여부를 확인한다. 권한 이름은 슬롯 상태의 `missing`에, 역할 요건에 막힌 경우 역할명은 `requiredRole`에 현재 언어로 전달한다. 선언이 없거나 추가 권한이 진입을 막으면 일반 요청 경로를 따른다. 일반 요청 링크를 제공할 때는 차단 화면의 복귀 주소를 함께 전달한다. `requiredCapability`는 메뉴의 보임·진입 판정에 쓰이지 않는다. 그래서 모두에게 열린 메뉴도 선언할 수 있고, `requestOnMenuDenial`은 요청 대상만 정한다: 메뉴 안 거부 카드가 `AccessRequestEntry kind="link"`에 이 메뉴의 주 권한을 대상으로 주면 같은 선언으로 미리 채운 요청 링크를 연다(L-03, #3764).

**메뉴 검색어(Decided, #1943):** 메뉴는 선택 필드 `keywords { ko?: string[], en?: string[] }`로 «이 메뉴를 부르는 다른 말»을 선언한다. 기본은 빈 목록이라 선언하지 않은 메뉴는 그대로다. 플랫폼은 동의어 사전을 갖지 않고, 「장비」「택트」「게시판」 같은 현장 용어는 메뉴가 선언한다(도메인 지식은 메뉴 쪽). 명령 팔레트의 일치 규칙은 Shell 한 곳에 있다: 비교 전에 공백·대소문자를 없애고, 여러 단어는 단어마다 일치해야 하며(AND), 순위는 메뉴 이름 > `keywords` > 그룹·시스템 이름(여러 단어는 가장 낮은 순위를 따른다), 같은 순위에서는 최근 방문 순서다. 접근 가능한 예정 메뉴는 일치 순위와 관계없이 마지막 「준비 중」 묶음으로 보이며 각 행에 「예정」을 표시한다. 결과가 0건일 때만 질의가 메뉴 이름·`keywords`와 한 글자(삽입·삭제·치환) 차이인 후보를 「이 메뉴를 찾으셨나요」 아래에 보여 주고, 없으면 「일치하는 메뉴가 없습니다.」를 쓴다.

사이드바 하위 항목(`navViews`, Candidate, [ADR-0081](../adr/0081-feedbackops-operator-screens-platform-frame.md), #761): 메뉴가 `{ id, label, page }[]`를 선언하면 펼친 사이드바가 그 메뉴 행 아래에 들여 쓴 행을 하나씩 그리고, 각 행은 그 메뉴로 `page` 프리셋을 붙여 이동한다(carry set 키는 현재 화면 값을 따른다). Registry는 프리셋이 비어 있지 않을 것(빈 `page`는 부모 행과 같은 곳을 가리키는 중복 행), 프리셋 키가 그 메뉴의 `pageKeys`일 것, carry set 키·`focus`가 아닐 것, 메뉴 안에서 `id`가 겹치지 않을 것, ko/en 라벨이 비어 있지 않을 것, `navHidden` 메뉴에 두지 않을 것을 검증한다. 보기가 현재인 때는 프리셋 키가 모두 URL의 page 값과 같을 때이고(여럿이면 키가 가장 많은 것) 그때는 **그 보기만** `aria-current="page"`를 갖고 부모 행은 갖지 않는다. 일치하는 보기가 없으면 부모 행이 기존 규칙을 유지한다. 접으면 사이드바가 없어(레일만, #2727) 하위 항목도 없다. 보기는 팔레트 항목도 즐겨찾기·최근 방문 대상도 아니다.

**동적 사이드바 계층(Decided, #1448, [ADR-0118](../adr/0118-dynamic-hierarchy-navigation-sdk-piece.md)):** 코드 선언인 `PlatformMenuEntry.navTree`는 JSON `MenuMeta`가 아니라 Kernel 항목에 둔다. 형태는 `{ label: Text, Source: ComponentType<{ children: (source: HierarchySource) => ReactNode }>, mode?: 'drill' | 'tree', levelIcon?: (kind: string) => ComponentType<{ className?: string }> | undefined, currentNodeId?: (location: { menuId: string, params: Record<string,string>, page: (key: string) => string | null }) => string | null }`다. 기본은 한 단계씩 탐색하는 `drill`, `tree`는 메뉴가 선택한다. 아이콘은 메뉴가 선언한 종류에만 있고 기본 아이콘은 없다. `Source`는 모듈 수준의 안정된 컴포넌트이며 메뉴의 선언된 엔드포인트를 `useMenuFetch`로 조립한다. 모듈 수준 fetch나 현재 화면의 Context에 의존하지 않는다. 셸은 선언 메뉴가 보이고 `canOpen`일 때만 `Source`를 마운트한다. `currentNodeId`는 선언 메뉴 또는 그 메뉴의 `navHidden` 자식 경로에서만 호출하고 `page`는 숨겨진 page key도 읽는다.

Registry는 `navTree`와 `navHidden`의 병존, `navViews`의 병존(빈 배열 포함), 같은 공간·그룹의 두 번째 선언, 비어 있는 ko/en 제목을 거부한다. `ModuleMenuEntry.navTree`는 `undefined`다. 노드는 Registry에 등록하지 않고 이미 등록된 메뉴를 안정 객체 ID로 연다. 데이터·캐시·키보드 계약은 [§13 HierarchyNav](components.md#hierarchynav), 셸 배치는 [§7–8](layout.md#7-application-shell)이 소유한다.

화면(`component` 또는 `moduleScreen`) 없이 manifest만 등록한 메뉴도 허용한다. 사이드바와 명령 팔레트에 「예정」으로 표시하며, `navHidden: true`를 함께 선언하면 사이드바·명령 팔레트·즐겨찾기에서 숨기고 직접 주소로만 연다(#3689). 직접 주소에서는 준비 중인 메뉴를 `Panel`에 이름 붙이고, 같은 그룹 또는 공간에서 권한상 열 수 있는 구현 화면을 「지금 쓸 수 있는 화면」으로 안내한다. 링크가 성립하는 공개 정적 경로만 표시한다(#2535).

**팔레트 검색 선언(#2539):** 메뉴의 선택적 `searchAliases: readonly string[]`는 이름과 기존 검색어에 매칭 후보를 더한다. `paletteDescription: Text`는 검색 결과 이름 아래, 전체 경로 위에 한 줄 설명을 제공한다. 생략하면 기존 검색과 설명 없는 행을 유지한다. Registry의 메뉴 가시성·권한·공간 진입 판정은 그대로다.

**조회 실행 선언(Decided, [ADR-0061](../adr/0061-query-draft-applied-address-and-required-gate.md)):** Registry는 `pageType: 'analysis'`의 생략된 조회 모드를 `apply`로, 다른 페이지 유형의 생략된 모드를 live로 해석한다([ADR-0170](../adr/0170-analysis-apply-and-saved-view-defaults.md)). `query: { mode: 'live' }`로 일괄 적용을 명시적으로 끌 수 있으며, live 선언에는 Apply 전용 필드(`autoApplyDefault`·`applyPeriodOnLegacyEntry`·`required`)를 둘 수 없다. Apply 선언은 `autoApplyDefault`와 `required.context`·`required.anyContext`·`required.page`로 첫 진입 및 필수값을 설정한다. `required.context`는 모든 키, `required.anyContext`는 하나 이상의 키가 있어야 한다. `anyContext`는 비어 있지 않고 중복 없는 목록이며 `time`이나 `required.context`의 키를 포함할 수 없다. Apply는 time capability가 apply여야 하며 필수 Context는 메뉴가 apply하는 알려진 키, 필수 page는 `pageKeys`와 비어 있지 않은 ko/en label이어야 한다. Scope는 `requiresScope`로 선언한다. 엔드포인트의 선택적 `requiredContext`와 `requiredAnyContext`도 그 엔드포인트가 apply하는 키만 받는다. Apply 메뉴와 엔드포인트가 함께 apply하는 키의 명시적 required 선언은 일치해야 한다(등록 검증). 메뉴의 `anyContext`를 모두 적용하는 엔드포인트는 같은 키 집합을 `requiredAnyContext`에 선언한다. 일부만 적용하는 보조 엔드포인트에는 이 일치를 요구하지 않는다. 서버는 [ADR-0019](../adr/0019-menu-query-endpoint-declaration.md)의 모든 투영 필드 구조적 존재 검사에 더해 required의 의미적 존재를 검사하고 `requiredAnyContext`가 하나도 없으면 `requiredContext` 누락과 같은 오류 봉투로 응답한다. 초안 API·실행은 §11, 서버 표본은 [연결 체크리스트](../integration/real-server-checklist.md) §4를 따른다.

**Apply 첫 진입 기본 조회(Decided, #2502)**. `query.autoApplyDefault: true`인 메뉴는 유효한 맨 주소로 처음 열 때 기본 기간(§6.3)을 현재 주소에 replace로 반영한다. 기간·전역 조회 조건·메뉴 page key가 있는 주소는 그대로 사용한다. 옵션을 생략하거나 `false`로 두면 기본 기간은 초안에 채워진다.

live에서 전환한 메뉴는 `query.applyPeriodOnLegacyEntry: true`를 `autoApplyDefault`와 함께 선언할 수 있다. 유효한 첫 진입 주소에 기간 양끝이 모두 없고 조건이 있으면 그 조건과 page 키를 그대로 두고 기본 기간만 replace로 채운다. 이 경로에서는 개인 기본 뷰를 적용하지 않는다. 명시·부분·무효 기간은 그대로 처리하며 옵션을 생략한 메뉴에는 적용하지 않는다.

맨 주소의 메인 화면은 Scope 검증을 기다린 뒤 개인 기본 뷰를 우선 적용한다. 판정이 끝날 때까지 조회 바의 기간·대상·조건 편집, 최근 조건 복원, 적용과 선언된 페이지 조건 편집을 막는다. 공용 `PageFilterBar`도 이 동안 입력을 잠그고 `aria-busy`로 표시한다. 도착하는 적용 주소가 초안을 다시 맞추므로, 잠그지 않으면 판정 중의 편집이 사라진다(#2515). 저장된 뷰 선택과 저장본 복원은 §21.3을 따른다. Scope 선택은 계속 쓸 수 있다. Scope 검증이 실패하면 해당 진입의 자동 적용을 끝내고 편집을 허용한다. 같은 Scope를 다시 검증해도 자동 적용은 재개하지 않는다. Scope나 세션이 바뀌면 유효한 맨 주소에서 다시 판정한다. 기본 뷰가 없거나 주소를 바꾸지 못했거나 저장 뷰 기능을 쓸 수 없으면 기본 기간을 반영한다. 개인 기본 뷰를 읽기 시작한 뒤 목록·기본 ID·뷰 조회에 한 판정당 3초를 준다. 상세 영역을 여닫아도 마감 시각은 유지하고, 적용 주소를 쓸 때 현재 상세 영역 상태를 보존한다. 마감까지 읽기가 끝나지 않으면 늦은 응답을 버리고 편집을 허용한다. 기본 기간을 적용했거나 시계가 없어 조건을 직접 입력할 수 있음을 알림으로 한 번 안내한다.

`savedViewSupport`를 선언한 메뉴는 화면을 불러오기 전부터 기본 뷰를 읽을 수 있다. `useSavedViewSupport`로 등록하는 메뉴는 화면 로딩이 끝날 때까지 기다린다. 별도 호스트는 이 경우 화면 Suspense의 fallback에 `ScreenContentLoading`을 둔다. 저장 뷰 컨트롤은 읽기를 공유한다. 컨트롤이 없으면 첫 진입에서 기본 ID와 해당 뷰만 읽는다. 같은 메뉴에서 경로 매개변수가 바뀌면 새 주소로 선택을 재판정하며 같은 경로의 쿼리 편집은 선택을 유지한다.

보드 칸은 live 메뉴와 같은 경로로 기본 기간을 곧바로 반영한다. 개인 기본 뷰를 읽거나 편집을 잠그지 않는다. 필수 Scope 검증은 데이터 조회에 계속 적용한다.

### 패널 선언 (Candidate, #2433)

선택 필드 `MenuMeta.panels`는 메뉴 안의 패널을 선언한다. 별도 Registry를 만들지 않고 Menu Registry가 등록·검증·역방향 조회를 맡는다. 선언하지 않은 메뉴의 출력과 URL은 그대로다.

| 필드 | 선언 |
| --- | --- |
| `id`, `title` | 메뉴 안에서 유일한 id, 비어 있지 않은 ko/en 제목. 전체 표기는 `<menuId>/<panelId>` |
| `queryInputs`, `displayInputs` | `{ context?: (ContextKey 또는 scopeId)[], page?: { key, required?, selection? }[] }`. `selection: 'filter'`는 거르기, `'highlight'`는 강조만(`displayInputs`만 허용). 분석 선택을 받으려면 해당 키에 `selection`을 선언하고, 무시하려면 키를 생략. 복원한 입력의 `use`가 선언값보다 우선하고, 생략하면 선언한 받는 방식 모두를 적용한다. 복원한 인스턴스에 입력 항목이 없으면 그 키는 무시한다(§21.1) |
| `outputs` | 패널 컨트롤이 바꾸는 `{ key, action, selection?: { dimension, shape, label?: Text, drillLevel?, objectKind? } }[]`. 메뉴 page key만 허용. `dimension`은 `^[a-z][a-zA-Z0-9]*$`, `shape`는 `set` 또는 `range`, `label`은 차원의 ko/en 표시 이름. `drillLevel`은 같은 메뉴의 선언된 드릴 키, `objectKind`는 `opensObject`의 종류 식별자 형식을 따른다 |
| `grain` | 메뉴가 이름 붙인 데이터 단위. `^[a-z][a-zA-Z0-9]*$` 형태만 검사 |
| `endpoints` | 메뉴의 엔드포인트 spec 목록. 패널 등록은 `id`, `menuId`, `permission`을 읽고, 빌려주기 등록은 `requiresScope`, `context`, `requiredContext`, `requiredAnyContext`도 읽음 |
| `availability` | 선택 재정의 `{ requires: { anyOf: string[] }[], disabledReason: Text }`. OR 키 묶음들을 AND로 판정 |
| `pieces`, `version` | 선택 설명 문자열 목록, S2용 예약 값. S1에서는 해석·검증하지 않음 |

`createRegistry`는 page 입력·출력이 그 메뉴의 `pageKeys`인지, context 입력이 `CONTEXT_FIELDS`의 capability 이름 또는 `scopeId`인지 검사한다. URL 표현인 `from`·`to`를 capability 이름 대신 쓰지 않는다. 같은 키를 조회·표시 입력 양쪽에 선언하거나 중복 id, 빈 ko/en 제목·재정의 이유, 잘못된 grain, 다른 메뉴 소유 엔드포인트를 선언하면 거부한다. `availability.requires`는 파생 상태도 받을 수 있어 page key로 제한하지 않고 비어 있지 않은 키 묶음 구조만 검사한다. 출력에 전역 Context를 선언할 수 없다. 전역 변경은 메뉴 Apply 경로가 맡고, 드릴 키 출력은 기존 `drill.resetKeys` 연쇄를 그대로 따른다.

`registry.panels(menuId)`는 선언 순서대로 `menuId`, 중복을 제거한 `permissions`(메뉴의 모든 권한 AND 엔드포인트 권한), `disabledReason(context)`를 더한 등록을 돌려준다. `registry.panelsReading(key)`는 조회·표시 입력을, `registry.panelsWriting(key)`는 출력을 역방향으로 찾는다. 가용성 재정의가 없으면 누락된 필수 page 입력의 드릴 레벨·`query.required.page` 라벨을 이유로 쓰며 라벨이 없으면 키 이름을 쓴다. Scope와 전역 Context 준비 판정은 기존 Kernel 게이트가 소유한다.

분석 선택 채널은 메뉴 패널의 출력 선언, 메뉴의 `analysisSelectionInbound` 선언, 현재 화면에 등록된 차트 인스턴스의 출력에서 생긴다. 같은 분석 선택 키의 출력은 차원, 형태, `drillLevel`, `objectKind`가 같아야 한다. 두 선택 필드는 각각 모든 출력에서 생략할 수 있다. 라벨을 선언한 출력끼리는 라벨도 같아야 한다. Registry가 불일치를 등록에서 거부한다. 선언만 쓰는 입력의 `source`는 선언 순서상 첫 출력 패널이며 공유 링크와 뒤로가기에서도 같다. 복원한 따라가기 입력은 `from`이 가리키는 인스턴스의 출력 키를 읽는다. 출력이 없는 수신 전용 키에는 출발 패널이 없다. `set`만 `repeatedPageKeys`에 넣고 두 형태 모두 `contextResetKeys`에 넣는다. 드릴 단계, `pageConditions`, `conditionPreset`, `navViews` 프리셋, `subjectPageKeys`, `opensObject`의 `pageKey`, `returnTo`, `hiddenPageKeys`, 소속 carry set과 키를 공유할 수 없다.

`AnalysisSelectionInstances`로 등록한 차트 인스턴스는 저장된 출력의 차원·형태로 `<인스턴스 id>.<출력 key>`를 발행한다(#3087). 인스턴스 id와 출력 key는 Kernel의 id 규칙을 따르며, 기존 page key나 예약 키와 겹치면 기존 키가 우선한다. 거부한 출력은 개발 모드에서 경고한다. URL은 기존 선택 코덱으로 읽고 쓰며, `set`은 값을 반복하고 `range` 키에 값이 여럿 들어오면 `ContractError` 대신 무효 값으로 거부한다. 같은 화면에서 인스턴스를 제거하면 채널과 현재 주소의 값도 제거한다. 저장된 뷰 v1은 열 때 인스턴스를 다시 등록해 채널을 복원한다.

`MenuMeta.analysisSelectionInbound`는 `resolveSelectionLink`와 `objectSelectionLinks`가 채울 수 있는 `{ key, dimension, shape, label? }[]`다(§22). 메뉴가 선언한 page key를 차원마다 하나씩 사용하고, 같은 키의 출력과 차원·형태·라벨이 일치해야 한다. 모듈 메뉴는 선언할 수 없다.

순수 도우미 `projectQueryInputs`, `projectDisplayInputs`, `disabledReason`, `panelQueryIdentity`는 `@ap/kernel`에 있다. 동일 조회 입력에서 재조회를 하지 않는 실행 불변식은 Registry가 보장하지 않으므로 메뉴 단위 테스트로 검증한다. 개발 도구 카탈로그는 실제 등록을 표와 키 필터로 읽는다. 저장 가능한 패널 인스턴스(#911), 저장 검증·version 의미(#294), 개인 대시보드 위젯과 운영 콘솔 카탈로그는 S1 범위 밖이다.

#### 패널 빌려주기 (S2, #2490)

받는 메뉴는 선택 필드 `MenuMeta.lentPanels`에 `{ source, context?, page?, display?, outputs? }`를 선언한다(`outputs`는 아래 출력 연결, #2763). `source`는 `<menuId>/<panelId>`다. `context`와 `page`는 원본 조회 입력을 키로 삼고, 각 값은 받는 메뉴의 적용 Context(`{ kind: 'context', key }`), 선언된 page key(`{ kind: 'page', key }`), 렌더링 시 넘기는 값(`{ kind: 'value', key }`)을 가리킨다. 받는 메뉴가 화면 데이터와 원본 입력의 대응을 정한다. [ADR-0171](../adr/0171-registered-panel-lending.md)

- 원본이 `display: [{ key }]`로 선언한 표시 입력은 page key·drill key·Context key(`scopeId` 포함)와 이름이 겹칠 수 없고, 받는 메뉴의 `display`에 `{ kind: 'value', key }`로 연결한다. 표시 입력은 모두 선택 사항이다. 문자열, 유한한 수, 불리언, null, 배열, 일반 객체(프로토타입이 `Object.prototype` 또는 null)로 구성된 순환 없는 JSON 데이터만 복제·동결해 `inputs.display`로 전달한다. 루트 값의 깊이를 0으로 두고 최대 8까지 허용한다. 값이 없거나 지원하지 않는 값은 생략하고 패널을 연다. 표시 입력은 URL·공유 링크·저장 뷰·히스토리·조회 인수·이동 링크에 포함하지 않는다.
- 원본 메뉴가 조립에 없으면 Registry는 연결을 생략하고 `missingLinkTargets`에 선택 대상으로 한 번 기록한다. 이 연결의 판정은 `not-registered`다. 존재하는 메뉴에서 패널 ID가 틀리거나, 연결이 중복되거나, 원본 조회 입력이나 받는 메뉴의 page key에 없는 이름을 쓰면 등록을 거부한다. 원본 패널의 필수 page 입력과 원본 엔드포인트가 적용하는 Context는 모두 연결해야 한다. 원본 패널이나 엔드포인트가 Scope를 요구하면 `scopeId` 연결과 받는 메뉴의 `requiresScope: true`가 필요하다. 받는 메뉴가 Scope를 요구하면 원본 엔드포인트 각각이 `scopeId`를 보내야 한다. 어느 쪽에서 빌리더라도 Scope 권한 경계를 유지하기 위한 등록 검사다.
- Scope와 전역 조회 조건을 보존하기 위해 원본 Context 입력은 받는 메뉴의 같은 Context 키에서 가져온다. Selection은 page key나 렌더링 값으로 좁힐 수 있다. 적용된 Selection이 있으면 좁힌 ID는 그 집합 안에 있어야 하고, Scope와 나머지 적용 제약도 따른다. 빌린 패널이 받는 메뉴의 전역 Context를 바꾸면 사용자가 적용한 조회 조건을 우회하므로, 출력은 받는 메뉴의 분석 선택 키에만 연결한다(#2763, ADR-0176). 받는 메뉴는 `outputs: { <원본 출력 키>: { kind: 'page', key: <받는 키> } }`로 선언한다. Registry는 받는 키가 받는 메뉴의 분석 선택 채널(패널 출력 또는 `analysisSelectionInbound`)이고 원본 출력의 차원·모양과 같을 때만 등록한다. Context·drill·`returnTo` 같은 다른 키, 분석 선택이 아닌 원본 출력, 차원·모양이 다른 연결은 거부한다. 판정은 순수 함수 하나(`lentOutputProblem`)라 사용자 구성의 패널 인스턴스도 같은 규칙을 쓴다. 연결된 출력은 받는 화면에서 원본 패널을 쓰는 쪽으로 받는 메뉴 자기 패널들 뒤에 이어 붙인다. 받는 메뉴의 패널도 같은 키에 쓰면 그 패널이 첫 쓰는 쪽이라 칩 출처이고, 빌린 패널만 쓰면 빌려 온 원본 패널 `title`이 출처다. 채널의 라벨은 받는 메뉴 선언을 따르고, 원본 출력의 `drillLevel`·`objectKind`는 가져오지 않는다. 빌린 패널이 받는 키를 page 입력으로 읽으면 그 키의 읽는 쪽이 되어 필터 순환 판정과 메뉴 간 선택 전달·도착 칩에도 같은 채널이 쓰인다. 연결이 끝나면(입력·세션 변경, 닫기) 이전 렌더의 쓰기 콜백은 효력이 없다. 상류 조회 기간은 바꾸지 않는다. 원본 컴포넌트는 props `outputs`로 연결된 원본 출력 키를 받으며, 그 키에만 `analysisSelectionOutput`을 선언한다. 연결하지 않은 출력은 지금처럼 쓰기가 효력이 없다.
- `registry.lentPanels(receivingMenuId)`는 원본 등록, 받는 메뉴·원본 메뉴·원본 패널 엔드포인트의 권한을 중복 제거해 모두 요구하는 `permissions`, 순수 `verdict(session, { context, page?, values? })`를 돌려준다. 판정은 `{ allowed, reason }`이며 사유는 ko/en `Text`로 권한 없음, 필수 입력 누락, 원본이 지원하지 않는 적용 조건을 구분한다. 입력 누락 사유의 `key`는 기술용이다. 화면 문구는 설비 선택과 Scope 전용 문장, 조회 막대의 Context 라벨 또는 원본 `queryInputs.page`의 선택 `label`을 사용한다. page 라벨이 없으면 일반 문장을 쓴다. 권한 없음 사유는 원본 메뉴 라벨과 원본 패널 선언의 `title`로 패널을 지칭한다(예: «HW Time의 HTM 추세 패널을 볼 권한이 없습니다.»). 받는 메뉴가 적용 중인 제약은 명시 공집합까지 원본 엔드포인트 각각에서 투영해야 한다. 하나라도 빠지면 패널과 조회를 닫아 데이터 범위가 넓어지는 것을 막는다. 적용 Context 필드는 구조상 모두 연결하되 값이 필요한 항목은 Scope, 적용 기간, 엔드포인트의 `requiredContext` 전부와 각 엔드포인트의 `requiredAnyContext` 중 하나 이상, 필수 page 입력이다. 대안 키도 연결된 값으로 판정한다.
- 호스트는 `registerLentPanel(source, { component, accepts? })`로 원본을 등록한다. 선택 함수 `accepts(inputs)`는 빠졌거나 지원하지 않는 입력 키를 반환한다. 출처가 실제로 읽을 수 있는 입력만 허용하므로 받는 메뉴가 표시할 사유와 원본 마운트가 어긋나지 않는다. `useLentPanel(source, values)`와 `<LentPanel source={source} values={values} actions={actions} />`는 이 검사와 공간 접근 및 현재 세션의 Scope 검증을 공유한다. 허용된 원본만 마운트되고 조회를 시작할 수 있다.
- 원본은 연결된 `inputs`와 받는 메뉴의 선택적 `actions`를 props로 받는다. `accepts`와 원본이 받는 `inputs`는 받는 화면 상태와 분리된 동결 사본이고, 조회는 검사를 마친 Context 스냅샷으로만 나간다. 원본이 입력을 바꿔 검사한 조회 범위를 넓히지 못하게 하기 위해서다. 복제·동결할 수 없는 page 연결 값(심벌·함수 등)은 그 키의 입력 누락으로 판정한다. 원본의 화면 훅은 연결된 Context와 page 입력만 읽는다. 받는 화면의 platform과 연결된 조회 입력이 같으면 원본 platform의 참조를 재사용한다. URL 이동, 적용 Context 및 조회 초안 변경은 받는 메뉴가 소유하므로 원본의 화면 쓰기는 효력이 없다. 예외는 위의 연결된 출력 하나다. 원본의 분석 선택 출력 훅만 받는 화면의 그 키에 쓰며, 이 쓰기는 연결된 받는 키가 아닌 키를 거부하는 좁은 `setPage`를 거친다. 헤더 `actions`는 받는 메뉴의 화면 경계에서 동작한다.
- 원본 조회는 등록된 원본 엔드포인트와 연결된 Context를 사용한다. 수동 조회 콜백도 호출 시점에 연결을 확인하고, 연결이 닫히거나 입력·세션이 바뀌면 진행 중인 요청을 취소한다. 예전 선택의 요청이 새 데이터처럼 표시되거나 이미 닫힌 패널에서 조회를 다시 시작하는 것을 막는다. 서버는 자기 엔드포인트 선언으로 접근과 입력을 최종 판정한다([ADR-0019](../adr/0019-menu-query-endpoint-declaration.md)).
- 받는 메뉴는 빌린 패널 인스턴스에 `holdTime: { key, dimension }`을 주고 `HeldAnalysisSelections`로 감싸 적용 기간을 붙잡을 수 있다(#2997). `useLentPanel(source, values, { holdTime })`와 `<LentPanel holdTime={...} />`에 같은 연결을 넘긴다. 기존 연결·접근·Scope 검사를 통과하면 연결된 `time`의 `from`·`to`만 이 인스턴스 안에서 바꾼다. 나머지 입력은 받는 화면을 따라간다. 차원과 범위 형태, 절대 시각의 달력 유효성과 순서를 확인하고, 바뀐 입력으로 원본의 `accepts`를 호출한다. 기간을 적용할 수 없거나 원본이 `time`을 거절하면 `reason.kind: 'rejected-held'`와 표시 문구를 돌려준다. 화면은 이 사유를 패널에 표시하고 조회를 막는다. 붙잡은 값을 지우면 다시 따라간다. 값의 저장은 §21.1을 따른다.
- `<LentPanel disablePageOutputs />`는 해당 인스턴스의 페이지 출력을 끈다(#2997). 빌려주는 컴포넌트에는 `outputs`를 넘기지 않으며, 이 인스턴스는 받는 화면에 선택을 쓰거나 가용성을 보고하지 않는다. 차트가 자체 선택을 지원하면 선택은 차트 안에 남는다. 조회와 나머지 인스턴스의 출력 바인딩은 그대로 동작한다.

### 페이지 조건 레이어 (Candidate, #2337; 필드명 Candidate)

`MenuMeta.pageConditions`는 메뉴 소유 페이지 조건을 JSON으로 선언한다. `categories` 선언 순서가 레이어·요약 순서다. 범주는 `{ id, label: Text, disabled?: { reason: Text }, required?: true, kind }`이며 id는 `^[a-z][a-zA-Z0-9]*$`다. 선택적 `sections: { id, label: Text, categories: string[] }[]`는 범주 id의 시각적 묶음만 선언한다. `disabled`는 표시하되 편집하지 않는 상태다. 관리·카탈로그는 기존 표 필터 계약을 따르므로 이 선언을 받지 않는다.

| `kind.type` | 선언 |
| --- | --- |
| `select` | `key`, `options`, 선택 `default: string` |
| `multi` | 반복 `key`, `options`, 선택 `absent: 'all'`(키 없음 = 모든 옵션 체크로 읽음; 기본은 키 없음 = 제약 없음·체크 0개) |
| `search` | 단일 `key` |
| `range` | 단일 `key`, 선택 `unit: Text`, `min`, `max`, `step` |
| `date` | 단일 키 `from`, `to` |
| `groupedChecks` | `source: EndpointId`, `lists: { id, key, label: Text }[]`; 각 key는 반복 키 |
| `tree` | 반복 `key`, `source: EndpointId`, `value: 'leaves'`(지정 잎만) 또는 `'nodes'`(지정 노드와 자손) |

`options`는 `{ static: { value, label: Text }[] }` 또는 `{ endpoint: EndpointId }` 중 하나다. `EndpointId`는 기존 `EndpointSpec.id`와 같은 열린 문자열이다. Registry의 선택 입력 `endpoints: { id, menuId }[]`가 소유권 근거이며 참조한 id는 목록에 정확히 한 번 있고 해당 메뉴 소유여야 한다. 이 입력은 권한 부여가 아니며 서버의 요청별 검증을 대신하지 않는다. 트리 데이터는 새 프로토콜 없이 `HierarchySource`/`HierarchyPage`를 쓴다.

Registry는 범주 id 중복·잘못된 id, 빈 ko/en 라벨(비활성 이유·옵션·목록·섹션 포함), 선언되지 않은 page key, 두 범주 또는 두 목록이 같은 키를 소유하는 경우, 드릴 level·carry set 키, kind와 `repeatedPageKeys`의 불일치를 거부한다. 범위의 경계는 유한수이고 min ≤ max, step은 양수여야 한다. 정적 옵션 값은 비어 있지 않고 중복이 없어야 하며 정적 select 기본값은 그 옵션 중 하나다. 섹션은 존재하는 범주만 한 번씩 묶는다. `required`는 Apply 메뉴에서 기존 `query.required.page`에 범주의 모든 키를 합치며 기존 선언 객체를 변경하지 않는다. 같은 키의 필수 라벨은 범주 선언이 소유한다. 선언이 없는 메뉴의 Registry 출력·URL은 그대로다.

옵션 응답은 `PageConditionOptionsResponse { options: { value, label: Text, disabledReason?: Text }[], truncated?: boolean }`, 묶음 응답은 `PageConditionGroupedOptionsResponse { groups: { id, label: Text, lists: Record<listId, option[]> }[] }`다. 값은 범주 전체(다른 group/list 포함)에서 유일하다. 타입은 `@ap/contracts`, 대응 Zod 및 JSON Schema는 `@ap/contract-schemas`에 둔다.

범주끼리는 AND, multi·목록 내부 값은 OR, 서로 다른 목록 키는 AND다. 범주 간 OR·NOT·저장된 조합은 제공하지 않는다. 전역 Context는 편집하지 않는다. 레이어 ADR(S0)과 UI·메뉴 도입은 이 Candidate 선언의 범위 밖이다.

### 금지

- 신규 메뉴 추가 때 Sidebar JSX 직접 수정
- 메뉴마다 Breadcrumb 수동 구현
- 페이지마다 별도의 Date Picker 구현
- 페이지가 권한에 따라 메뉴 숨김 로직을 직접 구현
- 메뉴별 임의 query parameter 규칙 생성

---

## 6. Context Capability Contract

§6.1–6.4와 §19의 세부 판정 근거·반례·Candidate 필드명 전체 목록은 `docs/reviews/2026-09-18-url-time-status-contract-grilling.md`를 따른다.

전역 Context를 모든 메뉴가 무조건 소비하는 것은 아니다.

각 메뉴는 어떤 Context를 지원하는지 선언한다.

예:

| Menu | Time | Equipment | Lot | Metric Version |
| --- | --- | --- | --- | --- |
| Equipment Master | △ | O | X | X |
| 생산성 개요 | O | O | X | △ |
| 사이클타임 | O | O | O | O |
| Wafer Journey | O | O | O | △ |
| Metric Catalog | X | △ | X | O |
| VOC | X | X | X | X |

`O`: 직접 필터로 적용  
`△`: 전달/참조 가능하지만 직접 조회 필터는 아닐 수 있음  
`X`: 미지원

코드 어휘(이름 Candidate): Context 키 10종 `time`·`roomNames`·`line`·`prcGroup`·`condition`·`selection`·`lot`·`ppid`·`recipe`·`metric`(`scopeId`는 별도 키), 지원 값 `apply`(O)·`reference`(△)·`unsupported`(X).

VOC 행: `/voc`(내 VOC)는 `myActivity` 그룹의 기능 신고자 화면(다리, [ADR-0071](../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md), #654)이고 `/voc/:vocId`(내 VOC 상세)는 그 아래 navHidden 상세다. 세션 사용자 기준 읽기라 전역 Context를 모두 `unsupported`로 선언한다. 페이지 키는 `/voc`가 `q`·`status`·`sort`·`focus`(`focus`는 셸 상세 패널, 잘못된 값은 거부하고 보존, §6.4), 상세가 `returnTo`다. VOC 처리 워크플로는 기능이 전담한다([ADR-0027](../adr/0027-feedbackops-stays-standalone-entry-links.md)).

### 규칙

다른 메뉴에서 전달된 Context를 대상 메뉴가 지원하지 않으면 조용히 폐기하지 않는다.

예:

```text
Inherited context
Equipment: EQP-013
Lot: A1023   · Not used on this page
```

Global Context와 Page-local Filter를 같은 Chip 스타일로 혼용하지 않는다.

상태 계층은 다음처럼 분리한다.

1. **Global Context** — 메뉴 간 전달
2. **Page Filter** — 현재 메뉴 조회에만 적용
3. **Visualization State** — Zoom / Brush / Series visibility
4. **Persistent Annotation** — 저장되는 도메인 객체

### 6.1 식별자와 URL 소유 상태 (Decided)

- 목적지 객체 식별자와 전달하는 분석 Context를 분리한다. `(equipmentId, entityType, anchor)`는 **occurrence 전용 식별키**다. `anchor`는 파서의 RecordSequence를 담은 **불투명 숫자 문자열**이다([ADR-0094](../adr/0094-occurrence-anchor-is-record-sequence.md)). 시각으로 해석하지 않고, 숫자로 비교·정렬하지 않으며, 한 `equipmentId` 안에서 같음만 비교한다(설비가 다르면 같은 값도 다른 occurrence). 안정 범위: 같은 입력을 같은 순서로 처음부터 처리하면 같은 값이고, 체인을 다시 만들거나 재처리하면 바뀔 수 있다. 그때 저장된 링크는 기존 `missing` 응답을 받으며 새 상태는 없다. occurrence 상세는 시작 시각을 키와 별도 필드로 받아 표시한다. `lotId` 같은 업무 ID는 occurrence 검색 보조이며 anchor 없는 occurrence 조인에 쓰지 않는다.
- Site가 활성 Scope에서 확립된 상태에서 설비 마스터의 객체 키는 `equipment_id` 하나다(전역 유일 ID, Site 규칙은 [ADR-0153](../adr/0153-upstream-target-routing-and-declared-connectors.md), 원 근거 [ADR-0004](../adr/0004-site-is-db-partition-not-column.md)). EquipmentID로 Site를 추정하지 않는다. VOC는 `vocId`, 지표는 `metricId`와 `metricVersion`으로 식별한다. 도메인 객체에 occurrence 키를 강제하지 않는다.
- URL은 요청한 `scopeId`, `from`/`to`, `roomNames`, `lineNames`, `prcGroups`, `equipmentGroup`(Condition)와 `membershipBasis`(소속 기준), `selectedEquipmentIds`(Selection; 기존 `equipmentIds` 대응), `lotIds`, `ppid`, `recipeIds`, `metricId`/`metricVersion`, 해당 화면의 탭/저장된 조회조건 식별자 및 해당하는 경우 occurrence anchor를 소유한다(anchor는 숫자 문자열이다 — 시각 형식 검사와 "초 단위만 연다"는 규칙은 이 키에 적용하지 않고, 구문은 정규형 10진 `/^(0|[1-9][0-9]{0,18})$/`뿐이다). 공개 필드명·조건 인코딩은 별도 결정이 없으면 Candidate다. `equipmentGroup` 맵 확장과 `membershipBasis`는 ADR-0059에서 Decided로 정했다(#552 1부 계약·호환 구현). 객체 ID는 목적지 경로/계약에 따라 별도로 전달한다.
- **`lotIds` / `ppid` / `recipeIds`(필드명 Candidate, 축은 Decided)**: Lot은 논리적 묶음, Job은 실행 인스턴스이며 1:1이 아니다. PPID는 LEH `FlowId`, Recipe(`prc_name`)는 PRC `RecipeId`다. Recipe를 Lot 전체의 고정값으로 가정하지 않는다. `lotIds`/`recipeIds`는 집합 정규화, `ppid`는 단일값 후보로 등록한다. Operation은 v1 필터/URL 축에서 제외한다. Recipe 필터가 Job 전체를 포함할지 매칭 PRC 구간만 포함할지는 **Candidate / 메뉴별 정의**이며 Kernel이 강제하지 않는다.
- **Equipment Group 두 층(Decided, 2026-10-21 — [ADR-0059](../adr/0059-app-injected-equipment-axes-and-condition.md); #552 1부 계약·호환 구현)**: Condition은 앱이 주입한 axisId → 비어 있지 않은 value-id 배열의 맵이다. 서로 다른 축은 AND, 같은 축의 값은 OR이며 축 부재는 그 축 무제약이다. `equipmentGroup`은 단일 JSON 값으로 유지한다. Line·PRC 그룹은 Condition 축이 아닌 독립 전역 집합 키 `lineNames`/`prcGroups`다(2026-10-21 사용자 정정 — 소유자 #552·#513). v1 Maker+Model은 maker/model 단일값 AND 맵으로 읽는다(2026-10-21 구현에서 확정 — 코디네이터 결정, 사용자가 되돌릴 수 있음). Selection `selectedEquipmentIds`는 명시적으로 고른 **고정 EquipmentID 집합**이다. 조건만 선택했다고 결과 전체를 자동 물질화하지 않는다. [ADR-0002](../adr/0002-stgroup-materializes-to-equipment-ids.md)의 두 층 분리는 유지한다.
- **주입 축과 소속 기준(Decided, 2026-10-21; #552 1부 계약·호환 구현)**: 앱은 안정 `id`, 표시 `label`, `membershipHistory: boolean`, 선택적 `dependsOn` descriptor를 공급한다. 플랫폼은 닫힌 축 union 대신 axis-id 문자열을 주입 descriptor에 대조한다. 공개 API는 특정 업무 시스템·SQL·SP 구조를 모른다. `membershipBasis` 부재는 `current`(지금 소속), `asOf`는 그 시점 소속이다. 사용한 모든 축이 이력을 지원해야 `asOf`가 유효하고 아니면 거부한다(자동 current 전환 금지). 사용자가 기준을 고르며 서버가 소속 이력을 공급한다. `dependsOn`은 주입 축 id 또는 예약된 전역 공정 키 `roomNames`만 가리킨다. `roomNames`는 독립 집합 키인 동시에 의존 트리의 루트가 될 수 있다. 의존 축은 서버가 선택한 부모 값 안에서 평가하며 클라이언트가 자식 값을 조용히 지우지 않는다. `dependsOn`은 «대상» 창의 분류 배치에 영향을 주지 않는다. 배치와 값 개수 규칙은 [components.md §Platform Component](components.md#platform-component)의 `FacetedSetDialog`를 따른다(#2600).
- **Line / PRC 그룹(Decided, 2026-10-21 사용자 정정 — 소유자 #552·#513):** `lineNames`/`prcGroups`는 Site에 묶인 독립 집합 키이며 Scope 변경 때 지운다. 같은 변경(`setGlobal`)에 값을 함께 준 Site 묶음 키는 지우지 않고 옛 값만 지운다(`resolveLink`와 같다). Site에 묶인 Context 키 전체는 `roomNames`·`line`·`prcGroup`·`condition`·`selection`·`lot`·`recipe`·`ppid` 여덟 개이고, 코드 원본은 `@ap/contracts`의 `SITE_BOUND_CONTEXT_KEYS`다(mock 어댑터·Kernel의 Scope 변경 정리가 읽고, 실서버는 같은 목록의 사본을 `vocab.json`과 대조한다). 부재는 무제약, `lineSelection=none`/`prcGroupSelection=none`은 명시 공집합이고 ID와 표식을 함께 쓰면 오류다. Line은 room_name에 걸칠 수 있으며 권한 수준이 아니므로 Scope·room grant 외 별도 grant를 요구하지 않는다. `membershipBasis=asOf`는 Condition 또는 PRC 그룹이 있을 때만 유효하다. PRC 그룹은 서버 소속 이력 지원 키이고 Condition은 사용 축 전체의 이력 지원을 검증한다. 기준은 Condition·PRC 그룹과 함께 복사·투영하며 두 값이 모두 없으면 serializer가 기준도 생략한다.
- **room_name은 Global Context(Decided)**: 공개 집합 키 후보는 `roomNames`이며 도메인 값 `room_name`과 매핑한다. 요청 Scope 안의 조회 범위를 좁히며 권한을 부여하지 않는다. 집합 정규화/공집합 규칙을 따르고 Page Filter `processIds`를 별도로 만들지 않는다.
- **page-owned URL 키의 예시로 `granularity`(Candidate 필드명, Decided — 메커니즘)**: 조회 기간(`from`/`to`)과 집계 단위(시간별/일별/주별로 뭉쳐 보기)는 다른 축이다. 모든 메뉴가 집계 단위 선택을 갖는 게 아니므로 전역 Context Bar가 아니라 `metricId`+`metricVersion` 쌍과 같은 방식으로 화면마다 선언·등록하는 page-owned 계약으로 둔다. 값 후보: `hour`/`day`/`week`.
- 드릴의 대안 나누기 기준은 메뉴의 page-owned 키에 둔다(§6.4).
- 딥링크 왕복은 조회조건·명시 선택·지표 버전을 재현한다. live Condition은 재방문 시 선언한 소속 기준의 멤버/매칭 결과를 재평가하므로 대상 집합이 달라질 수 있음을 표시한다. Selection은 고정이며, 지연 완료·마스터 정정으로 숫자는 달라질 수 있으므로 결과에는 계산 기준시각을 표시한다.
- 차트 줌과 출력 미선언 Brush는 로컬 상태다. 선언한 분석 선택 출력은 메뉴 URL에 기록한다. 전역 기간과 설비 선택은 «분석 구간으로 적용»이나 «다음 분석»의 «조건으로»처럼 사용자가 명시적으로 적용할 때만 바뀐다([Chart §16](chart.md#분석-선택-전달-decided-adr-0175-2732)).
- **분석 선택 ([ADR-0175](../adr/0175-chart-selection-feeds-next-analysis.md), #2732)**의 URL 키는 패널 출력 또는 `analysisSelectionInbound`에 선언한 메뉴 page key다. `set`은 빈 값과 중복을 뺀 최대 50개 값을 선택 순서대로 반복 키에 쓰고, `range`는 비어 있지 않고 `/`가 없는 끝점 두 개를 `from/to` 한 값으로 쓴다. 시간 끝점은 메뉴가 §6.3 형식으로 제공한다. 행 묶음은 화면에만 둔다.
- 미지원 Context는 조용히 버리지 않고 적용되지 않음을 표시한다(모든 키가 `unsupported`인 화면은 바를 그리지 않는다, §11). 보존·재적용 방식은 §6.4를 따른다.
- 긴 주소를 위한 `savedViewToken` 예약은 주소 상태 키 `s`로 대체한다(§6.4, [ADR-0180](../adr/0180-address-bar-state-id.md)). 저장된 뷰는 §21과 ADR-0092, 별도 공유 링크는 §11을 따른다.

**URL/JSON 케이싱과 매핑 소유 (Decided):** URL·JSON 공개 필드명은 camelCase, DB는 해당 스키마 관례(snake_case)를 유지한다. 컬렉션은 URL 반복 키(`equipmentIds=A&equipmentIds=B`), JSON은 배열로 직렬화한다(콤마 결합은 ID의 예약문자와 충돌할 수 있어 채택하지 않는다). 공개 계약(이름·타입·카디널리티·버전·지원 Context·page-owned 키 등록)은 플랫폼 Kernel이 소유하며 클라이언트 라우터와 서버 요청 검증은 같은 산출물을 소비한다. SQL 컬럼/조인/계산식 매핑은 서버 소비 계층이 소유하고 공개 필드가 DB 컬럼과 1:1이라고 가정하지 않는다. 구현 형식은 Zod 스키마 → JSON Schema(2020-12) 산출물이다(Decided, [ADR-0096](../adr/0096-contract-schemas-zod-source-and-reference-implementations.md)). OpenAPI는 원본이 아니다.

**집합 키 정규화와 공집합 표식 (Decided):** 집합 키(`selectedEquipmentIds`; 기존 `equipmentIds` 대응, `roomNames`, `lotIds`, `recipeIds`)가 URL에 부재하면 해당 명시 집합의 제약은 없다(Scope·권한·다른 조건·조회량 제한은 유지). Selection 부재는 Condition이 있을 때 그 소속 기준의 평가 결과 전체를 조회한다는 뜻이지 Condition까지 무제약으로 바꾸는 뜻이 아니다. 유효 ID 1개 이상이면 선택 집합이며 중복은 제거하고 순서는 무의미하다(정규 URL은 Unicode 코드 포인트 사전식 정렬, trim/대소문자 변환/유니코드 정규화로 서로 다른 ID를 합치지 않는다). 빈 문자열/공백만 있는 ID는 형식 오류다(반복 키는 항목이 0개면 키 자체가 사라지므로 `equipmentIds=`는 "빈 ID 1개"이지 "선택 0개"가 아니다). **명시적 공집합**은 집합 키마다 등록되는 단일값 표식으로 표현한다(필드명 Candidate, 예: Selection 집합의 `equipmentSelection=none`). 표식만 있으면 명시적 공집합, ID 키와 표식이 동시에 있으면 오류다. 공집합을 지원하는 메뉴는 나머지 요청이 유효할 때 `outcome=empty`로 처리하고, 공집합 때문에 잘못된 Scope/기간을 성공으로 바꾸지 않는다. **미지원 메뉴는 공집합을 미적용으로 보존할 뿐 자기 결과를 강제로 empty로 만들지 않는다.** 표식과 ID 집합은 한 논리 Context로 함께 전달·제거한다.

**Condition의 null / 빈 배열(Decided, 2026-10-21; #552 1부 계약·호환 구현):** 내부 `condition=null`은 URL `equipmentGroup` 부재이며 축 제약 없음이다. 맵 `{}`도 제약 없음으로 정규화해 키를 생략한다. URL의 JSON `null`·배열, 맵의 축 값 `null`·`[]`·빈 ID는 `invalid_condition`이며 보정하지 않는다. 값 배열은 기존 ID 집합처럼 중복 제거·정렬하되 ID를 변형하지 않는다. Condition 축에는 명시적 공집합 표식을 만들지 않는다. 기존 `roomNames=null`/`selection=null`은 키 부재, `[]`는 각각 `roomSelection=none`/`equipmentSelection=none`을 뜻한다. 이 변경은 다른 기존 집합 키의 표식도 바꾸지 않는다.

**단일값 키 중복 (Decided):** `scopeId`/`from`/`to`/`v`/`equipmentGroup`/`membershipBasis`/`ppid`/`metricId`/`metricVersion`/목적지 객체 ID 등 카디널리티 1인 키가 반복되면 같은 값이어도 형식 오류다. 클라이언트와 서버가 첫 값/마지막 값을 다르게 해석하는 것을 금지한다.

**page 키의 카디널리티와 숨김 (Decided, 2026-11-01; ADR-0105):** page 키는 기본적으로 단일값이라 같은 키가 두 번 나오면 `duplicate_page_key`다.
메뉴가 `MenuMeta.repeatedPageKeys`(`pageKeys`의 부분집합)로 선언한 키만 컬렉션을 항목당 한 쌍으로 쓴다(순서 보존).
`pageParams(key): string[]`(없으면 `[]`)와 `setPage`의 배열 값(`[]`·null은 키 제거, 선언 없는 키에 두 값 이상을 쓰면 `RangeError`)이 이를 읽고 쓴다.
`repeatedPageKeys`·`hiddenPageKeys`가 `pageKeys` 밖이거나 한 목록에서 두 번 나오면 `createRegistry`가 거부한다.
carry set과 `contextResetKeys`는 이 키들을 그대로 가리킬 수 있다.
v1 모드에서 `MenuMeta.hiddenPageKeys`(`pageKeys`의 부분집합)로 선언한 키는 **본 화면의 주소창에 나타나지 않는다.** 이 키가 든 주소가 들어오면(첫 로드, 내비게이션, 공유 링크) Kernel이 page 쌍으로 검증하고, 그 history entry의 `history.state`(`{ apHidden: { v: 1, pairs } }`, 다른 state 필드는 건드리지 않는다)에 두며 주소를 같은 entry에서 `replace`로 다시 쓴다(entry를 더하지 않는다). state 모드의 동작은 [§6.4](#64-url-계약-decided-필드명enum-문자열은-candidate)를 따른다.
`page`·`pageParam(s)`은 보이는 쌍과 숨은 쌍을 함께 돌려준다.
v1 모드에서 숨은 키를 `setPage`로 쓰면 주소가 같은 새 entry(push, `replace` 옵션이면 같은 entry)가 만들어지고 state가 새 쌍을 싣는다.
v1 모드에서는 새로고침 때 `history.state`로, 뒤로/앞으로 이동할 때 해당 entry의 state로 숨은 쌍을 복원한다. 다른 메뉴로 가면 숨은 쌍은 따라가지 않는다(page 상태는 entry 단위).
`contextResetKeys`와 드릴 reset은 숨은 키에도 적용한다.
공유 링크(`현재 조건 공유`, VOC 재현 링크)와 저장된 메뉴 뷰는 숨은 쌍을 싣는다. `현재 조건 공유`의 4,000자에는 숨은 쌍도 포함한다. 넘으면 §11에 따라 공유 스냅샷을 발급하고, 저장소가 없으면 길이 초과를 알린다.
칸·보드 칸은 주소창이 없으므로 숨은 키도 칸 자신의 page 상태(칸 query)에 다른 page 키처럼 둔다.
v1 모드에서 주소창 복사와 북마크, 주소로 연 새 탭은 숨은 키를 싣지 않는다(공유 버튼과 저장된 뷰는 싣는다).
v1 모드에서 `returnTo`는 보이는 주소만 가리킨다.
출발 화면의 숨은 쌍은 주소에 싣지 않고 세션 저장소(`sessionStorage`, 이름 공간·버전 2·크기 상한, 보이는 출발 주소가 키)에 그 쌍을 남긴 사용자 id·배포(origin + base path)·메뉴 id와 함께 맡겼다가, 사용자가 반환 링크를 따라 갈 때 셋이 모두 지금과 같을 때만 도착 메뉴가 선언한 숨은 키로 검증해 새 entry의 state로 되살린다.
저장에 실패하면 그 반환에서는 아무것도 되살리지 않는다(fail closed).
저장소를 쓸 수 없으면 숨은 쌍은 버려지고 주소에는 어떤 경우에도 나타나지 않는다.
반복 키는 carry set 이동에서 전체 순서 컬렉션이 따라가고(멤버끼리 반복 여부가 같아야 하며 Registry가 검사), 저장된 뷰·질의 이력은 키 안의 값 순서를 보존하며, 반복 키는 드릴 단계·`conditionPreset` 키·`navViews` 프리셋 키와 겹칠 수 없다.
`ModuleHost.pages`는 반복 키를 지원하는 호스트만 주는 선택 능력이다([ADR-0053](../adr/0053-host-module-contract-v1.md) 개정).

**설비·공정 대상 page 키 (#1429):** 메뉴가 `MenuMeta.subjectPageKeys`(`{ <종류>: 선언된 단일값 pageKeys 키 }`)로 대상 키를 선언하면 셸이 그 현재 값을 `AnalysisActionsProps.subject`로 넘긴다. 종류(`equipment`, `process`, `lot` 등)는 메뉴가 이름 붙이며 SDK는 닫힌 목록을 두지 않는다. SDK는 종류가 식별자(`/^[a-z][a-zA-Z0-9]*$/`)인지, 키가 선언된 단일값 page 키인지만 검사하고 반복 키는 거부한다. 식별자 검사의 이유: 종류가 `AnalysisActionsProps.subject`의 객체 키가 되므로 `__proto__` 같은 키와 자유 텍스트 키를 막는다(데이터 무결성). 소비하는 기능은 아는 종류만 읽고 나머지는 무시한다.

**전역 지표 Context: `metricId` + `metricVersion` 쌍 (Decided):** v1의 전역 지표 Context는 단일 `metricId`와 단일 `metricVersion`의 쌍이다. 두 필드는 공개 스키마에 함께 등록하고 함께 보존·적용·제거한다(전역 반복 키나 지표별 맵은 v1에 없음). 완성/초기화 불변식:
  - query에 둘 다 있음 → 완성된 전역 Context. 서버가 그 `metricId`에 그 `metricVersion`이 속하고 유효한지 검증하고, 실패하면 오류로 처리하며 최신 버전으로 대체하지 않는다.
  - query에 ID만 있음 → 초기화를 선언한 진입점에서만 미완성 입력으로 허용하고, 서버가 확인한 발행 버전을 URL에 기록한 뒤 조회한다. 확인 불가면 선택 상태, 초기화 미지원 경로는 계약 오류다.
  - query에 버전만 있음 → 목적지 경로 계약이 소유 `metricId`를 유일하게 정의할 때만 경로 ID를 query로 복사해 쌍을 완성한다. 세션·이전 화면·화면 이름으로 ID를 추정하지 않는다.
  - query에 둘 다 없음 → 전역 지표 Context 없음. 경로가 지표 하나를 유일하게 식별하고 초기화를 선언했다면 물질화 가능하고, 아니면 선택 상태다.
  - 목적지 객체의 지표 ID와 전역 `metricId`는 역할이 다를 수 있다(지표 A 문맥을 들고 지표 B 상세로 이동). 목적지 객체 ID로 전역 쌍을 몰래 덮어쓰지 않는다. 같은 지표를 요구하는 경로인데 ID가 다르면 오류다.
  - Context Link helper는 대상이 **동일한 `metricId`의 해당 버전**을 조회에 쓸 때만 쌍을 적용한다. 다른 지표·미지원 메뉴는 쌍을 보존하되 미적용으로 표시한다. 사용자가 명시적으로 바꾸거나 제거할 때만 쌍 전체를 변경한다.
  - 여러 지표 버전이 필요한 화면은 page-owned 계약으로 선언·등록·검증한다. 전역 단일값을 모든 위젯의 버전으로 확대 해석하지 않으며, 같은 지표에 전역 값과 page-owned 값이 상충하면 오류로 처리한다(묵시적 우선순위 없음).

**줌 vs 명시적 구간 적용, v1 소수초 처리 (Decided):** v1에서 URL/전역 Context로 적용되는 구간은 초 정렬 `[from, to)`뿐이다. 판정 기준은 구간 길이가 아니라 **선택한 양 경계가 초에 정렬돼 있는가**다. 미정렬이면 외향 정렬(시작은 이전 초로 내림, 끝은 다음 초로 올림) 미리보기를 보여주고 사용자가 확인해야 URL/전역 Context가 바뀐다. 확인 전에는 조회·URL을 바꾸지 않고, 취소하면 로컬 브러시만 유지한다. v1은 소수초 정확 구간 공유를 지원하지 않는다.

### 6.2 Scope와 권한 (Decided / Open)

- Scope는 사용자가 요청하는 조직·데이터 접근 범위이며 단위는 Site다. Site 안에서는 부여된 room_name만 보인다. `scopeId`는 URL에 담지만 권한 증명이 아니다. 서버는 **매 요청마다** 사용자 권한과 요청 Scope를 재검증한다.
- **Scope 부여 원천(Decided, [ADR-0154](../adr/0154-site-and-room-grants-are-platform-owned.md)):** 플랫폼 부여 표가 site·room 부여를 소유한다. 배포 설정의 `scopeCatalog`가 부여할 수 있는 site·room을 정한다. 세션 `scopes`는 room 부여가 하나 이상 있는 site만 내고, 선택 필드 `requestableScopes`는 카탈로그에서 부여가 없는 site만 낸다. 부여받지 않은 room 이름은 세션·`ScopeCheck`에 싣지 않는다.
- **서버가 줄 수 없는 권한(Decided, #3764, [ADR-0069](../adr/0069-platform-port-in-feedbackops-backend.md) 이후 site·room 부여 전):** 세션의 선택 필드 `grantablePermissions`는 이 서버가 누구에게든 줄 수 있는 권한 전부(커널 규칙과 서버가 선언한 메뉴 권한)다. 서버가 이 필드를 내고 메뉴 권한이 목록에 없으면 그 메뉴는 이 서버에서 열 수 없다. 일반 탐색(사이드바·메뉴 검색·내 메뉴)은 이미 가진 권한만 보여 주므로 따로 숨기지 않는다(운영자에게만 보이는 «권한 미선언» 진단 행은 별개이며 요청을 두지 않는다, [layout.md §8](layout.md#8-shell-slots)). 주소로 직접 들어온 막힘 화면은 메뉴가 요구하는 권한 중 하나라도 목록에 없으면(첫 번째 요구가 줄 수 있는 것이어도, 지표 쌍 확인보다 먼저) «이 서버에서는 아직 열 수 없는 메뉴입니다»와 이유 한 줄을 그리며 «권한 요청»·«직접 부여» 버튼은 없다(요청으로 받을 수 없는 권한에 요청 단추를 두면 막다른 길이다). 필드가 없으면(mock 서버) 모든 권한을 줄 수 있는 것으로 보고 요청 슬롯이 정하는 대로 전과 같이 그린다.
- **site 부여는 그 site의 Scope 카탈로그 room 전체(이후 추가 room 포함)를 준다(Decided, ADR-0154).** 나머지 상속 규칙(room → StGroup → Equipment, 조회 필터 자동 포함)은 Open이다.
- **막힌 자리의 신청 진입(Decided, ADR-0154):** 접근하지 못한 메뉴·Scope·room은 해당 대상이 미리 채워진 권한 신청으로 이어진다. 진입은 그 자리에서 여는 앱의 요청 대화상자이고 새 URL 키를 만들지 않는다. SDK는 앱이 주입하는 선택 슬롯 `PlatformSlots.accessRequest`로 받고 자리와 대상 규칙은 [§8](layout.md#8-shell-slots)이 정한다. 대기 상태는 사용자 자신의 요청을 서버에서 읽어 새로고침 뒤에도 같다. 승인·부여로 `sessionVersion`이 바뀌어 세션 스냅샷이 바뀌면 Kernel이 지금 Scope를 다시 확인하므로(`validatedFor`), 막힌 자리는 다음 폴링에서 새로고침 없이 열린다.
- 접근할 수 없는 Scope는 명시적 오류/선택 상태로 처리하며 다른 Scope로 조용히 대체하지 않는다. 같은 URL이 다른 사용자에게 같은 접근 권한을 부여하지 않는다.
- 세션·최근방문 값은 미검증 후보이며, 재적용 전에 현재 Scope에서 설비·Lot 선택과 권한의 유효성을 다시 검증한다.
- **요청 `scopeId`는 하나다(Decided).** 부재는 명시적 선택 상태이며 임의 Scope로 대체하지 않는다. Scope 선택지 조회와 분석 데이터 조회는 구분한다. 사용자가 명시한 무단 ID는 조용히 제거하지 않으며, 전체 권한 실패는 `outcome=forbidden`이다(§19).
- **권한·조회 범위는 Site → room_name → StGroup → Equipment 관계를 따른다(Decided, 2026-09-24).** 실무 권한 부여 축은 Site 내 room_name이다. room_name과 StGroup은 여러 Line에 걸칠 수 있으며 Line은 독립 생산·조회 축이다. Factory는 별도 Scope 레벨로 모델링하지 않는다. [ADR-0005](../adr/0005-scope-room-name-line-independent.md)가 ADR-0001의 Line 중심 Scope 주장을 대체한다.
- 설비 분류(Maker → Model → ChamberType → EquipmentID)는 위 접근 범위와 별개다. StGroup은 room_name·Site 경계를 넘지 않는 설비 능력 묶음이며 분임조는 엔지니어 조직 묶음이다. 둘의 소속은 외부 공급값이다. Group 조건이나 Line 선택이 room_name 권한을 대신하거나 넓히지 않는다. 근거: [GLOSSARY](../../GLOSSARY.md).
- **요청 `scopeId`는 v1에서 단일 선택만 허용한다(Decided, 2026-09-22).** 복수 Scope 선택은 이후 확장 후보로 남기되 v1 범위 밖이다.
- **room → StGroup → Equipment의 권한 상속 및 조회 필터 자동 포함의 세부 규칙은 Open domain decision이다.** room_name이 실무 권한 축이라는 결정과 구별한다. Site 선택만으로 모든 room_name에 대한 접근이 허용된다고 해석하지 않으며, 셸에 고정 다단 선택기를 요구하지 않는다.
- **Site는 부여 축이고 DB 배치는 배포 라우팅이다(Decided, [ADR-0153](../adr/0153-upstream-target-routing-and-declared-connectors.md)이 ADR-0004를 대체).** 어느 서버·DB가 그 Site의 데이터를 갖는지는 코어 서버의 배포 설정이 정하며 N:M이다(한 Site가 여러 DB에, 한 DB가 여러 Site를). 화면·Kernel은 DB를 모른다. 설비 ID 사용 전에 활성 Scope의 Site가 확립돼 있어야 한다. URL에 없는 `scopeId`를 세션에서 몰래 채우거나 EquipmentID로 Site를 역산하지 않는다.
- **Scope 확인 상태(현재 코드 어휘, 이름 Candidate):** `none`·`validating`·`valid`·`forbidden`·`unknown_scope`(서버가 모르는 id — 권한 거부가 아니다)·`error`(확인 요청 실패). `error`는 자동 재시도 없이 사용자가 '다시 시도'하며, 현재 세션에서 `valid`가 되기 전에는 Scope가 필요한 조회를 보내지 않는다.
- **`none` 관문의 `Scope 선택`(#1938):** `requiresScope` 메뉴의 `none` 관문에는 셸의 Scope 선택기를 여는 `Scope 선택` 버튼이 늘 있으며(제목 줄 Scope 칩이 답해 사이드바는 그대로 두고 포커스를 목록 안으로, 고르지 않고 닫으면 버튼으로 돌아온다(#2727); 마지막 Scope가 있으면 `최근 Scope 적용`이 주 버튼이고 이것은 보조), 이 버튼은 Scope를 적용·대체·자동 선택하지 않고 host 요청 `HostPlatform.scopeSelector`로 선택기를 열기만 하므로 답할 선택기가 없는 화면에서는 그리지 않는다.

<a id="ctx-time"></a>
<a id="63-시간-계약-decided-tz-값다중-사업장-같은-날짜는-open-domain-decision"></a>
### 6.3 시간 계약 (Decided; 다중 사업장 같은 날짜·교대일/영업일은 Open domain decision)

> **참조 `CTX-TIME` — 이 절이 전역 Context·URL 시간 계약의 원본이다.** 문서 탐색용 식별자이며 공개 API 버전이 아니다. 결정 상태·예외·미결은 아래 해당 문단을 읽는다. 위 두 anchor는 안정 참조와 과거 제목 링크 호환용이며 제목 변경 때도 유지한다.
>
> **의존:** [03 시간 계약](../architecture/backend-stack.md#시간-계약-중요--2차-리뷰에서-발견된-실수)의 원천 wall-clock, §6.1의 초 정렬·원천 정밀도 및 §6.2의 Scope, [01 R/H 정책 원본](../architecture/architecture-and-data-contract.md#late-arrival-policy). `defaultRangeTo`의 의미는 이 절, `R`/`H`의 의미는 01이 소유한다.

기간은 파서 원본과 같은 시간대 없는 설비 wall-clock으로 전달하며 임의로 UTC로 변환하지 않는다. 시간의 원천 의미는 `../architecture/backend-stack.md`를 따른다. 아래는 이 wall-clock 계약 위에서 **메커니즘 수준으로 확정한** 항목이다. TZ 실제 값은 한국(Asia/Seoul) 단일값으로 우선 확정했다(2026-09-22, 해외 사업장인 중국 시안·미국 오스틴 실존은 확인됐으나 확장은 아직 미착수). 다중 사업장이 실제로 편입될 때의 "같은 날짜" 의미와 교대일/영업일 의미는 여전히 Open domain decision이다.

**구간 경계와 datetime 문자열 (Decided):** 공통 조회 경계는 half-open `[from, to)`이며 `from < to`를 요구하고 잘못된 날짜는 보정하지 않고 거부한다. v1 URL의 `from`/`to`는 정확히 `YYYY-MM-DDTHH:mm:ss`(naive, `Z`/offset·소수초·날짜-only는 형식 오류)다. 원천값·조인 키·occurrence anchor의 정밀도는 축소하지 않으며, 경계 비교는 원천 전체 정밀도로 한다(`to=10:00:00`이면 `10:00:00.000`과 `10:00:00.500` 모두 제외). v1의 초 단위 입력 제한은 원천 정밀도 축소가 아니라 **신규 제품 제한**이다.

**날짜만 선택한 경우 (Decided):** URL에는 datetime만 허용한다. 달력에서 고른 양끝 포함 구간 `[D1, D2]`는 UI에서 `[D1T00:00:00, (D2+1일)T00:00:00)`으로 변환해 URL에 쓴다("다음 날"은 naive 달력 연산이지 UTC instant+24시간이 아니다). 교대일·영업일·다중 사업장 같은 날짜 의미는 이 결정 밖(Open domain decision)이다.

**원천 시간대 미확인 시 처리 (Decided):** 단일 설비, 또는 동일 wall-clock 기준이 확인된 설비 집합은 절대 TZ를 몰라도 naive 범위로 조회할 수 있다. 임의의 기본 TZ를 가정하거나 URL `from`/`to`를 UTC 필터로 바꾸거나 확인 안 된 다른 시간역과 축을 병합하지 않는다. TZ 미확인은 Data Trust에 표시한다. 확인된 TZ 이름이 있어도 DST 등으로 변환이 항상 가능한 것은 아니므로, 확인된 이름 ≠ 변환 가능이다. 이 결정이 향후 별도 UTC 분석 API 자체를 영구 금지하는 것은 아니다.

**복수 설비 시간축 병합 가드 (Decided):** 서로 다른 설비를 같은 시간축/버킷으로 병합하는 조회는 **서버 소유 assertion**이 있을 때만 허용한다(비보장을 "경고 후 허용"으로 약화하지 않는다). `scopeId`나 클라이언트가 보낸 시간역 id는 증명이 아니다. 최소 assertion 계약: `(equipmentId, timeDomainId, validFrom, validTo)`, 범위 `[validFrom, validTo)`(해당 설비의 naive wall-clock, 내부 정밀도 유지 — 지금 특정 테이블·마이그레이션을 요구하지 않는다). 실제 조회 대상 설비 전체에 대해 요청 `[from, to)` 전체가 빈틈없이 덮이고, 그 구간들의 `timeDomainId`가 모두 같을 때만 병합을 허용한다(한 설비가 요청 중간에 도메인을 바꿔도 v1 병합은 거절). 덮이지 않은 구간이 있으면 `time_domain_unverified`, 확인된 도메인 불일치가 있으면 `time_domain_mismatch`이며, 둘 다 `outcome=error`(요청 검증 오류, correlation id)로 처리하고 `empty`/`unknown`/경고 후 병합으로 위장하지 않는다. 이력 없는 현재 스냅샷으로 과거 구간을 소급 증명하지 않는다. 서로 다른 시간역의 **분리** 조회는 계속 허용한다. **Site 전체 보증 (Decided, 2026-11-18, [ADR-0172](../adr/0172-site-wide-time-domain-guarantee.md)):** 배포가 `(site, timeDomainId, validFrom, validTo)`로 «그 Site의 모든 설비가 이 구간에 한 시간 기준»을 보증하면, 그 Site 안 모든 설비의 위 최소 assertion을 같은 값으로 낸 것과 같다. 위 최소 계약보다 약하지 않다: 덮임·단일 도메인·반개구간·소급 금지 규칙은 그대로 적용하고, 다른 Site의 보증은 증명이 아니다. 보증을 새 설비·원천 변경·창 갱신에 맞게 유지하는 책임은 배포에 있으며, Site id 자체는 여전히 증명이 아니다. 개별 설비의 시계 틀어짐은 원천 데이터 품질로 이 가드의 범위 밖이다. 코어 서버의 판정 위치·선언 표기·등록 조건은 [실서버 체크리스트 §3](../integration/real-server-checklist.md#3-menuquery-판정-순서) 7단계가 원본이다.

**고정 설비 한도 응답 (Decided, #3064):** 고정 선택이 배포의 설비 한도를 넘으면 `too_large`와 `message` 값 `fixed_equipment_limit: <선택>/<한도>`로 답한다. 영향 설비를 제외하면 시간축 병합이 가능해지지만 남은 설비를 고정 선택하면 배포 한도를 넘는 경우에만 `error`의 기존 시간 도메인 코드 뒤에 ` · fixed_equipment_limit: <선택>/<한도>`를 붙인다. 이때 `<선택>`은 제외 후 남은 설비 수다. 응답을 만드는 서버는 `recovery.affectedEquipmentIds`와 `recovery.authorizedEquipmentIds`를 모두 생략하고, 별도로 검증한 `maxHours`가 있으면 유지한다. 두 수를 양의 안전한 정수로 읽을 수 없거나 선택 수가 한도 이하면 `too_large`는 기본 조회 과대 안내를, `error`는 앞 코드의 기본 오류 안내를 표시한다.

**Apply 모드 기본 기간 예외(Decided, ADR-0061):** 기간 양쪽이 없는 유효 주소에서는 기본 기간을 초안에 넣는다(§11). `query.autoApplyDefault`를 선언한 메뉴는 §5의 첫 진입 조건을 충족할 때 같은 시계와 범위 계산으로 기본 기간을 적용 주소에 반영한다. live 메뉴의 URL 물질화는 유지한다. 부분·잘못된 기간은 두 모드 모두 오류로 거부하며 보정하지 않는다.

**기본 구간 물질화 시계 `defaultRangeTo` (Decided):** 브라우저 로컬 now, 서버 UTC 문자열 절단, "watermark = now = Data through" 등식은 모두 쓰지 않는다. 서버가 해당 시간역·데이터셋의 기본 조회 상한 `defaultRangeTo`(배타적 초 경계, wall-clock)를 제공한다. `defaultRangeTo`는 half-open 구간의 상한이므로 그 값 자체는 §6.3의 경계 규칙에 따라 항상 제외된다. 서버가 이 값을 정할 때 "포함"이 뜻하는 것은 **포함하려는 마지막 실제 데이터 시각이 `defaultRangeTo`보다 항상 이전이 되도록**(그 시각이 필터로 잘리지 않도록) 상한을 잡는다는 것이지, 상한 이전 데이터가 모두 도착했거나 집계가 완전하다는 뜻이 아니다 — 예를 들어 포함하려는 마지막 시각이 `10:00:00.000` 또는 `10:00:00.500`이면 `defaultRangeTo`는 최소 `10:00:01`이어야 한다. 포트는 `defaultRangeTo(): string | null`이며 서버 wall-clock 달력 날짜 D를 고르는 데 쓴다. 기간 없는 최초 진입의 기본 구간은 어제 하루 `[D−1 00:00:00, D 00:00:00)`이다(#2586). live URL, 기본값 자동 적용, Apply 초안과 초기화에서 같은 구간을 쓴다. 산출할 수 없으면 기간 선택을 요구한다. 한 번 기록한 URL 기간은 데이터가 갱신돼도 자동으로 이동하지 않는다.

**메뉴별 기본 기간(Decided, #1644):** `MenuMeta.defaultPeriodHours?: number`를 선언하면 그 양의 정수 시간 길이 Δ를 기존대로 `[defaultRangeTo − Δ, defaultRangeTo)`에 적용한다. 정수로 제한하는 이유는 계산한 경계가 항상 초에 정렬되도록 하기 위해서다. `context.time !== 'apply'`인 메뉴의 선언이나 0·음수·소수·비유한 값은 Registry가 거부한다. live·자동 적용과 Apply 초안·초기화가 같은 옵션을 읽으며, 주소에 명시된 유효 기간은 바꾸지 않는다. 날짜 입력에 표시하는 방법은 아래와 같다.

**모듈의 적용 시간 쓰기(Decided, #1644):** 계약 1의 선택 능력 `ModuleHost.setTime?(range: { from: string; to: string }): void`는 `context.time === 'apply'`이고 `query.mode !== 'apply'`인 화면에만 제공한다. 값은 이 절의 naive 초 경계이며 공개 URL codec으로 검증한 뒤 `setGlobal`로 from/to만 쓴다. 거부된 값은 `RangeError`이고 아무것도 쓰지 않으며, 활성 상태가 아닌 화면도 쓰지 않는다. 능력이 없는 호스트에서는 Context 바로 안내한다. Apply 화면은 소비자가 생길 때 초안 경로로 잇는다. 저장된 뷰와 다른 Context 키의 쓰기는 이 능력에 포함하지 않는다([ADR-0053 개정](../adr/0053-host-module-contract-v1.md)).

**`defaultRangeTo`가 `null`일 때(Decided 2026-10-28, #1096·[ADR-0098](../adr/0098-adapter-preferences-people-notices-ports.md)):** 서버에 기준점이 없다는 뜻이다. 브라우저 now·시간대 변환·epoch·지어낸 날짜로 채우지 않는다. 명시한 기간은 그대로 동작하고 상대 기본 기간은 물질화되지 않아 필수 기간 게이트(ADR-0061)가 설명한다. 상대 저장 뷰는 `unavailable`로 실패하고 절대 뷰는 복원된다. 오늘·어제·최근 7일은 비활성화된다. 기간이 없으면 입력은 비어 있고, 날짜를 직접 입력하면 기준일과 직접 범위를 쓸 수 있다. HTTP 부트스트랩의 `null`은 유효하며 새로고침 전까지 고정이다.

**기간 날짜 편집(Decided, #2586):** 조회 바, 전역 Context 바, 보드 Context 바는 시작일과 포함 종료일을 받는다. 오늘은 서버 기준 날짜 D, 어제는 D−1, 최근 7일은 D−6부터 D까지다. 기준일은 시작일 하루를 고르고, 직접 범위에서는 두 날짜를 편집한다. 예를 들어 09-19부터 09-25까지를 고르면 `from`은 09-19 자정, 배타적 `to`는 09-26 자정이며 요약은 «09-19 → 09-26 (7일)»이다. 날짜 산술에 브라우저 현재 시각이나 UTC 변환을 쓰지 않는다.

기존 링크와 저장된 뷰는 화면을 열 때 시작 시각을 그 날짜의 자정으로 내리고 배타적 종료 시각을 다음 자정으로 올려 표시한다. 이미 자정인 종료는 그대로다. 편집기의 포함 종료일은 그 배타적 날짜의 하루 전이다. 도착·표시·열기·취소는 URL이나 적용된 조회를 바꾸지 않는다. 날짜를 편집한 뒤 적용할 때 두 자정 경계를 기록한다. 기간 이외의 조건만 적용하면 기존 기간을 유지한다.

`defaultRangeTo`와 자동 재집계 창의 원천 진행 경계 `R`(정의는 [01 지연 완료 허용 시간](../architecture/architecture-and-data-contract.md#late-arrival-policy) 참조)은 서로 다른 계약 필드이며 항상 같은 값은 아니다. **`R`이 존재할 때만** 같은 시간역·대상 조건에서 `defaultRangeTo ≤ R`인 경우에만 그 기본 구간을 자동 물질화하고, 만족하는 값이 없으면 마지막 점을 버리거나 `R`을 올리지 않고 기간 선택을 요구한다(L2). `R`이 아직 없는 경우(첫 mart 세대 생성 전, 워커 일시 중단 등)에는 이 비교를 적용하지 않는다 — `defaultRangeTo`가 독립적으로 유효하면 그대로 자동 물질화하고, 자동 재집계만 보류한다([01 정책](../architecture/architecture-and-data-contract.md#late-arrival-policy) 참조).

**실제 시점은 wall-clock이 아니다 (Decided, 2026-09-28):** 설비 업무 시각이 아닌 실제 시점(epoch·timestamptz — 예: 메뉴 활용률 마지막 사용, 기능 VOC 접수 시각)은 이 절의 wall-clock 계약 대상이 아니다. 화면의 기본 표기는 `@ap/kernel`의 다음 함수가 정한다(Decided, #2541). 사용자의 시간대를 기본으로 쓰며 원본 UTC 문자열은 화면에 표시하지 않는다. 누락·잘못된 시점과 시간대는 `—`로 표시한다.

- `formatListTime`은 비교할 수 있는 표·목록 시각 `YYYY-MM-DD HH:mm`을 반환한다.
- `formatSummaryTime`은 상세·요약에 쓸 `M월 D일 HH:mm`(영어 `Mon D HH:mm`)을 반환한다. 사용자의 시간대에서 현재와 해가 다르면 연도를 붙인다.
- `formatFeedTime`은 알림과 활동 흐름에 쓸 `text`와 전체 로컬 시각 `title`을 반환한다. 상대 시각이나 `어제 HH:mm`, `M월 D일`을 표시하고 같은 요소에 `title`을 붙인다.
- `useTimeNotation()`은 세 함수를 현재 `useI18n()` 언어에 묶은 `{ list, summary, feed }`를 반환한다. 언어가 바뀔 때까지 같은 객체다. 화면에 표기를 넘기는 호스트(seam `time`)는 세 함수를 직접 묶지 않고 이것을 쓴다(#3195).

실행 시간대 같은 벽시계 설정은 시점이 아니므로 자기 시간대로 보이고 그 시간대 이름을 함께 쓴다. 그 설정과 비교하라고 옆에 두는 시점은 `formatListTime(at, { timeZone })`으로 그 설정의 시간대에 표시한다(#2587).

`@ap/contracts`의 `formatInstant`는 오프셋 없는 문자열을 거부하는 저수준 포매터다(#88). 설비 wall-clock, 차트 축, 정밀 입력, URL과 CSV 형식은 각 계약을 따른다.

### 6.4 URL 계약 (Decided; 필드명·enum 문자열은 Candidate)

설비 축 id `customGroup`은 플랫폼 예약이며 URL의 `equipmentGroup` 배열 맵에서 그룹 id의 비어 있지 않은 문자열 배열로 보존한다. 조회할 때 현재 Scope에 대해 읽을 수 있는 `custom-group` 저장 뷰를 찾고 `listEquipmentFacts`의 현재 소속으로 그룹 멤버를 계산한다. 선택한 그룹 구성원의 합집합을 기존 Selection과 교집합하고 Condition에서 `customGroup`을 제거한 뒤 메뉴에 전달한다. URL과 전역 Context에는 원래 그룹 id가 남는다. 그룹이 없거나 읽을 수 없거나 Scope가 맞지 않으면 id와 사유를 보여 주고 조회를 막으며, 사실 포트가 없거나 실패해도 빈 집합으로 대체하지 않는다. `customGroup`과 `membershipBasis=asOf`를 함께 둔 URL은 거부하고 Apply 초안에서는 이유와 함께 적용을 막는다. 이 축은 Condition 프리셋에 관계없이 항상 보존되며, 그룹이 없는 기존 조회에는 추가 읽기를 하지 않는다([ADR-0164](https://github.com/hjung3113/analytics-platform/blob/main/docs/adr/0164-target-picker-dialog-and-custom-groups.md), §21).

**페이지 조건 codec (Candidate, #2337; API 이름 Candidate):** `@ap/kernel`의 `decodePageConditions`/`encodePageConditions`는 §5의 선언 키만 해석한다. 부재는 제약 없음이며 select의 선언 기본값도 URL에 자동 삽입하지 않는다. select/search는 단일 pair, multi·묶음 목록·tree는 값마다 하나의 pair를 쓰고 순서를 유지한다. 명시적 빈 선택은 예약 토큰 `~none` 하나다. 실제 값의 첫 글자가 `~`면 `~`를 하나 더 붙여 쓴다(`~none` 값 → `~~none`). 다른 값과 `~none`을 섞거나 이스케이프하지 않은 다른 `~` 토큰을 쓰면 오류다.

range는 `min..max`로 쓴다. 한쪽 경계는 비울 수 있으나 둘 다 비울 수 없고, 숫자는 유한수이며 min ≤ max다. date는 §6.3의 `YYYY-MM-DDTHH:mm:ss` wall-clock 문자열을 각 from/to 키에 쓰며 시간대 변환을 하지 않는다. 양쪽이 있으면 from < to다. 잘못된 달력·숫자·역전·단일 키 반복·빈 문자열은 거부하며 추정·보정하지 않는다. codec은 오류 범주의 값을 반환하지 않고 `issues`에 key·categoryId·reason을 반환한다. 원래 pairs는 변경하지 않는다. 인코더는 오류가 있으면 `PageConditionError`로 거부하고 Apply 초안 검증도 같은 판정을 쓴다.

옵션에 없는 문법상 유효한 id는 그대로 보존한다(ADR-0059 결정 2). 서버가 유효성·권한을 최종 판정하며 표시 문구는 UI가 맡는다. `PAGE_CONDITION_LIMITS`는 표 필터의 `FILTER_PARAM_LIMITS`와 같은 예산을 사용한다: 범주당 모든 목록을 합쳐 최대 50값, 메뉴의 선언 키 전체는 `URLSearchParams`의 `<key>=<value>&` 합계 최대 2400자다. 초과는 사유와 함께 거부하며 자르지 않는다. `hiddenPageKeys`는 기존 숨김·공유·저장 규칙을 그대로 따른다.

`derivePageConditionExtension`/`summarizePageConditions`는 렌더링 없는 순수 함수다. 선언된 키의 `pageSummary`·`appliedPageSummary`·`issues`·임의 후보의 `historyPageSummary`는 SDK가 소유하고, 그 밖의 키는 메뉴가 제공한 항목을 유지한다. 초안·적용값·이력 후보를 각각 해석하며 로드되지 않은 옵션이나 알 수 없는 id 때문에 값을 버리지 않는다. 비동기 옵션 조회·후보별 메타데이터 수명과 표시 연결은 S2가 소유한다.

**주소 상태 (Decided, [ADR-0180](../adr/0180-address-bar-state-id.md)).** 호스트 기본값은 `addressMode: 'v1'`이다. `'state'`를 요청해도 `addressStates`가 없으면 v1 모드로 시작한다. 호스트가 `addressStates`를 주입하고 `'state'`를 선택하면 위치 어댑터의 브라우저 경계에서 메뉴 경로를 `?s=<id>`로 표시한다. Kernel 내부, 메뉴 링크, 반환 주소, 즐겨찾기, 최근 방문과 저장된 뷰는 앱 상대 v1 주소를 사용한다. `s`는 플랫폼 예약 키로, Registry는 메뉴의 `pageKeys`·`hiddenPageKeys`·`navViews` 및 carry set 선언에서 이를 거부한다. `setPage`도 `s` 쓰기를 거부한다.

state 모드는 숨김 분리와 `apHidden` 복원을 끈다. 모든 페이지 조건을 담은 v1 주소로 ID를 계산하고, 현재 히스토리 항목에 `apAddr`를 저장한다. 사용자와 배포 단위의 로컬 캐시·쓰기 대기열은 최대 500항목·1 MiB이며 로그아웃 때 지운다. 연속 replace는 같은 항목의 마지막 주소를 저장한다. 실패한 쓰기는 간격을 두고 재시도하며 다음 로드, 네트워크 재연결, 페이지 숨김 때도 대기열 처리를 시작한다. 새로 적용한 주소의 ID가 이미 저장되어 있어도 다시 저장해 만료를 연장한다. 히스토리 읽기는 갱신 쓰기를 만들지 않는다.

`AddressStateStore`의 쓰기와 열기는 전달받은 `AbortSignal`이 취소되면 실제 요청을 중단하거나 완료하고 호출을 거부한다. 이미 취소된 신호를 받으면 요청을 시작하지 않는다. Kernel은 같은 저장소에 진행 중인 쓰기를 최대 4건으로 제한한다. 쓰기 시작 후 10초가 지나면 취소 신호를 보내고, 저장소가 신호를 무시하더라도 실제 요청이 끝날 때까지 슬롯을 유지한다. «주소 복사»는 갱신 대기 중인 주소의 새 저장 응답을 기다리고, 슬롯 대기 시간을 포함해 복사 요청 후 10초 안에 저장이 확인되지 않으면 실패한다. 복사한 주소에는 브라우저의 fragment를 붙이며, 저장을 기다리는 동안 fragment가 바뀌면 해당 복사 요청을 취소한다. Fragment는 저장 데이터와 ID 계산에서 제외한다.

열 때는 히스토리 항목, 로컬 캐시, 서버 순으로 찾는다. 서버 응답 전에는 별칭 이동, 기본값 채움, 메뉴 조회를 기다린다. 저장소의 열기 성공 값은 `{ href }`다. Kernel은 표시 경로와 저장 경로를 별칭 해석 뒤 비교하고 Registry에서 메뉴를 찾아 접근 권한을 확인한 뒤 같은 항목을 갱신한다. 메뉴가 없거나 접근할 수 없으면 저장소가 `unavailable`을 반환한 경우와 같은 처리를 한다. state 모드에서 유효한 v1 메뉴 주소를 열면 기존 항목을 `?s=` 주소로 바꾸고 fragment를 유지한다. 비어 있지 않은 쿼리에서 `v`를 생략했다면 검증 뒤 쌍의 순서를 유지하며 명시적 `v=1`을 붙인다. UTF-8 기준 64 KiB를 초과하는 주소는 주소창에 v1 주소로 남고 «주소 복사»는 그 주소를 사용한다. «현재 조건 공유»에는 §11의 기존 길이 제한과 안내를 적용한다. `/board`와 `/share/*` 등 플랫폼 화면은 주소 변환 대상에서 제외한다.

배포 하위 경로는 주입된 위치 어댑터의 브라우저 경계에서만 붙고 떼며, 앱 내부 URL·`returnTo`·저장 URL은 base 없는 앱 상대 경로다([ADR-0030](../adr/0030-location-adapter-base-path.md)).
사이드바와 플랫폼 홈의 최근 방문 및 공간의 마지막 화면을 복원할 때, 경로에 짝 없는 UTF-16 서로게이트가 있거나 퍼센트 인코딩을 해석할 수 없는 저장 주소는 메뉴 경로를 확인하기 전에 건너뛴다.

실서버 로그인 복귀 시 호스트 진입점의 `retireAddressStateSession(store, userId)`는 현재 짧은 주소에 해당하는 v1 주소에 배포 경로를 붙여 반환한다. 주소를 읽은 뒤 해당 세션의 진행 중인 쓰기를 취소하고 로컬 캐시와 쓰기 대기열을 지운다. 실서버 조립은 v1 조건을 탭에 한 번만 보관하고 로그인한 사용자가 일치할 때 복원한다. 탭 저장소에 쓸 수 없으면 안내를 확인한 뒤 조건 없이 메뉴로 돌아간다.

**메뉴 경로: 정규 경로와 옛 별칭 (Decided, 2026-10-27, [ADR-0093](../adr/0093-canonical-paths-from-space-and-menu-id.md)):** 공간에 속한 그룹의 메뉴 URL은 `/{공간 id}/{메뉴 id 슬러그}` 뒤에 manifest 경로의 `:param` 세그먼트를 순서대로 붙인 정규 경로다(슬러그: `:`→`-`, camelCase→kebab-case, 소문자; 예 `equipment-detail` → `/mars/equipment-detail/:equipmentId`, 모듈 메뉴 `eqv:topview` → `/tools/eqv-topview`).
공간 없는 그룹의 메뉴는 manifest 경로가 정규 경로이고, 플랫폼 홈은 앱이 `createRegistry({ platformHomeMenuId })`로 선언해 `registry.platformHome`으로 읽는다.
지정한 id는 등록된 공간 없는 메뉴여야 하고 정규 경로에 매개변수가 없어야 한다.
공간 없는 메뉴가 `/`를 경로 또는 별칭으로 선언하면 이 옵션이 필수지만, 지정 id가 그 메뉴일 필요는 없다.
manifest 경로가 정규 경로와 다르면 옛 별칭(`MenuMeta.aliases`)이 되고, `createRegistry`가 돌려주는 메뉴는 `path`가 정규 경로이며 `aliases`에 옛 경로가 있어 `pathFor`는 정규 경로만 만든다.
`matchRoute`는 정규 경로와 별칭을 모두 맞추고(정적 세그먼트 우선) `RouteMatch.viaAlias`로 어느 쪽인지 알린다 — `params`는 늘 정규 경로의 파라미터 이름이다.
`safeReturnTo`는 저장된 옛 문자열도 받고 원래 문자열을 돌려준다.
Registry는 중복 공간 ID와 경로 모양이 충돌하는 정규 경로·별칭을 `RegistryError`로 거부한다. 공간 ID는 Kernel 예약 루트 `board`·`share`·`api`·`auth` 또는 앱이 `createRegistry({ reservedRoots })`에 넘긴 루트와 같을 수 없다. 앱 선언의 각 루트는 ID 모양이어야 하며, 이 앱의 선언 목록은 `apps/platform-web/src/menus.ts`의 `APP_RESERVED_ROOTS`에 있다. Kernel은 앱 메뉴 루트를 알지 못하고, 선언하지 않으면 거부하지 않는다.

공간 없는 메뉴 경로·별칭이 공간 ID로 시작하는 경우와 `/board`·`/share`로 시작하는 메뉴 경로·별칭도 거부한다. 별칭은 다른 메뉴의 정규 경로를 가로챌 수 없다. `matchRoute`는 분석 보드와 공유 링크 플랫폼 화면을 메뉴로 해석하지 않는다.
허용되는 별칭 간 중첩은 정적 세그먼트가 우선한다.
**별칭 리다이렉트:** 메인 화면이 별칭(`viaAlias`)으로 열리면 Context를 해석한 직후 주소를 정규 경로로 한 번 `replace`한다(history 항목을 더하지 않고, 검색 문자열은 알 수 없는 키·`focus`·`returnTo`·v1 쿼리까지 바이트 그대로, 주소 해시도 그대로).
정규 주소로 열면 쓰지 않는다.
별칭 주소에서는 화면을 그리지 않고 조회·사용 계측(`entry`)·최근 방문·공간 마지막 화면도 기록하지 않으므로, 옛 경로로 나가는 요청은 없다.
기간·지표 버전의 기본값 채우기는 정규 주소로 옮긴 뒤 평소처럼 한 번 더 쓴다.
배포 base path는 위치 어댑터 경계에서만 붙는다(Registry·저장 URL은 앱 상대 경로).
리다이렉트는 권한·Scope를 바꾸지 않아, 열 수 없는 메뉴는 정규 주소에서 같은 거부를 보인다.
**은퇴한 메뉴 id (Decided 2026-11-16, #2330, opt-in):** 앱은 `createRegistry({ retiredMenus: [{ id, successor, page?, paths? }] })`로 더는 등록하지 않는 메뉴 id와 그 후속 메뉴를 선언한다. 생략하면 동작은 그대로다. 옛 id의 주소(선언한 `paths`와 후속 메뉴 공간 기준의 `/{공간 id}/{옛 id 슬러그}`)는 후속 메뉴의 별칭이 되어 위 별칭 리다이렉트로 열리고, `page`(후속 메뉴의 보이는 `pageKeys`만, 빈 값 불가) 프리셋은 주소에 그 키가 없을 때만 리다이렉트·`canonicalHref`에서 덧붙는다(`RouteMatch.aliasPage`, 공개 `withPagePreset(search, page)`). `registry.successorOf(id)`는 `{ menu, page, paths }`(`paths`: 옛 주소, 선언한 것 먼저) 또는 null이다. 보드 칸 안에서 옛 주소로 이동해도 같은 프리셋이 붙는다. 저장된 참조도 후속 메뉴로 읽는다: 즐겨찾기와 최근 방문(Kernel, 읽을 때 바꾸고 다음 기록 때 고쳐 쓴다. 후속 메뉴가 경로 파라미터를 요구하는데 옛 주소로 채울 수 없는 최근 방문은 버린다), 보드 칸과 그 `이전 화면`(셸, 표시 즉시 바꾸고 한 번 고쳐 쓴다. 저장 params는 그 키를 이름으로 쓰는 옛 주소를 거쳐 후속 메뉴의 파라미터 이름으로 옮긴다). 옛 id로는 계측·최근 방문·공간 마지막 화면이 기록되지 않는다(별칭 주소와 같은 규칙). `createRegistry`는 등록된 id, 중복 id, 등록되지 않았거나 은퇴한 후속 메뉴, 선언되지 않았거나 숨김(`hiddenPageKeys`)인 프리셋 키(리다이렉트는 숨김 쌍을 옮기지 않는다), 빈 값, `/`로 시작하지 않는 경로, 다른 메뉴와 모양이 겹치는 경로를 `RegistryError`로 거부한다.
**이 앱의 플랫폼 홈은 정규 `/home`이다:** 홈 메뉴가 `path: '/home'`에 `aliases: ['/']`를 선언하고 `/`는 `/home`으로 옮겨진다.
홈이 필요한 곳(홈 링크, 플랫폼 메뉴의 `홈`, 되돌아갈 곳이 없을 때의 폴백, 홈 화면의 최근 방문)은 `matchRoute('/')`가 아니라 `registry.platformHome`을 읽고, 없으면(`null`) 공간 홈 폴백으로 간다.
**`returnTo`:** 저장된·옛 형식의 `returnTo`(별칭 경로)도 돌아가기 포커스를 받는다 — `pageNavigation.requestReturn`이 두 주소를 정규 형태로 맞춰 비교하고, 저장된 값은 고쳐 쓰지 않는다(`safeReturnTo`는 원래 문자열을 돌려주고 공유·VOC 페이로드는 계속 `returnTo`를 싣지 않는다).
설문은 정규 `/survey`·`/survey/:surveyId/respond`이고 `/surveys…`는 별칭이다(기능 단독 `/surveys…` 주소와 그 파서는 이 경로가 아니라 변하지 않는다).
옛 → 정규 경로 표는 `apps/platform-web/src/__tests__/links/canonical-paths.test.ts`가 조립된 Registry로 검사한다.

**위치 어댑터와 비교:** `PlatformLocation.replace(url, { keepFragment: true })`는 같은 도착의 별칭 리다이렉트·기본값 물질화 때 현재 주소의 fragment를 보존해 한 번의 history replace로 쓴다. 옵션을 생략하거나 false이면 현재 fragment를 이어 붙이지 않는다. 입력은 base 없는 앱 상대 URL이다. `registry.canonicalHref(href)`는 pathname과 선택적인 query로 된 입력에서 매칭된 별칭만 정규 경로로 바꾸고 query를 그대로 보존한다. 정규 경로 또는 매칭되지 않은 입력은 그대로 반환한다. 비교용이며 검증이나 fragment 처리를 수행하지 않는다.

**Equipment Group / Context Capability (Decided; 공개 표현 Candidate, ADR-0059 확장 Decided·#552 1부 계약·호환 구현):** 메뉴는 Condition과 Selection의 적용/참조/미지원 범위를 선언하고 두 층을 전달·보존한다. 주입된 사용 축 전체와 소속 기준을 유지하며 다른 축으로 역추정하지 않는다. Condition만 있으면 선언한 소속 기준으로 재평가하고, 명시 Selection이 있으면 그 고정 ID 집합을 분석 대상으로 사용한다. 재평가된 Condition에서 빠졌다는 이유로 선택을 자동 교집합·확장·대체하지 않는다. 권한/Scope 검증 실패는 명시적으로 처리한다. 조건 편집 시 기존 선택의 처리 UI는 Candidate이며 조용한 선택 변경은 허용하지 않는다.

**Condition 프리셋(Decided, 2026-10-25, [ADR-0083](../adr/0083-condition-presets.md); 필드명 Candidate):** 메뉴가 `conditionPresets`(id·이름·축 id 집합 2개 이상)와 그 id를 담는 page key `conditionPreset`을 선언하면, 커널은 그 메뉴(보드 칸이면 그 칸)의 조회 투영과 조회 신원에서 Condition을 **활성 프리셋의 축만** 남긴다(남는 축이 없으면 `null`). 프리셋은 투영만 좁힌다 — 전역 Condition과 URL `equipmentGroup`, 칸 복사, 히스토리 복원은 그대로이고, 프리셋 밖 축의 값은 전역에 남아 다른 메뉴가 쓴다(조회 바가 "이 보기에서 미적용"으로 드러낸다, §11). Apply 메뉴에서 프리셋 전환은 초안 page만 바꾸므로 조회 0회이고 적용이 1회다. live 메뉴에서는 전환이 곧바로 투영을 바꾼다. **진입 규칙(2026-10-25, ADR-0083 보충):** page 값이 없으면 활성 프리셋은 현재 Condition의 비어 있지 않은 축을 모두 포함하는 **첫 선언 프리셋**이고, 그런 프리셋이 없으면 선언된 기본값이다. page 값이 있으면(알 수 없는 id는 기본값) 그것이 이긴다. 판정은 주소(전역 Condition + page)만으로 정해지므로 히스토리·새로고침에서 같다.

**`equipmentGroup` v1 호환 확장(Decided, 2026-10-21; #552 1부 계약·호환 구현):** URL 버전을 올리지 않는다. 새 표현은 배열 맵 `{"stgroup":["A"]}`이고 serializer는 배열 맵만 쓴다. v1 tag는 축 이름을 모르는 구조 규칙으로 읽는다 (2026-10-21, 코드 리뷰 C2 — SDK에 구체 축 이름을 두지 않는다는 사용자 규칙). 문자열 `axis`가 있는 객체는 v1 tag이며, 정확히 `{axis: X, id: Y}`인 문자열 쌍은 `{[X]: [Y]}`로 읽는다. `id` 없이 문자열 필드가 하나 이상 있으면 각 필드 이름을 축으로 하는 단일값 배열 맵으로 읽고, 그 밖의 tag 모양은 `invalid_condition`이다. 이 구분을 위해 축 id `axis`는 예약한다. 기존 Maker+Model 두 ID도 필드 이름에 따라 `{maker:[X], model:[Y]}`로 읽어 AND 의미를 보존한다. 단일축 소비자는 같은 한 값 조건으로 동작해야 한다. `membershipBasis=asOf`는 §6.1의 이력 지원 검증을 거치며 생략은 current다. 미주입 축은 오류로 거부하고 검증된 조회에 쓰지 않는다. 주입된 축이 대상 메뉴에서 미지원인 경우는 전체 Condition과 기준을 보존하고 미적용으로 표시한다. 보드 복사도 Condition 전체와 기준을 함께 전달하며 칸 소유권([ADR-0049](../adr/0049-analysis-context-belongs-to-a-pane.md))은 유지한다.

**대상 편집(Decided, [ADR-0164](../adr/0164-target-picker-dialog-and-custom-groups.md) 결정 1–4, 8):** live 바와 조회 바는 공정·Line·PRC 그룹·Condition·Selection 입력을 하나의 `대상` 단추와 가운데 `FacetedSetDialog`로 제공한다. 메뉴가 `apply`하는 키만 분류로 보이고 Condition 프리셋은 주입 축을 한정한다. Condition 편집이 가능할 때 첫 번째 분류는 현재 Scope에서 읽을 수 있는 커스텀 조회 그룹이며, 선택된 누락·거부·다른 Scope 그룹은 id와 사유를 표시하고 기존 선택을 보존한다. 그룹 membership은 저장 규칙과 고정 ID의 같은 helper로 계산되어 다른 분류와 같은 AND/OR·건수·좁히기 동작을 한다. 결과 표에는 편집할 수 있는 분류의 열을 분류 순서대로 모두 표시한다. `useEquipmentFacts(scopeId)`와 조회 시 그룹 전개는 세션 세대·Scope별 같은 요청 정의와 캐시를 쓴다. 커스텀 조회 그룹 목록은 세션 세대·사용자별로 조회 바·대상 선택기·동시 메뉴 조회가 진행 중인 읽기를 공유하며, 저장 결과는 선택기에 즉시 표시하고 다음 Apply는 서버에서 접근 권한을 다시 읽는다. 포트 부재·실패는 사유와 재시도를 표시하고 실제 빈 데이터로 바꾸지 않는다. 분류 선택은 규칙, 행 체크는 고정 ID다. 결과 표 머리글의 «조회된 설비 N대 전체 선택»은 조회 결과 전체를 한 번에 고정 ID로 담는다(`selectAllResults`, #3199). 조회 바의 닫힌 단추는 제약이 없으면 «설비 선택 · 전체 N대», PRC 그룹만 골랐으면 «PRC 그룹 N개», 고정 ID를 골랐으면 «고정 N대»를 표시한다. 그 밖의 규칙은 «설비 N대»에 공정·Line·PRC 그룹·Condition 등 선택한 분류별 첫 값(여러 값이면 «첫 값 외 N»)을 붙인다. 별도 지우기는 다섯 키를 함께 비운다. 조건 밖 고정 ID는 유지하고 개수를 알린다. 기존 명시적 빈 집합은 닫힌 단추에 `빈 선택`으로 남지만 대화창에서는 키 부재(전체)로 연다. 취소는 원래 값을 보존한다. 셸은 [`FacetedSetDialog`의 직접 적용 모드](components.md#platform-component)를 사용한다(#2539). Footer의 그룹 저장은 편집 가능한 분류를 `target.rule`, 체크된 행을 `target.fixed`로 저장하고 나만 또는 공유 그룹 가시성을 고른다. 저장한 그룹은 현재 초안에 선택되며 분석 Apply는 별도로 한다. 그룹을 조건으로 고른 상태에서는 규칙 저장을 막고 고정 ID 저장만 허용한다. `asOf`일 때 단추에 그 시점 소속을 붙이고 대화창에는 대수가 지금 소속 기준이며 최종 결과는 서버 판정임을 알린다. Condition·PRC 그룹이 모두 없어지면 소속 기준도 함께 지운다. URL 키·Context 필드·기존 저장 뷰 계약은 유지한다.

**옵션·Selection 평가 포트(Decided, 2026-10-21):**

- `listAxisOptions({ scopeId, axisId, query?, parents?: Record<axisId,string[]>, membershipBasis?, period?, cursor?, limit }, signal)` → `{ items: {id,label}[], nextCursor: string|null }`.
- `listAxisOptions.axisId`는 주입된 Condition 축 외에 SDK 전역 집합 키 `lineNames`·`prcGroups`도 받는다. 두 키는 도메인 축 id가 아니며 descriptor 주입이 필요 없다. 요청 Scope의 부여된 행에서만 값을 도출하고 같은 검색·페이징·커서·오류 규칙을 적용한다. 이 전역 옵션의 `parents`는 자신을 제외한 `roomNames`·`lineNames`·`prcGroups`만 받으며 키 사이는 AND, 같은 키 값은 OR다. 생략은 무제약, `[]`는 빈 옵션이다. 부여 밖 room 부모는 부여된 행과의 교집합이므로 값을 노출하지 않는다.
- `searchEquipment({ scopeId, roomNames, lineNames, prcGroups, condition, membershipBasis, period?, query?, cursor?, limit }, signal)` → `{ items: EquipmentSummary[], nextCursor: string|null, total? }`. `EquipmentSummary`는 `{equipmentId,room,axes:Record<axisId,string[]>}`다. `axes`에는 서버가 정한 분류 축과 별도로 `lineNames`·`prcGroups` 키의 소속 배열을 포함한다(Condition descriptor와 독립). `total` 부재는 0이 아니다. 세 집합 키의 `null`(무제약)과 `[]`(명시적 공집합)를 유지한다. 검색은 ID/표시명에 대소문자 무관 부분 일치를 적용한다.
- 선택 포트 `listEquipmentFacts({ scopeId }, signal)` → `EquipmentFacts = { items: EquipmentSummary[], version: string }`는 Scope와 room grant 안의 설비 전부를 한 번에 준다([ADR-0164](../adr/0164-target-picker-dialog-and-custom-groups.md) 결정 5). 권한 밖 설비는 행 자체가 없고 지금 소속만 담으며, `axes`의 서버 소유 `lineNames`·`prcGroups`도 그대로 포함한다. 데이터·권한 변경에 따라 `version`이 바뀐다. 브라우저가 이 행으로 값별 대수·결과·검색을 계산하되 분석 질의의 권한·대상 최종 판정은 서버가 맡는다. 미구현 호스트는 메서드를 생략할 수 있고 Kernel은 빈 성공으로 대신하지 않고 오류·재시도를 보인다. `useEquipmentFacts(scopeId)`는 기존 요청 엔진에서 세션 세대·Scope별 요청을 공유하고 답을 `[scopeId, version]`으로 보관하며, Scope 전환은 이전 요청을 중단하고 늦은 답을 버린다.
- `resolveSelection({scopeId,ids},signal)` → `{items:({id,status:'ok',summary:EquipmentSummary}|{id,status:'forbidden'|'not_found'})[]}`. 입력의 첫 출현 순서로 중복을 제거한다. 같은 Site의 부여 안 된 room ID는 forbidden(제출 ID·상태만), 다른 Site에만 있는 ID와 없는 ID는 모두 not_found다. 검색 페이지 밖 선택을 삭제·대체하지 않는다. 선택 확인은 분석 허가가 아니며 최종 분석 판정은 **Scope → room grant → Condition → Selection** 순서다.
- 옵션·검색·ID 해석 세 포트는 인증된 세션과 해당 Scope·room 부여만 필요하며 특정 메뉴 권한을 요구하지 않는다. 매 페이지·해석 요청에서 다시 검사한다. 모르는 Scope는 unknown_scope, 부여 없는 Scope는 scope_forbidden, 명시적 room 필터에 부여 밖 값이 있으면 요청 전체가 room_forbidden으로 거부된다. 옵션·표시명·축·커서·total은 부여된 행에서만 도출한다.
- 비 envelope 비동기 포트다. 성공한 빈 페이지는 `{items:[],nextCursor:null}`이고 ID별 판정은 성공 데이터다. 실패는 세 갈래 규칙의 원본인 [실서버 체크리스트 §2](../integration/real-server-checklist.md#2-platformadapter-메서드별로-지킬-것)를 따른다 — 판정 코드 목록 원본은 `@ap/contracts`의 `PORT_ERROR_CODES`이고 판별은 `isPortError`다([ADR-0074](../adr/0074-port-failures-three-surfaces-structural-port-error.md)).
- 페이지 포트의 limit는 유한 정수만 받고 서버가 1–200으로 제한한다. ID의 결정적 문자열 순서로 자른다(mock: UTF-16 사전식). 커서는 opaque이며 포트·정규화한 입력(커서·limit 제외)·Scope·세션/권한 세대에 묶인다. 입력/세션 불일치·잘못된 커서는 invalid_cursor다. mock은 서버에 보관한 토큰+마지막 ID의 keyset이며 만료 없음, limit 변경 가능이다. 페이지 사이 앞쪽 삭제·삽입에 offset을 쓰지 않아 기존 남은 행을 건너뛰거나 앞서 반환한 ID를 반복하지 않는다. 경계 앞에 새로 삽입/재분류된 행은 새 검색에서 보인다. 실서버는 이 보장을 유지하는 keyset/스냅샷 또는 명시적 실패·재시작 정책과 데이터 버전/만료를 정해야 한다.
- asOf에는 정확한 wall-clock YYYY-MM-DDTHH:mm:ss, 실재 달력 값, from < to인 완전한 period가 필요하다. 의미는 반개방 [from,to) 기간 중 소속된 적이 있는 값의 합집합이며 다중축 AND와 부모도 기간 중 소속 합집합에 적용한다. 옵션은 대상과 제공한 모든 부모의 이력을 요구한다. 현재 모드의 유효한 선택적 period는 검증 후 소속 평가에서 무시한다. mock은 이력 가능 descriptor의 현재 소속으로만 대신 평가하며 이력 없는 대상/부모/Condition과 PRC-only asOf는 membership_basis_unsupported로 거부한다. **실제 이력 평가는 미구현**이며 실제 원천 연결 때 기간 중 소속 변경을 검증하고 다시 연다.
- mock descriptor는 서버 소유 `createMockAdapter({equipmentAxes?})`로 받는다(기본값은 mock 소유). 주입 축 id와 예약 전역 키 `roomNames`만 dependsOn의 부모로 쓸 수 있다. `roomNames`는 루트이며 `parents.roomNames`는 각 행의 공정과 대조한다. Condition 옵션은 dependsOn의 모든 상위 축만 parents에 허용하고 미등록 축·무관한 부모는 거부한다. 부모 생략은 무제약, 부모의 []는 빈 옵션이다. 다단계 부모는 AND로 좁히며 기존 선택을 지우지 않는다. Condition은 서버 descriptor의 축만 허용한다.
- Kernel useAxisOptions·useEquipmentSearch는 기본 pageSize 50, `status/items/error/retry/hasMore/loadMore/loadingMore/loadMoreError/total?`을 제공한다. 가장 가까운 화면의 **보존된 global**을 쓰며 context는 전체 PortContext 스냅샷으로만 덮어쓴다(부분 병합/다른 Scope 허용 없음). 활성화·동일 세션의 Scope 검증·유효 Context·asOf period 준비 전에는 요청하지 않는다. 다른 Scope override는 scope_forbidden 오류, disabled는 idle과 빈 결과다. 입력 변경 프레임에 이전 데이터를 숨기고 요청을 abort하며 늦은 응답을 버린다.
- useResolvedSelection(ids,{enabled?,scopeId?})은 `status/byId/summaries/error/retry`를 주며 Condition/기간/검색 페이지와 독립이다. 전송 실패를 ID별 not_found로 위장하지 않는다. `PortFailure={code:PortErrorCode|null,message,retryable}`에서 전송 실패는 재시도 가능, 판정 실패는 invalid_cursor만 재시도 가능이다. 페이지 실패는 앞 페이지를 유지하고 실패 커서를 재시도한다. invalid_cursor 재시도는 이전 페이지를 지우고 첫 페이지부터 시작한다. loadMore는 single-flight이고 페이지 중복 ID는 합친다.
- 메모리 캐시는 PlatformProvider의 어댑터·세션·revision 세대 안에서 **화면 소유자 + 포트 + 정규화한 모든 유효 입력**을 키로 쓴다. 소유자마다 비구독 항목은 최근 사용 순서(구독 해제·ensure 시 갱신)로 최대 50개를 보관하고 초과분은 오래된 순으로 버린다. 구독 중인 항목은 퇴출하지 않는다(가역적인 메모리 예산 선택). main은 라우트 변경에도 유지하고 각 paneId는 독립이며 선택 칸의 context-bar Provider는 같은 소유자를 공유한다. 칸 제거 시 캐시를 버리고 재사용은 새로 시작한다. 세션/권한/마스터 subscribe 변경이나 어댑터 교체 시 전체 캐시를 무효화한다. 페이지 커서는 base 입력 항목 곁에 따로 둔다.
- contextOptions·evaluateSelection은 deprecated 호환 포트로 유지한다. 셸 바와 모든 소비자가 새 포트로 전환하고 호환 검증을 마친 뒤 제거를 다시 연다.

기존 `equipmentIds` 목록 필터와 `selectedEquipmentIds`는 같은 EquipmentID 명시 집합을 나타내는 공개 표현이다. 새 이름은 Selection의 역할을 드러내는 후보이며 두 개의 독립 필터가 아니다. 기존 이름의 동등 별칭/버전 이행은 아래 `v` 규칙으로 등록한다. 동시 입력은 후보 스키마에서 거부하여 우선순위 추정을 피한다. 상세의 단일 `equipment_id`도 **같은 식별자 개념**이며, 집합 조회와 목적지 객체 ID라는 사용 역할만 다르다.

**분석으로 돌아가기 (Decided):** 상세/드릴인 진입 직전의 분석 Context(Condition·Selection·미적용 값 포함)를 그대로 복원한다. 목록 `equipmentIds=[A,B]`에서 목적지 객체 C를 보았어도 복귀는 `[A,B]`이며 C를 합치거나 C 하나로 바꾸지 않는다. 상세에서 본 객체나 상세의 변경된 조건으로 출발 Context를 덮어쓰지 않는다. 복귀 시 권한·Scope는 재검증하며 실패해도 원래 선택을 조용히 축소하지 않는다. 복원은 원래 조건의 복원이지 live Condition 결과나 계산 숫자의 동결이 아니다. 출발 페이지의 등록된 URL 상태도 보존하되 로컬 줌/brush의 복원 보장은 추가하지 않는다. 상세에서 사용자가 전역 Context를 바꾼 뒤 복귀하면 출발 Context로 돌아가며, 되돌린 Context 항목을 화면에 알린다(조용히 되돌리지 않는다). 되돌린 항목에는 Scope도 포함한다. 상세에서 바꾼 Context를 유지한 채 이동하는 길은 메뉴 위치(breadcrumb·사이드바)다.

**`returnTo`(page key; 메커니즘 Decided, 필드명 Candidate):** 상세 목적지 메뉴는 `pageKeys`에 `returnTo`를 선언해 출발 화면의 전체 URL을 받는다. 값은 앱 내 상대경로여야 하며(`//`·`\`·`#`·제어문자·경로 안 `:`은 거부, 절대 URL은 항상 거부) 등록된 비상세 메뉴 경로로 매칭되고 그 메뉴의 `pageKeys`로 파싱될 때만 채택한다. 아니면 `parent` 메뉴(없으면 홈)로 복귀한다. 채택한 `returnTo`는 복귀 **대상**만 정한다. 출처 메뉴 이름을 보일 근거(`ReturnOrigin.recorded`)는 Kernel이 그 출발 주소에서 실제로 이동한 히스토리 항목에만 메모리로 남고 URL·`history.state`에는 없다([§22](cross-menu-links.md#22-cross-menu-context-link), #2866).

**URL vs 세션/최근방문 우선순위, 누락값 (Decided):** URL에 있는 키는 항상 이긴다. URL에 없는 키를 세션/최근방문으로 채우지 않는다(세션은 제안값일 뿐이며, 적용하는 순간 URL에 기록한다). 키 부재는 공개 스키마가 정의한 "선택 없음 / 기본 의미 / 필수 누락" 중 하나로만 해석하고, 필수값을 임의 Scope나 떠다니는 최신 지표 버전으로 대체하지 않는다. 시간을 요구하는 메뉴에서 기간 양쪽이 모두 없으면 기본 구간이 정의·검증 가능할 때만 절대 `from`/`to`를 URL에 물질화하고(불가하면 기간 선택 요구), **한쪽만 있으면 형식 오류로 거부한다**(보정하지 않음). 상대적인 "최근 기간"이 물질화되기 전의 URL은 시점 의존 진입점이며 재현 가능한 분석 링크가 아니다.

**Apply 모드 URL 소유 예외(Decided, ADR-0061):** URL(보드에서는 칸 주소)은 적용한 global/page만 소유하고 초안은 소유하지 않는다. live 메뉴와 기본값 자동 적용 메뉴는 §6.3의 기본 기간을 URL에 물질화한다. 수동 Apply 메뉴는 초안에서 시작한다. 날짜 편집을 적용하기 전까지 기존 링크의 시각 경계를 유지한다. 명시적 유효 기간과 필수값이 있는 deep link·Back/Forward·저장된 칸은 세션의 과거 실행 여부와 무관하게 같은 조건을 실행한다. 초안 복원(#554)은 이 주소 복원과 다르며 자동 실행하지 않는다. 기존 링크·드릴·returnTo와 setGlobal·setPage는 적용된 값과 주소만 사용한다.

**URL 계약 버전 `v` (Decided):** 양의 정수 query `v`, 생략은 `v=1`로 해석한다. 인바운드 URL은 그 버전 디코더로만 해석하며 북마크의 `v`를 자동으로 최신으로 rewrite하지 않는다(조회 신원을 바꾸지 않기 위함). helper가 **새로** 만드는 정규 URL은 동등 요청을 새 버전으로 표현할 수 있는지 검증한 뒤에만 현재 `v`를 명시하고, 불가능하면 지원 중인 원래 버전을 보존하거나 전환 불가를 알린다. 미지원 `v`(미래 또는 sunset 이후)는 부분 추측 없이 전체 거부한다. `v`는 `metricVersion`·DB 마이그레이션·메뉴 구현 버전과 별개다. 같은 `v` 안에서 등록된 의미-동등 별칭만 허용하고, 별칭으로 기존 값의 의미를 바꾸지 않는다. sunset 날짜/기간은 별도 공지·정책으로 정하며 이 결정에 포함하지 않는다.

**잘못된 값 / 미등록 키 / 미지원 Context (Decided):** 등록된 키의 형식 오류(잘못된 날짜, `Z` 접미사, 빈 필수 ID, 잘못된 `v`, 한쪽만 있는 `from`/`to` 등)는 조회를 거부하고 명시적 오류를 표시하며 clamp/보정하지 않는다. 유효한 형식이지만 없거나 권한 없는 객체는 자동 대체하지 않는다. **등록된** 전역 Context가 대상 메뉴에서 미지원이면 URL에 남기고 미적용으로 표시하며, 지원 메뉴로 복귀하면 재검증 후 적용한다. **미등록** 키도 현재 URL에는 남기되 검증된 조회조건으로 넘기지 않고 전역 Context로 승격하지 않는다. 새 키가 조회 의미를 필수로 바꾸면 `v` breaking change로 처리한다.

**뒤로가기 복원 범위와 셸 내비게이션 (Decided):** 플랫폼이 보장하는 복원 범위는 **URL이 소유한 상태**(전역 Context + 그 페이지가 URL에 쓰기로 한 탭/뷰 id와 분석 선택 + 선언됐지만 미적용인 등록 Context + §6.1 공집합 표식)로 한정한다. 줌·출력 미선언 브러시·시리즈 가시성은 로컬 상태다. **셸의 사이드바/메뉴 레지스트리를 통한 메뉴 전환도 Context Link helper와 같은 규칙을 따른다**: 전달 집합은 등록된 전역 Context뿐이며 대상의 지원 여부와 무관하게 보존한다. 적용은 대상이 지원하고 검증한 값에만 한다. page-owned 상태와 미등록 키는 자동 복사하지 않는다. 예외 하나(#1099b, [ADR-0081](../adr/0081-feedbackops-operator-screens-platform-frame.md) 결정 4의 일부를 대체 — 공간 `SpaceDef.carriedPageKeys` 제거): 앱이 `createRegistry({ carrySets })`로 선언한 carry set(`{ id, pageKeys }`)에 메뉴가 `MenuMeta.carrySet`으로 속하면, **같은 set의 메뉴 사이**에서만(공간이 달라도, 공간 밖 전역 메뉴여도) set의 키 전부를 현재 URL 값 그대로 대상에 싣는다(교집합 없음: 소속 메뉴는 모든 키를 `pageKeys`로 선언해야 한다. `linkTo`의 `page`에 명시한 값이 우선하고 `null`은 뺀다. 알 수 없는·중복 set id, 전역 키와 겹치거나 set 안에서 두 번 나온 키, 키를 선언하지 않은 소속 메뉴, set 키를 쓰는 `navViews` 프리셋은 `createRegistry`가 거부한다. 서로 다른 set이 같은 키 이름을 쓸 수 있고 전달 여부는 set 정체성이 정한다). 공간 진입·마지막 화면 복원·사이드바와 플랫폼 홈의 최근 방문 링크·전환기·홈·즐겨찾기는 set 상태를 빌리지 않고 깨끗하게 시작한다(Kernel 내부 해석; 공개 `LinkOptions` 필드 없음. 마지막 화면 복원과 사이드바·플랫폼 홈의 최근 방문 링크는 같은 규칙으로 지금 전역 Context를 싣고 그 대상 자신의 저장된 page 값만 되살리며, 저장된 전역 Context·carry set 키·`returnTo`·`expand`는 되살리지 않는다. Scope가 다르면 기존 `withoutSiteBound` 규칙을 따른다 — #3504). 사이드바와 플랫폼 홈은 Kernel의 `useRecentLinks()`로 본 화면의 최근 방문 링크를 받는다. 칸(§6.5)과 빌려준 패널의 원본 컴포넌트에서 호출하면 렌더가 바뀌어도 같은 빈 배열을 반환한다. Kernel은 권한이나 주소 검사에서 거부된 방문을 목록에서 뺀다. helper는 **보존할 Context**와 **적용할 Context**를 구분해야 하며, "지원 키만 골라 쓴다"는 동작이 URL에서 나머지를 지운다는 뜻이면 안 된다(보존 약속과 충돌). **Context 변경 시 초기화할 page 키 (Candidate 필드명 `contextResetKeys`, #45):** 결과 집합에 묶인 page 키(표 페이지 번호, 선택 구간 등)는 메뉴 manifest가 `pageKeys`의 부분집합으로 선언하고, Kernel이 사용자의 전역 Context 변경(`setGlobal`·초기화)과 **같은 내비게이션 안에서** 지운다. 뒤로/앞으로 가기와 URL 진입은 아무 키도 지우지 않는다(복원은 정확해야 한다). 페이지가 Context 변경을 감지해 뒤따르는 replace로 지우는 방식은 뒤로가기에서도 발동해 복원을 깨므로 쓰지 않는다.

**연속 주소 쓰기 (#2821):** 같은 이벤트의 `setPage`·`setGlobal`은 직전 쓰기의 결과에 이어서 적용한다. 본 화면은 실제로 기록된 주소를, 보드 칸은 현재 렌더된 pathname에 마지막으로 제안한 주소를 기준으로 삼는다. 부모가 다른 pathname을 렌더하면 그때 새 화면으로 전환한다. 칸의 제안은 부모가 반영할 때까지 같은 값으로 다시 보낼 수 있다. 현재 pathname과 다른 화면에서 들어온 쓰기는 무시한다.

**쓰기가 닿은 뒤의 화면 동작 (#3763):** `setPage(patch, { onWritten })`의 `onWritten`은 그 쓰기가 주소에 닿을 때 한 번 돈다: 막힘 없는 쓰기는 바로, 이동 가드가 보류한 쓰기는 확인 뒤에. «머무르기»로 막힌 쓰기, 보류 중이라 버려진 다른 쓰기, 거절된 쓰기, 바꿀 것이 없는 쓰기에서는 돌지 않는다. 보드 칸은 부모에게 제안을 보낸 뒤 돈다. 화면은 이동이 하는 일(패널 닫기, 다음 패널 열기, 포커스 복귀 대상)을 주소 값이 아니라 그 쓰기에 묶는다: 같은 주소로 가는 다른 이동이 막힌 이동의 동작을 이어받지 않는다.

**플랫폼 표현 키 `expand` (Decided, [ADR-0126](../adr/0126-detail-panel-content-region-expansion.md), #1459):** `expand=1`은 상세 패널 크게 보기이며 메뉴 page key가 아니다. `page`·`pageParam(s)`·`extras`·`setPage`·조회 초안 신원·저장된 뷰 및 수정 판정·조회 이력의 정규 query·공유 링크·VOC 화면 정보·`resolveLink`에 들어가지 않는다. Registry는 `pageKeys`·`hiddenPageKeys`·carry set·`navViews`에서 `expand` 선언을 거부하고 `setPage` 쓰기도 거부한다. 호스트 전용 `detailExpanded`·`setDetailExpanded(on)`만 읽고 쓰며 `MenuPlatform`에는 없다. 쓰기는 항상 `replace`다. 같은 화면의 `setPage`·`setGlobal`·초기화·기간 materialize·조회 적용은 유지하고, 메뉴 간 이동·복귀 출발 주소·공간 진입/복원·즐겨찾기·최근/공간 마지막 주소에는 전달하지 않는다. 셸은 크게 열린 표면이 닫힐 때만 키를 지운다(open → closed). 초기 빈 슬롯의 남은 키는 무시하되 지우지 않아 늦게 등록되는 상세도 복원한다. `/board`와 보드 칸 소유 상세는 메모리에만 두고 주소·칸 query·보드 저장소에 쓰지 않는다. 배치·Escape·포커스는 [§13](components.md#detaildrawer--docked-shell-slot-decided-adr-0013)이 소유한다.

**이동 가드 (Decided 2026-11-06, [ADR-0115](../adr/0115-kernel-navigation-guard-for-unsaved-edits.md), #1388):** 메뉴가 루트 `useUnsavedGuard(dirty, { message?, leaves?, onDiscard? })`로 미저장 변경을 선언한 동안(언마운트·`dirty=false`면 해제) Kernel은 **메뉴를 떠나는 이동**(목적지 pathname이 현재와 다름; `leaves: 'address'`면 주소 전체; `leaves: { pageKeys: [...] }`면 pathname과 거기 적은 page 키의 값 목록(같은 키가 여러 번이면 순서까지)이 바뀐 이동만이고 다른 키 변경은 묻지 않는다. 빈 목록은 기본 `'path'`와 같다. v1 모드에서는 주소에서 분리된 `hiddenPageKeys`를 비교하지 않고, state 모드에서는 논리 v1 주소의 page key 값을 비교하므로 `hiddenPageKeys`로 선언한 키도 포함한다)을 쓰기 전에 보류하고, `navigate`·링크는 `false`를 돌려준다(보류 중에는 다른 떠나는 이동도 `false`). 확인 대화상자는 셸이 호스트 훅 `useLeaveRequest()`로 그리며 Kernel은 headless다. 기본 버튼은 `머무르기`(기본 포커스)·`변경 버리고 이동`이고 「이동하면 변경이 사라집니다.」를 표시한다. [FormSurface](components.md#formsurface)가 요청한 가드는 «작성 중인 내용을 버릴까요?»와 «계속 작성»(기본 포커스)·«버리기»를 쓴다. 메뉴 `message`는 상세를 더한다. 확인하면 이동을 막은 등록의 `onDiscard`가 한 번씩 돌고 같은 `via`·`focus`로 이동이 한 번 다시 일어난다. **절대 보류하지 않는 것:** 같은 pathname 쓰기(`setPage`·`setGlobal`·드릴; 기본 `'path'`에서. `'address'`나 `{ pageKeys }`는 자기가 보는 주소 변경이 있는 push를 보류하고 같은 판정이 뒤로/앞으로에도 쓰인다), 모든 `replace`, 도착 재작성(별칭·숨은 키·기간 materialize), Scope 변경, 세션 만료·강제 이동. 위 `replace` 규칙의 유일한 예외로, 호스트가 `navigate(href, { replace: true, guard: true })`로 표시한 `replace`는 push와 같이 보류한다(#2061): 셸의 보드 열기·최소화된 보드 복원·창 `최대화`·`분석 보드에 열기…` 확인처럼 메뉴 화면을 내리는 보드 전환([ADR-0087](../adr/0087-board-minimize-restore-history.md))이 쓰며, 본 화면으로 돌아가는 최소화·`창으로 보기`·닫기는 쓰지 않는다. `guard`는 `HostPlatform.navigate`에만 있고 `MenuPlatform`에는 없으며, 주지 않으면 동작은 그대로다. **뒤로/앞으로:** Kernel이 쓴 history entry는 `history.state.apIdx`(스택 위치)를 갖고, 막으면 `history.go(-delta)` 한 번으로 정확히 되돌린 뒤 묻는다(entry를 더하지 않으므로 복원은 그대로 정확하고 Forward가 유지된다). 확인하면 `history.go(delta)`로 일반 이동처럼 도착한다. 되돌릴 수 없으면(번호 없는 entry·번호 구간이 다른 entry, `go`가 없는 boundary, history 호출 오류·호출 제한) 이동을 통과시키고 `reportError`(식별 필드만)로 알린다. 번호 없는 entry 뒤의 Kernel push는 항상 새 번호 구간을 연다. 확인 뒤 `go(delta)`가 던지면 목적지를 push하되 일반 Back 도착과 같이 숨은 쌍·`page` 포커스·도착 신호를 유지한다. 새로고침·탭 닫기는 dirty 등록이 있는 동안 `beforeunload` 하나로 브라우저 기본 대화상자만 보인다. 보드 칸 안의 등록은 새로고침·탭 닫기만 보호하며, 칸 안 이동과 본 화면 이동은 보류하지 않고 그 이동의 확인으로 칸의 `onDiscard`를 실행하지 않는다.

세션 변경은 화면을 다시 마운트한다(#2075). 같은 이름의 둘을 섞지 않는다: Kernel의 `useSessionDraft`는 재마운트 사이의 메모리 초안이고, 기능 화면의 `useFormDraftAcrossExpiry`(`packages/feature/screens`, #1887)는 세션 만료로 트리가 내려갈 때 `sessionStorage`에 30분 남기는 다른 장치이며 시그니처도 다르다(#2230). 메뉴가 `useSessionDraft(key, initial, { ready })`를 선택해서 쓰면 같은 사용자의 저장하지 않은 입력만 이 재마운트 뒤에 복원한다. 메모리에만 두므로 새로고침·탭 닫기에는 사라지고, 사용자 ID가 바뀌면 버린다. 새 세션의 메뉴 권한으로 화면이 다시 마운트되고 메뉴가 항목 접근 재조회 성공을 `ready: true`로 알린 뒤에만 입력을 보여준다. 일반 이동·닫기로 언마운트하거나 저장 성공 뒤 `discard()`를 부르면 지운다.

**드릴다운 단계 (Decided, [ADR-0025](../adr/0025-drilldown-level-page-keys-path-bar-layout.md); 필드명 Candidate):** 화면 안에서 단계별로 좁혀 들어가는 메뉴는 manifest `drill.levels`에 단계 순서(page key와 표시 이름)를 선언한다. Registry는 드릴 단계 키가 메뉴의 `pageKeys`나 `contextResetKeys` 중 어느 하나에라도 빠져 있으면 오류를 던진다. 단계는 1개 이상이며 같은 키를 두 번 선언하지 않고, 상한 없이 메뉴가 선언한다([ADR-0063](../adr/0063-consumer-owned-chart-pieces-and-unbounded-drill.md)). 단계 값은 page 소유 ID·마스터 값이며 전역 Context로 승격하지 않는다(공정으로 들어가도 Context 바의 room_name은 그대로다). 앞 단계 키 없이 뒤 단계 키만 있는 URL은 형식 오류로 거부하고 조회하지 않는다. 조회 차단은 Kernel이 화면의 조회 게이트(`queryPolicy.drillGap`)로 한 번 집행하므로 `useMenuQuery`·`useMenuFetch`·모듈 `host.query`가 함께 닫히고, 메뉴가 따로 막지 않는다. 형식이 맞지만 지금 범위의 결과에 없는 값은 그 단계에서 거부를 보이고 다른 값으로 바꾸지 않는다. 새 단계 진입·앞 단계로 올라가기·같은 단계의 다른 값으로 바꾸기는 history push이며, 바꾼 단계 뒤의 키를 같은 내비게이션에서 지운다. 사용자의 전역 Context 변경은 위 `contextResetKeys` 규칙으로 단계 키를 모두 지우고, 뒤로/앞으로 가기와 URL 진입은 지우지 않는다. manifest `drill.resetKeys`(필드명 Candidate)는 단계에 묶인 다른 page key(예: 고른 행)를 적는다. Kernel `setPage`가 단계 키의 값을 바꾸는 쓰기(`useDrill`의 `enter`·`goTo`, 경로 바의 올라가기, 단계 키를 직접 쓰는 메뉴)를 받으면 `resetKeys`를 같은 쓰기에서 함께 지운다(history 항목 하나, `contextResetKeys`가 Context 변경에서 하는 일을 단계 이동에서 한다). 같은 쓰기가 reset 키 값을 직접 주면 그 값이 이기고, 단계 값과 기준이 그대로인 쓰기(같은 단계 다시 진입, 현재 깊이로 `goTo`)는 아무것도 지우지 않는다. Registry는 각 항목이 선언된 `pageKeys`이고 단계 키·`returnTo`가 아니며 중복이 없는지 검사한다(`contextResetKeys`일 필요는 없다). 뒤로/앞으로·URL 진입·`setGlobal`은 이 규칙을 적용하지 않아 복원된 항목은 정확하다. 초안 쓰기(`setDraftPage`)는 적용하지 않는다 — 드릴은 초안이 아니라 주소를 `setPage`로 쓴다. 단계 안의 다른 page key(정렬·축 등)의 기록 방식은 이 계약이 바꾸지 않는다. 화면 모양은 §12.7, 다른 메뉴로 넘어갔다 돌아오는 복귀는 §22.

**드릴의 대안 나누기 기준 (Decided, [ADR-0178](../adr/0178-drill-alternative-basis.md)).** 기본 기준은 `basisKey`가 없는 주소다. 대안을 고르면 단계 값과 그 기준 id를 한 번에 push한다. 기준만 달라져도 다른 드릴 상태이며 뒤 단계의 값·기준과 `drill.resetKeys`를 같은 쓰기에서 지운다. `useDrill().enter(key, value)`는 형제 값 교체 시 기준을 보존하고, `{ basis: undefined }`를 넘기면 기본 기준을 적용한다. `goTo`는 내려놓는 단계의 값과 기준을 함께 지우고, 전역 Context 변경도 등록한 두 키를 지운다. 단계 값 없이 기준 키만 있으면 앞 단계가 비어 있는 URL과 같은 형식 오류다.

`drillEntryPage(platform, key, value, { basis })`는 탐색 없이 `enter`가 기록할 페이지 값 쌍을 계산한다. 차트·다음 분석 행·선택 칩은 후보별로 단계 값과 기준을 반영하고 뒤 단계와 초기화 키를 정리한 이 값으로 `isBasisAvailable`을 평가한다.

선언 순서대로 첫 오류를 판정한다. 단계 형식이 맞아도 명시한 기준이 선언에 없거나 `drill.isBasisAvailable(levelKey, basisId, context, can, page)`이 거부하면 해당 단계와 그 뒤의 값·기준 및 `drill.resetKeys`를 지워 history를 replace한다. 거부된 단계의 조회는 닫고 `useDrill().rejectedBasis`는 단계 키만 전한다. 복구한 주소가 비어도 개인 기본 뷰는 최초 주소로 적용 여부를 판단한다. `basisKey`를 선언한 메뉴는 최근 조회 조건을 복원·적용·기록할 때도 드릴을 검증한다. 기준 키가 없는 메뉴는 단계 사이가 비어 있어도 최근 조건 복원, 적용 주소 쓰기와 기록을 허용한다. 단계 사이가 빈 주소의 분석 조회는 화면에서 차단한다. 서버는 모든 요청에서 별도로 권한과 Scope를 확인한다.

단계에 의존하는 조회는 단계 값과 기준을 입력에 함께 넣어 기준만 바뀐 조회도 구분한다. 분석 선택의 드릴 주소에도 둘을 함께 넣는다.

**드릴 단계 값 표시명 (Decided, #2700).** 단계의 선택 함수 `DrillLevel.valueLabel(value, lang)`은 현재 언어의 값 표시명을 돌려준다. `useDrill()`의 `levels`·`trail`·`invalid`와 복귀 경로는 표시명을 `valueLabel`로 전하며, `value`는 URL·조회·단계 이동에 쓰는 원래 값이다. 함수가 없으면 원래 값을 그대로 표시하고, 함수가 빈 문자열을 돌려주거나 예외가 나도 원래 값을 표시한다. 함수가 빈 문자열을 돌려주거나 예외를 던지면 개발 모드에서 단계 키와 값을 담은 경고를 한 번 낸다(운영 빌드는 경고 없음, #2714).

**복수 Scope와 시간 계약이 해결되기 전 허용할 조회 범위 (Decided):** §6.2의 `scopeId` 단일 원칙과 §6.3의 시간역 병합 가드로 닫힌다. TZ 매핑이 끝날 때까지 분석을 전면 금지하지는 않는다(단일 설비 naive 조회는 계속 허용). 프로토타입에서 무제한 조회를 허용하는 것은 거부한다.

완성된 URL API나 프로토타입 검증을 이 결정만으로 주장하지 않는다 — 구현·필드명 확정은 별도다.

### 6.5 분석 Context의 범위 — 칸 (Decided, [ADR-0049](../adr/0049-analysis-context-belongs-to-a-pane.md))

이 절의 "전역 Context"는 **현재 칸의 분석 Context**를 뜻한다. 본 화면은 칸이 하나뿐인 경우이고, 분석 보드([16](../design/analysis-board.md))는 칸마다 분석 Context를 하나씩 가진다. 구현은 #421 — #496(Kernel 칸 Context), #497(보드 화면), #498(메뉴 보드 지원)로 끝났다(v0.14.0).

- **값의 위치:** 본 화면의 칸은 §6.1–6.4대로 URL이 소유한다. 보드의 칸은 보드 상태가 소유하고 URL에 쓰지 않는다. 메뉴는 어느 쪽인지 모르고 Kernel 훅으로만 읽고 쓴다. 메뉴·모듈 코드는 URL을 직접 읽거나 쓰지 않는다.
- **시작과 독립:** 새 칸은 공용 원본 검사([분석 보드 §5](../design/analysis-board.md#5-조건-모델-decided))를 통과한 분석 Context를 복사해 시작한다. `분석 보드에 열기`는 누른 화면, 보드에서 바로 넣기는 최근 방문한 본 화면을 원본으로 삼는다. 그 뒤로 칸끼리, 그리고 본 화면과 연결이 없다. 일괄로 맞추는 것은 명시적 동작(시트의 모든 칸에 적용, 다른 시트에 복사)뿐이고 한 번 복사한다.
- **같은 규칙을 칸 단위로:** 지원하지 않는 Context의 보존·미적용 표시(§6.4), `contextResetKeys` 초기화, 드릴다운 단계 키와 `drill.resetKeys` 초기화는 칸마다 같은 규칙을 따른다. page 키는 칸 상태에 산다.
- **Scope:** 칸 하나는 언제나 단일 `scopeId`다(§6.2). 칸마다 서버가 권한을 다시 판정하고, 거부된 칸만 권한 상태가 된다. 여러 칸의 Scope를 한 조회로 합치지 않는다.
- **Context 바:** 바는 늘 지금 선택된 칸 하나의 분석 Context를 편집한다. 본 화면에서는 지금과 같다.
- **구현 위치:** Kernel `PaneScreenProvider`(`@ap/kernel`)가 칸 하나의 화면 상태를 준다. `usePlatform()`은 가장 가까운 화면의 상태를 읽고 `screenMode`(`'main'`·`'pane'`)·`paneId`를 더한다. 쓰기와 메뉴 이동은 URL 대신 칸의 `onChange`·`onLeave`로 간다(#496).

---

## 9. Information Architecture

**층 계약 (Decided):** 내비게이션은 업무 시스템(공간, §9.1) → 그룹 → 메뉴의 세 층이다. 계약이 고정하는 것은 이 층 구조뿐이고, 그룹 목록·순서·공간 귀속은 앱 조립이 `GROUPS`(`apps/platform-web/src/menus.ts`)로 선언한다([ADR-0026](../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md), [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)).

초기 IA 기록(공간 층 도입 전의 최상위 Navigation Group, 지금의 그룹 목록이 아니다):

```text
Overview

Equipment
Master Data
Analytics
Metrics
Notice & VOC
Administration
```

표시명은 운영 개요 / 설비관리 / 기준정보관리 / 생산성 분석 / 지표관리 / 공지·VOC / 관리·감사였다. 공간 층이 생긴 뒤 그룹은 공간마다 나뉘어 늘었고(관리·감사는 운영 콘솔로 이동), 지금 목록은 `GROUPS`가 원본이다. `../product/domain-menus.md`의 6개 도메인 중 공지와 VOC가 한 그룹을 공유하고, 운영 개요·관리·감사는 플랫폼 기능이다. 도메인 개수와 내비게이션 그룹 개수를 같게 맞출 필요는 없다. 하위 화면 배치와 표시명 변경은 별도 설계 결정이다.

Sidebar 기능(셸 구조는 §7, ADR-0011):

- Collapse / Expand(240px ↔ 레일만, `[` 단축키·레일 섹션 버튼, #2727)
- 그룹은 기본적으로 섹션 제목, 메뉴는 그 아래 목록. `hideLabelWhenSingle` 그룹은 보이는 메뉴가 하나일 때 확장된 사이드바에서 제목을 생략한다(06 §5, Candidate)
- Favorite
- Recent (사이드바와 플랫폼 홈 모두 지금 전역 Context를 따르고 그 메뉴 자신의 저장된 page 상태만 되살림, §6.4·#3504·#3507). 사이드바 링크의 접근성 이름에 “최근 방문” 맥락을 포함한다.
- Permission-aware visibility
- 메뉴 검색은 레일의 Command Palette(§10)로 한다. 사이드바 안에 별도 메뉴 필터를 두지 않는다.

메뉴가 늘어날수록 평면적인 Sidebar 확장은 금지한다.

<a id="91-워크스페이스-decided-2026-09-26"></a>
### 9.1 업무 시스템 (Decided, 2026-09-26)

메뉴가 많은 여러 업무 시스템이 한 사이드바에 평면으로 쌓이지 않도록, 그룹 위에 **업무 시스템** 층을 둔다. 업무 시스템은 **독립된 업무 단위**다(**업무 시스템 구성 개정 Decided, 2026-10-08, [ADR-0026](../adr/0026-multi-workspace-app-boundaries-and-feedbackops-scoping.md)**). 모든 업무 시스템은 같은 App Shell·Kernel·전역 Context·권한 계약을 공유하며, 업무 시스템은 사이드바에 표시할 그룹 집합과 진입 권한만 나눈다. 화면 설계 상세는 [15 멀티 워크스페이스](../design/multi-workspace-ui.md)다.

| 업무 시스템 | 대상 | 그룹 / 화면 |
| --- | --- | --- |
| MARS (생산성 분석) | 분석 엔지니어 | 개요·분석 대시보드, Cycle Time·Wafer/Job·드릴다운과 관련 상세 |
| BRAVO (지표관리) | 지표 관리자 | 지표 카탈로그·정의/버전·발행/이력·사용처 |
| CLAS (생산성 분석) | 분석 엔지니어 | 메뉴가 MARS와 다른 별도 생산성 분석 시스템. 이 플랫폼에는 견본 메뉴 설비 동작시간(TopN 가로 막대·LaneTimeline 소비자, #590)이 있고 기존 CLAS 화면 이전은 계획이다. 권한은 `analytics:view`를 쓴다 |
| 표준 로그 개발 | 로그 개발 담당자 | 모델별 개발 현황·단계, 검증 Round·규칙/결함·협력사 검토(도메인 구현은 별도 제품이 소유) |
| 업무 흐름 | 기능 담당자 | 대시보드·VOC 처리·Finding·Task 관리·설문 운영·연동·설정(시스템·Analytics Area·흐름 정책), 메뉴별 F 판정(설정은 F∧C), [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md) |
| 운영 콘솔 | 플랫폼 관리자 | 플랫폼 관리·권한(요청 검토·부여 목록)·시스템 연결 상태, 메뉴별 C 판정, [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md) |

- **시스템 이름과 부제(Decided, 2026-10-20, #472):** 업무 시스템 `label`은 시스템 이름(MARS·BRAVO·운영 콘솔)이고 선택적 `subtitle`(`SpaceDef`·`PlannedSpace`, 있으면 ko·en 모두 비어 있지 않아야 하며 Registry가 거부한다)은 그 성격을 한 줄로 설명한다(MARS는 `설비 생산성`, CLAS는 `설비 동작시간`, BRAVO는 `지표관리`, 운영 콘솔은 없음). 업무 시스템 id·경로·권한은 이름과 무관하다. 시스템을 설명하는 목록 — 플랫폼 홈 런처와 전환기의 실제·준비 중 행 — 만 부제를 보인다. 홈은 시스템 이름 옆에 부제를 표시하고 같은 행에 `description`을 유지한다(#2539). 짧은 자리 — 레일, 전환기 버튼 이름·툴팁, 사이드바 머리 시스템 이름, 팔레트 시스템 경로, breadcrumb, 기능 머리, 즐겨찾기·최근 소속, 경로 거부 문구, 관리 화면의 업무 시스템 이름 — 는 이름만 쓴다. 메뉴 그룹 제목(`GroupDef.label`)은 사이드바 섹션이지 시스템이 아니라 바뀌지 않는다.
- **사이드바 Scope 표시(Decided, 2026-11-02, #1251, [ADR-0108](../adr/0108-space-scope-presentation-field.md)):** 선택 `SpaceDef.scopePresentation?: 'default' | 'hidden'`(없으면 `'default'` = 오늘의 동작: 공간의 `scopeControl` 컴포넌트(사이드바), 없으면 제목 줄의 분석 `ScopeSelector` 칩(#2727)). `'hidden'`은 `ScopeSelector` 대체만 없앤다 — 앱 `scopeControl.For`가 돌려준 컴포넌트는 그 공간의 명시적 표면이라 그대로 그리고, `null`이거나 슬롯이 없으면 사이드바와 제목 줄 모두 아무것도 그리지 않는다(빈 틈 없음). 표시만 바꾸고 ACL·조회는 바꾸지 않는다. Registry는 `'hidden'` 공간에 `requiresScope: true` 메뉴(모듈 메뉴 포함)가 하나라도 있으면 공간과 메뉴 이름을 붙여 `RegistryError`로 거부한다. 엔드포인트와 동작은 자기 `requiresScope`를 가지며 Registry가 보지 못하므로, 숨긴 공간의 메뉴는 Scope가 필요한 엔드포인트·동작을 쓰지 않는다(앱 통합 테스트 `server-conformance.test.ts`가 mock 엔드포인트 목록으로 확인). 메뉴 단위 재정의는 구현하지 않았다(`.planning/backlog.md`).
- **피드백 추적 선언(Decided, 2026-11-03, #1289 노드 h, [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md) 결정 5):** 선택 `SpaceDef.feedbackTracking?: true`. 있으면 서버가 시작할 때 이 업무 시스템을 피드백 추적 시스템으로 자동 등록한다(앱 빌드 파일을 서버가 읽음). 없으면 자동 등록하지 않는다(손으로는 등록할 수 있다). 선언만 한다 — ACL·조회·화면은 바꾸지 않고 연결이 권한을 주지 않는다(ADR-0068 결정 1). Registry는 `true`가 아닌 값을 `Space "<id>" feedbackTracking must be true when present`로 거부한다.
- **플랫폼 홈:** 접근 가능한 업무 시스템을 고르는 시스템 런처다(카드 → 최근 방문·즐겨찾기 → 공지, [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)). 모든 메뉴를 중복 나열하지 않는다. 홈 링크는 전환기 머리의 `플랫폼 홈`이다(`registry.platformHome`을 열 수 있을 때만, 15 §3.2·§8). 레일 로고는 링크가 아니다. (ADR-0070: 홈 링크는 전환기 팝오버 `플랫폼 메뉴` 구역과 전역 화면 사이드바의 `홈`이 맡고, 홈 순서는 카드 → `내 할 일` → 즐겨찾기·최근 방문·공지다. 15 §3.2)
- **메뉴 권한과 공간 진입(Decided, #1099a):** 메뉴를 열 수 있는지는 `menuPermissions(menu)` 전체(주 권한 AND 추가 권한, §5)와 공간 진입 권한의 AND다. 전역 유틸리티 메뉴는 공간 진입을 건너뛰고 메뉴 권한 목록만 본다. 운영 콘솔 접근(`console:access`)과 기능 접근(`features:access`)은 서로 독립이며 한쪽이 다른 쪽을 넓히지 않는다. 운영 콘솔 접근 디렉터리의 메뉴 목록은 주 권한을 가진 행을 보이되 빠진 공간·추가 권한을 이유로 표시하며, 서버 판정의 증거가 아니다.
- **전역 유틸리티 메뉴(Decided, 2026-10-09, [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 플랫폼 홈·공지·내 VOC는 어떤 업무 시스템에도 속하지 않는다. 자기 메뉴 권한(`platform:view`·`notice:view`·`voc:view`)으로만 판정하고 업무 시스템 진입 권한을 거치지 않으며, 접근 가능한 업무 시스템 수에 들지 않는다. 이 화면에서는 업무 시스템 사이드바를 붙이지 않고 레일의 업무 시스템 표식도 끈다. 명령 팔레트에서는 업무 시스템이 아닌 별도 묶음(플랫폼)으로 보인다. Registry 표현: `GroupDef.space: null`(명시 필수). 다른 메뉴를 전역으로 올리려면 이 규칙을 개정한다. **개정(Decided, 2026-10-22, [ADR-0070](../adr/0070-global-features-platform-menu-and-voc-drawer.md)):** 전역 메뉴에 알림·설문·권한 요청을 더한다(각자 자기 메뉴 권한, 알림·설문·권한 요청은 #594의 뒤 PR이 자기 권한을 정하기 전까지 `platform:view`를 쓴다 — `PERMISSIONS`는 서버 읽기와 함께 추가한다, ADR-0068). 권한 요청은 `platform:view`를 그대로 둔다 — 로그인한 모두가 요청할 수 있고 요청별 판정은 기능 서버가 한다(#657 결정, 2026-10-24). 전역 화면에는 업무 시스템 사이드바 대신 플랫폼 사이드바(`홈` / `내 활동` / `공지`)를 붙인다. 업무 시스템 안에서는 전환기 팝오버의 `플랫폼 메뉴` 구역이 같은 목적지를 연다. `플랫폼`을 업무 시스템으로 만들지 않는다(15 §3.2).
- **업무 흐름·운영 콘솔·직속 메뉴 (Decided, 2026-11-03, 소유자, [ADR-0110](../adr/0110-platform-feature-roles-and-scope.md), [ADR-0100](../adr/0100-feature-navigation-and-independent-access.md)의 배치를 개정):** 기능 처리 화면은 `flow`(업무 흐름) 공간에, 플랫폼 관리는 `operations`(운영 콘솔) 공간에 있다. 업무 흐름은 대시보드·VOC 처리·Finding·Task 관리·설문 운영·연동·설정 섹션을 갖고(`homeMenuId`는 대시보드, 정규 경로 `/flow/<메뉴 id>`), 운영 콘솔은 플랫폼 관리·권한·시스템 세 섹션(`/operations/<메뉴 id>`, 시스템은 업무 시스템과 추적 시스템의 연결 상태를 보이는 조회 전용 `console:access` 화면, #1289 node j)을 갖는다. 두 공간 모두 공간 권한을 걸지 않는다. 열 수 있는 멤버 메뉴가 없으면 공간이 보이지 않고, 있으면 `spaceEntry`(마지막 화면 → 열 수 있는 구현 홈 → Registry 순서의 첫 열 수 있는 구현 메뉴)가 맞는 곳으로 보낸다. 섹션별 권한은 업무 흐름 F(설정은 F∧C, `additionalPermissions`), 운영 콘솔 C이고 서버가 요청마다 판정한다. 공간 없는 직속 그룹(공지·FAQ·VOC·설문)은 로그인 전원이 쓰고, 전역 `내 활동`은 알림(레일 종, 사이드바 항목 숨김)·내 Task(F, `/my-tasks`)·권한 요청이며 앱 조립이 순서를 정한다. 승인된 그룹 이름은 `VOC 처리`·`소통`이다(ADR-0110). 슬롯 `scopeControl`·`navCounts`·`spaceNavSection`의 `For`는 `(공간 id, 현재 route 메뉴 | null)`을 받아 소비자가 메뉴 선언으로 고르고, 거부하면 null(섹션 제목도 그리지 않는다)이다. 현재 route 메뉴를 열 수 없으면(`canOpen` 거부) 셸이 `For`를 부르기 전에 세 슬롯을 막아 하위 훅·세션·조회가 마운트되지 않는다(같은 공간의 다른 멤버가 공간을 열어 두어도 같다). 반환 컴포넌트는 모듈 수준 하나이고 거부는 하위 훅이 마운트되기 전에 일어난다. Kernel은 기능 식별자를 알지 않는다.
- **협업 기능 배치:** 현재 운영 콘솔·내 활동 배치는 위 ADR-0110(ADR-0100을 개정)을 따른다. 기능 Consumer와 SDK의 의존 경계는 그대로 유지한다.
- **기존 메뉴 귀속(Decided, 2026-10-09, [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 운영 개요(플랫폼 현황)는 홈 런처에 합친다. 설비관리·기준정보관리는 생산성 분석 업무 시스템(분석 그룹 다음), 관리·감사는 운영 콘솔, 공지·내 VOC는 전역 유틸리티다. 경로와 메뉴 권한은 바꾸지 않는다. 가공 상태 조회처럼 아직 없는 메뉴는 만들 때 정한다. 사용자용 VOC·설문의 1단계 읽기·원본 화면 쓰기 규칙은 [저장소 연결 문서](../integration/repository-layout.md#feedbackops-통합-방식-decided-2026-09-26)를 따른다.
- **업무 시스템별 마지막 화면 복원(Decided, 2026-10-09, [ADR-0028](../adr/0028-workspace-shell-launcher-pinned-feedbackops-global-utilities.md)):** 레일·홈 카드로 업무 시스템에 들어가면 그 업무 시스템의 마지막 화면으로 간다. 사용자+업무 시스템별로 탭 세션 범위에 저장하고(기기·세션 간 동기화 없음), 가기 전에 경로·메뉴 권한·업무 시스템 진입·등록 page key를 다시 확인한다. 마지막 화면은 되살리되 carry set 키는 되살리지 않는다(§22). 복원할 수 없으면 구현된 업무 시스템 홈을 우선 쓴다. 홈이 예정 또는 진입 불가이면 해당 업무 시스템의 Registry 등록 순서에서 열 수 있는 첫 구현 메뉴로 간다. 구현 목적지가 없으면 열 수 있는 예정 홈 또는 첫 예정 메뉴로 안내한다(#2535). 현재 업무 시스템을 다시 누르면 아무 일도 하지 않는다. 전역 Context는 지금 값을 쓰고 업무 시스템마다 과거 값을 되살리지 않는다. 앱이 업무 시스템 id를 바꿀 때를 위해 `PlatformProvider`가 선택 prop `spaceIdMigrations`(옛 id → 새 id)를 받아 옛 키로 저장된 마지막 주소를 읽을 때 새 id로 옮긴다(새 키가 있으면 새 키 우선, 쓰기는 새 id만; 2026-10-27, 713m D3, [ADR-0090](../adr/0090-repo-structure-by-branch.md)).

- **노출:** 업무 시스템 전환은 레일 맨 위 업무 시스템 전환기(팝오버 카드, 15 §3.2·ADR-0042, 2026-10-19)로 한다. 카드를 고르면 사이드바와 레일 섹션이 대상 업무 시스템 것으로 바뀌고 포털 재진입을 강제하지 않는다. 카드는 `accessibleSpaces` 중 `spaceEntry`가 있는 것만 레지스트리 순서로 그리고, 보조 문구는 `이어서: <메뉴>`(검증된 마지막 화면) 또는 `시작: <메뉴>`다. 현재 업무 시스템 카드를 다시 고르면 이동 없이 닫고 전환기 버튼으로 포커스를 돌린다. 전환기는 레일 하나에만 둔다 — 사이드바 머리 전환기나 사이드바 탭을 두지 않는다(ADR-0028). 접근 가능한 업무 시스템이 하나여도, 업무 시스템 밖 화면에서도 전환기는 있다(업무 시스템 밖에서는 현재 표식이 없다). 업무 시스템이 하나뿐인 사용자는 카드 하나와 `플랫폼 홈`을 본다. 업무 시스템 안에서는 레일 섹션 버튼(그룹 단위)이 같은 업무 시스템의 다른 섹션으로 보내며 현재 섹션을 누르면 아무 일도 없다. 현재 섹션은 `aria-current="true"`다(`page`는 현재 메뉴만). 업무 시스템 진입 권한도 §17 규칙을 따른다(비노출 + 직접 URL은 서버 검증).
- **Context:** 업무 시스템 전환은 §6.4의 셸 내비게이션과 같은 규칙을 따른다. 등록된 전역 Context(Scope·기간·설비 선택 등)는 전부 보존하고, 대상 화면이 지원·검증한 값만 적용한다. 예: 사용자용 가공 상태 조회에서 본 설비·기간으로 개발자용 트레이스를 바로 연다.
- **Registry:** 소속 업무 시스템은 메뉴가 아니라 **그룹이** 선언한다(`GroupDef.space`, **필드명 Decided, 2026-09-27**). 현재 업무 시스템은 매칭된 라우트의 메뉴에서 유도하며 업무 시스템용 URL 키는 없다(§6.4: 경로가 이미 업무 시스템이다 — 정규 경로는 `/{업무 시스템 id}/…`, ADR-0093). 위 표의 **업무 시스템별 배치**는 Decided다. **업무 시스템별 그룹 수 상한은 두지 않는다(Decided, 2026-09-27)** — 새 그룹은 업무 시스템 추가보다 먼저 기존 그룹에 흡수할 수 있는지 검토하고, 업무 시스템당 7개 이하를 권장한다. 표 항목 중 무엇이 그룹이고 무엇이 그 아래 화면인지는 각 업무 시스템을 구현할 때 정한다.
- **운영 콘솔 권한(Decided, ADR-0100 개정):** 공통 공간 권한은 없고 각 메뉴의 F/C 조건으로 접근을 판정한다. 기능 운영은 F, 플랫폼 관리는 C, 기능 관리는 F와 C 모두 필요하다. 메뉴 활용률 열람은 `console:access`(Admin)만 한다([ADR-0136](../adr/0136-verification-expected-behavior-and-criteria.md)). 권한/역할 화면(`/admin/roles`, #49)은 **조회 전용**이다 — 사용자별 보유 권한, 그 권한이 여는 메뉴(Registry `permission` 기준 클라이언트 조인이며 권한 증명이 아니다), 사이트별 부여 room_name을 보여 준다. 부여·회수의 원천은 **분리(2026-09-29 Decided, 절반 확정, #98)**: room_name 부여는 플랫폼 메타 DB가 소유하고, 역할 소속(누가 운영 콘솔 접근자인가)의 원천은 IdP 그룹 claim 사양이 나올 때까지 Open이다(claim을 주면 IdP, 안 주면 메타 DB). 쓰기 포트·화면은 아직 만들지 않는다.
- **Command Palette:** 사용자가 접근 가능한 모든 업무 시스템의 메뉴와 전역 유틸리티를 검색한다. 결과는 업무 시스템별로 묶고(레일 순서, 전역 유틸리티는 별도 묶음 — 플랫폼 메뉴의 목적지 전부, ADR-0070), 행은 이름, 선택적 설명, `<시스템> › <섹션> › <메뉴>` 전체 경로 순서다. 경로는 선택 행에서도 대비를 유지하며 연속해서 같은 이름은 한 번만 쓴다(전역 유틸리티는 `플랫폼 › <그룹> › <메뉴>`). 예정 메뉴는 마지막 「준비 중」 묶음에 둔다. 기능 외부 링크는 넣지 않는다.
- **범위 밖:** 업무 시스템별 테마·별도 로그인·업무 시스템별 Scope는 두지 않는다. 업무 시스템 `id`, 기능 `Managed System`, 데이터 Scope는 서로 다른 식별 층이며 1:1을 가정하지 않는다([ADR-0068](../adr/0068-permission-scope-and-business-system-link.md)). 현재 Registry에는 MARS·BRAVO·CLAS·표준 로그 개발·업무 흐름·운영 콘솔 여섯 업무 시스템과 도구 공간이 있다. 홈·공지·내 VOC는 플랫폼 메뉴다. 표준 로그 개발은 내 작업 우선 메뉴 구성이다([ADR-0065](../adr/0065-log-dev-and-improvement-spaces-work-queue-first.md), #252). 개선 실행 공간은 2026-11-04에 접었다([ADR-0106 개정 2](../adr/0106-improvement-task-is-quest.md#개정-2-2026-11-04-1323-개선-아이템은-플랫폼-db-개선-실행-공간은-접는다), #1323).

---

## 10. Command Palette as Platform Navigation

메뉴 수가 증가하면 Sidebar만으로 탐색하지 않는다.

Command Palette는 플랫폼 공통 기능으로 둔다.

지원 후보:

```text
Go to 사이클타임
Go to Equipment EQP-013
Open Metric "Cycle Time P95"
Open recent view
Open saved view
Create VOC from current context
```

메뉴 이동을 기본 책임으로 둔다. Entity Search와 Action Command는 수요 검증 후 채택할 Deferred 후보이며 구현 시점은 정하지 않는다. 플랫폼 메뉴의 목적지(홈·알림·내 VOC·설문·권한 요청·공지)는 메뉴 이동 대상으로 팔레트에 나온다(ADR-0070, §9.1). VOC 등록은 레일 버튼이 연다. `Create VOC from current context`는 여전히 Deferred 후보다.

---

## 11. Global Context Bar

**선언형 페이지 조건 레이어의 적용(Candidate, #2339):** 레이어는 별도 조회나 별도 초안을 만들지 않고 현재 칸의 `useQueryDraft`를 공유한다. `setDraftPage`는 반복 키의 배열도 받아 하나의 초안 변경으로 저장하며, 「적용」 한 번이 전역 Context와 페이지 조건을 함께 push한다. 「되돌리기」도 같은 전역+페이지 초안을 되돌린다. live 메뉴는 `setPage`를 즉시 호출한다. 선언된 옵션 source의 `useMenuFetch`는 필수값을 고르기 위한 보조 읽기이므로 결과 조회의 Apply/드릴 게이트를 기다리지 않는다. Scope·기간·세션 검증과 엔드포인트 권한 판정은 유지한다. 결과 `useMenuQuery`의 게이트는 바뀌지 않는다.

Context 바는 전역 Context를 표시·편집하는 셸 자리다. 초안/적용 메뉴에서는 이 자리가 조회 바(`QueryBar`)로 바뀌며, live 메뉴에서는 즉시 적용한다.
**그리는 조건(Decided, 소유자 2026-11-13, #1944):** 메뉴가 어느 Context 키 하나라도 `unsupported`가 아닌(쓸 수 있는) 경우에만 바를 그린다. 모든 키가 `unsupported`인 화면(공지·알림·권한 요청·홈 같은)은 전역 값이 있어도 바를 그리지 않는다. 값은 URL과 Kernel에 그대로 남아(§6.4) 지원하는 화면으로 돌아가면 다시 보인다.

**Live 조건 줄(Decided, #2728, [ADR-0160](../adr/0160-folded-analysis-workspace-query-bar.md)):** 본 화면은 제목 아래 40px 한 줄에 적용된 전역 Context를 표시한다. 조건 묶음과 전달된 값도 표시하며, 참조·미사용 여부를 구분한다. 칩이나 편집 버튼으로 기존 기간·대상·전달 조건 입력을 비모달 팝오버에서 연다. 각 입력의 확정 동작은 기존처럼 즉시 적용된다. 조회 조건 동작 `⋯`에 현재 조건 공유와 초기화를 둔다. 칩 넘침과 페이지 조건은 [layout §12.2](layout.md#122-analysis-workspace)를 따른다. 보드 칸은 기존 Context 머리를 쓴다.

대표 Context: Time Range · room_name · Line · PRC 그룹 · Equipment Group(Condition·Selection) · Lot · PPID · Recipe · Metric(ID+버전 쌍). Scope는 Global Context에 속하지만 선택기는 페이지 머리 제목 줄의 Scope 칩 하나만 둔다(§7, #2727).

**다중축·소속 기준(Decided, 2026-10-21; Apply 모드 구현 — [ADR-0059](../adr/0059-app-injected-equipment-axes-and-condition.md)):** 바는 앱이 주입한 여러 축과 축별 여러 값을 표시·편집하고 축 간 AND / 축 안 OR의 적용 조건을 요약한다. «지금 소속 / 그 시점 소속»은 대상 대화창의 하단에서 대상과 함께 적용한다. 대상 요약은 «그 시점 소속»일 때만 기준을 덧붙이며, 이력 없는 축을 쓰면 지금 소속만 허용한다. 미지원 축·무효 조합·옵션 갱신 시 기존 값을 조용히 지우지 않고 사유를 표시한다. 대상 대화창은 §6.4의 설비 기본 정보 전량을 사용한다. Apply 모드는 대화창 적용으로 초안만 바꾸고 바의 적용으로 조회하며 live 모드는 대화창 적용으로 즉시 반영한다.

**링크 복사 두 갈래 (Decided, 사용자 위임 2026-10-27, #961 노드 961f):** 펼친 조회 바, 본 화면 live 조건 줄의 `⋯`, 보드 칸 live 바의 `링크 복사` 묶음은 분할 버튼이다. 본 버튼 `현재 조건 공유`는 항상 적용된 조건의 링크를 복사하고(마지막 선택을 기억하지 않는다), 접힌 조회 바의 `조회 조건 동작` 메뉴에서는 `현재 조건 공유`를 고르면 바로 복사한다(#2539). 펼친 바의 화살표 `링크 복사 방식 선택` 메뉴는 `현재 조건 공유`와 `메뉴 주소 복사`(조건 없는 정규 경로)를 도움말 줄과 함께 둔다. 페이로드는 호스트의 **적용된** `global`/`page`만으로 `buildShareLink`(Kernel `context/shareLink.ts`)가 v1 codec으로 만든다: 조회 바의 초안, `returnTo`, 등록되지 않은 extras는 들어가지 않고 §6.4의 carried page key는 `page`가 가진 그대로 남는다. 경로 파라미터가 없거나 직렬화에 실패하면 실패 문구를 보인다. 성공 문구는 클립보드 쓰기가 끝난 뒤에만 낸다. 메인 화면의 패널이 선택을 붙잡고 있으면(`useHoldsPanels`, 복사 순간 판정) `현재 조건 공유`의 성공 문구에 «붙잡은 패널은 저장해야 전달됩니다.»를 덧붙인다 — 붙잡은 값은 주소에 없고 저장 뷰의 `panels`로만 전달된다(ADR-0176, #2862). 쓰기가 거부되면 의도별 실패 문구와 다시 시도, 생성한 링크 그대로를 담은 읽기 전용 칸을 보이며 직렬화 실패 뒤에는 칸을 보이지 않는다. 조회 바의 미적용 변경은 `미적용 변경 N개 · 공유에서 제외`로, 한 번도 적용하지 않은 조회는 `아직 조회 조건을 적용하지 않았습니다.`로 알린다. 보드 칸에서는 그 칸의 경로·적용 상태를 복사하고 보드 주소는 칸 링크가 아니다. VOC 재현 링크도 같은 `buildShareLink`를 쓴다.

**긴 조건 링크 (Decided, 시안 A, #1869, [ADR-0179](../adr/0179-share-snapshot-port.md)):** 복사할 v1 링크가 4,000자 이하면 그대로 복사한다. 넘으면 공유 스냅샷 저장소에서 발급한 `/share/<id>`를 복사한다. 공유 스냅샷 발급은 현재 주소창을 바꾸지 않는다. 저장소가 없으면 기존 길이 초과 문구를 보인다. 발급에 실패하면 짧은 링크를 만들지 못했다는 문구를 보인다. 조회 조건을 자르거나 메뉴 주소로 대신하지 않는다.

짧은 링크를 열면 Kernel이 메뉴 경로와 접근 권한을 확인하고 저장한 주소로 이동한다. 메뉴는 받은 사람의 권한으로 다시 조회한다. 도착 화면에는 공유 시각을 한 번 표시한다. 안내는 현재 도착에만 속하며 URL·히스토리 상태·공유 링크·저장된 뷰·최근 조회 조건에 기록하지 않는다. 새로고침하면 사라진다. 알 수 없는 링크, 만료, 폐기, 다른 workspace, 메뉴 경로 불일치, 접근 권한 없음은 모두 같은 «열 수 없음»을 표시한다. 응답을 받지 못했을 때는 다시 시도할 수 있다.

**주소 복사 (state 모드, #3366).** 플랫폼 앱의 셸과 조회 조건 바에서 «주소 복사»를 누르면 `ensureAddressStored()`가 돌려준 절대 주소를 복사한다. 저장 확인 뒤의 `?s=` 주소 또는 §6.4의 저장 상한을 넘는 v1 주소다. 저장 대기·실패·재시도 표시는 공유 복사 동작을 따른다. `현재 조건 공유`와 `메뉴 주소 복사`는 각각 적용 조건을 담은 공유 링크와 조건 없는 메뉴 경로를 제공한다.

상태 주소를 열 수 없으면 공유 화면의 «열 수 없음»을 사용한다. 접근 가능한 메뉴의 «조건 없이 메뉴 열기»는 메뉴 경로만 연다. 전송 실패는 같은 화면에서 다시 시도할 수 있다.

**`resolveSelectionLink`와 `objectSelectionLinks`의 이동 주소 상한은 8000자**다(§22). 배포 경로 접두사를 포함한 인코딩된 경로와 검색 문자열의 길이를 잰다.

Condition 프리셋(§6.4)은 조회 투영만 좁히므로 뒤로가기·보드 칸 복원에서 Condition 전체와 프리셋 page key가 주소 그대로 복원된다.

**조회 바의 조건 묶음(Decided, 2026-10-25, ADR-0083, #580 노드 580c):** `condition`이 `apply`이고 메뉴가 프리셋을 선언하면 기간과 대상 뒤에 `조건 묶음` 라디오(`SegmentedRadio`)를 두고 대상 대화창에는 활성 프리셋의 축만 그려진다. 전환은 초안 page만 바꾸고(적용 전 조회 0회, 적용 1회) 폴라이트 상태 문장 하나로 알린다(`조건 묶음: 조직 기준. N개 조건은 이 보기에서 미적용입니다.`, N이 0이면 뒷문장 없음). 활성 프리셋 밖 축의 값은 전달된 조건 줄에 `<축> <값> · <묶음>에서 미적용`으로 남고 `×`로 전역 Condition에서 지울 수 있다. 편집 중 요약은 초안 프리셋, 적용 요약(조회 바·보드 `적용 조건`·페이지 머리 `적용된 조회 조건`)은 적용된 프리셋으로 읽고, 적용 요약에는 프리셋 밖 축의 값이 없다. 보드 칸 Popover도 같은 구현이다. `조회 조건` 접기 버튼은 보이는 경계가 있는 `secondary` 도구줄 버튼이며 `aria-expanded`를 따르는 chevron(DESIGN.md 접기 규칙: 접힌 상태 `∨`로 펼치기, 펼친 상태 `⌃`로 접기)이 붙고 접근 이름은 그대로다.

Line·PRC 그룹도 두 바의 대상 대화창에서 편집하되 독립 전역 키를 유지한다(ADR-0164). 메뉴가 적용하지 않는 값은 전달값 요약·제거를 유지한다. Condition 요약은 주입 descriptor 순서의 축 이름과 값, `asOf`일 때 “그 시점 소속”을 표시하고 PRC 그룹에도 같은 기준 표시를 붙인다.

### 일괄 적용 조회(Decided, ADR-0061)

조회 바의 초안·적용 요약과 페이지의 적용 결과 줄은 전역 Context, 조건 묶음, `pageSummary`·`appliedPageSummary`로 제공된 조회 조건을 표시한다. 화면 내 탐색·선택·배치용 `pageKeys`는 주소에서 복원하며 요약에는 자동으로 넣지 않는다.

- `GlobalContextBar`는 메뉴 `query.mode: 'apply'`일 때 SDK `QueryBar`로 전환하며 기존 live 메타데이터 effect를 마운트하지 않는다. 펼친 조회 바는 기간·대상 단추와 조건 묶음·소속 기준, 미지원·참조 전달값 제거 영역, 단일 적용 동작을 제공한다. 전역 Scope 선택은 기존 즉시 동작을 유지한다. 접힌 요약은 실제 초안값과 적용값을 구별하고 전체값 열기를 제공하며 유효한 초안은 펼치지 않아도 적용한다. 저장된 접힘·펼침 선택이 없으면, 들어온 주소에 기간이 적용돼 있고 필수 조건이 갖춰져 조회가 가능한 상태(적용 가능, 미적용 초안 없음, idle 아님)에서는 접은 채 시작하고, 필수 조건이 비어 조회할 수 없는 상태(맨 주소·idle)에서는 펼친 채 시작한다. 메인 화면의 `autoApplyDefault` 첫 진입은 자동 판정이 끝난 뒤 이 접힘 규칙을 적용한다. 저장된 선택은 처음 열 때 우선하며 사용자가 편집을 시작하면 펼친 채로 유지한다(#1892, 소유자 2026-11-13). 명시적 Apply를 Kernel이 적용 주소에서 확인하면 조회 완료를 기다리지 않고 접는다(#2539). 분석 작업 영역의 조건 줄에서는 고정한 조회 편집기를 Apply 뒤에도 열어 둔다. 접힌 줄은 적용값 전체를 표시하며 편집 중에는 초안 요약과 인라인 `적용`을 표시한다. 분석 작업 영역의 조건 칩은 편집 중에도 적용값만 표시한다. `조회 조건 동작`의 ⋯에 초안 되돌리기·초기화·최근 조건·뷰 선택·현재 조건 공유를 두고, 선택하면 기존 도구가 바로 열린다. 조회 바는 자기가 접혔는지·편집 중인지·어떤 사유를 그리는지를 `useReportQueryBarStatus`로 페이지(`PlatformPage`, 칸은 시트 저장소)에 알리고, 페이지는 같은 말을 두 번 하지 않는 데 쓴다(2026-10-31 소유자, #1170) — 아래 적용 조건 스트립과 06 §19 QueryState idle. 바가 없는 페이지는 신호가 없어 모든 안내를 그대로 둔다. 본 화면의 apply 분석 작업 영역은 접은 요약과 편집기 배치를 [Layout §12.2](layout.md#122-analysis-workspace)에 따른다.
- Context의 `null`은 무제약, `[]`는 명시적 빈 선택이다. 대상 대화창의 전체·명시적 빈 값 매핑은 §6.4를 따른다. 프리셋 밖 값과 조건 밖 고정 ID는 보존하며 최종 조합 판정은 서버가 한다. 조회 바는 필수 누락뿐 아니라 Scope·유효성·메뉴 page 오류·커밋 대기 사유를 설명한다.
- `PageFilterBar mode="draft"`는 제어된 필드 API를 유지하고 자체 Apply/form 제출만 없앤다. 메뉴는 초안 page·기간에서 값·기본값·요약·오류를 계산하고 `PlatformPage.queryBarExtension`으로 전달한다. 결과·차트·목록·내보내기·드릴 링크는 적용값을 유지한다. 첫 소비자는 cycle-time(기간·공정 필수)이고 다른 메뉴는 live다.
- `PlatformPage.queryResult`는 메뉴가 고른 권위 있는 요약 쿼리의 `status/completedAt`이다. 정상 머리 아래(칸은 본문 안) 적용 조건 스트립에 적용값과 `요약 조회 완료` instant를 표시하며 viewer 시간대로 포맷한다. 조회 바가 접혀 있고 편집 중이 아니면(접힌 요약이 이미 적용값이다) 스트립은 적용값을 빼고 `요약 조회 완료 <instant>`만 보이며 둘 다 없으면 스트립을 그리지 않는다. 편집 중이거나 바가 펼쳐져 있거나 바 신호가 없으면 적용값과 instant를 함께 보인다(#1170). 분석 작업 영역의 조건 줄이 있으면 편집기를 열어도 별도 적용 조건 스트립을 그리지 않는다. 적용값은 조건 칩으로 표시하고, 완료 시각은 안내가 있으면 안내 목록 첫 줄에, 없으면 조건 줄의 오른쪽 도구 앞에 둔다. 작업 영역 도구줄이 등록되지 않은 본 화면의 접힌 apply 분석 페이지는 기존 조회 막대 안에서 조회 상태와 페이지 조건 팝오버를 함께 표시한다. idle/loading/null은 완료를 숨기고 같은 신원의 refreshing은 기존 완료를 유지한다. 오류 응답의 완료도 성공 주장 없이 표시한다. cycle-time은 KPI 쿼리를 원천으로 쓰고 다른 위젯 오류는 기존 OutcomeScope로 남긴다. SDK는 쿼리를 추가·집계하지 않는다.

- `useQueryDraft()`는 `{ mode, draft: {global,page}, dirty, setDraftGlobal, setDraftPage, apply, revert, reset, missing, canApply, applying, appliedRevision? }`를 제공한다. live에서는 적용값을 비추고 setter가 기존 API로 통과한다. dirty는 비어 있고 apply/revert/reset은 no-op이다.
- 초안은 논리적 화면마다 하나다. 본 화면·다른 칸은 격리하고 같은 칸의 본문·Context 바는 시트 수명 소유자 `PaneQueryDraftProvider screens` 아래서 같은 저장소를 읽는다. 칸 선택·숨김·접힘·편집기 재마운트는 초안을 보존한다. 칸/시트 제거, 메뉴·경로 params·세션 교체는 폐기한다.
- 초안 setter는 URL·조회·적용 결과를 바꾸지 않는다. global setter는 codec·주입 축·소속 기준을 검증하며 실제 의미 변경 시 `contextResetKeys`를 즉시 초안 page에서 제거한다. page setter는 선언된 키만 받고 null/빈 문자열은 삭제한다. 미지원 등록 Context와 extras는 Apply의 한 번의 push에도 보존한다. 잘못된 기간·지표 쌍·축·이력 미지원 asOf는 명시적 오류이며 자동 보정하지 않는다. 초기화는 Scope와 기본 기간만 가진 초안 + 빈 page, 되돌림은 적용 global/page다.
- dirty는 정규화한 의미가 바뀐 GlobalContext 필드명과 page 키 목록이다. 집합·Condition 순서 변경은 dirty가 아니다. Apply는 정확히 최종 후보의 required와 Scope를 검사하며 global 변경으로 제거될 required page도 누락으로 본다. 불가·동일 후보는 no-op이다. 초기화 경로의 초안 id-only 지표는 서버 발행 버전을 먼저 채워 한 번에 커밋한다. 미등록·미발행은 거부하며 비초기화 경로의 incomplete 쌍 오류는 유지한다. URL id-only 확인 replace는 초안 기본 기간을 적용하지 않는다.
- 주소의 실제 변경은 다른 writer·링크·history·보드 일괄 적용 모두 초안을 새 적용값으로 rebase한다. `autoApplyDefault`가 개인 기본 뷰나 기본 기간을 첫 진입 주소에 반영할 때도 새 적용값으로 초안을 다시 채운다. 같은 주소 이동은 유지한다. Scope 선택은 기존 즉시 API로 Site 경계 필드를 지운 뒤 rebase한다. 자체 Apply의 지연 반영은 클릭 뒤 편집을 보존하고 중복 호출을 동기 억제한다. `applying`은 현재 turn의 커밋 전달 중이며 조회 loading과 별개다. 전달 뒤 false로 정착하고 미확인 제안은 중복 억제만 유지한다(주소 확인/다른 주소 이동 때 해제). `appliedRevision`은 명시적 Apply의 주소가 확인될 때만 바뀐다(#2539).
- 실행 게이트는 주소의 명시적 유효한 from/to + 선언 필수값이다. bare route, v/extras만, Scope만, page만, 미지원 Context만 있는 주소는 적용 기간이 생기기 전까지 idle이다. `autoApplyDefault`는 §5의 조건을 충족할 때 적용 기간을 주소에 쓴다. 필수 Scope는 현재 세션에서 검증해야 요청할 수 있다. 시간 없는 Apply 메뉴는 실행 여부를 주소로 재현할 표현이 없어 Registry 오류로 거부한다. 실행 marker나 세션 hasApplied flag를 추가하지 않는다.
- 필수 Context의 대응은 time→from+to, roomNames→roomNames, line→lineNames, prcGroup→prcGroups, condition→condition, selection→selection, lot→lotIds, ppid→ppid, recipe→recipeIds, metric→metricId+metricVersion이다. null/undefined는 누락, 기간·지표는 유효한 완전한 쌍이어야 한다. 집합 `[]`는 `context`·`anyContext` 모두에서 존재하며 기존 원천 조회 없는 empty 응답을 유지한다. 빈 page는 누락이다. `missing`은 `{key,label: Text}[]`이고 Context에는 CONTEXT_LABELS, page에는 선언 label을 사용하며 queryMissing 사전으로 선택 사유를 번역한다. 조회 바와 본문의 조회 전 상태에서 편집 가능한 필수 조건은 관련 분류(또는 기간 입력)를 여는 버튼이다. `anyContext`가 모두 누락되면 «대상»(Target) 하나를 표시한다. 대상 선택기로 편집할 수 있는 대안이 있으면 조회 바와 본문의 안내 버튼으로 선택기를 연다. `anyContext`의 Condition은 활성 프리셋으로 좁힌 뒤 판정하며 프리셋 밖의 축은 URL에 보존하고, 커스텀 조회 그룹만 남으면 전송 전에 Selection으로 펼쳐지므로 `selection`도 대안일 때만 그 그룹으로 필수값을 충족한다. 선택기에서 전체를 명시적으로 적용하면 모든 대안이 비는 경우 선언 순서상 부여 범위의 모든 대상을 포함할 수 있는 첫 편집 가능 대안에 전체 값을 기록하고, 그런 대안이 없으면 필수값 누락을 유지한다. 초안에만 기간이 있으면 적용을 안내한다(#2539). 필수값 없이 실행 전이면 missing=[]와 일반 조회 전 문구를 쓴다.
- 분석 요청(useMenuQuery, 공유 menuRequest를 쓰는 useMenuFetch·ModuleHost.query)에 게이트를 적용한다. fetch.ready는 false이며 직접 호출도 adapter 대신 기존 not_ready envelope로 답한다. raw usePlatformQuery·목적지/entity·감사·주석은 보조 요청으로 유지한다. Scope·session·투영 검증은 유지하고 required는 서버 검증을 대신하지 않는다. 조회 바와 cycle-time opt-in은 #553에서 제공하며 최근 조건 저장·복원은 아래 계약을 따른다.

### 최근 조회 조건(현재 견본 구현, 저장 위치 Open — #554)

- SDK `QueryHistoryStore`는 `{userId, menuId, scopeId}`별 `list/record/remove/clear` 비동기 포트다. `PlatformProvider queryHistory`가 없거나 live 메뉴이면 기능과 UI를 제공하지 않는다. 현재 견본 호스트는 `platform:query-history:v1:` + JSON 튜플 `[1,userId,menuId,scopeId]`의 브라우저 저장소를 주입한다. 이는 현재 구현이며 저장 위치의 최종 계약은 아니다. local-only와 서버 동기화 중 선택은 파일럿 전에 결정한다(#554 §5); Saved View는 이 범위에 포함하지 않는다.
- 저장 항목은 `{id, query, schemaVersion:1, lastAppliedAt, count}`뿐이다. `query`는 codec으로 정규화한 적용 global과 선언 page 키의 코드포인트 정렬이며 extras·returnTo·초안·결과·인증정보는 저장하지 않는다. id는 UTF-16 코드 단위에 대한 32비트 FNV-1a 8자리 16진수이며 병합에는 query 일치도 필요하다. 명시적 Apply 제안이 적용 주소로 확인될 때 클릭 당시 후보·사용자·메뉴·Scope로 정확히 한 occurrence(count=1)를 보낸다. 실패·동일값·미확인/대체된 제안·직접 이동·Back/Forward·기본값 물질화·초안 편집은 기록하지 않으며 분석 응답 실패는 기록을 취소하지 않는다.
- 필수 Scope를 검증하는 중에 적용 주소가 확인되면 검증이 끝날 때까지 그 Apply의 기록을 보류한다. 검증에 성공하면 한 번 기록하고, 검증 실패나 다른 주소·세션으로의 이동 시에는 보류한 기록을 폐기한다.
- 저장소가 병합·횟수·시각·20건 보존을 소유한다. 플랫폼은 Web Locks로 같은 origin의 탭·호출자를 직렬화한다. lock 미지원과 저장소 읽기/쓰기 실패는 고정된 비민감 오류로 거부한다. Kernel은 오류를 잡아 `disabled | loading | ready | unavailable` 상태로 제공하며 일반 조회는 계속한다. 성공한 빈 목록은 ready다. schemaVersion·문자열·현재 query 문법·유한 비음수 시각·양의 safe-integer 횟수를 검사한다. 손상된 현재 envelope는 빈 목록으로 읽고 성공한 record 전에는 덮지 않는다(명시적 clear는 삭제). 미래 envelope는 모든 변경을 거부하며 migration을 요구한다. 지원하지 않는 query 버전은 일반 무효 행으로 남겨 삭제할 수 있다.
- 정렬은 lastAppliedAt 내림차순 → count 내림차순 → id 코드포인트 오름차순 → query 코드포인트 오름차순이다. SDK `useQueryHistory()`는 상위 10행·restore/remove/clear·상태와 열기 검증을 제공한다. `최근 조회 조건` 목록의 각 항목은 실제값 요약과 상대 시각을 표시하는 복원 버튼과 개별 삭제 버튼을 같은 줄에 둔다. Tab으로 두 버튼에 접근하며, 위·아래 화살표와 Home·End로 복원 버튼 사이를 이동한다. 목록 자체에서 위·아래 화살표는 각각 마지막·첫 복원 버튼으로 이동한다. 클릭 또는 Enter·Space로 초안만 복원한다. 미적용 변경이 있으면 팝오버에서 확인하고, 취소하면 기존 초안을 유지하며 선택한 복원 버튼으로 포커스를 돌린다. 모두 지우기는 팝오버 안에서 확인하며 Escape는 팝오버를 연 버튼으로 포커스를 돌린다.
- 값 표시·복원 전에 현재 메뉴 권한과 검증된 Scope, 저장 Scope 일치, room grant, 현재 주입 축·asOf 지원·완전한 지표 쌍·codec·선언 page 키를 검사한다. 팝오버를 열면 표시할 행의 고정 EquipmentID 합집합을 기존 resolveSelection으로 한 번 확인하며 ok만 허용한다. 실패/진행 중/권한 회수는 값·원문·오류 내용을 노출하지 않는 일반 상태와 시각·삭제만 표시한다. Line·PRC·page 값은 사용자의 이전 입력이며 별도 권한 포트를 신설하지 않는다. 세션 객체·revision·저장 포트·논리적 화면·Scope가 바뀌는 첫 렌더부터 이전 행을 숨기고 늦은 완료·붙들린 동작을 무효화한다. 이력은 목록·복원 검사마다 validateScope로 현재 room grant를 독립 확인하며, 진행 중 검사는 세션/revision 변경·해제 때 취소한다. 화면 Scope 상태와 다시 시도 수명주기는 이 검사로 바꾸지 않는다.
- 재방문 자동 초기화는 논리적 초안 저장소에서 한 번 수행하며 별도 pane Provider가 공유한다. 성공적으로 해석한 주소에 Scope/version 이외 전역값과 선언 page가 없을 때만 최신 한 건을 검증해 복원한다(extras는 유지하되 복원하지 않음). 최신이 무효이면 이전 건으로 대체하지 않는다. 조회 시작 이후 편집·되돌림·초기화·Apply·주소 변경이 있었으면 덮어쓰지 않으며 되돌린 편집도 revision으로 감지한다. 유효 deep link·부분/잘못된/미지원 전달 조건은 항상 우선한다.
- 수동·자동 복원은 같은 원자적 초안 전체 교체를 쓴다. 저장 항목에 없는 page 키는 지우며 저장 global과 page를 검증된 한 쌍으로 복원한다. 이 명시적 경로에서는 contextResetKeys도 그 global 소속으로 보존해 다음 Apply에서 제거하지 않는다. 이후 일반 global 편집의 reset 규칙은 유지한다. 적용값·extras·URL·분석 게이트·결과는 복원으로 바뀌지 않고 사용자가 Apply해야 실행한다. ModuleHost·기능/반환 링크는 계속 적용값만 읽는다.
- page 표시명·유효 기본값은 소비자의 순수 `historyPageSummary(global,page)` 메타데이터가 제공하며 현재 초안/결과 요약을 다른 행에 빌려 쓰지 않는다. 메뉴가 `queryBarExtension.historyDrill: true`를 주면 SDK가 그 후보의 `drill` 단계(단계 이름 + `valueLabel` 표시명)를 `historyPageSummary` 항목 앞에 넣는다(#2770, 기본 꺼짐). 켜면 선언된 단계 키는 SDK 표시가 소유한다: 메뉴가 같은 키의 항목을 내도 보이지 않고, 후보에 그 단계 값이 없으면 그 키는 행에 나오지 않는다. history 내용은 usage·오류 보고로 보내지 않는다. 실기기 동기화·서버 저장·공유 정책은 이 포트의 별도 구현 범위다.

### Context 변경 규칙

- 사용자가 명시적으로 바꾼 값만 전역 상태를 변경한다.
- 단순 Chart Zoom은 Global Context를 변경하지 않는다.
- Brush 후 `Analyze selected range` 같은 명시적 Action이 있어야 Global Context로 승격한다.
- Scope·설비·기간 등 Context가 바뀌면 이전 결과를 새 조건의 결과처럼 표시하지 않는다. 이전 요청이 늦게 완료돼도 새 Context 결과로 채택하지 않는다. 동일 Context 재조회에서만 이전 결과와 갱신 중 표시를 함께 유지할 수 있다. 같은 Context에서 그 엔드포인트의 페이지 입력(`params`)만 바뀌는 조회는 `useMenuQuery(..., { keepPrevious: true })`를 고른 화면에서만 이전 결과를 갱신 중 표시와 함께 남긴다([components.md §19](components.md), ADR-0114). 위 규칙은 그대로이고, 기간·Scope·설비 등 Context나 세션·엔드포인트가 바뀌면 옵션과 관계없이 가린다. 권한 변경/Scope 전환에서는 이전 결과를 숨기고 현재 권한을 재검증한다.
- 지원하지 않는 Context는 명시적으로 표시한다.
- 초기화는 분석 Context만 지우고 요청 Scope는 유지한다(같은 내비게이션에서 `contextResetKeys`도 지운다, §6.4). 링크 복사는 적용된 조건을 다시 직렬화하며(위 «링크 복사 두 갈래»), 받는 사람의 권한으로 서버가 다시 검증한다(§6.2).

---

## 17. Permission-aware UX Contract

권한은 메뉴 노출만의 문제가 아니다.

같은 권한/Scope 규칙이 다음에 모두 적용되어야 한다.

- Menu visibility
- Route access
- Filter option
- Query result
- Saved View
- Export
- Drill-through
- Context Link
- VOC related analysis link

### UI 규칙

권한 없음과 데이터 없음은 구분한다.

```text
No matching data
```

와

```text
You do not have access to this scope
```

는 같은 Empty State를 사용하지 않는다.

URL Context는 보안 경계가 아니며 서버가 항상 재검증한다.

**보호된 커서 목록.** 메뉴는 `useProtectedCursorList`에 목록을 제공하는 엔드포인트 하나와 응답 안에서 독립적으로 넘기는 목록의 이름(`stacks`)을 선언한다. 필터와 정렬은 메뉴 상태 또는 URL에서 관리한다. `params`는 같은 입력에 항상 같은 요청 값을 만들고 부수 효과가 없는 함수다. 훅은 조회 조건이 충족되지 않아도 렌더 중에 모든 커서를 `undefined`로 넘겨 호출하고, 현재 커서가 있으면 그 값으로도 호출한다. 커서 없이 만든 요청에도 필터와 정렬 등 커서 외의 조회 조건이 모두 들어가야 하며, 현재 커서로 만든 요청에도 같은 조건을 적용한다. 커서 없는 첫 페이지의 요청 조건이 바뀌면 훅이 모든 목록을 첫 페이지로 돌린 뒤 조회한다. 세션, 엔드포인트, 적용 Context, 빌린 패널 인스턴스 또는 목록 이름이 바뀌면 커서, 권한 거부, 초기화 알림을 모두 지운다. 같은 Scope를 다시 검증하거나 감시 대상 엔드포인트를 무효화하면 열린 목록의 현재 페이지를 새로 조회한다. `alsoInvalidatedBy`로 감시 대상을 추가하거나 빼도 페이지, 초기화 알림, 권한 거부는 유지하며 열린 목록만 다시 조회한다. 재조회 중에는 이전 응답을 가리고 `loading`을 반환한다. 다른 훅 인스턴스의 응답이나 이전 페이지에서 받은 이동 동작은 적용하지 않는다. 각 목록의 첫 페이지에서 `prev`를 호출해도 페이지는 바뀌지 않는다.

[§19의 화면 조회 준비 조건](components.md#19-loading--empty--error-taxonomy)을 충족하지 못하면 요청을 보내지 않는다. 기존 응답과 저장된 권한 거부를 가리고, 조건이 빠졌으면 `idle`과 `missing`을, 그 밖의 대기에는 `loading`을 반환한다. 조회 조건이 다시 충족되면 저장된 권한 거부를 새 요청 없이 다시 표시한다. `forbidden` 응답을 받으면 목록을 닫고 페이지 이동을 막는다. 같은 접근 조건에서는 필터 변경이나 무효화로 목록을 다시 열지 않으며, `retry`를 호출하면 선택된 페이지를 조회한다. 하나라도 첫 페이지를 지난 상태에서 `invalidCursorMessage`(기본값 `cursor_invalid`)에 해당하는 오류를 받으면 모든 목록을 첫 페이지로 돌려 한 번 다시 조회한다. 첫 페이지에서 같은 오류를 받으면 `error`로 반환한다. 초기화 알림(`cursorReset`)은 응답을 받은 `answered`에서만 반환하며, 재시도에는 유지하고 페이지 이동, 요청 조건 변경 또는 권한 거부에 지운다.

---

## 21. Saved View Contract

Saved View는 단순 Filter 저장 기능이 아니라 플랫폼 공통 자산이다. 결정은 [ADR-0092](../adr/0092-saved-view-units-tiers-and-groups.md)(#294, Decided 2026-10-27), 구현은 #1011(mock 범위)이다. 이 절은 **포트와 UI 계약**을 정한다. 서버 정책(객체 ACL 대 데이터 경계의 판정 분리, 공식 승인, 이전)은 [ADR-0099](../adr/0099-server-saved-view-persistence.md)(Decided 2026-10-29)가 정했고 서버 모듈(객체 ACL·영속·감사·이전, #1105a)이 구현됐다. HTTP 저장소·브라우저 이전·화면 연결은 #1105b에서 구현됐다. 실서버 rendered 저장된 뷰 UI는 미검증이며 범위와 한계는 §21.4를 따른다. 아래 「서버 몫」이 결정과 구현 범위를 구분한다.

**Analysis 기본값 (#2503).** `pageType: 'analysis'`에서 `query`와 `features.savedView`를 생략하면 Registry가 Apply와 Saved View를 켠다. Apply만 쓸 메뉴는 `features: { ...NO_FEATURES, savedView: false }`, Apply와 Saved View를 모두 쓰지 않을 메뉴는 `query: { mode: 'live' }`를 선언한다. `NO_FEATURES`에는 `savedView` 키가 없으므로 이를 펼치는 것만으로는 Analysis 기본값이 꺼지지 않는다.

**Saved View 지원 선언 (#2496).** Registry는 명시적 Apply뿐 아니라 생략된 Analysis 기본값까지 포함해, 해석된 `features.savedView: true`인 모든 메뉴에 `savedViewSupport` 또는 `savedViews: 'screen'` 선언을 요구한다. 화면 등록 방식은 화면에서 `useSavedViewSupport`를 호출한다. 두 선언을 함께 쓰거나, 기능이 꺼진 메뉴 또는 모듈 메뉴에 `savedViews: 'screen'`을 쓰면 등록을 거부한다. 지원하지 않는 Apply 메뉴는 위 Analysis 규칙처럼 `features.savedView: false`로 끄고, Analysis에서 Apply도 쓰지 않으면 `query: { mode: 'live' }`로 opt out한다. `createRegistry` 오류는 메뉴 id와 적용할 수 있는 선언 또는 opt-out 방법을 알려준다.

### 21.1 저장 단위 (Decided)

| 단위 | 담는 것 |
| --- | --- |
| 조건 세트 | 지원 Context(기간 규칙, 설비 Selection/Condition, `membershipBasis`, Line·PRC 그룹). 메뉴 사이에 재사용한다. 메뉴가 지원하지 않는 값은 §6.4대로 적용되지 않음을 표시한다. |
| 메뉴 뷰의 표 상태(`tables`) | 메인 화면의 편집 가능한 표별 `preferenceKey` → `{ groups?: StoredColumnGroups }`. 보드 칸·조건 세트는 참여하지 않는다([ADR-0168](../adr/0168-saved-view-table-state.md)). |
| 메뉴 뷰 | 한 메뉴의 적용 조건 + page-owned 키(필터·분석 표시) + 표 상태(`tables`) + 차트 옵션 + 배치 + 패널 인스턴스 정의(`panels`, `MenuViewPanels` v1 또는 `null`=메뉴가 선언한 패널) + `schemaVersion`·메뉴 안정 ID·메뉴 스키마 버전. |

드릴 단계를 메뉴 뷰에 저장하는 메뉴는 단계 값 키와 기준 키를 `SavedViewSupport.pageKeys`에 함께 등록한다. 기본 기준인 단계에는 기준 키가 저장되지 않는다(§6.4).

`custom-group`은 한 Scope(`savedScopeId` 필수)의 조회 대상 묶음을 저장하는 세 번째 kind다. 구성원은 그 메뉴의 조회 대상 단위(HW Time은 설비)이고, 규칙은 어느 축으로든 쓸 수 있다. `target.rule`은 축 간 AND·축 안 OR 규칙이며 `customGroup` 중첩은 금지하고, `target.fixed`는 중복 없는 대상 ID 1~5,000개다(지금 구현은 설비 ID). 공개 대상은 나만(`private`) 또는 공유 그룹(`groups`)이며 공식 등급·승인·개인 기본이 없고 뷰로 복원하지 않는다. `{ menuId: null }` 목록은 계속 조건 세트만 반환하며 커스텀 조회 그룹은 `kind: 'custom-group'`을 명시해 읽는다([ADR-0164](https://github.com/hjung3113/analytics-platform/blob/main/docs/adr/0164-target-picker-dialog-and-custom-groups.md) 결정 6–8). 공유는 데이터 권한을 주지 않으며 소유자만 고치고 지운다.

- 보드 시트는 메뉴 뷰 여러 개의 배치이며 새 형식이 없다. 패널은 따로 저장하지 않고 메뉴 뷰의 `panels`다.
- 메인 화면이 `useSavedViewPanels({ value, onOpen, saveBlocked })`에 사유를 넘기면 «현재 뷰에 저장»과 «새 뷰로 저장»이 사유를 안내하며, 사유가 있는 동안 저장을 거부하고 사유를 해제하면 다시 저장할 수 있다(#3088).
  - `undefined`로 차단을 해제하며, 빈 사유는 현재 언어의 기본 안내로 표시한다. 차단된 저장은 `Result`에 호환되는 `{ ok: false, reason: 'invalid', code: 'blocked' }`를 반환하고 저장에 이어 공유하는 단계도 공유 쓰기 직전에 `readSaveBlocks()`로 슬롯의 현재 사유를 읽는다.
- 저장하지 않는 것: 일시 hover, 단순 chart zoom, 열린 modal, 미적용 draft. 원시 데이터와 엔진 raw JSON은 저장하지 않는다(엔진 중립 배치만). 이름 제한은 자유 형식 `chartOptions`·`layout`에 적용하며(`panels`의 `chart` 설정 `source.config`는 모르는 키를 받지 않는 `ChartConfig` v1이다, [chart.md](chart.md) §16, #2745), 선언된 적용 page 키(`returnTo` 제외)와 Condition 축 ID는 이름과 관계없이 저장한다.
- **저장 Scope (#2175):** 뷰는 내용 버전(현재/승인본, 공식 뷰의 대기 수정)마다 `savedScopeId`(저장한 Scope id, 1~200자)를 한 값으로 기록한다. 메타데이터이며 권한 입력도 감사 항목도 아니고(`scopeId`는 `context` 안에서 여전히 저장 불가 키다), `importLocal`은 만들지 않는다. 값이 없는 옛 뷰는 지금처럼 전부 적용한다. 현재 Scope가 기록과 다르면(현재 Scope 없음 포함) `SITE_BOUND_CONTEXT_KEYS`와 `membershipBasis`에 해당하는 저장 값(설비실·Line·PRC 그룹·Condition·Selection)은 적용하지 않고, 메뉴가 지원하지 않는 값 목록과 따로 «다른 Scope라 제외» 안내를 보인다. 제외 판정은 함수 하나(`siteBoundDropped`)이며 복원·안내·`수정됨`·`저장본으로 되돌리기`·Scope 전환이 같이 쓴다. 저장 패널(v1 `panels`)의 붙잡은 `set` 값(설비 등)도 적용하지 않는다(#2862). 다른 Scope인지는 `savedInOtherScope` 하나로 정하고, 대상별 처리는 Context가 `siteBoundDropped`, 패널이 `followHeldSets`(그 입력은 현재 선택을 따라감, 붙잡은 범위는 절대 시각이라 유지)다. 패널 입력 키는 같은 «다른 Scope라 제외» 줄과 덮어쓰기 확인에 메뉴가 선언한 분석 선택 label(`selection.label`, 없을 때만 키)로 한 번씩 붙고(`panelKeys`, #3139), 확인은 패널이 지금 입력 방식으로 저장된다고 덧붙인다. 선택을 유지한 채 Scope를 바꾸면 새 Scope 화면에 같은 규칙의 패널을 다시 넘기고, 패널 슬롯이 없는 화면의 Scope 넘는 덮어쓰기도 붙잡은 `set`을 따라가기로 바꿔 저장한다. Scope를 바꾸는 커밋에서 화면 패널의 붙잡은 `set`은 목록·선택 응답을 기다리지 않고 바로 따라가기로 바뀐다(`useSavedViewPanels`). 메뉴 스키마가 달라 패널을 넘기지 않는 뷰는 패널을 복원 제외 안내(«다른 Scope라 제외»)와 `수정됨`에 쓰지 않는다. Scope 넘는 덮어쓰기 확인(`crossScopeSave`)은 저장하면 실제로 지워질 값이라 스키마와 상관없이 패널 키를 보인다. 확인 문구는 Context 키는 현재 Scope 값으로 바뀐다고, 패널 키는 지금 입력 방식으로 저장된다고 따로 말한다. Scope를 넘는 `현재 뷰에 저장`은 확인을 거치고(`새 뷰로 저장` 안내), 저장하면 기록을 현재 Scope로 바꾸며 다른 Scope의 Site-bound 값은 남기지 않는다.
- **패널 좁히기**는 메뉴 Context를 좁히기만 한다(단계 자르기, 부분 선택, 메뉴 기간 안의 부분 구간). 메뉴 Context를 바꾸거나 넓히지 않는다. 좁힌 뒤 메뉴 조건이 바뀌어 범위 밖이 된 구성원은 교집합만 그리고 제외된 값과 사유를 보인다(0개면 빈 결과). 이 규칙은 패널 설정에만 적용되며 메뉴 전역 Selection을 자동 교집합으로 바꾸는 근거가 아니다(§6.4). `panels`는 패널 인스턴스 목록과 연결(따라가기·붙잡기)이며 `@ap/contract-schemas`의 `menuViewPanelsSchema`가 원천이다(상한 인스턴스 24개, 인스턴스당 입력·출력 각 16개). 저장은 v1 또는 `null`만 받는다. 형식이 맞지 않는 옛 값은 읽을 때 보존하고 `readMenuViewPanels`가 `legacy`로 분류하며 자동으로 다시 쓰지 않는다. 열 때 서버와 mock은 같은 규칙으로 판정해 옛 값이면 `panels: null`과 `panelsUnreadable: true`로 응답하고 저장된 값은 그대로 둔다. `panels`를 넣지 않은 수정(이름 바꾸기 등)은 옛 값을 보존하고, `panels`를 넣는 수정만 엄격히 검증한다. 브라우저 저장본 가져오기만 옛 값을 `null`로 넣는다(#2760, [ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md)).

- **패널 구성과 배치 (#3001):** `useSavedViewPanels.onOpen(outcome, viewId?)`에는 메뉴 뷰를 복원할 때 패널과 뷰 ID가 함께 온다. Scope 전환 시 화면의 붙잡은 값을 즉시 풀 때는 ID가 없다. `onViewIdChange?(viewId)`는 쓰기를 시작한 패널 구성이 그대로 열려 있는 메뉴 뷰 저장에 ID, 선택 해제나 조건 세트 전환에 `null`을 넘긴다. 이때 패널을 다시 열지 않는다. 화면은 `lifetime` 객체를 초기화·복원마다 교체하고 같은 구성의 편집에서는 유지할 수 있다. 저장 응답 전에 객체가 바뀌면 원래 주소로 돌아왔어도 초기화된 구성에 ID를 붙이지 않는다. HW Time은 ID를 화면의 패널 구성에 보관한다. 뷰를 열어 받은 구성은 그 ID를 쓰고, 조건 변경으로 구성이 초기화되면 선택기에 남은 뷰와 관계없이 ID를 지운다. 추가·삭제·연결 편집은 구성의 ID를 유지한다. 복원 칸은 저장된 인스턴스 ID에서 정한다. 고정한 원본 표가 열린 동안에는 할당된 칸을 유지하고 인스턴스로 만들 때도 그 칸을 쓴다.

- **추가 패널 삭제 (#3004):** [작업 영역의 `삭제`](layout.md#128-panelworkspace-decided-adr-0067-결정-391822)는 현재 구성에서 인스턴스를 빼고 저장 한도에 자리를 만든다. 메뉴 뷰에 저장해야 삭제가 반영된다. 저장하기 전에는 `저장본으로 되돌리기`로 되돌릴 수 있다. 추가가 저장 한도를 넘으면 `패널 ⋯에서 삭제`를 안내한다.

- **저장된 연결의 받는 방식 (#2762):** v1의 `inputs[]`에는 따라가기(`mode: 'follow'`)와 붙잡기(`mode: 'hold'`) 모두에 선택 필드 `use`를 둘 수 있다. `filter`는 «거르기», `highlight`는 «강조만»이다. `use`를 생략하면 패널 선언의 입력 `selection`을 따른다(§5). «무시»는 입력 항목 자체를 빼서 저장한다. 저장 형식을 검증할 때는 패널 선언을 볼 수 없으므로 `use`가 없는 연결을 기본 받는 방식인 `filter`로 센다. 거르기 연결만으로 순환이 생기면 저장 전에 `panels connections must not contain a filter cycle` 사유를 돌려준다. 강조 연결을 거쳐야 닫히는 순환은 허용한다. 자기 패널의 출력은 입력에서 참조할 수 없다.
- **빌린 패널의 붙잡은 기간 (#2997):** 인스턴스의 `source`는 `{ kind: 'declared', panel: '<menuId>/<panelId>' }`다. 붙잡은 기간은 v1 `inputs[]`의 `mode: 'hold'`, `value: { shape: 'range', from, to }`로 저장한다. `from` 참조는 기간을 가져온 인스턴스의 저장된 출력이고, 출력의 차원으로 붙잡은 값을 복원한다. 같은 원본을 빌린 인스턴스마다 ID와 입력을 따로 둔다. 붙잡은 범위는 화면 메모리와 저장된 뷰에만 둔다. 받는 메뉴의 적용 기간, URL 및 다른 인스턴스의 입력에는 영향을 주지 않는다.

- **구현 상태 (#2762 ②):** Part A에서 패널 설정으로 저장된 연결을 편집하고, Part B에서 복원한 연결의 받는 방식을 실행에 적용한다. `AnalysisSelectionInstances`에 인스턴스를 등록하면 Kernel은 `from`으로 인스턴스 간 관계를 잇고, 거르기 간선만 순환 검사와 조회 조건 줄의 칩 순서에 쓴다. URL 채널의 가용성은 현재 발행 인스턴스(`publishers`로 지정할 수 있음)의 `instanceId`가 붙은 보고만 받는다. 다른 인스턴스나 호환되지 않는 출력을 따라가는 입력은 읽을 수 없는 연결로 돌려준다. 붙잡은 값은 기존 `HeldAnalysisSelections`로 넘기며 URL과 발행 인스턴스의 가용성에 의존하지 않는다.

### 21.2 소유·공유 (Decided)

- 소유 단계는 개인 → 그룹 → 공식이다. 그룹은 **조직 팀**(인사/SSO 원천, 멤버 편집 불가)과 **공유 그룹**(사용자가 만들고 멤버를 관리)이며 같은 계약이다. 조회 조건의 대상 묶음인 «커스텀 조회 그룹»과 다른 말이다(GLOSSARY). `stgroup`(설비 작업 대체 묶음)과 다른 말이다.
- 공유 대상: `나만 / 사람 지정 / 그룹 / 공식 신청`. 소유자, 공개 대상, 승인 상태는 별도 필드다(승인 신청이 공개 대상을 대체하지 않는다).
- 공유는 권한을 주지 않는다. 저장된 뷰 서버는 **객체 ACL만** 판정하고(읽을 때마다 다시), 권한이 모자란 뷰는 id와 이유만 있는 `열 수 없음`이다. 열기·복원 때의 메뉴·Scope·room 판정은 실제 데이터 경계(`menuQuery` 등)가 한다([ADR-0099](../adr/0099-server-saved-view-persistence.md)이 ADR-0092 §3을 부분 대체). 공유 목록을 볼 권한과 그 Scope 데이터를 볼 권한은 별개다. 조직 팀 공유는 멤버십 원천이 없어 구현하지 않는다(공유 그룹만).
- 업데이트·공유·승인·신청 회수·승인 회수·그룹 편집은 **객체별 capability**(서버가 뷰·그룹마다 주는 가능 동작: 열람/복제/편집/공유/그룹 관리/승인/신청 회수/승인 회수)로 UI를 구성한다. 역할 하나로 가르지 않는다. 공식 등록본은 개인 편집으로 덮어쓰지 않으며 변경본은 재승인 대상이다. 다른 사람이 관리하는 뷰는 개인 복사본 저장을 쉽게 제공한다.
- `SavedViewStore.listApprovalRequests`는 현재 사용자가 승인 또는 반려할 수 있는 대기 신청과 본인의 반려 결과를 반환한다. `ApprovalRequestInfo.approverSpace`가 있으면 해당 메뉴의 시스템(공간) 승인 단계를 나타낸다. 값은 공간 id이며 부여 내역은 포함하지 않는다.
- `ApprovalQueue`는 대기·반려를 포함한 신청 중 현재 사용자가 요청했거나(요청 기록이 없으면 소유자), 승인 또는 회수 권한이 있는 항목만 표시한다.
- **승인 검토 (#2765):** 「뷰 관리」의 어느 필터에서든 대기 중인 메뉴 뷰의 「검토 열기」를 선택하면 현재 Scope에서 저장 뷰 선택과 같은 복원 규칙으로 실제 화면을 읽기 전용으로 그린다. 검토 본문은 보조 기술로 읽을 수 있다. 승인자는 `get(id)`로 다시 읽은 대기 뷰에 승인 권한이 있고 승인 큐의 요청자와 버전이 뷰와 일치할 때 검토를 연다. 승인과 반려는 검토를 열 때 확인한 버전을 사용한다. 소유자는 큐에 요청이 없어도 열람과 신청 회수가 가능한 대기 뷰를 검토할 수 있다. 신청 거두기를 누르면 `get(id)`로 다시 읽어 열람, 대기 상태, 소유자, 회수 권한을 확인하고 그때 읽은 버전으로 회수한다. 확인이 실패하면 회수 요청을 보내지 않는다. 변경 요약은 버전이 일치하는 요청 기록이 있을 때만 표시한다. 본문을 복원할 수 없으면 이유를 보여 주고 승인만 막는다. 상단은 현재 화면의 사본을 표시하고 패널은 승인 후 공개 대상인 「공식」을 표시한다. 검토는 메모리에만 존재하며 닫기 또는 메뉴·Scope·세션 변경 때 끝난다. 닫으면 기존 저장 뷰 선택과 미적용 초안을 유지한다.
- **검토 문구 (#3262):** 지금 공식이 아닌 뷰의 공식 등록 신청(처음 신청, 반려 뒤 재신청, 회수 뒤 재신청)에는 상단에 「공식 등록 신청」, 요약 패널에 「신청 내용」을 표시한다. 신청 이력이 아니라 신청본의 현재 공개 대상으로 판단한다. 공식 공개 상태를 유지하는 변경 신청의 요약 패널에는 「이전 승인본과 차이」를 표시한다. 이전 승인본 화면을 열 수 있으면 상단에 「승인본 → 신청본」을 표시하고, 그 화면을 열 수 없으면 「공식 뷰 변경 신청」을 표시한다.
- **이전 승인본 (#3251)**. `listApprovalRequests`의 선택 필드 `ApprovalRequestInfo.approvedCopy`는 메뉴 뷰 응답과 같은 형식이다. 승인자가 처리할 수 있는 공식 뷰 변경 신청에 한해, 저장소가 이전 승인본의 열람 권한을 확인한 뒤 제공한다. 실서버는 단건·목록과 같은 객체 ACL을 적용하며, 메뉴·Scope·room 권한은 뷰를 열거나 복원할 때 데이터 경계가 판정한다.
- **호스트 미리보기:** `SavedViewPreview`의 `readOnly` 본문에서 공유 도크 탭은 마우스와 키보드로 전환할 수 있다. 탭 선택은 해당 미리보기에서만 적용되며 주소, 저장된 배치와 환경설정은 그대로 둔다. 조회 조건 줄의 `+N`을 마우스나 키보드로 열면 접힌 조건의 이름과 값을 읽을 수 있다. 편집, 이동과 데이터 쓰기는 차단한다. `view.id`, `view.version`, `href` 중 하나가 바뀌면 가상 주소와 저장 뷰 슬롯을 함께 다시 초기화한다.
- 사람 지정 목록의 `공유 그룹으로 저장`은 그룹 생성·선택까지만 한다. 뷰의 공개 대상은 `공유 대상 저장` 또는 새 뷰의 최종 `저장`에서만 확정된다. 이미 생성한 그룹은 취소해도 남는다(생성 완료 때 안내).
- 공식 신청·신청 회수·승인·반려·승인 회수·그룹 멤버 변경은 서버 감사 대상이다. UI는 서버 성공 뒤에만 상태를 바꾸고 실패·충돌은 입력을 보존한다. 버전 충돌(`conflict`) 뒤에는 뷰 목록을 다시 읽어 선택과 적용 조건은 그대로 두고 저장본만 새 버전으로 바꾸므로, 사용자가 확인한 뒤 다시 저장하면 그 새 버전을 덮어쓴다. 다시 읽은 목록에 선택한 뷰가 없으면(다른 곳에서 삭제, 권한 회수) 선택만 풀리고 적용 조건은 저장하지 않은 변경으로 남아, 다음 뷰 선택 전에 저장·버림·취소를 묻는다. 감사 기록 자체는 서버 몫이므로 UI 문구가 감사 완료를 주장하지 않는다.

**내 메뉴 (Decided, #2764).** 사이드바는 «내가 만든 것»과 «공유받음»을 접을 수 있게 표시하고(빈 묶음은 펼칠 것이 없어 개수만 글자로 보인다, #3263), 원본 메뉴를 열 권한이 있는 항목만 센다. 항목을 열면 현재 Scope에서 기존 뷰 선택 경로를 사용한다. 같은 메뉴에서 연 선택이 늦게 끝나면 포커스가 아직 그 행에 있을 때, 또는 그 선택이 연 버림 확인 창이 막 닫혀 포커스가 본문에 떨어졌을 때만 행으로 돌아온다. 사용자가 다른 곳에 둔 포커스와 다른 메뉴로 옮긴 뒤의 포커스는 건드리지 않는다(#3249). 뷰 ID는 이동 중 메모리로 전달하며 주소에는 추가하지 않는다. 메뉴 뷰를 새로 저장할 때 «내 메뉴에 올리기»가 기본 선택이고, 기존 뷰는 편집 권한이 있을 때 더보기에서 표시를 바꾼다. 저장된 메뉴 뷰에서 소유자가 내비 자리를 선택하면 `myMenu: true`를 저장한다. 생략하면 내비 자리가 없고, 편집 권한(`canEdit`)으로 `myMenu: false`를 보내면 필드를 지운다. 조건 세트와 커스텀 조회 그룹에는 이 필드를 둘 수 없다. `listMyMenus`는 표시된 내 뷰를 먼저, 사람 지정 또는 공유 그룹의 멤버·관리자 자격으로 받은 뷰를 다음에 반환한다. 각 묶음은 `updatedAt` 내림차순과 ID 오름차순이다. 공식 등록이나 승인 대기 열람 권한으로만 보이는 뷰, 열 수 없는 뷰는 제외한다. 저장소에 이 메서드가 없으면 빈 목록으로 다룬다. [저장소 계약](../../packages/sdk/contracts/src/links/saved-view.ts), [서버 ACL](../../apps/platform-api/src/modules/platform-saved-views/acl.ts).

- 공유받은 사람은 읽기 전용이며 `canCopy`로 «복제해서 탐색»에 해당하는 기존 새 뷰 저장을 쓴다. 공유 그룹 관리자의 편집 권한은 기존 객체 ACL을 따른다. 편집한 화면은 기존 `수정됨`, «저장본으로 되돌리기», «새 뷰로 저장» 흐름을 쓴다. [서버 ACL](../../apps/platform-api/src/modules/platform-saved-views/acl.ts), [저장·복원](../../packages/sdk/kernel/src/saved-view/useSavedViews.tsx), §21.3.
- 복제는 새 ID와 소유자의 독립 객체를 만든다. 공식 등록본의 복제본도 나만 볼 수 있는 상태(`private`, `approval: none`)에서 시작한다. 원본 ID를 기록하지 않고 원본의 이후 변경을 따라가지 않는다. 그룹에서 빠지거나 공유가 회수되면 받은 사람의 목록에서 사라지고, 먼저 저장한 복제본은 복제한 사람에게 남는다. [새 뷰 저장](../../packages/sdk/kernel/src/saved-view/useSavedViews.tsx), [서버 저장·목록](../../apps/platform-api/src/modules/platform-saved-views/service.ts).
- 분석 보드는 메뉴 화면 여러 개를 나란히 놓고, 내 메뉴는 화면 하나의 패널 조합을 담는다(§21.1). 공유·복제·내보내기·링크는 원래 데이터 권한을 늘리지 않는다. 저장된 뷰는 객체 ACL을 적용하고, 메뉴·Scope·room 권한은 열 때 데이터 경계에서 다시 판정한다. [ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md), [ADR-0099](../adr/0099-server-saved-view-persistence.md).

### 21.3 선택기·저장·주소 (Decided)

- 표의 항목이 없으면(옛 뷰 포함) 그 표의 설정을 바꾸지 않고 `수정됨` 비교에도 넣지 않는다. `{}`는 선언 묶음으로 복귀한다. `basis`가 현재 선언과 다르면 없는 항목처럼 다룬다. `수정됨`은 저장본을 바꾸지 않고 적용과 같은 유효 묶음으로 투영하여 주소와 참여 중인 호환 표 상태를 비교하며, 진입·history의 선택 유지 판정은 주소만 비교한다(history 드릴 경로 예외는 아래).
- 새 메뉴 뷰 저장과 `현재 뷰에 저장`은 참여 중인 모든 표의 항목을 쓰고, 마운트되지 않은 표의 기존 항목은 보존한다. 표 상태는 성공한 뷰 적용에서만 설정에 쓰며, 이동 보류·취소·실패·명시 주소에 양보한 기본 적용은 쓰지 않는다. 적용 토큰의 키는 호환 등록이 수락할 때만 소비한다. 서버 설정 읽기와 표 키 파생이 끝나기 전에는 수락하지 않고, 호환 선언으로 바뀌거나 호환 표가 마운트되면 대기 항목을 다시 시도한다. 수락한 같은 적용의 재마운트는 재적용하지 않고 선택 해제·변경은 늦은 적용을 폐기한다. 적용은 알려진 열을 가진 묶음만 개인 설정에 쓰며 같은 유효값은 쓰지 않는다. 묶음 이외의 열 순서·폭·보이기·핀은 보존한다.

- 저장된 뷰는 적용한 조건을 다루는 조회 도구행이 진입점이므로 Apply 조회 메뉴(`query.mode: 'apply'`)에서만 제공한다. 진입점은 조회 도구행 안의 **현재 뷰 선택기**다(이름 검색, 공유 대상 필터, 현재 항목 체크, `내 기본` 별도 표식, `수정됨`, 저장 메뉴). 추가 고정 행을 만들지 않고 정상 완료 메시지는 기존 알림 패턴을 쓴다. `뷰 관리`는 소유자·저장 내용·승인 큐·낡음/권한 설명을 요청할 때만 여는 표면이며 일상 조회 중 자동으로 열거나 본문 폭을 고정 점유하지 않는다. 승인 대기는 이 표면의 필터로 직접 연다.
- `현재 뷰에 저장`과 `새 뷰로 저장`은 분리한다. 수정되지 않은 현재 조건도 새로 저장할 수 있고 저장 경로는 항상 제공한다. `저장본으로 되돌리기`(뷰 저장본)와 조회의 `초안 되돌리기`(미적용 초안)를 구별하고, `미적용 변경`과 `저장되지 않은 변경`을 구분해 보인다. 뷰 전환으로 변경을 버릴 때는 저장/버리기/취소를 준다. **적용한 조건을 저장**하는 것이 기본이며 초안이 있으면 적용 뒤 저장하도록 안내한다. `현재 뷰에 저장`은 이 메뉴가 지원하는 Context·page 키만 적용값으로 바꾸고(비운 키는 비운다), 지원하지 않는 Context·page 키와 사용자가 기간을 바꾸지 않은 상대 기간 규칙은 저장본 그대로 둔다. `membershipBasis`는 Condition과 PRC 그룹이 함께 쓰므로, 저장본에 이 메뉴가 지원하지 않는 쪽이 있으면 저장된 기준(없으면 현재 소속)을 그대로 둔다. 지원하는 쪽에서 기준을 바꿔도 숨은 쪽의 뜻이 바뀌므로 그 변경은 이 뷰에 저장되지 않고, 뷰는 `수정됨`으로 남는다.
- **이름 바꾸기 (#3764):** 현재 뷰 선택기의 행 동작에 `이름 바꾸기`가 있다(객체 capability `canEdit`인 뷰만). 목록의 `expectedVersion`으로 `update`에 `name`만 보내므로 저장한 조건·패널·공유 대상·ID는 그대로다. 앞뒤 공백은 지우고 빈 이름은 거부한다. 이름이 그대로이거나 저장된 이름이 이미 입력한 이름과 같으면 쓰지 않고 닫는다. 충돌·거부·목록 다시 읽기 실패는 대화상자에 사유로 남기고 입력한 이름을 지킨다. 충돌한 판으로는 다시 쓰지 않는다: 목록이 더 새 판을 읽어 올 때까지 쓰기를 막고(다시 읽는 중, 읽기 실패와 다시 시도, 뷰가 사라짐, 권한 잃음을 사유로 보인다), 읽어 오면 저장된 이름을 함께 보인다. 쓰는 동안 이름 칸은 읽기 전용이고 닫힌 대화상자의 늦은 답은 무시한다. 공식 뷰의 이름 변경은 다른 내용 편집처럼 신청본이 되며, 승인 전에는 다른 사람에게 기존 이름이 보인다. 같은 이름은 막지 않는다(새 뷰 저장과 같다).
- 개인 기본은 사용자·메뉴별 시작점이며 해제할 수 있다. 직접 링크·새로고침·history의 명시 주소를 기본 뷰로 덮어쓰거나 누락 키를 기본에서 채우지 않는다(§6.4). 일반 메뉴 진입의 기본 적용 경로와 그때의 주소 물질화는 구현 노드가 정한다. 선택한 뷰 ID/버전과 명시 주소가 충돌하면 명시 주소가 이긴다. 복원 결과를 링크로 복사하면 뷰 ID가 아니라 물질화된 Context를 재현한다(`savedViewToken` 예약은 §6.4의 `s`로 대체).
- 수락된 Back/Forward에서 출발지와 도착지의 메뉴·Scope가 같다고 확인되면, 선택한 메뉴 뷰와 도착 주소를 비교할 때 드릴 경로 키(`drill.levels`의 단계·나누기 기준 키와 `drill.resetKeys`)를 제외한다. 나머지 적용 Context와 page 키가 같으면 뷰 선택과 배치 식별자를 유지한다. `수정됨`과 `저장되지 않은 변경`은 드릴 경로를 포함한 저장본과 계속 비교한다.
- 해석 중인 짧은 상태 주소에서 출발하면 출발 메뉴와 Scope는 미상으로 다루고 선언된 드릴 경로 키까지 비교한다. 메뉴나 Scope가 달라진 이동과 직접 연 주소·새로고침에도 주소 우선 규칙을 적용한다. 뷰를 해제하거나 전환하면 앞선 이력 이동의 예외는 끝난다.
- 복원한 나누기 기준도 주소 재현 때 §6.4의 형식과 사용 가능 여부를 판정한다.
- `query.autoApplyDefault` 첫 진입 판정 중에는 선택기를 유지해 목록 읽기를 공유하고, 뷰 선택과 저장본 복원을 잠근다. 조회 바는 기존 적용 중 상태를 보여 준다. 판정이 끝나면 두 동작을 다시 쓸 수 있다(§5).
- 최근 실행(QueryHistory, §6)은 별도 경로다. 뷰 목록에 섞지 않고 복원은 초안이며 자동 실행·등록이 없다.
- 낡은 뷰(메뉴 스키마·축·지표 버전 변경)와 권한 부족은 이유와 안전한 갱신 경로(의미를 보존하는 이행만 미리보기 후 확정, 아니면 기존 조건을 보존한 채 다시 선택)를 준다. 무효 축을 제거해 무제약으로 만들거나 빈 교집합을 전체로 바꾸지 않는다. 서버 거부 때 기존 결과를 새 뷰 결과로 남기지 않는다.
- 키보드(§26, Windows): 뷰 행과 `⋯`는 독립 포커스 대상, 검색→항목→동작, Enter/Space, Escape는 한 단계씩 닫고 트리거로 복귀한다. 중첩 대화상자는 닫힌 부모로 포커스를 돌리지 않는다. 비활성 사유는 키보드로 읽을 수 있다.

### 21.4 서버 몫 (정책 Decided, ADR-0099)

저장소는 `SavedViewStore` 포트(앱이 `PlatformProvider`에 주입, QueryHistory와 같은 방식; 없으면 기능과 UI가 없다)다. mock 빌드는 브라우저 로컬 시뮬레이션이고, 실서버 조립은 `@ap/http-adapter`의 HTTP 저장소(같은 transport·세션·CSRF)를 주입한다.

- **결정됨([ADR-0099](../adr/0099-server-saved-view-persistence.md), 2026-10-29)**: 객체 ACL만 서버가 판정, 회수 뒤 소유자 비공개(승인본 유지), 대기 제안과 승인본 분리, 공유 그룹 관리자, 낙관적 동시성(`expectedVersion` 원자), 감사에 페이로드 없음, 브라우저 로컬 이전의 멱등·부분 실패 복구, 사람 조회는 같은 workspace의 내부 구성원으로 한정하며 소속(`affiliation`)은 ADR-0099 §6의 사람 디렉터리 규칙을 따른다. 전송 계약은 `@ap/contract-schemas`의 명령·응답 스키마다. 시안의 임의 재등록은 계약이 아니다.
- **구현됨(#1105a)**: `POST /api/v1/platform/saved-views/commands`·`POST /api/v1/platform/people/lookup`(Fastify, `platform` 스키마 저장, 감사, 이전 멱등). 세부는 ADR-0099 §6.
- **공식 신청과 판정(#2765)**

  | 동작 | 권한 | 조건과 결과 |
  | --- | --- | --- |
  | 공식 신청 (`requestOfficial`) | 뷰 소유자 | 승인 대기로 전환하고 공개 대상을 유지한다. |
  | 승인 (`decide`) | 공식 승인 권한 | 대기 중인 신청을 승인하고 뷰를 공식 등록한다. 메모는 선택이다. |
  | 반려 (`decide`) | 공식 승인 권한 | 대기 중인 신청에 공백을 제외한 반려 이유가 필요하다. 공식 뷰의 대기 수정은 승인본에 반영하지 않는다. |
  | 승인 회수 (`revoke`) | 공식 승인 권한 | 공식 등록을 해제해 비공개로 돌아가며, 승인본은 유지하고 제안은 지운다. |
  | 신청 회수 (`withdraw`) | 신청한 뷰 소유자 (`canWithdraw`) | 승인 대기 중에 가능하다(`APPROVAL_TRANSITIONS.withdraw`: `pending` → `none` \| `approved`). 첫 신청은 공개 대상을 유지한 채 `none`으로 돌아가고, 공식 뷰 변경 신청은 제안을 지워 승인본을 유지한다. |

  공식 승인 권한은 Workspace 관리 권한(`console:access`) 또는 해당 공간의 활성 `saved_view.approve` 부여로 결정한다([ADR-0176](../adr/0176-user-analysis-menu-one-definition-two-homes.md), #2765). 서버는 메뉴 선언 스냅샷에서 공간을 찾고, 명령의 잠금 뒤 같은 트랜잭션에서 권한을 확인한다. 조건 세트·전역 메뉴·스냅샷에서 공간을 찾을 수 없는 메뉴는 관리자만 처리한다. 공간 승인자는 본인 신청을 승인하거나 반려할 수 없다. 공간 부여는 운영자가 직접 하며 권한 신청 대상에서 제외한다.

  관리자가 아닌 행위자의 `decide`·`revoke` 명령에서 대상이 없거나 접근할 수 없으면 두 경우 모두 `detail` 없이 `forbidden`을 반환한다. 다른 공간에만 승인 권한이 있는 행위자에게도 같은 규칙을 적용한다.

  공식 뷰 변경 신청이 대기 중이면 소유자와 승인 권한자는 제안을 보고 일반 열람자는 기존 승인본을 본다. 첫 신청이 대기 중이면 기존 공개 대상은 같은 뷰를 `pending` 상태로 읽는다. 신청 회수도 `expectedVersion`을 비교하고 뷰 ID와 새 버전을 감사에 남긴다. `withdraw`는 선택적 포트 메서드이며 미지원 저장소에서는 신청 회수 기능을 제공하지 않는다.
- **HTTP 저장소·브라우저 이전·이름 조회** (추적 #1105b; 실서버 UI 검증 범위·사유·재개 조건은 [backlog](../../.planning/backlog.md)): `@ap/http-adapter`의 HTTP 저장소는 저장된 뷰 명령을 모두 엄격한 `version 1` 본문(행위자 키 없음)과 현재 CSRF(읽기 포함)로 보내고, 응답은 명령별 깊은 가드로 검사한다. 이전 서버의 삭제 재전송 조건은 [HTTP 전송 계약](../integration/http-adapter-contract.md)을 따른다. 키의 `userId`가 현재 행위자와 다르면 네트워크 없이 빈 값·`null`·`forbidden`을 낸다. 변경 명령의 전송·응답 오류는 `unavailable`, 문서화된 422는 `invalid`, 도메인 `Result`는 그대로다. `importLocal`은 포트가 아니라 `bootstrapHttpAdapter` ready 결과의 별도 함수다. 앱 `src/real/local-import.ts`는 현재 행위자의 옛 브라우저 로컬 버킷을 직접 읽어(시드·mock 저장소 미사용, 없거나 읽을 수 없으면 0행) 비공개 초안으로만 올린다. 공유·승인·그룹·원래 소유자는 권위로 올리지 않는다. 행위자별 이전 매니페스트(토큰·전송 행·행별 영수증)를 `platform:saved-views:v1` Web Lock 아래에서 저장하고 서버의 행별 결과만 영수증이 된다. 로컬 원본은 어떤 결과에서도 지우지 않는다. 이전은 실어댑터 조립마다 한 번(30초 상한) 돌고 목록·기본 읽기가 그것을 기다린다. 사람 이름은 셸이 보이는 항목의 소유자·공유 대상·신청자 id를 `lookupPeople`(청크 200)로 정확 조회해 얻는다.
- **받아들인 한계(#1105b)**: 저장·그룹 만들기는 멱등 키가 없어 응답을 못 받은 타임아웃 뒤 효과를 알 수 없고, 사용자가 다시 시도하면 중복될 수 있다. 매니페스트가 만들어진 뒤 새로 생긴 로컬 행, 바뀐 원본, 로컬 공유 그룹·조직 팀 그룹, 외부·데모 id는 올리지 않고 브라우저에 남긴다(복구 화면은 backlog).
- **구현 안 함**: 조직 팀 공유(재개 조건은 backlog).

Saved View가 권한을 우회하지 않도록 열기·복원 때 데이터 경계가 Scope를 다시 검증한다. 구현 승인 범위는 ADR-0092·ADR-0099와 #1011이 정한다(`../overview/roadmap-and-open-questions.md`의 가설은 구현 승인이 아니다).
