### PanelWorkspace resting panels

Decided. A panel of a `PanelWorkspace` rests while nobody can see it. `useRestingValue<T>(value: T): T` returns the latest value while the enclosing panel is awake and the last value it had awake while the panel rests. A menu passes an input through it, for example a selected range, and the work that a change of that value would start waits until the panel is near the screen again. Only what goes through the hook waits: a menu that does not use it behaves as before, and its panels are not observed.

The visible area is what the scroll container of the workspace shows below the page's sticky chrome.

| State | `useRestingValue` returns |
| --- | --- |
| The panel is within the visible area widened by a quarter of its height above and below | the latest value, in the same render |
| It lies further away, above or below, or is scrolled out sideways in a wide row | the last value it had awake; new values change nothing |
| It comes back within that distance | the latest value, in the render that wakes it: one render, not one per missed value |
| The observer has not answered for the first time | the latest value |
| A back tab, a hidden panel, or a panel covered by a maximized one | the last value it had awake; a panel never shown keeps its first value |
| A workspace inside a resting panel | rests with it |
| Outside a workspace panel, or where `IntersectionObserver` does not exist | the latest value, always |
| Focus is inside the panel, also in a menu it opened | the latest value, wherever the panel is. When the focused control is removed without a blur event, the panel rests again after its next commit or its next move across the distance, so one more value can come through |
| The adapter, the session, the platform revision or the Scope changes | the value passed in that render, also while resting; it is then held for the new owner |
| The visible area, the layout or the scroll container changes without a scroll | the state is worked out again |
| The panel is maximized, floated, peeked at or moved to another group | the latest value, in the commit that puts it there |
| The page is printed and the panel is shown: in front in its group and not covered by a maximized one, on or off the screen | the latest value from `beforeprint` to `afterprint` |

**A panel wakes before it is painted.** The observer reports after the browser has painted. So while a panel is away, each scroll of its scroll container or wide row, each change of size on the way to it and each attribute that places it is also checked at once, and a panel that came within the distance takes the latest value in that same frame. An SDK chart drawn by ECharts and fed from the value then stands at its newest drawing in that frame, on the screen and on paper, without moving there from the older one. `LaneTimeline` takes the value at once and paints it in its next animation frame, which can be one frame late after a resize and too late for paper.

A panel that another place in the dock or a tab switch brings back gets the latest value in that commit, and its chart changes to it as in any update, with its usual motion. Two cases have no such signal and wait for the observer, one frame: an offset written inside an animation frame callback, and content outside the workspace that moves it without a scroll, a size or an attribute change. A panel within the distance reads no geometry on a scroll.

**What is skipped is work that a change of the returned value would start:** a memo, an effect, a query key, a memoised child. Another dependency of that work, such as the language, still starts it while the panel rests. The hook does not stop its reader from rendering. A computation written straight into the render of the reader still runs on each of its renders, so put costly work in a `useMemo` on the held value or in a memoised child that receives it.

**Clear a selection in the render that changes the owner.** When the adapter, the session, the platform revision or the Scope changes, the value the menu passes in that same render is the one a resting panel holds from there. Derive the value from the current owner, or clear it, in that render. A selection cleared only in a later effect stays in the resting panel until it wakes.

**The title and the body of a panel come from the same held value.** If the title reads the live input and the body the held one, they disagree while the panel rests, and assistive technology can still read both. Pass the input through the hook once, above both. A tab title the menu declares in `panels` is outside the panel, so keep values that change with the input out of it.

**Resting is not hiding.** The panel stays mounted, visible to assistive technology and operable. Its scroll offsets, typed text, selections and subscriptions stay, its queries go on, and what it published for the next analysis stays published. A query whose key is built from the held value simply sees no new key while the panel rests. Entering or leaving rest renders only the components that call the hook, and scrolling without a change of state renders nothing.

It differs from a hidden panel, which withdraws its published selection and its open menus, and from the board's minimize and a covered surface, which concern a whole screen.
