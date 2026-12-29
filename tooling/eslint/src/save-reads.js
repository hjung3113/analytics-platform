// Screen reads own server values. These budgets count the existing calls so deleting one also shrinks its exception.
/** @type {Record<string, number>} */
const CACHE_WRITE_BUDGETS = {
  'features/findings/components/FindingDetail/FindingOwnerField.tsx': 1,
  'features/findings/hooks/useFindingStatusMutation.ts': 1,
  'features/findings/hooks/useSurveyEvidence.ts': 1,
  'features/home/inboxReadState.ts': 1,
  'features/surveys/hooks/useSurveys.ts': 1,
  'features/surveys/policy/resultsReadDenial.ts': 2,
  'features/tasks/routes/task-requests/taskRequestReadState.ts': 2,
  'features/voc-cluster/hooks/evictDeniedClusterSuggestion.ts': 1,
  'lib/api/admin-read-denial.ts': 2,
};

/** @type {Record<string, number>} */
const SAVE_READ_BUDGETS = {
  'features/findings/hooks/useEvidenceMutations.ts': 3,
  'features/integration/recovery/RecoveryPanel.tsx': 2,
};

/** @param {any} node */
function nameOf(node) {
  return node?.name ?? node?.value;
}

/** @param {any} node */
function callName(node) {
  return nameOf(node.callee.type === 'MemberExpression' ? node.callee.property : node.callee);
}

const saveCallbacks = new Set(['mutationFn', 'onSuccess', 'onError', 'onSettled', 'onSaved', 'onMutate']);

/** @param {any} call */
function waitsInSave(call) {
  let waited = false;
  for (let node = call.parent; node; node = node.parent) {
    if (node.type === 'UnaryExpression' && node.operator === 'void') return false;
    if (node.type === 'AwaitExpression' || node.type === 'ReturnStatement') waited = true;
    if (node.type === 'ArrowFunctionExpression' && node.expression) waited = true;
    if (node.type === 'Property' && saveCallbacks.has(nameOf(node.key))) return waited;
  }
  return false;
}

/**
 * @param {Record<string, number>} budgets
 * @param {(node: any) => boolean} detects
 * @param {string} message
 * @returns {import('eslint').Rule.RuleModule}
 */
function rule(budgets, detects, message) {
  return {
    meta: { schema: [], messages: { rejected: message, shrink: 'Remove the unused entries in this file’s save-rule budget.' } },
    create(context) {
      const filename = context.filename.replaceAll('\\', '/');
      const relative = filename.split('/src/').at(-1) ?? '';
      const budget = budgets[relative] ?? 0;
      let used = 0;
      return {
        CallExpression(node) {
          if (detects(node) && ++used > budget) context.report({ node, messageId: 'rejected' });
        },
        'Program:exit'(node) {
          if (used < budget) context.report({ node, messageId: 'shrink' });
        },
      };
    },
  };
}

export const noSaveReadWait = rule(
  SAVE_READ_BUDGETS,
  (node) => /^(?:invalidate|refetch|fetchQuery|ensureQueryData|refresh)(?:[A-Z]|$)/u.test(String(callName(node))) &&
    waitsInSave(node),
  'End the save at its write answer. Schedule the read without waiting for it.',
);

export const noScreenCacheWrite = rule(
  CACHE_WRITE_BUDGETS,
  (node) => ['setQueryData', 'setQueriesData', 'writeAdminList'].includes(String(callName(node))) ||
    (callName(node) === 'setData' && nameOf(node.callee.object?.property) !== 'dataTransfer'),
  'Keep screen query data read-owned. Draw the command through the save frame.',
);
