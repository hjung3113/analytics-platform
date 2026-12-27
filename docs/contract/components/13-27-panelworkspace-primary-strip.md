### PanelWorkspace primary strip

Decided. `PanelWorkspace` takes `primaryStrip?: { label: Text; height: number; render: () => ReactNode }`: a strip that stays under the page's sticky chrome once the group of the primary panel has scrolled away above. `workspace()`, `declaredWorkspace()` and `DeclaredWorkspace` take the same shape as `strip`. The menu owns the content and its state. The platform owns the place, the time and the name, and knows nothing about what the strip shows. Without a declaration nothing changes: no element, no scroll padding, no reveal.

In the table, the cover is the height of the page's sticky chrome (none in a board pane), h the declared height, and the primary is the group that holds the primary panel, also while another tab is in front.

| State | Strip |
| --- | --- |
| `아래로 쌓기`, some of the primary shows below the cover plus h | absent |
| `아래로 쌓기`, the bottom of the primary is at or above the cover plus h | shown directly under the cover |
| `아래로 쌓기`, the primary is entirely below the visible area | absent |
| `아래로 쌓기`, the primary is scrolled out sideways in a wide row | absent, also when that row is above |
| A panel is maximized | absent |
| `화면 맞춤`, compact or narrow | absent |
| The primary shows again while a pointer is pressed inside the strip | stays until that press ends (release, cancel, lost capture, window blur), then follows the geometry |
| It goes away while focus is inside it | focus moves to the primary's tab without scrolling, or to the tab of the maximized panel when that hides the primary |
| The workspace ends above the cover plus h | it leaves with the workspace and never hangs below it |
| The layout, a row height, the cover or the window changes without a scroll | the state is worked out again |

**No height reads the strip.** It takes no room in the flow. Row heights, the visible area that automatic rows fill, the maximum of a row resize, the height of a maximized panel and the scroll offset are the same with and without it, so showing it cannot undo the reason it shows. It first appears where it covers only the last h px of the primary's group, never the head of the next row.

**Only bringing things into view counts it.** One function gives what covers a target: the cover, plus h when the target lies at or below the bottom of the primary. A target in the last h px of the primary stops 1px before the strip shows, so it is not under it either. Reveals, alignment under the chrome, focus reveals and the edge scrolling of a row resize use it. The `scroll-padding-top` of the scroll container includes h while the workspace is stacked.

The strip is a `region` named by `label`, mounted only while it shows and clipped to its height. It has the opaque canvas surface with a bottom border, sits above panels and floating windows and below menus, dialogs and the page's own chrome, and has no animation. Scrolling renders nothing until the state changes. Where `IntersectionObserver` does not exist it never shows. It is separate from the «새 줄» drop band and from collapsed chip rows ([edge collapse](13-04-panelworkspace-edge-collapse-peek-float.md)).
