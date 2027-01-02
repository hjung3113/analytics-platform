# 개선 아이템 플랫폼 기능 (#1328)

> **Status: 소유자 답 반영(2026-11-04) — §6 Q1–Q8을 추천대로 결정, 노드 a(스키마·읽기)·b(쓰기·이력·감사·`improvement.manage`)·c(Quest 메뉴 조회·mock)·d(소유자 A안 목록·상세·만들기 서랍) 구현됨, e의 담당 지정 알림(e1)·홈 담당 건수 카드(e2)와 f의 효과 확인(전후 비교 연결·판단/링크 저장) 구현됨, e의 분석 진입점(셸 슬롯 `analysisActions`의 머리 `⋯` 「개선 아이템 남기기」, `originPage` 분리, 대상 제안, #1424·#1408)도 구현됨, f의 편집형 표(#540) 남음.** 단 Q3의 「담당자가 User인 경우 본인 건 상태 변경 예외」는 지금 두지 않는다(팀장 결정, 되돌릴 수 있음; 실제 User 담당자 사례가 생기면 다시 연다). 근거: [ADR-0106 개정 2](../../adr/0106-improvement-task-is-quest.md)(개선 아이템은 플랫폼 DB, Quest는 BRAVO 소유, ID로만 가리킴). 지금 레포에는 노드 a·b의 DB·읽기·쓰기 API([api/improvement-items.md](../../architecture/platform-api/api/improvement-items.md))와 노드 c의 Quest 메뉴 조회(`improvement.quest`·`improvement.questSearch`, 서버 모듈 없음)가 있고, `platform/improvement-items`의 직속 목록·상세·만들기 서랍이 있다. 용어는 [GLOSSARY](../../../GLOSSARY.md)의 `과제(Quest)`·`개선 아이템`·`효과 확인`. 화면 선택은 아래 §4와 [ADR-0106 개정 3](../../adr/0106-improvement-task-is-quest.md)을 따른다.

## 1. 도메인

개선 아이템 = 분석으로 추론한 문제 하나와 그 조치 한 줄. 표시 번호 `IM-<n>`(워크스페이스별 원자 카운터, ADR-0109 결정 6 방식).

| 필드 | 내용 |
| --- | --- |
| `problem` | 추론한 문제(필수, 길이 상한) |
| `action` | 조치(상태가 조치 이상이면 필수) |
| `action_date` | 조치일. 날짜만 담는다(wall-clock, 시간대 변환 없음). 효과 확인의 기준일 |
| `status` | 아래 상태 흐름 |
| `assignee_id` | 플랫폼 사용자(없을 수 있음) |
| `targets` | 대상 설비·공정 여러 개: 종류(설비·공정) + 외부 키 + 표시 이름 스냅샷. 플랫폼에 설비 마스터가 없으므로 외부 키 문자열만 저장 |
| `quest_id` | BRAVO Quest의 ID 문자열(없을 수 있음, §2·Q2) + 표시 제목 스냅샷 |
| `origin` | 만든 분석 화면: 메뉴 id + 분석 Context(지표·기간·설비) 스냅샷. 교차 메뉴 링크 계약(`cross-menu-links.md`)대로 목적지 id와 Context를 분리해 저장하고, 상세에서 「분석 화면 열기」로 되돌아간다 |
| `effect_check` | 효과 확인 결과(`effective`·`ineffective`·`inconclusive`) + 판단 메모 + 확인에 쓴 전후 비교 링크(#1243) |

**상태 흐름:** `open`(문제 기록) → `in_progress`(조치 중) → `done`(조치 완료, `action_date` 필수) → `verified`(효과 확인됨, `effect_check` 필수). 어느 단계에서든 `dropped`(취소, 사유 필수). `done`·`verified`·`dropped`에서 이전 단계로의 되돌림은 `reopen` 한 동작으로만 하고 이력에 남긴다.

**합법 상태 쌍(원본, DB 트리거 `improvement_item_guard`와 API가 같은 표를 쓴다):** 앞으로 가는 이동 `open→in_progress`·`in_progress→done`·`done→verified`와 `open|in_progress|done|verified→dropped`는 `itemSetStatus`만 받는다. 되돌림 `done→in_progress`·`verified→done`·`dropped→open`은 `itemReopen`(사유 필수)만 받고, `itemSetStatus`에 보내면 `status:illegal_transition`이다. 되돌려도 `effect_*`·`drop_reason` 열은 그대로 두고 이력은 `item_event`에 남는다. 그 밖의 쌍과 같은 상태로의 이동은 모두 거절한다. 상태 이름은 화면에서 한국어(`문제 기록`·`조치 중`·`조치 완료`·`효과 확인됨`·`취소`).

**이력.** 필드 변경은 추가 전용 `improvement_item_event`(item, actor, 시각, 바뀐 필드 전·후 JSON, 사유)에 남긴다. 「설비별 적용 이력」은 `targets`로 이 표를 설비 기준으로 조회한 것이다(ADR-0106 개정 2). 별도 감사 기록은 기존 감사 패턴을 따른다.

## 2. Quest 참조 계약

- 플랫폼은 Quest를 **ID로만** 저장하고, BRAVO 쪽 읽기는 이 메뉴의 읽기 전용 메뉴 조회로 한다: `improvement.quest`(`{ id }`), `improvement.questSearch`(`{ query, status, page, pageSize }`). `PlatformAdapter` 포트가 아니다([ADR-0134](../../adr/0134-bravo-quest-leaves-platform-adapter-port.md)). 쓰기 없음. 구현은 사내 서버, 이 레포는 메뉴의 mock 처리기와 서버 점검표만 갖는다.
- 보이기: 포트 응답 `ok`면 현재 제목·상태를 보이고 스냅샷을 갱신하지 않는다(읽기는 읽기). `not_found`(사라짐)면 스냅샷 제목에 「BRAVO에서 확인되지 않음」을 붙이고 링크를 끈다. `unavailable`(BRAVO 오류)이면 스냅샷으로 보이고 「지금 확인할 수 없음」을 붙인다. 두 경우 모두 개선 아이템은 그대로 열리고 수정할 수 있다.
- Quest 선택기: `improvement.questSearch`를 쓴다. BRAVO가 검색을 못 주면 ID 직접 입력으로 낮춘다(Q7).
- **결과 매핑(노드 c, 구현됨):** 두 조회는 던지지 않고 응답 모양으로 답한다. `improvement.quest`: `ok`+`Quest` = 보임, `ok`+`data: null` = `not_found`(형제 `improvement.itemDetail`이 없음을 답하는 방식과 같다; 서버가 `empty`로 답해도 같은 `not_found`로 읽지만 계약은 `ok`+`null`뿐이다), outcome `error`+`data: null` = `unavailable`, `forbidden`은 그대로. `improvement.questSearch`(`{ query?, status?, page, pageSize }`, `page` 0부터, `pageSize` 1–50, `query` ≤ 200자) → `QuestSearchPage = { supported, items, page, hasMore }`: 검색을 못 하는 BRAVO는 `ok`+`supported: false`+`items: []`+`hasMore: false`(선택기가 ID 직접 입력으로 낮춘다), 「일치 없음」은 `supported: true`+`items: []`, `error`는 BRAVO가 지금 답 못 할 때나 입력이 잘못됐을 때다. `Quest = { id, title, status }`이고 `status`는 BRAVO의 표시 문자열이라 값을 나열하지 않는다. 두 조회는 `kinds: []`(trust `null`, assessments `[]`)다. 링크(`url`)는 안전한 URL 도우미를 재사용할 수 있을 때까지 계약에 없다.
- Quest 화면은 BRAVO가 만든다. 개선 아이템 목록을 거기서 보이려면 플랫폼이 `questId`로 거른 목록 주소를 준다(교차 메뉴 링크).

## 3. API·DB (기존 log-knowledge·Task 패턴)

읽기는 로그인 전원(`platform:view`)에게 열어 두되, 조회자의 Scope 밖 Site에서 만든 아이템은 행을 유지하고 대상 설비 ID·공정 이름과 출처 Context, 효과 비교 링크를 서버 응답에서 가린다. Scope로 보호하는 값이 Scope 없는 조회를 통해 나가지 않게 하기 위해서다. 저장된 Site가 없으면 권한 밖으로 처리하며 문제·조치 등 사용자가 쓴 본문은 가리지 않는다(#2076, 소유자 2026-11-14).

- 새 모듈 `apps/platform-api/src/modules/improvement-items`, 소유 스키마 `improvement`(마이그레이션 노드 a). 표: `item`, `item_target`, `item_event`, `item_counter`. 모든 PK/FK에 `workspace_id`. 낙관적 동시성은 `row_version`.
- 읽기(`platform:view`, menu-query): `improvement.items`(필터 `status`·`assignee`·`questId`·`questLinked`·`target`·`origin`), `improvement.itemDetail`, `improvement.itemEvents`. Quest 읽기 `improvement.quest`·`improvement.questSearch`도 메뉴 조회(§2, 노드 c)지만 platform-api는 서비스하지 않는다(platform-api 읽기는 BRAVO에 닿을 수 없다). 사내 서버가 구현한다.
- 쓰기(menu-action, capability **`improvement.manage`** 워크스페이스 범위, Admin 항상, Developer 요청, User 거절 — 안, Q3): `itemCreate`, `itemUpdate`(version CAS), `itemSetStatus`, `itemAssign`, `itemLinkQuest`, `itemReopen`. 편집형 표(#540)의 여러 칸 편집은 `itemBulkUpdate`(행마다 version, 부분 실패 보고)로 받는다. 모든 쓰기는 감사 기록 + `item_event`.
- 알림: 담당자 지정 때 기존 알림 모듈로 한 건(노드 e1 구현됨: `improvement.assigned_to_me`, 받은 알림은 `/improvement-items/<id>` 상세로 연결, 홈 담당 건수 카드는 e2).
- 엔티티 링크: VOC·Finding·Task와 이을 수 있게 `improvement_item` 종류를 06 계약에 더하는 일은 후속(Q8 아님, 기본 미포함).

## 4. 화면 (Decided, 소유자 2026-11-05 A안 + 효과 확인 대기 힌트)

직속 목록 메뉴 `improvement-items`(`/improvement-items`), 숨긴 상세 메뉴 `improvement-item`(`/improvement-items/:itemId`), 만들기 서랍을 `platform/improvement-items`에서 조립한다. 읽기는 로그인 전원(`platform:view`), 만들기·상태 이동은 `improvement:manage`다. feature REST 다리 대신 menu-query/menu-action을 쓴다.

1. **만들기 진입 — 「개선 아이템 남기기」.** 목록 주소에 `focus=new&origin=<분석 메뉴 ID>`와 전역 Context를 따로 넘긴다. 서랍은 분석 Context를 먼저 보여 주고 문제·조치와 선택적인 과제(Quest)를 받는다. 분석 출처가 없으면 대상 설비·공정이 필수다. 저장 실패와 분석 출처 용량 초과 안내, 그 다음 동작(「다시 시도」·「분석 출처 제외」)은 스크롤되는 입력 영역 밖, 버튼 바로 위에 보인다. 안내는 저장 시도마다 하나의 알림 영역으로 한 번 알리고(출처 용량 초과와 다른 거절이 함께 와도 알림은 하나다), 필드 오류는 입력의 설명으로만 연결한다. 서버가 입력을 거절(`invalid`, `fieldErrors`)하면 화면에 보이는 필드에 고칠 방법을 표시(`aria-invalid`·`aria-describedby`)하고 요청 중 사용자가 초점을 옮기지 않았을 때만 화면 순서 첫 필드로 초점을 옮긴다(접힌 대상 입력은 먼저 연다; 개별 대상 거절은 종류·외부 키에 묶어 해당 행에, 과제(Quest) 거절은 그 자리에 표시). 해당 필드를 고치거나 대상을 교체·제거하면 그 오류만 지우고, 필드 오류에만 의존하던 안내(«표시된 입력을 수정…»)는 마지막 표시를 고치면 함께 없어진다(일반 실패 사유가 함께 있으면 유지, 입력 중 새 알림은 내지 않는다). 초점을 가진 거절 대상이나 과제(Quest)를 제거하면 초점은 다음 대상의 제거 버튼(마지막이면 외부 키 입력) 또는 과제 검색·ID 입력으로 옮겨 간다. 화면에 없는 경로나 알 수 없는 코드는 일반 실패 안내를 유지하며, 둘 다 있으면 함께 보인다. 저장 여부를 모를 때는 실패라고 하지 않는다. 저장 요청을 보내는 동안과 저장 여부를 모르는 동안에는 입력과 「저장」을 잠근다. 이때 「다시 시도」만 같은 요청을 같은 키로 다시 보내며, 그 답이 오류나 권한 거부여도 첫 요청이 저장됐을 수 있어 잠금을 유지한다. 입력 오류처럼 저장되지 않은 것이 확인되면 잠금을 푼다. 세션이 바뀌어 다시 보낼 수 없으면 닫고 «전체» 목록에서 확인하도록 안내한다. 닫을 때는 저장됐는지 확인하지 못했다고 알린다. 저장 여부를 모른 채 서랍을 떠나면(닫기, 브라우저 뒤로 가기) 목록을 다시 읽고, 목록 위에 저장 여부를 확인하지 못했다는 안내와 「«전체»에서 확인」을 보인다. 이 버튼은 조건 없는 «전체»로 바꾸고 다시 읽으며, 저장이 늦게 끝날 수 있어 여러 번 누를 수 있다. 안내는 확인한 뒤에도 남고, 「닫기」를 누르거나 서랍을 다시 열거나 화면을 떠나면 없어진다. 「닫기」는 초점을 「개선 아이템 남기기」로 넘기고, 머리글이 좁아 그 단추가 「⋯」에 들어가 있거나 권한이 없으면 화면 본문으로 넘긴다. 안내를 닫는 것만으로는 목록을 다시 읽지 않는다. 저장되지 않은 것이 확실한 실패 뒤에 보낼 내용을 고치면 「다시 시도」는 없어지고(되돌려 써도 돌아오지 않는다) 「저장」이 지금 입력을 새 요청으로 보낸다. 잠긴 입력은 초점을 잃지 않는다. 누른 버튼에 초점이 있으면 「분석 출처 제외」는 외부 키 입력(대상이 있으면 「저장」)으로, 「다시 시도」는 「저장」으로 넘긴다(#4784, #4889). 분석 메뉴는 폼을 갖지 않는다. 분석 메뉴는 셸 슬롯 `analysisActions`(슬롯의 `pageTypes`로 고른 화면의 `⋯`. 이 앱은 분석·개요 화면, #1429)로 「개선 아이템 남기기」를 받고, 출처 page 키는 `originPage`로 따로 실어 목록 자신의 제어 키와 섞이지 않으며, 메뉴가 `MenuMeta.subjectPageKeys`로 선언한 설비·공정 키의 현재 값(없으면 Selection)을 지울 수 있는 대상 제안으로 채운다(kernel.md 「설비·공정 대상 page 키」).
2. **목록.** 표 위의 저장된 보기 탭은 `내 담당`(기본, 담당=나 + 효과 확인됨·취소 제외, 조치 완료 유지), `전체`, `과제(Quest) 미연결`. 열은 번호·문제·상태·담당·과제(Quest)·대상·조치일이고 조치 완료 줄에 「효과 확인 대기」를 붙인다. `담당` 머리글은 최소 폭을 확보한다. 표 필터는 ADR-0105의 반복 `filter`와 숨긴 이력 상태를 쓰며 `view`, `q`, `page`, `sort`를 복원한다. 주소에 `view`가 없거나 `all`이 아니고 `filter`가 비어 있으면 그 보기의 필터를 `replace`로 다시 넣는다. 화면이 마운트된 채 사이드바로 같은 메뉴에 다시 들어와도 같다. 사용자가 조건을 모두 지우면 같은 쓰기에 `view=all`을 남겨 다시 넣지 않고, `view`·`filter`를 명시한 딥링크는 그대로 둔다. 빈 결과도 검색·필터·적용값·보기 탭·만들기를 유지한다. 검색어나 필터가 적용된 0건은 「조건에 맞는 결과가 없습니다」와 「조건 지우기」를, 아무 조건도 없는 0건은 「아직 남긴 개선 아이템이 없습니다」를 보이고 만들기 권한이 있을 때만 「개선 아이템 남기기」를 제공한다. 「조건 지우기」는 초점을 검색 칸으로 넘긴다. 목록은 개선 아이템 쓰기 뒤에 다시 읽으며 저장 여부를 모를 때도 같다(#4784). 권한 거부는 별도로 보인다. 분석 출처 필터는 Registry에서 현재 사용자가 `canOpen`으로 열 수 있는 메뉴 전체의 ID·선언된 다국어 이름을 사용한다. 특정 샘플 메뉴나 화면 유형을 하드코딩하지 않으며 추가 권한이 필요한 메뉴도 같은 열람 판정을 따른다.
3. **상세.** 본문 왼쪽에 문제·조치·과제(Quest)·분석 출처·대상 이력, 오른쪽에 상태 이동과 변경 이력을 둔다. 분석 기간은 시작·끝 모두 KST로 표시하고 조치일과 구분한다. 출처 ID와 저장 Context를 `resolveLink`에 따로 전달한다. 상태 이동 확인에는 조치·조치일·효과 판단·취소/되돌림 사유의 필수 규칙을 적용하고, 충돌 시 초안을 보관한 채 최신 버전을 명시적으로 확인하게 한다. 충돌 중에도 확인 버튼은 `aria-disabled`로 초점을 받을 수 있어 「최신 내용 확인」이 초점을 넘길 수 있고, 그 조회가 실패하면 저장 실패가 아니라 최신 내용을 불러오지 못했음을 알리고 충돌 상태를 유지하며, 읽은 최신 상태에서 해당 이동이 허용되지 않으면 현재 상태에서 진행할 수 없음을 알린다. 대화상자와 저장 시도는 상세 `QueryView` 밖에서 열릴 때의 아이템·비교 링크 스냅샷을 붙들므로, 배경 재조회가 실패하거나 대기 중이어도 대화상자·잠금·재시도와 비교 링크 선택 표시가 유지된다(비교 링크 변경은 미저장 편집으로 판정하고, 배경 재조회는 편집으로 보지 않는다; 「최신 내용 확인」 뒤 조치일이나 출처가 바뀐 경우에만 비교 링크를 해제한다). 만들기 서랍과 같은 저장 실패·미확인 규칙을 쓴다(#4889): 서버 입력 거절(`invalid`)은 보이는 필드에 이유를 연결하고 사용자가 초점을 옮기지 않았을 때만 화면 순서 첫 필드로 초점을 옮기며, 마지막 표시 필드를 고치면 필드 오류 안내만 사라진다. `status:illegal_transition`은 현재 상태에서 바꿀 수 없음을 알리고 닫은 뒤 현재 상태를 확인하게 한다. 저장되지 않은 것이 확실한 실패 뒤 입력을 고치면 「다시 시도」가 없어지고 「상태 변경 확인」이 지금 입력을 새 요청으로 보낸다. 저장 여부를 모르면 입력과 확인 버튼을 잠그고(초점을 유지하도록 `readOnly`·`aria-disabled` 사용) 「다시 시도」만 같은 키로 다시 보내며, 재시도 응답이 `error`나 `forbidden`이어도 잠금을 유지한다. 미확인 상태로 창을 닫을 때는 확인 질문을 보이고, 닫힌 뒤 상세가 아이템을 다시 읽으며 상세 본문 위에 미확인 안내와 여러 번 누를 수 있는 「최신 상태 다시 불러오기」·「닫기」를 남긴다(조회 중이거나 실패해도 유지되며 「닫기」는 초점을 상태 버튼이나 본문으로 넘기고, 대화상자를 다시 열거나 다른 아이템·화면으로 떠나면 없어진다). 낮은 창에서도 머리글·실패 안내·버튼이 보이도록 대화상자 높이를 제한하고 입력 영역과 긴 실패 안내 영역이 각각 스크롤하며, 실패 안내는 입력 스크롤 밖 버튼 바로 위에 둔다.
4. **효과 확인 영역(노드 f 효과 부분 구현됨).** `beforeAfterPeriods`에 조치일 00:00 KST와 앞뒤 같은 길이(기본 7일, 1·7·14·30일 선택)를 넘겨 두 기간의 양끝을 KST로 보인다. 저장 출처의 같은 분석 메뉴에 지표·설비 Context와 뒤 기간 `from`·`to`를 `resolveLink`로 전달한다. 앞 기간은 분석 메뉴의 기존 Compare 조회가 같은 길이로 산출하며, 비교 켜기는 분석 화면에서 한다(URL 키 추가 없음). 출처·조치일 없음은 각각 이유를, 지원하지 않거나 열 수 없는 분석 화면·2000자 초과/안전하지 않은 링크는 열 수 없음 안내를 보인다. 링크를 열거나 「효과 확인에 이 비교 사용」으로 선택한 뒤 `done→verified` 확인에서 선택 링크 함께 저장을 끌 수 있다. 기간을 바꾸면 선택을 해제한다. 저장한 결과·메모·링크는 읽기 전용이고 `verified`에서는 기간 조작을 보이지 않는다. 이 화면에는 차트·효과 수치를 만들지 않는다. 편집형 표는 #540이 SDK 조각을 제공할 때까지 구현 안 함.

목록·상세의 불러오는 중·없음·오류·권한 없음, 과제(Quest)의 사라짐/서비스 불가/검색 미지원은 별도 상태로 처리한다. 과제(Quest) 조회에 안전한 URL 계약이 없어 정상 응답도 외부 링크를 만들지 않는다.

## 5. 노드 분할

a) 도메인·스키마·읽기 · b) 쓰기·이력·감사 · c) Quest 메뉴 조회(구현됨 — platform-api는 Quest 엔드포인트 없음) + mock 처리기 + 선택기 계약 · d) 화면(구현됨, 소유자 A안): 서랍·목록·상세 · e) 알림·담당 첫 화면 · f) 편집형 표(#540 뒤, 구현 안 함)·효과 확인(#1243 조각 조립 구현됨). a→b→c→d. 편집형 표는 선행 SDK 조각이 없으면 열지 않는다. GLOSSARY에 상태·되돌림·효과 판단 용어를 등록했다.

### 홈 담당 건수 (노드 e2, 구현됨)

`platform/improvement-items`는 [홈 내 할 일](../multi-workspace-ui.md#31-셸-배치-decided-2026-10-09)에 담당 개선 아이템 건수와 효과 확인 대기 건수를 한 행으로 제공하며, 둘 다 0건이면 행을 생략한다. `platform:view`로 `improvement.items`를 `pageSize=1`로 두 번 읽고, 행 전체는 메뉴 ID와 등록된 페이지 키로 본인의 `내 담당` 보기를 열며 이전 검색·페이지·서랍 조건을 지운다.

## 6. 결정 (`질문 #1328`, 소유자 2026-11-04: 추천대로)

| # | 질문 | 추천 | 이유 |
| --- | --- | --- | --- |
| Q1 | 담당자 첫 화면을 따로 둘지, 둔다면 어디에 | 별도 화면 없음. 직속 `개선 아이템` 목록의 저장된 보기 `내 담당`을 첫 화면으로, 홈에 담당 건수 카드 | 새 화면 수를 줄이고, 담당자가 User일 수도 있어 로그인 전원이 보는 직속에 둔다(업무 흐름은 Developer·Admin만, ADR-0110). 필요가 보이면 그때 `내 활동`으로 |
| Q2 | Quest 없이 아이템을 만들 수 있나 | 허용. 단 `origin`(분석 Context)이나 대상 설비 중 하나는 필수, 목록에 `과제(Quest) 미연결` 필터, 나중에 `itemLinkQuest` | 분석이 BRAVO의 Quest 발행보다 먼저일 수 있다. 막으면 아이템이 메모장 밖으로 쫓겨난다. 빈 아이템 방지는 필수 조건으로 한다 |
| Q3 | 쓰기 권한 | capability `improvement.manage`(Developer 요청, User 거절), 읽기는 로그인 전원 | `item.publish`와 같은 구조. 담당자가 User라면 지정된 본인 건의 상태 변경만 허용하는 예외 필요 여부를 답해 달라 |
| Q4 | 상태 흐름 | §1의 다섯 상태 + `reopen`. `verified`에는 효과 확인 필수 | 효과 확인이 이 기능의 존재 이유(ADR-0106)라서 건너뛰고 닫지 못하게 한다 |
| Q5 | 대상 설비·공정 | 여러 개, 외부 키 + 이름 스냅샷만 저장 | 플랫폼에 설비 마스터가 없다. 이름 변경은 스냅샷이 기록으로 남는다 |
| Q6 | 담당자는 한 명인가 | 한 명 | 책임이 흐려지지 않는다. 공동 작업은 아이템을 나눈다 |
| Q7 | BRAVO가 Quest 검색 읽기를 줄 수 있나(`improvement.questSearch`) | 가능하다고 가정(결정)하고 ID 입력으로 낮추는 길을 둠 | 사내 어댑터 쪽 사실이라 소유자만 안다 |
| Q8 | 엔티티 링크(VOC·Finding·Task) 연결 | 이번 슬라이스에서 제외, 후속 | 06 계약 변경이 필요해 소유자 승인 사안 |
