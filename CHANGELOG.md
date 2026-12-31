# Changelog

All notable changes to TB_ColWidth are documented here.

## 0.1.0 (2026-12-31)

### Added
- Mail toolbar popup listing visible resizable message-list columns with **Set width** checkboxes and pixel inputs.
- Live width updates across open 3-pane mail tabs without restarting, backed by Thunderbird's `XULStoreUtils`.
- Preservation of saved widths for columns hidden in the current folder.
- **Reset all**, **Undo** (restores the previous widths string saved before the last Apply), and **Cancel** actions.
- Dark theme by default matching Betterbird dark, with light-theme support via `prefers-color-scheme`.
