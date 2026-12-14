## 17. Permission-aware UX Contract

권한은 메뉴 노출만의 문제가 아니다.

같은 권한/Scope 규칙이 다음에 모두 적용되어야 한다.

- Menu visibility
- Route access
- Filter option
- Query result
- Saved View
- Export
- Drill-through
- Context Link
- VOC related analysis link

### UI 규칙

권한 없음과 데이터 없음은 구분한다.

```text
No matching data
```

와

```text
You do not have access to this scope
```

는 같은 Empty State를 사용하지 않는다.

URL Context는 보안 경계가 아니며 서버가 항상 재검증한다.

**보호된 커서 목록.** 메뉴는 `useProtectedCursorList`에 목록을 제공하는 엔드포인트 하나와 응답 안에서 독립적으로 넘기는 목록의 이름(`stacks`)을 선언한다. 필터와 정렬은 메뉴 상태 또는 URL에서 관리한다. `params`는 같은 입력에 항상 같은 요청 값을 만들고 부수 효과가 없는 함수다. 훅은 조회 조건이 충족되지 않아도 렌더 중에 모든 커서를 `undefined`로 넘겨 호출하고, 현재 커서가 있으면 그 값으로도 호출한다. 커서 없이 만든 요청에도 필터와 정렬 등 커서 외의 조회 조건이 모두 들어가야 하며, 현재 커서로 만든 요청에도 같은 조건을 적용한다. 커서 없는 첫 페이지의 요청 조건이 바뀌면 훅이 모든 목록을 첫 페이지로 돌린 뒤 조회한다. 세션, 엔드포인트, 적용 Context, 빌린 패널 인스턴스 또는 목록 이름이 바뀌면 커서, 권한 거부, 초기화 알림을 모두 지운다. 같은 Scope를 다시 검증하거나 감시 대상 엔드포인트를 무효화하면 열린 목록의 현재 페이지를 새로 조회한다. `alsoInvalidatedBy`로 감시 대상을 추가하거나 빼도 페이지, 초기화 알림, 권한 거부는 유지하며 열린 목록만 다시 조회한다. 재조회 중에는 이전 응답을 가리고 `loading`을 반환한다. 다른 훅 인스턴스의 응답이나 이전 페이지에서 받은 이동 동작은 적용하지 않는다. 각 목록의 첫 페이지에서 `prev`를 호출해도 페이지는 바뀌지 않는다.

[§19의 화면 조회 준비 조건](../components/19-01-rules.md#19-loading--empty--error-taxonomy)을 충족하지 못하면 요청을 보내지 않는다. 기존 응답과 저장된 권한 거부를 가리고, 조건이 빠졌으면 `idle`과 `missing`을, 그 밖의 대기에는 `loading`을 반환한다. 조회 조건이 다시 충족되면 저장된 권한 거부를 새 요청 없이 다시 표시한다. `forbidden` 응답을 받으면 목록을 닫고 페이지 이동을 막는다. 같은 접근 조건에서는 필터 변경이나 무효화로 목록을 다시 열지 않으며, `retry`를 호출하면 선택된 페이지를 조회한다. 하나라도 첫 페이지를 지난 상태에서 `invalidCursorMessage`(기본값 `cursor_invalid`)에 해당하는 오류를 받으면 모든 목록을 첫 페이지로 돌려 한 번 다시 조회한다. 첫 페이지에서 같은 오류를 받으면 `error`로 반환한다. 초기화 알림(`cursorReset`)은 응답을 받은 `answered`에서만 반환하며, 재시도에는 유지하고 페이지 이동, 요청 조건 변경 또는 권한 거부에 지운다.

**보호된 단일 조회.** 커서 페이징을 쓰지 않는 보호 조회는 `usePlatformQuery`에 선택 옵션 `freshOnActivation: true`(기본값 `false`)를 켠다. 이 옵션을 켜면 훅이 현재 활성화(마운트, 비활성화 뒤 재개, 모드(`freshOnActivation`)·입력·`refreshEpoch` 변경 — 이전 입력으로 되돌아가는 경우 포함 — 또는 `refetch`) 이후 시작한 조회의 종결 응답만 표시한다. 진행 중이거나 오프라인으로 일시 정지된(`paused`) 요청, 또는 비활성화 상태에서는 직전 응답과 캐시된 응답·완료 시각·`previousResult`를 모두 가리고 `loading`을 반환한다. 같은 입력의 요청이 진행 중이면 그 응답을 가리고, 취소되지 않은 활성 관찰에 한해 요청이 끝난 뒤 그동안의 재조회 요구를 모아 한 번 다시 조회한다. 진행 중에 취소(`cancel`)하면 대기 중이던 재조회 요구도 비우며 이후 `refetch`, 모드·`refreshEpoch`·입력 변경 또는 재개 전까지는 다시 조회하지 않는다. 이전 활성화의 캐시 항목은 버린다. 옵션을 켜지 않은 기본 동작은 바꾸지 않는다.

---

