import type { MenuEntry } from '@ap/kernel';
import { RouteOutlet } from '@ap/shell';

/** The shell's own chunks a menu's route draws: `@ap/shell` puts the function that starts them on `RouteOutlet` under this key (`frame/startDownloads.ts`), outside the SDK API. */
const SHELL_START_DOWNLOADS = Symbol.for('platform:shell-start-downloads');
type ShellStart = (menu: MenuEntry, idleOnly?: boolean) => readonly Promise<unknown>[];

export const shellStart = (): ShellStart | undefined => (RouteOutlet as { [SHELL_START_DOWNLOADS]?: ShellStart })[SHELL_START_DOWNLOADS];
