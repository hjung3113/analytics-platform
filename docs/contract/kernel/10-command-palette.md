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

