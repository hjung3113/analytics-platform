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
    expect(text).toContain(`담당: ${shortUuidsIn(ownerActorId)}`);
    expect(text).toContain('모델: 14470000…');
    expect(text).toContain('담당: 25580000…');
    expect(text).toContain('SW: 미지정');
    expect(text).not.toContain('kind:');
    expect(text).not.toContain('modelId:');
    expect(text).not.toContain('ownerActorId:');
    expect(text).not.toContain(modelId);
    expect(text).not.toContain(ownerActorId);
  });

  it('shortens a software ID while preserving UUID-shaped recipient text', () => {
    const softwareId = '14470000-0000-4000-8000-000000000393';
    const recipient = `${softwareId}@example.invalid`;
    const text = formatProjectEventSnapshot({ softwareId, recipient }, 'ko');

    expect(text).toBe(`SW: 14470000… · recipient: ${recipient}`);
    expect(formatProjectEventSnapshot(recipient, 'ko')).toBe(recipient);
  });
});
