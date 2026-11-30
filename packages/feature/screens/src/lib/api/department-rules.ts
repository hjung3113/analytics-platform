import {
  createDepartmentRuleSchema,
  deleteDepartmentRuleResponseSchema,
  departmentRuleItemSchema,
  departmentRulesResponseSchema,
  type CreateDepartmentRule,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminWriteFence, isCurrentAdminWrite, readAdminList, type AdminWriteFence } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';

const path = '/permissions/department-rules';
const queryKey = ['permission-department-rules'] as const;

/**
 * Department rules need the same workspace-admin authority as the other admin lists, so a denial on any of them
 * hides these rows too and only an authorized read lifts it (`admin-read-denial.ts`). Read the denial with
 * `useAdminReadDenied()`.
 */
export function useDepartmentRules() {
  const client = useQueryClient();
  return useQuery({
    queryKey,
    queryFn: ({ signal }): Promise<DepartmentRuleItem[]> => readAdminList(client, queryKey, [], async () =>
      (await apiRequest('GET', path, departmentRulesResponseSchema, { signal })).data.items, { signal }),
    retry: false,
  });
}

export async function createDepartmentRule(body: CreateDepartmentRule) {
  return (await apiRequest('POST', path, departmentRuleItemSchema, {
    body: createDepartmentRuleSchema.parse(body),
  })).data;
}

async function deleteDepartmentRule(id: string) {
  await apiRequest('DELETE', apiPath`/permissions/department-rules/${id}`, deleteDepartmentRuleResponseSchema);
}

export function useDepartmentRuleWrite<T, R>(write: (value: T) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    retry: false,
    onSuccess: () => { void client.invalidateQueries({ queryKey }); },
  });
}

/**
 * After a confirmed DELETE, removes only that rule from the cached rows before the caller closes, so a failed refresh
 * cannot leave the deleted row rendered. A denial or session reset since the delete started leaves the cache alone:
 * the denial already emptied it and only an authorized read may fill it again.
 */
export function useDeleteDepartmentRule() {
  const client = useQueryClient();
  const list = { queryKey, exact: true };
  return useMutation({
    mutationFn: deleteDepartmentRule,
    retry: false,
    onMutate: (): AdminWriteFence => adminWriteFence(client),
    onSuccess: async (_result, id, fence) => {
      // Non-reverting: a reverted cancel would restore the rows the cancelled read started from.
      await client.cancelQueries(list, { revert: false });
      if (fence && isCurrentAdminWrite(client, fence)) {
        client.setQueryData<DepartmentRuleItem[]>(queryKey, current => current?.filter(rule => rule.id !== id));
      }
      void client.invalidateQueries(list);
    },
  });
}
