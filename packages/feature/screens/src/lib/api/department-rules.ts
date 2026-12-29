import {
  createDepartmentRuleSchema,
  deleteDepartmentRuleResponseSchema,
  departmentRuleItemSchema,
  departmentRulesResponseSchema,
  type CreateDepartmentRule,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminDataBoundary, adminWriteDenied, canAcceptAdminWrite, isCurrentAdminData, readAdminList } from './admin-read-denial';
import { apiRequest } from './client';
import { apiPath } from './path';
import { refreshSaveRead } from '../query/useSaveFrame';

const path = '/permissions/department-rules';
export const departmentRulesKey = ['permission-department-rules'] as const;

export function useDepartmentRules() {
  const client = useQueryClient();
  return useQuery({
    queryKey: departmentRulesKey,
    queryFn: ({ signal }): Promise<DepartmentRuleItem[]> => readAdminList(client, departmentRulesKey, async () =>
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
      if (canAcceptAdminWrite(client, boundary)) void client.invalidateQueries({ queryKey: departmentRulesKey });
    },
    onError: (error, _args, boundary) => {
      if (isCurrentAdminData(client, boundary)) adminWriteDenied(client, departmentRulesKey, error);
    },
  });
}

export function useDeleteDepartmentRule(onDeleted: (id: string) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: deleteDepartmentRule,
    retry: false,
    onMutate: () => adminDataBoundary(client),
    onSuccess: (_result, id, boundary) => {
      if (!canAcceptAdminWrite(client, boundary)) return;
      onDeleted(id);
      refreshSaveRead(client, departmentRulesKey);
    },
    onError: (error, _args, boundary) => {
      if (isCurrentAdminData(client, boundary)) adminWriteDenied(client, departmentRulesKey, error);
    },
  });
}
