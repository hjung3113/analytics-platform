import { z } from 'zod';

import { bindingSchema } from './bindings.js';
import { type Call, callSchema, jsonPointerSchema } from './calls.js';
import { valueMapSchema } from './targets.js';

export const ASSESSMENT_KINDS = ['collection', 'processing_delay', 'coverage', 'time_domain', 'respondent_history'] as const;
export const scopeCheckSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('verify-rows'), siteField: jsonPointerSchema.optional(), roomField: jsonPointerSchema }),
  z.strictObject({ mode: z.literal('drop-rows'), siteField: jsonPointerSchema.optional(), roomField: jsonPointerSchema }),
  z.strictObject({ mode: z.literal('resolve-keys'), lookup: callSchema, keys: bindingSchema, siteField: jsonPointerSchema, roomField: jsonPointerSchema }),
]);
export type ScopeCheck = z.infer<typeof scopeCheckSchema>;
export const versionCheckSchema = z.strictObject({
  lookup: callSchema,
  field: jsonPointerSchema,
});
export type VersionCheck = z.infer<typeof versionCheckSchema>;
export const routeSchema = z.strictObject({
  sites: z.array(z.string().min(1)).nonempty().optional(), rooms: z.array(z.string().min(1)).nonempty().optional(),
  targets: z.array(z.string().min(1)).nonempty(), call: callSchema.optional(), valueMap: valueMapSchema.optional(),
});
export const routingSchema = z.strictObject({
  routes: z.array(routeSchema).nonempty(), call: callSchema.optional(), scopeCheck: scopeCheckSchema.optional(),
  versionCheck: versionCheckSchema.optional(),
  merge: z.strictObject({
    sort: z.array(z.strictObject({ field: z.string().min(1), direction: z.enum(['asc', 'desc']), unique: z.boolean().optional() })).nonempty().optional(),
    partial: z.literal('coverage').optional(), maxWindow: z.number().int().positive().optional(),
  }).optional(),
  unroutedRooms: z.enum(['skip', 'error']).default('error'),
});
export type Routing = z.infer<typeof routingSchema>;
export type Route = z.infer<typeof routeSchema>;

/** The call a route runs: its own, else the endpoint default (`routingProblems` refuses a route with neither). */
export function routeCall(owner: Routing, route: Route): Call {
  const call = route.call ?? owner.call;
  if (call === undefined) throw new Error('validated routing has a call for every route');
  return call;
}

export interface SelectedLeg { route: Route; targetId: string; rooms: string[] }

/** Pure route-leg selection shared by bundle validation and runtime routed dispatch (#4466 slice 1). */
export function selectRoutes(owner: Routing, site: string | null, rooms: readonly string[]): { ok: true; legs: SelectedLeg[] } | { ok: false } {
  if (site !== null && rooms.length === 0) return { ok: true, legs: [] };
  const routes = owner.routes.filter((route) => site === null ? route.sites === undefined : route.sites?.includes(site));
  if (!routes.length) return { ok: false };
  if (owner.unroutedRooms !== 'skip' && rooms.some((room) => !routes.some((route) => route.rooms === undefined || route.rooms.includes(room)))) return { ok: false };
  return { ok: true, legs: routes.flatMap((route) => {
    const share = route.rooms === undefined ? [...rooms] : rooms.filter((room) => route.rooms?.includes(room));
    return site !== null && share.length === 0 ? [] : route.targets.map((targetId) => ({ route, targetId, rooms: share }));
  }) };
}
