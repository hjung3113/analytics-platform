### Platform Component

여러 도메인에서 동일한 플랫폼 의미를 갖는 컴포넌트다.

#### FileAttachButton

`FileAttachButton`의 호출자는 `profile: UploadFileProfile`, 허용하는 확장자 목록 `accept`(`['.csv', '.batch.json']` 등), 서버가 보관한 파일을 받을 `onUploaded(file: UploadedFile)`을 선언한다. 호출자가 업로드 권한과 저장한 파일을 레코드에 연결하는 동작을 맡는다. `multiple`을 켜면 여러 파일을 한 번에 고를 수 있고 각 파일은 자기 멱등 키로 전송한다. 선택 `label`의 기본값은 «파일 첨부»/«Attach file»이다. `disabled`는 새 선택과 재시도를 막고, `disabledReason`은 버튼 옆과 접근성 설명에 표시한다. 선택 콜백 `canPickFile`은 선택 창을 열기 직전, 파일을 받을 때, 업로드를 시작할 때 실행된다. 첨부 대상이나 목록 상태가 바뀔 수 있는 호출부는 이 콜백에서 현재 결정을 확인하고, 이전 선택과 업로드를 폐기할 때 `generation`을 바꾼다.

`children({ button, rows })`로 배치한다. 첨부 섹션 머리의 동작 슬롯에는 `button`, 목록 자리에는 `rows`를 둔다. 행이 없으면 `rows`가 `null`이다. `uploadFile` 포트가 없는 환경에서는 버튼 자리에 사유를 표시한다. 활성 버튼은 Enter와 Space로 파일 선택 창을 연다. 같은 화면에서 첨부 대상을 바꿀 수 있는 호출자는 대상이 바뀔 때 `generation`도 바꾼다. 세션, Scope, 화면, 첨부 대상, `profile`, `accept`의 내용 또는 `dropZone` 제공 여부가 바뀌거나 섹션이 사라지면 진행 중인 업로드와 폴더 읽기를 중단하고 모든 행을 지운다.

끌어놓기 영역이 없는 선택기에 `disabledReasonPlacement="rows"`를 지정하면 비활성 사유를 `rows` 맨 앞에 한 번 표시한다. 파일 행이 없어도 사유가 있으면 `rows`를 넘긴다. 버튼은 해당 사유를 `aria-describedby`로 가리킨다. 기본값 `"button"`과 끌어놓기 영역에서는 버튼과 함께 사유를 표시한다.

