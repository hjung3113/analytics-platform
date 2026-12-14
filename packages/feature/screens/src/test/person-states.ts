export const testPersonId = 'synthetic-person';
export const testPersonUuid = '11111111-1111-4111-8111-000000000419';
export const unavailablePerson = '이름 확인 불가';

export const personStates = {
  name: { displayName: '테스트 사람', email: undefined, pending: true, label: '테스트 사람' },
  login: { displayName: '', email: 'test-person@example.test', pending: false, label: 'test-person' },
  blank: { displayName: '  ', email: undefined, pending: false, label: unavailablePerson },
  uuid: { displayName: testPersonUuid, email: undefined, pending: false, label: unavailablePerson },
  lookingUp: { displayName: undefined, email: undefined, pending: true, label: '…' },
  failed: { displayName: undefined, email: undefined, pending: false, label: unavailablePerson },
  unassigned: { label: '담당자 없음' },
  team: { label: '테스트 팀' },
} as const;
