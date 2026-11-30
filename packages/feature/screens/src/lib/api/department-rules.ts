import {
  createDepartmentRuleSchema,
  deleteDepartmentRuleResponseSchema,
  departmentRuleItemSchema,
  departmentRulesResponseSchema,
  type CreateDepartmentRule,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { readAdminList } from './admin-read-denial';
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

export async function deleteDepartmentRule(id: string) {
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
