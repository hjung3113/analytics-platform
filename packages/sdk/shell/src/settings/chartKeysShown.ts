/**
 * Whether the window has the item «차트 조작» (#4934). Off until the first menu shows a `Timeline`: these are the keys of that chart, and of a
 * scatter that shares its view, and a setting that changes nothing a person can open would mislead. The menu that brings the first one sets this to `true`; nothing else depends on it.
 */
export const CHART_KEYS_SHOWN: boolean = false;
