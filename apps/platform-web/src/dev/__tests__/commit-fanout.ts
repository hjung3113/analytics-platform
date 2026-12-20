// React's production and development renderers both expose this commit hook.
export function installCommitFanout() {
  type Fiber = {
    type: { name?: string; displayName?: string; render?: { name?: string } } | null;
    flags: number; tag: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null;
  };
  type Root = { current: Fiber };
  type Commit = { updates: number; mounts: number; subtreeUpdates: Record<string, number>; subtreeMounts: Record<string, number>; roots: string[]; readers: string[] };
  type Probe = { arm: () => void; read: () => Commit[]; settled: () => boolean };

  let commits: Commit[] | null = null;
  let lastCommit = performance.now();
  const previous = new WeakMap<Root, WeakSet<Fiber>>();
  const probe: Probe = {
    arm() { commits = []; lastCommit = performance.now(); },
    read: () => commits ?? [],
    settled: () => performance.now() - lastCommit >= 600,
  };
  Object.assign(globalThis, {
    __screenCommitFanout: probe,
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberUnmount() {},
      onCommitFiberRoot(_renderer: number, root: Root) {
        lastCommit = performance.now();
        const prior = previous.get(root);
        const next = new WeakSet<Fiber>();
        const subtreeUpdates: Record<string, number> = {};
        const subtreeMounts: Record<string, number> = {};
        const roots = new Set<string>();
        const readers = new Set<string>();
        let updates = 0;
        let mounts = 0;
        function visit(start: Fiber | null, owners: readonly string[], renderedParent: string | undefined, renderedInSubtree: boolean) {
          for (let fiber = start; fiber; fiber = fiber.sibling) {
            next.add(fiber);
            const name = fiber.type?.displayName ?? fiber.type?.name ?? fiber.type?.render?.name;
            const boundary = name && /^(AppRail(Body)?|AppSidebar(Body)?|PlatformDataTable|TableBody|ActiveDataRow)$/.test(name);
            const subtrees = boundary && !owners.includes(name) ? [...owners, name] : owners;
            const localParent = subtrees === owners && renderedInSubtree;
            const rendered = (fiber.flags & 1) !== 0 && !prior?.has(fiber) && [0, 1, 11, 15, 16].includes(fiber.tag);
            if (commits && rendered) {
              if (fiber.alternate) {
                updates++;
                for (const subtree of subtrees) subtreeUpdates[subtree] = (subtreeUpdates[subtree] ?? 0) + 1;
              } else {
                mounts++;
                for (const subtree of subtrees) subtreeMounts[subtree] = (subtreeMounts[subtree] ?? 0) + 1;
              }
              if (!renderedParent && name) roots.add(name);
              if (fiber.alternate && name && ((subtrees.length > 0 && !localParent) || /^(RailTools|SystemSwitcher|NotificationsBell|DevTools|MyMenusSection|SidebarRecent|FeatureBlock|PanelWorkspace|DataRowContents|EquipmentMaster|CycleTimeFrame)$/.test(name))) {
                readers.add(renderedParent ? `${name} ← ${renderedParent}` : name);
              }
            }
            visit(fiber.child, subtrees, (rendered && name) || renderedParent, localParent || rendered);
          }
        }
        visit(root.current, [], undefined, false);
        previous.set(root, next);
        commits?.push({ updates, mounts, subtreeUpdates, subtreeMounts, roots: [...roots], readers: [...readers] });
      },
    },
  });
  return probe;
}
