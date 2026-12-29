import {
  createDepartmentRuleSchema,
  deleteDepartmentRuleResponseSchema,
  departmentRuleItemSchema,
  departmentRulesResponseSchema,
  type CreateDepartmentRule,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../query/use-read';
import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, isCurrentAdminData, readAdminList } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';

const path = '/permissions/department-rules';
const queryKey = ['permission-department-rules'] as const;

export function useDepartmentRules() {
  const client = useQueryClient();
  return useContentQuery({
    queryKey,
    queryFn: ({ signal }): Promise<DepartmentRuleItem[]> => readAdminList(client, queryKey, async () =>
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
    onMutate: () => adminDataBoundary(client),
    onSuccess: (_result, _args, boundary) => {
      if (canAcceptAdminWrite(client, boundary)) void client.invalidateQueries({ queryKey });
    },
    onError: (error, _args, boundary) => {
      if (isCurrentAdminData(client, boundary)) adminWriteDenied(client, queryKey, error);
    },
  });
}

/**
 * After a confirmed DELETE, removes only that rule from the cached rows before the caller closes, so a failed refresh
 * cannot leave the deleted row rendered. The cache update requires the originating session and admin approval.
 */
export function useDeleteDepartmentRule() {
  const client = useQueryClient();
  const list = { queryKey, exact: true };
  return useMutation({
    mutationFn: deleteDepartmentRule,
    retry: false,
    onMutate: () => adminDataBoundary(client),
    onSuccess: async (_result, id, boundary) => {
      if (!canAcceptAdminWrite(client, boundary)) return;
      // Non-reverting: a reverted cancel would restore the rows the cancelled read started from.
      await client.cancelQueries(list, { revert: false });
      if (!canAcceptAdminWrite(client, boundary)) return;
      client.setQueryData<DepartmentRuleItem[]>(queryKey, current => current?.filter(rule => rule.id !== id));
      void client.invalidateQueries(list);
    },
    onError: (error, _args, boundary) => {
      if (isCurrentAdminData(client, boundary)) adminWriteDenied(client, queryKey, error);
    },
  });
}
