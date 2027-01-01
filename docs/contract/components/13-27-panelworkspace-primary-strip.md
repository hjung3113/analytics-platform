### PanelWorkspace primary strip

Decided. `PanelWorkspace` takes `primaryStrip?: { label: Text; height: number; render: () => ReactNode }`: a strip that stays under the page's sticky chrome once no more than its own height of the primary panel's group is left below that chrome. `workspace()`, `declaredWorkspace()` and `DeclaredWorkspace` take the same shape as `strip`. The menu owns the content and its state. The platform owns the place, the time and the name, and knows nothing about what the strip shows. Without a declaration nothing changes: there is no element, and the scroll padding and the reveals of a plain stacked workspace stay unchanged.

`height` is valid when it is finite and from 1 to 200 px; 200 is the least height of a row. With any other value there is no strip, nothing is observed and the scroll padding stays that of a plain workspace. Development logs one error.

In the table, the cover is the height of the page's sticky chrome (none in a side screen), h the declared height, and the primary is the group that holds the primary panel, also while another tab is in front.

| State | Strip |
| --- | --- |
| `아래로 쌓기`, some of the primary shows below the cover plus h | absent |
| `아래로 쌓기`, the bottom of the primary is at or above the cover plus h | shown directly under the cover |
| `아래로 쌓기`, the primary is entirely below the visible area | absent |
| `아래로 쌓기`, the primary is scrolled out sideways in a wide row | absent, also when that row is above |
| h is more than half of the visible height (the scroll container less the cover), as in a short side screen | absent; the scroll padding and the reveals are those of a plain workspace |
| Panels are collapsed down and less than 90 px (the header of a peek and 48 px of its body) would stay between h and the bottom chips | absent, in the same way; it comes back when the last bottom chip goes or the pane grows |
| A panel is maximized | absent |
| `화면 맞춤`, compact or narrow | absent |
| The primary shows again while a pointer is pressed inside the strip | stays until that press ends (release, cancel, lost capture, window blur, Escape, a press or release of another button), then follows the geometry |
| It goes away while focus is inside it | focus moves to the primary's tab without scrolling, or to the tab of the maximized panel when that hides the primary |
| The workspace ends above the cover plus h, but below the cover | it leaves with the workspace and never hangs below it |
| The workspace itself ends at or above the cover | absent, also while a pointer is still pressed inside it; focus inside moves as in the row on focus above |
| The layout, a row height, the cover or the window changes without a scroll | the state is worked out again |

**No height reads the strip.** It takes no room in the flow. Row heights, the visible area that automatic rows fill, the maximum of a row resize, the height of a maximized panel and the scroll offset are the same with and without it, so showing it cannot undo the reason it shows; the one exception is the max-height cap on a stacked bottom-chip peek ([edge collapse](13-04-panelworkspace-edge-collapse-peek-float.md)), which always subtracts an eligible strip's height so the shown strip never covers the peek's controls. Its layer clips to the workspace frame, so it adds no scrollable room either. The state is decided with the exact cover and h, not with rounded ones. It first appears where it covers only the last h px of the primary's group, never the head of the next row.

**Only bringing things into view counts it.** One function gives what covers a target: the cover, plus h when the target lies at or below the bottom of the primary. A target in the last h px of the primary stops 1px before the strip shows, so it is not under it either. Reveals, alignment under the chrome, focus reveals and the edge scrolling of a row resize use it. While the workspace is stacked and nothing is maximized, the `scroll-padding-top` of the container that scrolls it includes h. Several workspaces can share a container: it shows the largest value any of them needs, and gets its own earlier value back after the last one is gone. The strip is one row: put no area that scrolls vertically in it. Its content takes off all of that padding below the cover for itself, so focus that moves into the strip leaves the page where it is, also when another workspace needs the larger value. When the document scrolls, no scroll padding is written.

The strip is a `region` named by `label`, mounted only while it shows and clipped to its height. It has the opaque canvas surface with a bottom border, sits above panels and floating windows and below menus, dialogs and the page's own chrome, and has no animation. Scrolling renders nothing until the state changes. It is separate from the «새 줄» drop band and from collapsed chip rows ([edge collapse](13-04-panelworkspace-edge-collapse-peek-float.md)).
