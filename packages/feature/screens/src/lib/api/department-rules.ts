import {
  createDepartmentRuleSchema,
  deleteDepartmentRuleResponseSchema,
  departmentRuleItemSchema,
  departmentRulesResponseSchema,
  type CreateDepartmentRule,
  type DepartmentRuleItem,
} from '@ap/feature-shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { apiPath } from './path';
import { isPermissionDenied } from './types';

const path = '/permissions/department-rules';
const queryKey = ['permission-department-rules'] as const;

export type DepartmentRulesRead =
  | { status: 'ok'; items: DepartmentRuleItem[] }
  | { status: 'denied' };

/**
 * A typed authorization failure is stored as the query's result, replacing any rows from an earlier
 * authorized read: a later ordinary failure keeps the denial instead of resurfacing those rows. Only an
 * authorized read (or a session reset clearing the cache) lifts it.
 */
export function useDepartmentRules() {
  return useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<DepartmentRulesRead> => {
      try {
        return { status: 'ok', items: (await apiRequest('GET', path, departmentRulesResponseSchema, { signal })).data.items };
      } catch (error) {
        if (isPermissionDenied(error)) return { status: 'denied' };
        throw error;
      }
    },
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

export function useDeleteDepartmentRule() {
  const client = useQueryClient();
  const list = { queryKey, exact: true };
  return useMutation({
    mutationFn: deleteDepartmentRule,
    retry: false,
    onSuccess: async (_result, id) => {
      await client.cancelQueries(list);
      client.setQueryData<DepartmentRulesRead>(queryKey, current => {
        if (current?.status !== 'ok') return undefined;
        return { ...current, items: current.items.filter(rule => rule.id !== id) };
      });
      void client.invalidateQueries(list);
    },
  });
}
