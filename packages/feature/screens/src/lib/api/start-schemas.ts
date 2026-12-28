/** The response schemas of reads the start can make. Only `start-parsers.ts` imports this file, dynamically: with it zod stays out of the start (#4924). */
export {
  analyticsAreaListSchema,
  listNotificationsResponseSchema,
  managedSystemListSchema,
  minePermissionRequestsResponseSchema,
  navResolveResponseSchema,
  permissionGrantOptionsSchema,
  vocCreateTargetsSchema,
} from '@ap/feature-shared';
