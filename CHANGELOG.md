# Changelog

All notable changes to TB_ColWidth are documented here.

## 0.2.1 (2026-12-31)

### Fixed
- Save current as new set, Rename, and Delete now use inline fields instead of `prompt()` and `confirm()`, which do not complete reliably in a Thunderbird toolbar popup. The Edit list updates after the storage write is confirmed.

## 0.2.0 (2026-12-31)

### Added
- Named width sets stored in the add-on's local storage, separate from Betterbird's global `xulstore.json` widths.
- Assign a set to one folder, to a folder and its subfolders, or to a whole account. Resolution order: this folder, nearest ancestor assigned with subfolders, account, then the global widths.
- Panel shows the active set and why it applies, and can create, rename, and delete sets. Deleting a set removes its assignments.
- Dragging a divider while a set is active saves the new width into that set and restores the global widths string.
- Folder rename and move remap saved assignments, including subfolders. Deleted folders drop their assignments.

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
