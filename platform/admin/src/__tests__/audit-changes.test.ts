import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '@ap/contracts';
import { formatAuditChanges } from '../audit-changes';

const baseEvent = (type: string, changes?: AuditEvent['changes']): AuditEvent => ({
  id: 'e1',
  at: '2026-12-13T01:00:00.000Z',
  actor: 'admin-a',
  actorLabel: '김민서',
  action: 'update',
  source: 'user',
  target: { type, id: 'target-1', scopeId: null, label: 'Target' },
  ...(changes !== undefined ? { changes } : {}),
});

describe('formatAuditChanges', () => {
  it('returns an empty list when changes is absent or empty', () => {
    expect(formatAuditChanges(baseEvent('voc'), 'ko')).toEqual([]);
    expect(formatAuditChanges(baseEvent('voc', {}), 'en')).toEqual([]);
  });

  it('formats workspace settings keys, enums, booleans, threshold counts, and all five coverage metrics in ko and en', () => {
    const event = baseEvent('workspace', {
      permission_self_approval: ['allowed', 'forbidden'],
      voc_cluster_suggestions_enabled: ['false', 'true'],
      survey_anonymity_threshold: ['5', '10'],
      'coverage_thresholds.voc-task.good_min_percent': ['80', '85'],
      'coverage_thresholds.finding-execution.warn_min_percent': ['50', '60'],
      'coverage_thresholds.high-followup.good_min_percent': ['90', '95'],
      'coverage_thresholds.released-update.warn_min_percent': ['40', '45'],
      'coverage_thresholds.analytics-area.good_min_percent': ['70', '75'],
    });
    const ko = formatAuditChanges(event, 'ko');
    expect(ko.map(item => [item.label, item.before, item.after])).toEqual([
      ['권한 요청 직접 승인', '허용', '금지'],
      ['반복 VOC 제안 생성', '사용 안 함', '사용'],
      ['익명성 임계값', '응답 5건', '응답 10건'],
      ['VOC → Task 연결 양호 기준', '80%', '85%'],
      ['실행 중인 Finding 주의 기준', '50%', '60%'],
      ['높은 심각도 VOC 후속 조치 양호 기준', '90%', '95%'],
      ['담당자 답변이 있는 배포된 Task 주의 기준', '40%', '45%'],
      ['분석 영역이 지정된 VOC 양호 기준', '70%', '75%'],
    ]);
    const en = formatAuditChanges(event, 'en');
    expect(en.map(item => [item.label, item.before, item.after])).toEqual([
      ['Permission request self-approval', 'Allowed', 'Forbidden'],
      ['Generate recurring VOC suggestions', 'Disabled', 'Enabled'],
      ['Anonymity threshold', '5 responses', '10 responses'],
      ['VOC → Task link good threshold', '80%', '85%'],
      ['Active Findings in execution warn threshold', '50%', '60%'],
      ['High-severity VOC follow-up good threshold', '90%', '95%'],
      ['Released Tasks with reply warn threshold', '40%', '45%'],
      ['VOC with analytics area good threshold', '70%', '75%'],
    ]);
  });

  it('formats managed system and analytics area fields, null values, same-named people, and unresolved UUIDs', () => {
    const unresolved = '7c4e91a2-3b5d-4f10-9a22-6e8b4c1d0001';
    const msEvent = baseEvent('managed_system', {
      name: ['구 시스템', '신 시스템'],
      default_owner_actor_id: ['김도윤 · doyun.kim', '김도윤 · dykim'],
      default_owner_team_id: ['설비운영팀', null],
      default_reviewer_actor_id: [unresolved, '이서연'],
      default_reviewer_team_id: [null, '품질분석팀'],
      voc_create_mode: ['open', 'restricted'],
    });
    const ko = formatAuditChanges(msEvent, 'ko');
    expect(ko.map(item => [item.label, item.before, item.after])).toEqual([
      ['이름', '구 시스템', '신 시스템'],
      ['기본 담당자', '김도윤 · doyun.kim', '김도윤 · dykim'],
      ['기본 담당 팀', '설비운영팀', '없음'],
      ['기본 검토자', '이름 확인 불가', '이서연'],
      ['기본 검토 팀', '없음', '품질분석팀'],
      ['VOC 등록 권한', '모두', '지정한 사람만'],
    ]);
    expect(ko[3]?.beforeTitle).toBe(unresolved);
    expect(ko[3]?.afterTitle).toBeUndefined();

    const en = formatAuditChanges(msEvent, 'en');
    expect(en[2]?.after).toBe('None');
    expect(en[3]?.before).toBe('Name unavailable');
    expect(en[5]).toMatchObject({ label: 'VOC registration permission', before: 'Everyone', after: 'Selected people only' });

    const aaEvent = baseEvent('analytics_area', {
      name: ['영역 A', '영역 B'],
      owner_team_id: [null, unresolved],
    });
    expect(formatAuditChanges(aaEvent, 'ko').map(item => [item.label, item.before, item.after])).toEqual([
      ['이름', '영역 A', '영역 B'],
      ['담당 팀', '없음', '알 수 없음 · 7c4e91a2'],
    ]);
    expect(formatAuditChanges(aaEvent, 'en').map(item => [item.label, item.before, item.after])).toEqual([
      ['Name', '영역 A', '영역 B'],
      ['Owner team', 'None', 'Unknown · 7c4e91a2'],
    ]);
  });

  it('formats API token scopes using platform capability labels and preserves unknown scopes', () => {
    const tokenEvent = baseEvent('api_token', {
      scopes: [null, 'workspace.read, voc.read, validation.worker, ext.custom.scope'],
    });
    expect(formatAuditChanges(tokenEvent, 'ko')).toEqual([
      expect.objectContaining({
        field: 'scopes',
        label: '권한',
        before: '없음',
        after: '전체 읽기 · VOC 조회 · 검증 작업자 · ext.custom.scope',
        rawBefore: null,
        rawAfter: 'workspace.read, voc.read, validation.worker, ext.custom.scope',
      }),
    ]);
    expect(formatAuditChanges(tokenEvent, 'en')).toEqual([
      expect.objectContaining({
        field: 'scopes',
        label: 'Permissions',
        before: 'None',
        after: 'Read all data · View VOC · Validation worker · ext.custom.scope',
      }),
    ]);
  });
});

it.each(['default_owner_actor_id', 'default_reviewer_actor_id'])(
  'formats an unresolved %s in either change column and retains the full value',
  field => {
    const personId = '11111111-1111-4111-8111-000000000419';
    expect(formatAuditChanges(baseEvent('managed_system', { [field]: [personId, '테스트 검토자'] }), 'ko')[0]).toMatchObject({
      before: '이름 확인 불가', beforeTitle: personId, rawBefore: personId, after: '테스트 검토자',
    });
    expect(formatAuditChanges(baseEvent('managed_system', { [field]: ['테스트 검토자', personId] }), 'ko')[0]).toMatchObject({
      before: '테스트 검토자', after: '이름 확인 불가', afterTitle: personId, rawAfter: personId,
    });
  },
);
