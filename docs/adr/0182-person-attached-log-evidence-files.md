# 항목 첨부(사람이 항목에 올린 파일)는 항목의 읽기 권한을 따르고 열람마다 기록한다

상태: **Decided (2026-12-08, v0.61.0).** 결정자: 사용자 — #3752 W-3752 보고서의 추천안 «사람이 올린 원본 로그 파일을 플랫폼이 보관하고, 그 항목을 볼 수 있는 사람은 모두 열어 볼 수 있게 … 열람·내려받기마다 기록을 남기고, 삭제는 관리자만 사유와 함께», 보관 «항목과 함께 보관, 관리자 삭제는 사유와 tombstone, 떼어내기 없음»(소유자 2026-12-07 «나머지는 추천대로», 팀장 전달 2026-12-08, [#3807](https://github.com/hjung3113/analytics-platform/issues/3807)). | 플랫폼 — 결정 4·6의 구조(별도 사건 표, 감사 형태, 첨부 권한 재사용)는 [ADR-0119](0119-log-explorer-source-read-port-and-evidence-refs.md)·[ADR-0123](0123-entity-links-extend-to-targets-without-managed-system.md)와 첨부 모듈의 감사·읽기 게이트·연결 규칙(ATT-04·ATT-12·ATT-10)에서 유도했다. 되돌릴 수 있음. 개정 2026-12-08(#3807, rq4 Q17): 연결 자격은 해시가 아니라 저장된 올리기 프로필. Round의 받은 로그는 [ADR-0184](0184-received-logs-stored-as-archive-attachments.md)가 같은 권한·감사·삭제 규칙으로 따른다.

## 배경

사람 등록 항목(`validation_issue`, [설계](../design/features/log-lifecycle/validation-issues-discussion.md))은 지금 근거로 Source 안의 위치(`EvidenceRef`)만 받는다. [ADR-0119](0119-log-explorer-source-read-port-and-evidence-refs.md) 결정 1·3은 원본 본문을 플랫폼에 저장하지 않고 근거 위치만 저장하며, [ADR-0117](0117-validation-request-queue-claim-lease-heartbeat.md) 결정 7은 검증 결과에 위치·해시와 짧은 발췌만 둔다. 둘 다 원본이 Source 소유자에게 있다는 전제다. 그런데 사람이 직접 가진 로그 파일(장비에서 받은 파일, 다른 사람이 보낸 파일)은 Source에 없어 위치로 가리킬 수 없다. H6 답(2026-11-12)은 «최초에는 안전한 기존 참조만»이었고, 소유자가 #3752에서 항목에 파일(항목 첨부)을 받기로 정했다.

## 결정

1. **항목 첨부(사람이 올린 파일)는 플랫폼 첨부 저장소에 보관한다.** 사람 등록 항목에 한해 ADR-0119 결정 1·3을 개정한다. 파일은 첨부(`voc.voc_attachments`)이고 부모 종류는 `validation_issue`이며, `data-file` 올리기가 저장한 업로드만 연결된다(`intake_profile`, ATT-10, [ADR-0140 개정](0140-generic-file-upload-port.md#개정-2026-12-08-3807)). Source에서 온 근거 위치(`validationIssueLinkEvidence`)와 검증 결과의 근거·발췌는 바뀌지 않는다: ADR-0119 결정 3과 ADR-0117 결정 7대로 Source 권한으로 읽는다.
2. **읽기 권한은 부모 항목의 읽기 권한이다.** `platform:view`와 같은 Workspace, 그 항목을 볼 수 있는 객체 접근(개발 건·첫 Round, `issueVisibleSql`)이 있으면 내려받을 수 있다. 항목 상세·토론 읽기와 같은 규칙 하나다. VOC·Round 권한과 Source 권한은 묻지 않는다: 파일의 출처가 Source가 아니라 올린 사람이기 때문이다. 다른 Workspace·숨은 항목·없는 항목의 파일은 거절된다.
3. **모든 열람은 본문 없는 감사 한 줄을 먼저 남긴다.** 내려받기와 미리보기(#3807 c1)마다 `attachment_read`(첨부 ID, 부모 종류, 항목 ID, 열람 방식 `download`·`preview`, 행위자, 미리보기는 요청한 행 창 `{from, limit}`도)를 쓴다. 파일 이름과 바이트는 감사에 없다(파일 이름은 개인정보를 담을 수 있다, ATT-04). 감사를 쓰지 못하면 열람이 실패한다: 기록 없는 열람은 없다.
4. **올리기는 항목에 댓글을 쓸 권리다.** `lifecycle.issue.contribute`와 항목 읽기가 있어야 하고, 한 번에 자기 업로드 1–10개를 원자적으로 연결한다. 하나라도 거절되면 모두 되돌린다. 연결마다 `attached` 사건을 항목의 활동에 남긴다. 사건은 기존 필드 정정 사건 표와 별도인 추가 전용 표에 둔다(필드 정정 표는 `field`가 필수라 다른 종류를 섞으면 제약이 깨진다).
5. **삭제는 관리자만, 사유와 함께 하고 tombstone을 남긴다.** 올린 사람도 삭제하지 못한다. 삭제는 `deleted` 사건(사유 1–500자)을 남기고 파일을 보관 상태로 바꾼 뒤 바이트를 실제로 지운다(#3807 h). 떼어내기(다른 부모로 옮기거나 연결만 푸는 것)는 없다: 연결된 첨부는 부모를 바꾸지 않는다([ADR-0123](0123-entity-links-extend-to-targets-without-managed-system.md)의 수동 검증 첨부와 같음). 사건 표는 처음부터 `deleted`와 사유를 받아 둔다.
6. **Entity Link 쌍은 더하지 않는다.** ADR-0123의 Managed System 없는 쌍은 Round 수동 검증 첨부 하나 그대로다. 항목 파일은 부모 종류로 항목에 묶이고, 첨부 읽기는 그 부모의 reader가 판단한다(ADR-0123 결정 6과 같은 원칙).

## 대안과 버리는 이유

- **Source에 올리고 위치만 저장:** 사람이 가진 파일을 받을 Source 소유자가 없고, 사람이 업로드할 Source 쓰기 경로도 없다.
- **Round 수동 검증 첨부로 올림:** 쓰기 권한이 `lifecycle.round.manage`라 항목을 보고한 사람이 붙일 수 없고, 열린 Round에만 붙는다. 항목과 보관 기간·삭제 규칙도 다르다.
- **Source 권한으로 읽기:** 파일에 Source가 없어 판단할 소유자가 없다.
- **올린 사람 삭제 허용:** 토론에서 인용한 근거가 조용히 사라진다. 사유·tombstone과 관리자 판단을 거치게 한다.
- **감사 없이 열람(또는 내려받기만 기록):** 원본 로그는 민감도가 높아 누가 언제 봤는지 남겨야 한다(ADR-0119 결정 5의 «모든 읽기 감사»와 같은 이유).

## 결과

- 첨부 모듈: 바이트를 돌려주는 모든 읽기(내려받기, 이후 미리보기)는 읽기 관문 `admitRead` 하나를 지나고, 그 관문이 권한 판정 뒤, 바이트를 읽기 전에 `AttachmentParentReader.recordRead`(선택)를 부른다. 규칙은 [첨부 모듈 AGENTS](../../apps/platform-api/src/modules/attachments/AGENTS.md)(ATT-12)가 소유한다.
- log-lifecycle: `issueAttachmentParent` reader, 동작 `logLifecycle.validationIssueAttachFiles`, 사건 표 `log_lifecycle.validation_issue_attachment_event`(마이그레이션 0156), 활동 읽기의 `attachment` 항목. 필드·오류·감사는 [log-lifecycle API](../architecture/platform-api/api/log-lifecycle.md#merged-validation-issue-activity-3763b), 저장은 [설계](../design/features/log-lifecycle/README.md) §3과 마이그레이션이 소유한다.
- [사람 등록 항목 설계](../design/features/log-lifecycle/validation-issues-discussion.md) H6을 이 결정으로 바꾼다. 미리보기(#3807 c1·c2), 행 인용(#3807 d), 삭제(#3807 h), 화면(#3807 e1·e2·f·g)은 같은 이슈의 이후 노드다.
