# Saved VOC views

The lazy sidebar page reads and writes through `@ap/feature-screens/global-screens/saved-views`.
The save form centres the SDK `Input` and `Button` at toolbar size, with Korean and English messages in `saved-views-messages.ts`.
A pending create disables the form controls. The shared QueryClient mutation key also rejects repeated submit events before React renders the pending state.
A failed create retains the entered name and allows retry. Success clears the name.
Delete requires the view ID to appear in a confirmed list response. A retained view can still be applied when a refresh fails, and the sidebar offers a retry beside the list.
A successful delete hides the row immediately. Focus moves to a surviving row's delete button or falls back to the save input when available.
After a confirmed save or delete, the open list cancels any read in progress and starts a new read. A first read stays in its loading state until the replacement answers. If the session has ended, its cache stays empty and the sidebar makes no list request.
