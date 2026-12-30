import { useIsFetching } from '@tanstack/react-query';

export function useFindingReadBusy(findingId: string): boolean {
  return useIsFetching({ queryKey: ['finding', findingId], exact: true }) > 0;
}
