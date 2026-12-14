# 입력·수정은 한 계약을 따르고, 있는 값은 읽는 자리에서 고치며, 글은 한 문서 형식으로 쓴다

상태: **Decided (2026-12-09, v0.61.0).** 결정자: 사용자 — #3764 입력·수정 원칙 사양의 §5 Q1–Q7 «모두 추천대로»(소유자 2026-12-09 «ㅇㅋ», 팀장 전달). 사양 전문은 [#3764 댓글](https://github.com/hjung3113/analytics-platform/issues/3764#issuecomment-7545584159).

## 배경

쓰기 화면 96곳의 실제 점검에서 같은 일을 하는 조각(`UndoToast`, `DirtyConfirmation`, `useUnsavedGuard`, `useSessionDraft`, `useValidatedSubmit`, `Button.disabledReason`, `StatusChangeControl`, `AccessRequestEntry`, `FormLayout`)이 이미 있는데 화면마다 일부만 이어 붙여, 저장하지 않은 변경을 다루는 방식이 다섯 가지이고 Ctrl/Cmd+Enter가 어디서도 안 되며 되돌리기는 한 화면에만 있고 필수 표시가 둘이었다. 서식도 `surface` 이름이 정했다: `voc-description`만 표·제목·코드 블록·이미지를 쓰고 `comment`·기술 Item 본문은 평문이거나 문단·목록뿐이다. 이 차이에는 보안·무결성·접근성 이유가 없다. 루트 AGENTS.md는 SDK 제약을 그런 이유가 있을 때만 두라고 한다.

## 결정

1. **규칙 12개와 조각을 [입력·수정 계약](../contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183)에 둔다.** 새 화면은 규칙을 직접 구현하지 않고 조각(`FormSurface`, `InlineEdit` 계열, `useActionOutcome`, `PersonPicker` 등)을 쓴다. 규칙 3·5·7·10·11은 린트와 쓰기 면 계약 시험이 지키게 한다.
2. **이미 있는 값은 읽는 자리에서 제자리로 고치고, 폼은 만들 때만 쓴다.** 짧은 값은 스스로 저장, 긴 글은 명시 저장(Ctrl/Cmd+Enter, 포커스 이탈은 저장도 닫기도 하지 않음). 저장은 기준 버전을 싣고, 낡은 저장은 글을 남긴 채 충돌 안내와 «내 내용으로 저장»을 낸다. 감사·버전은 메뉴의 기존 쓰기 경로가 그대로 맡는다(Q1 외 조각 결정).
3. **서식은 읽는 사람으로 나눈다.** 작업 그룹 안 독자는 한 `document` 집합(현재 `voc-description` 집합 + 멘션)이고 `voc-description`·`internal-comment`·`comment`가 그것으로 풀린다. 새 소비자 표면 이름을 만들지 않는다(Q1 «넓힌다»). 작업 그룹 밖 독자(`public-update`, `reporter-reply`)는 `external`로 멘션 없이 좁게 두되 표와 코드 블록은 허용한다(Q6). 허용 목록은 보안 경계 하나이고, 자리마다 다른 것은 메뉴가 선언하는 표현(`toolbar: 'full' | 'compact'`)과 공급자 capability뿐이다.
4. **서식 본문 저장은 칸마다 `*_rich` jsonb + 기존 `text` 평문 추출본이다.** 검색·발췌·유도 초안이 그대로 동작한다. 옛 행은 문단 문서로 읽는다. 표의 평문 추출은 셀 사이 탭, 행 사이 줄바꿈이다.
5. **스프레드시트는 원본이자 목적지다.** 표 붙여넣기, TSV 복사, 한도 초과 시 첨부 권유, 다행 입력 격자.
6. **변경 사유는 사유가 곧 기록일 때만 필수다.** Item 수정 계약의 사유(필수, ≤500자)는 선택이 되고 비우면 자동 요약이 기록된다(Q2). 필수로 남는 결정 목록은 계약에 둔다.
7. **기본 동작 변경을 한 묶음으로 승인한다(Q4):** 제출 단추는 `disabled`가 아니라 항상 눌러 검증, Ctrl/Cmd+Enter 제출, 첫 칸 포커스, 저장하지 않은 변경 질문 하나, 서식 칸 표 붙여넣기. 필수 표시는 글자 «필수»가 기본(Q3).
8. **VOC 수정 권한(Q5):** 작성자는 닫히기 전까지 설명을 고칠 수 있고, 처리자는 제목을 고칠 수 있으며, 모든 수정은 «수정됨»과 이력을 남긴다. 처리자는 신고자의 설명을 고치지 않는다(신고자 진술의 무결성).
9. **범위(Q7):** 실행 취소를 위한 서버 복원(공지·나만 보는 저장된 뷰·요청 취소), 댓글 수정·삭제와 이력, Item 댓글 멘션 알림을 이 결정의 일부로 만든다.

## 대안과 버리는 이유

- **`item-body`·`comment-rich` 새 표면:** 목록이 SDK·feature/shared·contracts 세 곳에서 늘고 댓글 층이 둘 남아 낮은 층을 고를 이유가 없다. 이름이 SDK 목록에 도메인 이름을 넣는다. Q1이 «넓힌다»여서 버린다(거절됐다면 `document` 하나를 옵트인으로 두는 안이 대체).
- **편집 세션 하나에 사유 하나:** 페이지 단위 저장이 있는 편집 모드가 돌아와 규칙 1을 지운다.
- **사유 선택의 오탈자 판정, 발행 리비전에만 필수:** 사용자가 예측할 수 없고 우회할 수 있는 규칙, 또는 사유를 선택으로 바꾼 뒤에는 필요 없는 구분.
- **포커스 이탈 저장:** 쓰다 만 글이 공개되거나 사라진다. 로컬 초안만 두는 방식은 남이 고친 최신 위에 덮어쓴다(기준 버전 없는 초안).
- **클라이언트에서 쓰기를 미루는 실행 취소:** 탭을 닫으면 쓰기가 사라진다. 서버 복원을 쓴다.

## 결과

- 소유 문서: [입력·수정 계약](../contract/components/13-19-00-input-edit-contract.md#입력수정-계약-decided-adr-0183), [DESIGN.md «입력 폼 화면»](../../packages/sdk/ui/src/forms/DESIGN.md#입력-폼-화면), [상세 표면 계약 §20](../contract/components/20-detail-surface.md#20-detail-surface-contract)(드로어는 조회, 수정은 제자리).
- 이 ADR은 [ADR-0127](0127-sdk-rich-editor-extensions-and-inline-attachment-images.md)의 표면별 capability를 읽는 사람 기준 두 집합으로 좁힌다(편집기 확장 구조는 그대로). `comment`·`internal-comment` 표면이 넓어지는 것은 계약 변경이므로 SDK `changes/`와 서버 허용 목록(`feature/shared`, `contracts`)·`contract-schemas`가 함께 바뀐다.
- 후속 구현은 #3764 작업 묶음(WP-1…14)으로 나뉜다. 각 묶음은 이 계약의 절을 인용하고 새 조각의 공개 API를 계약에 덧붙인다.

## 추가 결정 — 쓰기 시도의 주인

되돌릴 수 있는 즉시 쓰기는 `PlatformProvider`의 쓰기 시도 저장소와 `useWriteAttempts`를 쓴다. 화면을 떠나거나 두 곳에서 같은 행을 열어도 같은 시도를 이어 보고, 확정 성공을 읽기 갱신과 한 번의 토스트에 연결한다. 상태와 세대 경계는 [되돌리기와 확인](../contract/components/13-19-07-undo-and-confirmation.md#되돌리기와-확인)에 둔다.

TanStack mutation cache는 Provider와 수명이 맞지만 전송에 성공한 거절의 분류, 같은 대상의 중복 전송 차단, 알 수 없는 답 뒤의 키 재사용을 따로 구현해야 한다. `useMenuAction`과 그 전송 경로인 `launchWrite`는 훅 인스턴스가 시도를 관리하고 화면을 떠난 뒤에는 그 화면에 답을 전달하지 않는다. 이 쓰기는 새로 열린 화면에서도 같은 진행 상태와 완료를 받아야 한다. 별도의 되돌리기 타이머를 두면 토스트의 노출 시간과 멈춤, 밀려남을 두 곳에서 판단해야 하므로 운영 셸의 토스트가 실행 창을 관리한다.
