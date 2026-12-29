import { expect, it } from 'vitest';
import { AppRail, AppSidebar, RouteOutlet, ScreenOutlet } from '../../index';

it.each([['AppRail', AppRail], ['AppSidebar', AppSidebar], ['RouteOutlet', RouteOutlet], ['ScreenOutlet', ScreenOutlet]])(
  'keeps %s a function export',
  (_name, component) => { expect(typeof component).toBe('function'); },
);
