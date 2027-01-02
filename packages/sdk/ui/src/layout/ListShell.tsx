import type * as React from 'react';
import { cn } from '../utils/cn';
import { ShellHeader, type ShellHeaderProps } from './ShellHeader';
import { useDetailPanelContent } from './useDetailPanelContent';

export interface ListShellProps {
  /** Toolbar (filter + sort + search). 50px ShellHeader variant="toolbar". */
  toolbar?: ShellHeaderProps;
  /** List rows. ListShell does NOT scroll itself — give the list its own overflow. */
  list: React.ReactNode;
  /** Optional tabs row below the toolbar (Inbox: untriaged/high/unassigned/…). */
  tabs?: React.ReactNode;
  /** What the list says about itself, such as a failed re-read. It stands above the scroll area, so it covers neither toolbar nor row. */
  notice?: React.ReactNode;
  /** Optional detail-panel intent. Forwarded to AppFrame's global slot. */
  detailPanel?: React.ReactNode;
  className?: string;
}

/**
 * ListShell — filter+list+detail routes (VOC inbox/my, Tasks, Findings, Evidence, Entity Links).
 * Layout: 50px toolbar + optional tabs + optional notice + main list. detailPanel forwards to AppFrame slot.
 */
export function ListShell({ toolbar, list, tabs, notice, detailPanel, className }: ListShellProps) {
  useDetailPanelContent(detailPanel);
  return (
    <div
      className={cn('flex flex-col flex-1 min-h-0 bg-surface-list', className)}
      data-shell="list"
    >
      {toolbar && <ShellHeader {...toolbar} variant="toolbar" />}
      {tabs && (
        <div
          className="flex h-toolbar items-center border-b border-border-chrome px-4 bg-surface-band"
          data-list-shell-tabs=""
          data-canvas-band=""
          data-toolbar-height="50"
        >
          {tabs}
        </div>
      )}
      {notice}
      <div className="flex-1 min-h-0 overflow-y-auto">{list}</div>
    </div>
  );
}
