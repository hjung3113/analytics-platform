## 18. Data Trust Contract

분석 플랫폼에서는 숫자 자체만큼 **숫자의 상태**가 중요하다.

필요할 때 다음 정보를 같은 Vocabulary로 표시한다.

```text
Updated       10:32
Data through  10:00
Coverage      98.7%
Metric        v3
Status        Provisional
```

원천이 확인한 문제가 없을 때 한 줄로 압축할 수 있다(`clear`는 '건강' 선언이 아니다, §19).

```text
● 확인된 이슈 없음 · Coverage 98.7% · Updated 10:32
```

상세는 Popover로 확장한다.

요약의 미확인 안내는 수집·처리 지연·커버리지 등 확인하지 못한 데이터 평가 항목을 이름으로 표시한다. 폭이 좁으면 한국어와 영어 모두 단어 단위로 줄을 바꾸고 상태 점은 첫 줄에 둔다. 「자세히」와 정보 아이콘은 함께 다음 줄로 내려갈 수 있으며, 한 줄보다 긴 단어만 단어 안에서 나눈다.

숫자를 보이지 않는 절(예: 지표 상세의 정의)에는 Data Trust를 그리지 않는다. 응답 봉투의 trust는 그 조회의 신뢰이지 절이 말하는 대상(버전의 발행·초안·폐기 상태)의 신뢰가 아니다.

Trust의 시각(`updatedAt`·`dataThrough`·평가 `observedAt`)은 오프셋이 붙은 실제 시점이다. 한 줄·Popover·차트 꼬리말·표 내보내기 「조회 정보」 시트·잠정 데이터 토스트는 모두 `@ap/components`의 같은 Trust 표시 함수를 거친다: `formatInstant`로 보는 사람의 시간대에 맞추고(한 줄·꼬리말 `MM-DD HH:mm`, Popover·시트·토스트 `YYYY-MM-DD HH:mm`), 커버리지 없음은 어디서나 「미확인」이다. 오프셋 없는 값은 화면을 깨뜨리지 않고 「—」로 보인다.

`DataTrustIndicator`는 `trust`가 null이면 기본으로 아무것도 그리지 않는다. 응답에 Trust는 없고 평가 항목만 있을 때는 선택 옵션 `showWithoutTrust`가 평가 항목만으로 한 줄과 Popover를 그린다. 이때 갱신·커버리지·확정/잠정 행은 빼고 «응답에 Trust 없음»을 보이며, 메뉴는 Trust를 지어내 넘기지 않는다(서버가 말하지 않은 «확정»을 만들기 때문이다). 평가 항목이 비면 이 옵션에서도 그리지 않는다.

### Data Trust를 페이지마다 새로 설계하지 않는다

플랫폼 공통 모델로 최소 다음 의미를 정의한다.

- freshness
- calculation basis time
- coverage
- completeness / provisional state
- metric version
- source logic versions
- source / lineage entry

실제 값의 계산 책임은 Backend/Data layer에 있고 UI는 이를 표준적으로 표현한다.

**원천 로직 버전(`Trust.sourceLogicVersions`, Decided):** 조회 구간에 쓰인 파서 로직 버전의 목록이다. 파서는 insert-only라 로직이 바뀌기 전에 쓴 행을 다시 채우지 않으므로 한 구간에 여러 버전이 섞일 수 있다. 값은 서버가 주는 불투명 표시 문자열이고(semver로 해석하지 않음) 배열 순서는 의미가 없다 — 클라이언트는 정렬하거나 "최신"을 추정하지 않는다. 있으면 비어 있지 않은 배열이고 항목은 서로 다른 비어 있지 않은 문자열이다. 서버가 모르면 **필드를 생략**하고 `[]`로 보내지 않는다(적합성 검사가 `[]`를 위반으로 본다). 표시 규칙: 둘 이상이면 지표에 "원천 로직 버전 혼재"를 드러내고, 하나면 Trust 상세에만 보이며, 필드가 없으면 아무것도 보이지 않는다 — "모두 같은 버전"이라는 가짜 판정을 만들지 않는다(가짜 정상 금지와 같은 원칙, §19). 보이는 형태는 **Decided (잠정 배지 옆 「로직 버전 혼재」 배지, 상세에 「원천 로직 버전」 한 줄, 좁은 헤더는 주황 점+읽기 이름)**이다([실제 앱 시안](https://claude.ai/artifact/EouSRL2bwf2W3JGLPt2WBD)). 혼재 배지는 잠정 배지와 함께 폭을 양보하고, 상세는 서버가 준 순서대로 표시한다. 접근 이름은 펼친 요약이 「데이터 신뢰 · 로직 버전 혼재」, 축약 요약이 상태·커버리지·갱신에 혼재 문구를 붙인 요약 이름이다(명시적 aria-label이 보이는 배지 글자를 가리므로).

---

