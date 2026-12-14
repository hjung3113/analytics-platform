#### FileAttachmentRegion / useFileAttachments

- `FileAttachmentRegion`은 데이터 파일의 «첨부» 섹션에 `FileAttachButton`과 업로드 행, 파일 링크·크기·미리보기·삭제를 배치한다. 호출자는 파일 목록과 읽기 수명, `canAttach`·`canDelete`, 업로드 차단 사유, 삭제 안내와 연결 실패 문구를 넘긴다. `renderMetadata`는 파일별 작성자·시각 표시 자리다. `status`에는 목록의 읽기·오류·더 보기 상태를 넣는다. `appearance="card"`는 테두리와 제목 옆 파일 수를 표시한다.
- `useFileAttachments`는 업로드가 끝난 순서로 `linkFile(id)`를 한 번에 하나씩 호출한다. 연결 응답이 확정 거절(`forbidden`·`not_found`·`invalid`·`conflict`)이면(재전송 응답 포함) 재시도 버튼 없이 `linkFailed` 문구 뒤에 거절 사유를 표시하고, 일시 오류(`unknown`·`error`·예외·커널의 `not_ready`)일 때만 파일별 재시도를 표시하며 실패 행이 남아 있는 동안은 `canAttach`가 꺼져도 영역을 유지한다. 응답이 같은 요청의 `retry`를 제공하면 그 요청을 다시 보낸다. 연결 성공 시 선택 `onLinked`를 호출한다. 목록 재조회 중에도 훅을 살려 두고 대상·세션·Scope가 바뀌면 새로 마운트한다. `deleteFile(id, reason)`은 사유를 입력한 뒤 호출하고, 서버의 `reason` 오류는 입력 칸에 표시한다.
- `fetchPreview`는 미리보기 조회의 계약 응답을 반환한다. `canCite`가 참이면 새 파일 미리보기에서 행을 고를 수 있다. 훅은 `ROW_REFERENCE_LIMITS`의 행 수와 댓글당 개수 상한을 적용하고 `composer(locked)`에 제거 가능한 칩을, `references`에 전송할 값을 제공한다. 호출자는 `draft`·`updateDraft`로 인용 초안을 댓글 본문과 같은 수명에 두고 전송 성공 시 함께 비운다. `attachmentReferenceError`는 전송의 인용 필드 오류 문구를 제공한다.
- 호출자는 권한을 확인한 조회에서 삭제가 확인된 파일 ID를 `archivedAttachmentIds`에 넘긴다. 목록의 한 페이지에 파일이 없는 것만으로 삭제를 판정하지 않는다. 삭제가 확인된 초안 인용은 `file: null`로 저장한다. 이 칩은 이름과 미리보기 없이 행 범위와 제거 버튼을 표시한다. `citationCheckPending` 중에는 확인을 기다리는 칩을 숨긴다. 호출자는 훅의 `submitBlockedReason`을 `RichCommentComposer`에 넘긴다. 작성기는 사유를 안내하고 새 전송을 막으며 본문 편집과 표시된 인용의 제거를 허용한다.
- 활동의 첨부 행은 `FileAttachmentEntry`로 파일 링크·크기와 선택 미리보기를 표시한다. 삭제된 파일은 이름을 감추고 삭제 항목에 사유를 표시한다. 게시된 인용은 훅의 `readChip`으로 저장된 범위를 열며, 삭제된 파일의 인용은 비활성 칩이다.

