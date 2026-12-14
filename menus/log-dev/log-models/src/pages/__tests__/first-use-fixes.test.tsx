import { shortUuidsIn } from '@ap/contracts';
import { describe, expect, it } from 'vitest';
import { formatProjectEventSnapshot } from '../LifecyclePage';

describe('W-4030 first-use fixes in log-models', () => {
  it('13: formats project created event snapshot with readable labels, kind in words, and real shortened IDs', () => {
    const modelId = '14470000-0000-4000-8000-000000000393';
    const ownerActorId = '25580000-0000-4000-8000-000000000412';
    const text = formatProjectEventSnapshot(
      { kind: 'new', modelId, ownerActorId, softwareId: null },
      'ko',
    );
    expect(text).toContain('유형: 신규');
    expect(text).toContain(`모델: ${shortUuidsIn(modelId)}`);
    expect(text).toContain('모델: 14470000…');
    expect(text).toContain('담당: 이름 확인 불가');
    expect(text).not.toContain('25580000');
    expect(text).toContain('SW: 미지정');
    expect(text).not.toContain('kind:');
    expect(text).not.toContain('modelId:');
    expect(text).not.toContain('ownerActorId:');
    expect(text).not.toContain(modelId);
    expect(text).not.toContain(ownerActorId);
  });

  it('resolves ownerActorId via actorLabel, shows «…» while pending, rejects unusable names, and keeps null as 미지정', () => {
    const ownerActorId = '25580000-0000-4000-8000-000000000412';
    const bareUuid = '99999999-9999-4999-8999-999999999999';
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => '김담당' })).toBe('담당: 김담당');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => '…' })).toBe('담당: …');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => '' })).toBe('담당: 이름 확인 불가');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => '   ' })).toBe('담당: 이름 확인 불가');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => ownerActorId })).toBe('담당: 이름 확인 불가');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'ko', { actorLabel: () => bareUuid })).toBe('담당: 이름 확인 불가');
    expect(formatProjectEventSnapshot({ ownerActorId }, 'en')).toBe('Owner: Name unavailable');
    expect(formatProjectEventSnapshot({ ownerActorId: null }, 'ko')).toBe('담당: 미지정');
  });

  it('shortens a software ID while preserving UUID-shaped recipient text', () => {
    const softwareId = '14470000-0000-4000-8000-000000000393';
    const recipient = `${softwareId}@example.invalid`;
    const text = formatProjectEventSnapshot({ softwareId, recipient }, 'ko');

    const firstRecipient = '25580000-0000-4000-8000-000000000902';
    const secondRecipient = '25580000-0000-4000-8000-000000000903';
    const first = formatProjectEventSnapshot({ recipient: firstRecipient }, 'ko');
    const second = formatProjectEventSnapshot({ recipient: secondRecipient }, 'ko');
    expect.soft(first).toBe(`받는 사람: ${firstRecipient}`);
    expect.soft(second).not.toBe(first);

    expect(text).toBe(`SW: 14470000… · 받는 사람: ${recipient}`);
    expect(formatProjectEventSnapshot(recipient, 'ko')).toBe(recipient);
  });

  it('formats gate_decided with shortened decision ID and translated boolean in both languages', () => {
    const gateDecisionId = '98290d9c-1e02-4915-a2bf-02519f672d4f';
    const snapshot = { stage: 'alpha', decision: 'approved', targetStage: 'beta', gateDecisionId, selfApproved: true };
    const ko = formatProjectEventSnapshot(snapshot, 'ko');
    const en = formatProjectEventSnapshot(snapshot, 'en');

    expect(ko).toBe('단계: 알파 · 결정: 승인 · 대상 단계: 베타 · 결정 ID: 98290d9c… · 자기 승인: 예');
    expect(en).toBe('Stage: Alpha · Decision: Approved · Target stage: Beta · Decision ID: 98290d9c… · Self-approved: Yes');
    expect(ko).not.toContain(gateDecisionId);
    expect(formatProjectEventSnapshot({ selfApproved: false }, 'ko')).toBe('자기 승인: 아니오');
    expect(formatProjectEventSnapshot({ selfApproved: false }, 'en')).toBe('Self-approved: No');
  });

  it('formats round_logs_opened without repeating roundId when roundSeq is present', () => {
    const roundId = 'cc6838a2-845a-4d4a-8299-afbd931d01b3';
    const snapshot = { roundId, roundSeq: 2, fileCount: 3 };
    expect(formatProjectEventSnapshot(snapshot, 'ko')).toBe('차수: 2 · 파일 수: 3');
    expect(formatProjectEventSnapshot(snapshot, 'en')).toBe('Round: 2 · File count: 3');
  });

  it('formats result_sent summaryRef as words and omits internal/empty references', () => {
    const attemptId = '14470000-0000-4000-8000-000000000401';
    const gateDecisionId = '14470000-0000-4000-8000-000000000402';
    const populated = {
      recipient: '합성 수신처 B',
      summaryRef: { attemptId, verdict: 'incomplete', gateDecisionId, verdictRevision: 'rev-2' },
    };
    const ko = formatProjectEventSnapshot(populated, 'ko');
    const en = formatProjectEventSnapshot(populated, 'en');
    expect(ko).toBe('받는 사람: 합성 수신처 B · 보낸 요약: 판정: 불완전, 판정 리비전: rev-2');
    expect(en).toBe('Recipient: 합성 수신처 B · Summary: Verdict: Incomplete, Verdict revision: rev-2');
    expect(ko).not.toContain('[object Object]');
    expect(ko).not.toContain(attemptId);
    expect(ko).not.toContain(gateDecisionId);

    const allNull = {
      recipient: '합성 수신처 B',
      summaryRef: { attemptId: null, verdict: null, gateDecisionId: null, verdictRevision: null },
    };
    expect(formatProjectEventSnapshot(allNull, 'ko')).toBe('받는 사람: 합성 수신처 B');

    const roundId = 'cc6838a2-845a-4d4a-8299-afbd931d01b3';
    expect(formatProjectEventSnapshot({ roundId, recipient: '합성 수신처 C' }, 'ko')).toBe(
      '차수 ID: cc6838a2… · 받는 사람: 합성 수신처 C',
    );
    expect(formatProjectEventSnapshot({ roundId, recipient: '합성 수신처 C' }, 'en')).toBe(
      'Round ID: cc6838a2… · Recipient: 합성 수신처 C',
    );
  });

  it('shortens a prefixed verdict revision in both languages', () => {
    const revisionId = '14470000-0000-4000-8000-000000000901';
    const snapshot = {
      recipient: '합성 수신처',
      summaryRef: { verdict: 'incomplete', verdictRevision: `rev:${revisionId}` },
    };
    const ko = formatProjectEventSnapshot(snapshot, 'ko');
    const en = formatProjectEventSnapshot(snapshot, 'en');

    expect.soft(ko).toBe('받는 사람: 합성 수신처 · 보낸 요약: 판정: 불완전, 판정 리비전: rev:14470000…');
    expect.soft(en).toBe('Recipient: 합성 수신처 · Summary: Verdict: Incomplete, Verdict revision: rev:14470000…');
    expect(ko).not.toContain(revisionId);
    expect(en).not.toContain(revisionId);
  });

  it('shortens a prefixed UUID under an unknown key', () => {
    const revisionId = '14470000-0000-4000-8000-000000000901';
    expect(formatProjectEventSnapshot({ futureRevision: `rev:${revisionId}` }, 'ko'))
      .toBe('futureRevision: rev:14470000…');
  });

  it('shortens UUIDs in an array under an unknown key', () => {
    const firstId = '14470000-0000-4000-8000-000000000901';
    const secondId = '36690000-0000-4000-8000-000000000904';
    const text = formatProjectEventSnapshot({ futureIds: [firstId, secondId] }, 'ko');

    expect(text).toBe('futureIds: 14470000…, 36690000…');
    expect(text).not.toContain(firstId);
    expect(text).not.toContain(secondId);
  });

  it('omits internal eventId on round_log_file_deleted and returns null for empty before snapshots', () => {
    const attachmentId = '14470000-0000-4000-8000-000000000701';
    const eventId = '14470000-0000-4000-8000-000000000702';
    expect(formatProjectEventSnapshot({ attachmentId, eventId }, 'ko')).toBe('첨부: 14470000…');
    expect(formatProjectEventSnapshot({ attachmentId, eventId }, 'en')).toBe('Attachment: 14470000…');
    expect(formatProjectEventSnapshot({}, 'ko')).toBeNull();
  });

  it('keeps unknown future keys readable without [object Object] or full UUIDs while preserving own-property lookup', () => {
    const futureId = '98290d9c-1e02-4915-a2bf-02519f672d4f';
    const ko = formatProjectEventSnapshot(
      {
        futureRef: futureId,
        futureFlag: false,
        futureNested: { verdict: 'pass', note: 'memo' },
        futureEmpty: {},
        futureList: ['a', { stage: 'alpha' }],
        constructor: 'raw',
      },
      'ko',
    );
    expect(ko).toBe(
      'futureRef: 98290d9c… · futureFlag: 아니오 · futureNested: 판정: 통과, note: memo · futureEmpty: 없음 · futureList: a, 단계: 알파 · constructor: raw',
    );
    expect(ko).not.toContain('[object Object]');
    expect(ko).not.toContain(futureId);
  });
});
