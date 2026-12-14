import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { PermissionBlockedPanel } from '@ap/ui';
import type { ReactNode } from 'react';

export function SurveyPermissionDeniedState({ retryAction }: { retryAction?: ReactNode }) {
  return (
    <div className="p-6">
      <PermissionBlockedPanel
        layout="card"
        category="설문 결과"
        className={retryAction ? 'mb-3' : ''}
        reason={PERMISSION_BLOCKED_REASONS.surveyResult}
        state="denied"
      />
      {retryAction && <div className="mx-auto max-w-lg">{retryAction}</div>}
    </div>
  );
}
