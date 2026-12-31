# TB_ColWidth

TB_ColWidth is a Thunderbird and Betterbird add-on for editing message-list column widths in pixels without fighting column dividers. It lets you pin specific columns to exact widths or uncheck a column (such as Subject) so it stretches to fill leftover space. Named width sets can give different folders or accounts their own widths.

## Install

> **Trust warning:** TB_ColWidth uses a Thunderbird Experiment API (`experiment_apis`) because standard MailExtension APIs do not expose message-list column widths. Experiment add-ons run with full application privileges (the same permissions as your Thunderbird/Betterbird user). It also asks for **accountsRead** so it can see which folder is displayed and follow folder renames and moves. Install only from a source you trust or build the `.xpi` yourself from this repository.

1. Build the package (or grab a built `tb_colwidth-0.2.1-tb.xpi`):
   ```bash
   bash scripts/build-xpi.sh
   ```
   This creates `dist/tb_colwidth-0.2.1-tb.xpi`.
2. In Thunderbird or Betterbird, open **Tools -> Add-ons and Themes** (or **Menu -> Add-ons and Themes**).
3. Click the gear icon and choose **Install Add-on From File...**.
4. Select `dist/tb_colwidth-0.2.1-tb.xpi` and confirm installation.

Tested/targeted versions: Thunderbird and Betterbird **128.0** through **160.*** (manifest `strict_min_version: "128.0"`, `strict_max_version: "160.*"`).

## Usage

1. Open a mail folder in **Table View** (Cards View does not have table columns).
2. Click the **TB_ColWidth** button on the mail toolbar.
3. For each visible resizable column:
   - Check **Set width** and enter a width in pixels (`20`–`4000`) to pin that column to a fixed width.
   - Uncheck **Set width** to remove its saved width so it auto-sizes and shares leftover space (the behavior Subject uses by default).
4. Click **Apply** to save. With **Global default** selected, this updates Betterbird's shared widths. With a named set selected, this updates that set only.
5. Use **Reset all** to uncheck all visible columns before applying, **Undo** to restore the widths saved before your last Apply, or **Cancel** to close without changes.

### Named width sets

Until you create a set, widths stay global, the same as version 0.1.x.

1. **Save current as new set…** opens a name field. Enter a name and click **Save** to store the widths now shown for this folder.
2. Choose that set in **Edit**, then choose **Assign to**: this folder, this folder + subfolders, or this account, and click **Assign**.
3. **Remove assignment** clears the assignment that currently applies to this folder.
4. **Rename** opens a name field. **Delete** shows an inline confirmation that says how many assignments will be removed.

The line under the title says which set is active and why, for example `Delegated, inherited from account Work` or `Global default`.

A column that is not stored in the active set uses the global width for that column. An unchecked column in the set is auto-sized.

Dragging a divider while a set is active saves the new width into that set and leaves the global widths unchanged. Dragging in a folder that uses the global default still updates the global widths.

## Known limits

- **Global widths remain the fallback:** Thunderbird and Betterbird store one shared widths string in `xulstore.json`. Folders with no resolved set keep that layout.
- **Folder identity:** Assignments use the MailExtension folder id (`accountId` + path). Renaming or moving a folder changes that id. TB_ColWidth remaps assignments on `folders.onRenamed` and `folders.onMoved`, including subfolders, while the add-on is enabled. A rename or move while the add-on is disabled is not remapped, and that assignment stops matching.
- **Unified and virtual folders:** Saved-search and unified folders are not given account assignments. They use a folder assignment if one is set, otherwise the global widths.
- **Experiment API:** Because this add-on relies on internal `tree-view.mjs`, `ExtensionSupport`, and `XULStoreUtils` APIs, major Thunderbird/Betterbird updates may break it until updated.
- **No drag handle on the rightmost resizable column:** Thunderbird disables the drag splitter on the last resizable column (skipping fixed icon columns like Spam) when horizontal scroll is off, so its right edge does not collide with the column picker button. TB_ColWidth keeps that splitter disabled and applies the column's saved width via the popup instead.
- **Table View only:** Fixed icon columns (Thread, Starred, Read, Attachment, Spam, etc.) and Cards View are not edited.

## License

MIT License. Copyright (c) 2026 Scott Dowlen. See [LICENSE](LICENSE).

## Links

- [CHANGELOG.md](CHANGELOG.md)
- [DEVELOPERS.md](DEVELOPERS.md)
- [docs/ROADMAP.md](docs/ROADMAP.md)
