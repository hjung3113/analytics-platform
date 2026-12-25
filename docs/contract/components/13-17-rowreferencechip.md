### RowReferenceChip

- 소비자는 파일 이름(`fileName`), 삭제 상태(`deleted`), 시트(`sheet`), 원본 시작·끝 행(`rowFrom`, `rowTo`), `onOpen`을 넘긴다. 파일, 시트가 있을 때는 시트, 행 범위를 한 줄에 보인다. 공간이 부족하면 파일명과 시트명만 줄여 표시한다. 버튼의 접근성 이름은 파일명·시트명·행 범위 전체를 읽는다. 클릭하거나 Enter/Space를 누르면 `onOpen`을 호출한다. 소비자는 이 콜백에서 `FilePreview`를 해당 `initialRange`로 연다. 지금 열 수 없는 파일이면 `onOpen`을 생략한다. 그러면 칩은 버튼 없이 표시되고 보조 기술은 칩의 글자를 읽는다.
- 삭제된 파일은 이름과 시트를 감추고 «삭제된 파일 · 3–7행»처럼 범위만 남긴다. 칩은 흐린 글자로 보이며 포커스를 받거나 열리지 않는다. 작성기의 `RichCommentComposer.references`와 활동 항목의 `ActivityStreamEntry.references`에 칩을 넣을 수 있다.

