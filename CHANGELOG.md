# Changelog

All notable changes to TB_ColWidth are documented here.

## 0.1.1 (2026-12-31)

### Fixed
- Automatically re-apply saved widths on startup, new mail windows/tabs, folder switches, and column rebuilds so the rightmost resizable column (such as Date or Received) honors its saved width without reopening the popup and clicking Apply.
- Clean up window/tab listeners, header observers, and extension-added inline width overrides when the add-on is disabled or uninstalled.

## 0.1.0 (2026-12-31)

### Added
- Mail toolbar popup listing visible resizable message-list columns with **Set width** checkboxes and pixel inputs.
- Live width updates across open 3-pane mail tabs without restarting, backed by Thunderbird's `XULStoreUtils`.
- Preservation of saved widths for columns hidden in the current folder.
- **Reset all**, **Undo** (restores the previous widths string saved before the last Apply), and **Cancel** actions.
- Dark theme by default matching Betterbird dark, with light-theme support via `prefers-color-scheme`.
