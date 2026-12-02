import type { ConfigurationLending, LinkedMotion } from './endpoints';

export const HW_TIME_TREND = 'hw-time/trend';

export function hwTimeTrendBinding(response: ConfigurationLending | null): LinkedMotion | undefined {
  return response?.linkedMotion ?? undefined;
}
