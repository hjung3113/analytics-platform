bump: minor
- 같은 Lot 통과 방문 조회(`mcc.lotVisits`)와 방문 전체 Motion 조회(`mcc.visitMotions`)의 계약, 해독기, 합성 데이터 생성기를 추가하고(모름 행 공유·방문 빈 구멍 선언·누락 방문 분리), `mcc.summary`가 기간 내 동작이 없는 Module도 포함하도록 보완했습니다.
- 선택 설비의 권한을 확인한 뒤 해당 설비의 기록을 읽습니다. 기간 경계 밖의 기록 시각을 유지하고, 기록된 Motion들이 이어지지 않는 구간과 연결을 확인하지 못한 공유 막대를 모름으로 표시합니다. 조각 버전을 갱신하고 연결 순서와 공유 막대의 일관성을 검사합니다.
- 일반 합성 설비의 Load Lock은 wafer 한두 장씩 Pumping과 Vent를 실행합니다. Lot 안에서 wafer별 Purge 길이가 달라지고, 일부 Lot에서는 두 번째 PM의 Purge가 더 깁니다.
