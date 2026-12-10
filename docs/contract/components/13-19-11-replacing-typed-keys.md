#### 사람이 입력하던 키의 대체

| 전 | 대체 |
| --- | --- |
| 담당·귀속 Actor ID(UUID) | `PersonPicker`: 이름으로 찾고 이름·부서를 보이며 선택지가 하나면 미리 고른다 |
| SW ID | `EntityPicker`(SW 버전 이름) |
| 개선 아이템 대상 «외부 키» | 기존 `TargetPicker` 출처로 대상 검색. 원시 키 입력은 없앤다 |
| 슬러그·EV Template ID·카탈로그 코드 | `DerivedKeyField`: 이름에서 만들고 «고급»에서 고칠 수 있으며 규칙 위반은 그 칸에 말한다. 비 ASCII 이름은 생성된 키를 쓴다 |
| 샘플 위치와 SHA-256, «경로⇥SHA» 텍스트 | `FileSourceInput`: 파일을 첨부·끌어놓고 해시는 시스템이 계산한다. 등록된 Source에 남아야 하는 파일은 그 Source 목록에서 고른다 |
| 행 라벨·접근성 이름의 원시 id | 사람이 읽는 식별자(이름 또는 «모델 · Round · 요청 시각») |
| 브라우저 기본 날짜 입력 | `@ap/ui`의 `DatePicker`(YYYY-MM-DD)와 «+1일 / +7일 / +30일» 칩 |

