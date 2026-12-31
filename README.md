# TB_ColWidth

TB_ColWidth is a Thunderbird and Betterbird add-on for editing message-list column widths in pixels without fighting column dividers. It lets you pin specific columns to exact widths or uncheck a column (such as Subject) so it stretches to fill leftover space.

## Install

> **Trust warning:** TB_ColWidth uses a Thunderbird Experiment API (`experiment_apis`) because standard MailExtension APIs do not expose message-list column widths. Experiment add-ons run with full application privileges (the same permissions as your Thunderbird/Betterbird user). Install only from a source you trust or build the `.xpi` yourself from this repository.

1. Build the package (or grab a built `tb_colwidth-0.1.1-tb.xpi`):
   ```bash
   bash scripts/build-xpi.sh
   ```
   This creates `dist/tb_colwidth-0.1.1-tb.xpi`.
2. In Thunderbird or Betterbird, open **Tools -> Add-ons and Themes** (or **Menu -> Add-ons and Themes**).
3. Click the gear icon and choose **Install Add-on From File...**.
4. Select `dist/tb_colwidth-0.1.1-tb.xpi` and confirm installation.

Tested/targeted versions: Thunderbird and Betterbird **128.0** through **160.*** (manifest `strict_min_version: "128.0"`, `strict_max_version: "160.*"`).

## Usage

1. Open a mail folder in **Table View** (Cards View does not have table columns).
2. Click the **TB_ColWidth** button on the mail toolbar.
3. For each visible resizable column:
   - Check **Set width** and enter a width in pixels (`20`–`4000`) to pin that column to a fixed width.
   - Uncheck **Set width** to remove its saved width so it auto-sizes and shares leftover space (the behavior Subject uses by default).
4. Click **Apply** to save to `xulstore.json` and resize open mail tabs immediately. Saved widths are re-applied automatically on startup, new mail tabs, and folder switches.
5. Use **Reset all** to uncheck all visible columns before applying, **Undo** to restore the previous widths string saved before your last Apply, or **Cancel** to close without changes.

Columns that are hidden in the current folder (for example, `Received` used only in RSS feeds) keep their saved widths untouched when you apply edits in another folder.

## Known limits

- **Widths are global:** Thunderbird and Betterbird store column widths in one shared `xulstore.json` string (`chrome://messenger/content/messenger.xhtml` -> `columns` -> `widths`) for all folders and accounts. Changing a column's width affects every folder that displays that column.
- **Experiment API:** Because this add-on relies on internal `tree-view.mjs`, `ExtensionSupport`, and `XULStoreUtils` APIs, major Thunderbird/Betterbird updates may break it until updated.
- **No drag handle on the rightmost resizable column:** Thunderbird disables the drag splitter on the last resizable column (skipping fixed icon columns like Spam) when horizontal scroll is off, so its right edge does not collide with the column picker button. TB_ColWidth keeps that splitter disabled and applies the column's saved width via the popup instead.
- **Table View only:** Fixed icon columns (Thread, Starred, Read, Attachment, Spam, etc.) and Cards View are not edited.

## License

MIT License. Copyright (c) 2026 Scott Dowlen. See [LICENSE](LICENSE).

## Links

- [CHANGELOG.md](CHANGELOG.md)
- [DEVELOPERS.md](DEVELOPERS.md)
- [docs/ROADMAP.md](docs/ROADMAP.md)
