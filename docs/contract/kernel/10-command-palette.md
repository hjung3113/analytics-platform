## 10. Command Palette as Platform Navigation

메뉴 수가 증가하면 Sidebar만으로 탐색하지 않는다.

Command Palette는 플랫폼 공통 기능으로 둔다.

메뉴 이름 아래에 Registry의 `paletteDescription`을 표시하고, 없으면 `description`을 표시한다. 설명 검색의 일치 순위는 [메뉴 검색어](05-00-menu-extension-contract.md)를 따른다.

검색 필드는 목록 행과 같은 좌우 여백(스크롤바 유무와 관계없이 양쪽이 같고 얇은 스크롤바는 행의 오른쪽 여백 안에 둔다)과 모서리 반경을 쓴다. 검색 필드가 포커스를 받으면 필드의 모서리를 따라 포커스 링을 표시하고, 닫기 버튼은 필드 오른쪽 안쪽에 두어 입력·안내 문구 및 필드 포커스 링과 겹치지 않게 한다. 활성 행은 배경만으로, 강제 색상 모드에서는 모서리를 따르는 윤곽선으로 구분한다.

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

