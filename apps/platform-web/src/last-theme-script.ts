import { applyTheme, readRememberedTheme } from '@ap/ui/theme';

// Whose theme it is shows only later: the shell takes another person's off once the session is known (#4639).
applyTheme(readRememberedTheme());
