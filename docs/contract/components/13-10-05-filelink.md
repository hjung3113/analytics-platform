#### FileLink

호출자가 `id`, `name`과 선택 `deleted`를 넘긴다. 활성 파일은 보조 기술에서 숨긴 파일 아이콘과 이름을 표시하고, 어댑터의 `fileDownloadHref(id)`가 URL을 주면 이름을 내려받기 링크로 표시한다. URL을 얻을 수 없으면 이름을 평문으로 표시한다. `deleted` 값이 참이면 id와 이름을 생략할 수 있으며 «삭제된 파일»/«Deleted file»만 표시한다.


선택 `displayName`은 활성 파일의 표시 이름과 툴팁을 바꾼다. 다운로드의 파일 이름은 계속 `name`을 사용한다.
