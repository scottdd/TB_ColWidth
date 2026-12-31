# Developer Guide

## Repository layout

```
src/
  manifest.json             # MV2 manifest with Experiment API (events: ["startup"]) and gecko version bounds
  lib/widths.js             # Pure parse/serialize/validate/merge logic (ESM, zero deps)
  lib/sets.js               # Named sets, assignment resolution, rename/move remap
  background.js             # storage.local sync, mailTabs folder changes, folder rename/move
  experiment/
    schema.json             # WebExtension Experiment schema for browser.colWidth
    colwidth_api.js         # Experiment implementation (XULStoreUtils, ExtensionSupport, MutationObserver)
  popup/
    popup.html              # Toolbar popup markup
    popup.css               # Dark-default theme with prefers-color-scheme: light
    popup.js                # Popup controller (exported for DOM unit tests)
  images/                   # SVG source and 16/32/64 px PNG icons
scripts/
  build-xpi.sh              # Packages src/ into dist/tb_colwidth-<version>-tb.xpi
test/
  fixtures/xulstore-sample.json
  run-tests.js              # Pure Node test suite (widths logic, popup DOM, experiment VM, XPI check)
docs/
  ROADMAP.md                # Potential v2+ feature ideas
```

Everything outside `src/` (including `docs/`, `test/`, `README.md`, `DEVELOPERS.md`, `CHANGELOG.md`, and `package.json`) is excluded from the built `.xpi`.

## Thunderbird/Betterbird internals verified

Checked directly against Mozilla Mercurial sources for `comm-esr128`, `comm-esr140`, `comm-esr153`, and `comm-central`:

- `mail/modules/XULStoreUtils.sys.mjs`:
  `XULStoreUtils.getValue("messenger", "columns", "widths")`, `setValue(...)`, and `removeValue(...)` map `"messenger"` to `chrome://messenger/content/messenger.xhtml`.
- `mail/modules/ExtensionSupport.sys.mjs`:
  `ExtensionSupport.registerWindowListener` / `unregisterWindowListener` fires for already-open and newly opened `messenger.xhtml` windows.
- `mail/base/content/widgets/tree-view.mjs`:
  `setColumnsWidths` / `restoreColumnsWidths` store widths as `"colId:px,colId:px"` and apply them via `headerCell.style.setProperty("--<colId>Splitter-width", "<px>px")` on `th[is="tree-view-table-header-cell"]`.
- `mail/base/content/about3Pane.js`:
  `threadPane.updateColumns()` calls `treeTable.setColumns()` or `treeTable.updateColumns()` (both call `#updateView()`) followed by `treeTable.restoreColumnsWidths("messenger")`.

### Design notes

- **Why the rightmost resizable column (e.g. Date or Received) ignored saved widths:**
  In `tree-view.mjs` (`TreeViewTable.#updateView`, ESR 153 lines 2175–2192), `lastResizableColumn` is found via `this.columns.findLast(c => !c.hidden && (c.resizable ?? true))`. That skips fixed icon columns like Spam (`junkStatusCol`, `resizable: false`), so Date/Received remains `lastResizableColumn` even when an icon column is placed to its right. When horizontal scroll is off, `#updateView()` sets `headerCell.resizable = false`, which runs `this.style.setProperty("width", null)` (`TreeViewTableHeaderCell.set resizable`, line 2840). `restoreColumnsWidths()` only sets `--<colId>Splitter-width`, so without an inline `width: var(--<colId>Splitter-width)` the column auto-sizes.
- **Automatic re-apply and cleanup:**
  `manifest.json` declares `"events": ["startup"]` so `colWidth.onStartup()` runs immediately at startup. It registers a window listener via `ExtensionSupport`, registers a `tabmail` tab monitor per mail window, and attaches a `MutationObserver` to each `about:3pane` `thead` (watching `childList`, `subtree`, and `data-resizable`/`hidden`/`style` attributes). Because `MutationObserver` callbacks run after Thunderbird's synchronous `#updateView()` + `restoreColumnsWidths()` pass, saved widths are re-applied immediately with an idempotent guard and `takeRecords()` to prevent loops. Cells where we supplied inline `width` over `resizable=false` are tagged with `data-tb-colwidth-applied="true"`, and `onShutdown(false)` (disable/uninstall) unregisters all hooks and removes those inline overrides.
- **Why we do not force `resizable = true` on the rightmost column:**
  `TreeViewTableHeaderCell` places its `<hr is="pane-splitter">` at `inset-inline-end: 4px` (`tree-listbox.css` line 398), where `.last-column` also renders `.button-column-picker` (line 392). Forcing `resizable = true` would collide with the column picker and window edge. Leaving the splitter disabled and applying the width via CSS `width: var(--<colId>Splitter-width)` avoids UI breakage.
- **Forward compatibility with post-153 builds:**
  `comm-central` wraps `restoreColumnsWidths` with `treeTable.header.rememberColumnWidths(false/true)`. `colwidth_api.js` guards that call with a `typeof === "function"` check so it works on 128–153 and newer builds.
- **Preserving hidden columns:**
  Because `xulstore.json` widths are global, `mergeColumnEdits()` only modifies or removes IDs present in the current folder's visible column list, leaving columns used by other folders (such as `receivedCol` in RSS feeds) intact.
- **Zero dependencies:**
  No npm packages are used. Tests run with plain `node`, and packaging uses Python's standard library `zipfile` module.

## Build and test

```bash
# Build dist/tb_colwidth-0.2.1-tb.xpi
bash scripts/build-xpi.sh

# Run all unit, popup-DOM, experiment-VM, manifest, and XPI packaging tests
node test/run-tests.js
```

Offline rebuild requires only `bash`, `python3`, and `node` (no network access or package downloads).

## Release checklist

1. Update `version` in `src/manifest.json` and `package.json`, and add a dated section in `CHANGELOG.md`.
2. Run `bash scripts/build-xpi.sh` and `node test/run-tests.js`.
3. Test the built `.xpi` in a live Thunderbird/Betterbird profile (clean profile and an existing profile with a backed-up `xulstore.json`).
4. Tag and release only after live verification passes.

## Roadmap

See [docs/ROADMAP.md](docs/ROADMAP.md) for potential v2+ ideas.

## Named width sets (0.2.0)

Sets and assignments live in `browser.storage.local` under `widthSets`. They are not written to `xulstore.json`.

Resolution for the displayed folder:

1. The folder's own assignment.
2. The nearest ancestor whose assignment includes subfolders.
3. The account assignment.
4. Betterbird's global widths.

Folder ids are MailExtension ids, `accountId:/path` (for example `account1://Inbox`). The schema says a rename or move invalidates that id because the path changes. `background.js` listens to `folders.onRenamed`, `folders.onMoved`, and `folders.onDeleted` and rewrites or drops matching keys, including descendants.

The displayed folder is read from `about:3pane` `gFolder` and converted with the same id scheme, so rebuild hooks can re-apply without waiting on `mailTabs`. `background.js` also calls `mailTabs.getCurrent()` and listens to `mailTabs.onDisplayedFolderChanged` (both need `accountsRead`) and then asks the experiment to refresh.

A set stores `colId: px` for a fixed width and `colId: null` for explicit auto. A missing key falls back to the global width for that column.

Applying a set changes header CSS only. It does not write `xulstore.json`. A divider drag in a folder with an active set updates that set in memory, persists it through `colWidth.onSetDrag`, and restores the global widths string captured on pointerdown.

## Popup dialogs (0.2.1)

Do not use `window.prompt()`, `confirm()`, or `alert()` in the toolbar popup. In a WebExtension popup panel those dialogs can fail to appear or return as if cancelled, so the set is never stored. Name entry and delete confirmation are inline rows in `popup/popup.html`. After a write, the popup reads `storage.local` back before refreshing the Edit dropdown.
