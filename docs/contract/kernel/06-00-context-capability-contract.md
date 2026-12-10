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

VOC 행: `/voc`(내 VOC)는 `myActivity` 그룹의 기능 신고자 화면(다리, [ADR-0071](../../adr/0071-feedbackops-screen-bridge-and-api-fo-edge-prefix.md), #654)이고 `/voc/:vocId`(내 VOC 상세)는 그 아래 navHidden 상세다. 세션 사용자 기준 읽기라 전역 Context를 모두 `unsupported`로 선언한다. 페이지 키는 `/voc`가 `q`·`status`·`sort`·`focus`(`focus`는 셸 상세 패널, 잘못된 값은 거부하고 보존, §6.4), 상세가 `returnTo`다. VOC 처리 워크플로는 기능이 전담한다([ADR-0027](../../adr/0027-feedbackops-stays-standalone-entry-links.md)).

