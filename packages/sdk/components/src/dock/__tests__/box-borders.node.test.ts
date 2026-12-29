import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DOCK_GAP } from '../layoutGeometry';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

it('removes gap borders while preserving pointer resize and keyboard focus affordances', () => {
  const css = source('../dock.css');
  expect(css).toMatch(/\[data-dock-separator\]:hover::after \{\s*background: var\(--color-accent-primary\);/);
  expect(css).not.toMatch(/\[data-dock-separator\] \{[^}]*border:/);
  const separators = source('../DockSeparators.tsx');
  expect(separators).toContain('focus-visible:ring-2 focus-visible:ring-focus-ring');
  expect(separators).toContain('role="separator"');
});

it('uses an 8px gap and the 12px radius step in the dock only (#4044)', () => {
  expect(DOCK_GAP).toBe(8);
  const css = source('../dock.css');
  expect(css).toMatch(/\.ap-dock \.dv-groupview \{[^}]*border-radius: var\(--radius-xl\);/);
  expect(css).not.toMatch(/--radius-card:/);
});

it('uses thin scrollbars on the rounded dock panel body', () => {
  expect(source('../PanelHost.tsx')).toMatch(/data-dock-panel=\{id\}[^\n]*className="[^"]*scrollbar-panel[^\"]*overflow-auto/);
});

it.each([
  '../../drawer/DetailDrawer.tsx',
  '../../table/TableBody.tsx',
  '../../inspector/Inspector.tsx',
  '../../saved-view/ViewSelector.tsx',
  '../../saved-view/ViewManagement.tsx',
  '../../saved-view/ApprovalQueue.tsx',
  '../../saved-view/ShareTargetPicker.tsx',
  '../../saved-view/GroupEditor.tsx',
  '../../chart/LaneTimeline.tsx',
  '../../chart/OrderedIntervalPlot.tsx',
])('uses the shared scrollbar style in %s bordered surfaces', path => {
  expect(source(path)).toContain('scrollbar-panel');
});

it('paints only the dock root canvas while panels retain their card surface, border and shadow', () => {
  const css = source('../dock.css');
  expect(css).toMatch(/\.ap-dock\s*\{[^}]*background-color: var\(--color-surface-canvas\);/);
  expect(css).toMatch(/\.ap-dock \.dv-groupview\s*\{[^}]*background: var\(--color-surface-card\);/);
  expect(css).toMatch(/\.ap-dock \.dv-groupview\s*\{[^}]*border: 1px solid rgb\(var\(--border-card\)\);[^}]*box-shadow: var\(--shadow-sm\);/);
});

it('keeps the content source ring inset from the keyboard focus ring', () => {
  const css = source('../dock.css');
  const sourceRing = css.match(/\[data-dock-panel\]\[data-analysis-source-highlighted\] > \[data-dock-panel-content\]::after\s*\{([^}]+)\}/)?.[1];
  expect(sourceRing).toContain('inset: 4px;');
  expect(sourceRing).toContain('pointer-events: none;');
  expect(css).toMatch(/\[data-dock-panel\]:focus-visible\[data-analysis-source-highlighted\] > \[data-dock-panel-content\]::after\s*\{[^}]*outline: 2px solid var\(--color-focus-ring\);[^}]*outline-offset: 2px;/);
});
