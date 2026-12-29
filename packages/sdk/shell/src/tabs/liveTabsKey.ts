/** `owner` names a person in one deployment: two deployments of one origin share the window's storage, not their menus. */
export const liveTabsKey = (owner: string) => `platform:tabs:${owner}`;
