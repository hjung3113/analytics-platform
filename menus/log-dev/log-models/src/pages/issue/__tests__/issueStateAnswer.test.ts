import { formatText } from '@ap/kernel';
import { describe, expect, it } from 'vitest';
import type { Text } from '@ap/contracts';
import { stateChangeAnswer } from '../issueStateAnswer';

const tx = (text: Text) => formatText(text, 'ko');
type Answer = Parameters<typeof stateChangeAnswer>[0];
const answer = (outcome: string, fieldErrors: Answer['fieldErrors'] = []): Answer => ({ outcome, data: null, version: null, fieldErrors });
const invalid = (field: string, code: string) => answer('invalid', [{ path: [field], code }]);

describe('validationIssueChangeState answers (3763f)', () => {
  it.each([
    ['ok', 'ok'],
    ['conflict', 'conflict'],
  ] as const)('maps %s to the control result', (outcome, result) => {
    expect(stateChangeAnswer(answer(outcome), tx)).toBe(result);
  });

  // Every field code `validation-issue-service.ts` changeState and `validation-issue-input.ts` changeState can return.
  it.each([
    ['reason', 'required', '사유를 입력해 주세요.'],
    ['reason', 'too_long', '사유가 글자 수 제한을 넘었습니다.'],
    ['reason', 'secret_detected', '사유에서 비밀 정보로 보이는 내용을 지워 주세요.'],
    ['reason', 'malformed', '사유 형식이 올바르지 않습니다.'],
    ['assigneeActorId', 'required', '담당을 골라 주세요.'],
    ['assigneeActorId', 'not_found', '워크스페이스에서 찾을 수 없는 사용자입니다.'],
    ['assigneeActorId', 'malformed', '담당 값이 올바르지 않습니다.'],
    ['basisCommentId', 'required', '근거 댓글을 골라 주세요.'],
    ['basisCommentId', 'not_found', '이 항목의 댓글에서 찾을 수 없습니다.'],
    ['basisCommentId', 'malformed', '근거 댓글 값이 올바르지 않습니다.'],
    ['occurrenceId', 'required', '수정을 확인한 발생을 골라 주세요.'],
    ['occurrenceId', 'not_allowed', '이 변경에는 발생을 넣을 수 없습니다.'],
    ['occurrenceId', 'not_found', '이 항목의 발생에서 찾을 수 없거나 볼 수 없습니다.'],
    ['occurrenceId', 'round_too_early', '수정 요청 뒤에 연 차수에서 발생한 경우만 선택할 수 있습니다.'],
    ['occurrenceId', 'malformed', '발생 값이 올바르지 않습니다.'],
    ['duplicateOfIssueId', 'not_allowed', '이 변경에는 중복 항목을 넣을 수 없습니다.'],
    ['duplicateOfIssueId', 'not_found', '찾을 수 없거나 볼 수 없는 항목입니다.'],
    ['duplicateOfIssueId', 'self', '이 항목 자신은 중복 대상이 될 수 없습니다.'],
    ['duplicateOfIssueId', 'other_project', '같은 개발 건의 항목만 고를 수 있습니다.'],
    ['duplicateOfIssueId', 'malformed', 'VI 번호(예: VI-12) 또는 항목 ID를 입력해 주세요.'],
  ])('maps %s/%s to its field message', (field, code, message) => {
    expect(stateChangeAnswer(invalid(field, code), tx)).toEqual({ fieldErrors: { [field]: message } });
  });

  it.each([
    ['illegal_transition', '지금 상태에서는 이 상태로 바꿀 수 없습니다. 최신 상태를 확인해 주세요.'],
    ['malformed', '지원하지 않는 상태입니다.'],
  ])('gives the target choice the toState/%s refusal', (code, message) => {
    expect(stateChangeAnswer(invalid('toState', code), tx)).toEqual({ fieldErrors: {}, targetError: message });
  });

  it('answers a lost right on the target choice', () => {
    expect(stateChangeAnswer(answer('forbidden'), tx)).toEqual({ fieldErrors: {}, targetError: '이 상태로 바꿀 권한이 없습니다.' });
  });

  it.each([
    ['an unmapped code', invalid('reason', 'brand_new_code')],
    ['an unmapped field', invalid('issueId', 'not_found')],
    ['a field-less refusal', answer('invalid', [{ path: [], code: 'malformed' }])],
    ['a nested path', answer('invalid', [{ path: ['reason', '0'], code: 'required' }])],
    // `Object.prototype.constructor` is the function `Object`, which owns a `name`.
    ['an inherited key', invalid('constructor', 'name')],
    ['a missing target', answer('not_found')],
    ['a server error', answer('error')],
    ['an unconfirmed send', answer('unknown')],
  ])('leaves %s to the control’s generic error', (_, result) => {
    expect(stateChangeAnswer(result, tx)).toEqual({ fieldErrors: {} });
  });
});
