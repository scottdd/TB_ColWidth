# Developer Guide

## Repository layout

```
src/
  manifest.json             # MV2 manifest with Experiment API and gecko version bounds
  lib/widths.js             # Pure parse/serialize/validate/merge logic (ESM, zero deps)
  experiment/
    schema.json             # WebExtension Experiment schema for browser.colWidth
    colwidth_api.js         # Experiment implementation (XULStoreUtils + about:3pane DOM)
  popup/
    popup.html              # Toolbar popup markup
    popup.css               # Dark-default theme with prefers-color-scheme: light
    popup.js                # Popup controller (exported for DOM unit tests)
  images/                   # SVG source and 16/32/64 px PNG icons
scripts/
  build-xpi.sh              # Packages src/ into dist/tb_colwidth-<version>-tb.xpi
test/
  fixtures/xulstore-sample.json
  run-tests.js              # Pure Node test suite (widths logic, popup DOM, XPI check)
docs/
  ROADMAP.md                # Potential v2+ feature ideas
```

Everything outside `src/` (including `docs/`, `test/`, `README.md`, `DEVELOPERS.md`, `CHANGELOG.md`, and `package.json`) is excluded from the built `.xpi`.

## Thunderbird/Betterbird internals verified

Checked directly against Mozilla Mercurial sources for `comm-esr128`, `comm-esr140`, `comm-esr153`, and `comm-central`:

- `mail/modules/XULStoreUtils.sys.mjs`:
  `XULStoreUtils.getValue("messenger", "columns", "widths")`, `setValue(...)`, and `removeValue(...)` map `"messenger"` to `chrome://messenger/content/messenger.xhtml`.
- `mail/base/content/widgets/tree-view.mjs`:
  `setColumnsWidths` / `restoreColumnsWidths` store widths as `"colId:px,colId:px"` and apply them via `headerCell.style.setProperty("--<colId>Splitter-width", "<px>px")` on `th[is="tree-view-table-header-cell"]`.
- `mail/base/content/about3Pane.js`:
  The 3-pane thread tree lives at `about3Pane.threadPane.treeTable` (DOM id `threadTree`).

### Design notes

- **Rightmost column inline `width`:** In `TreeViewTable.#updateView()`, when horizontal scroll is disabled, Thunderbird sets `headerCell.resizable = false` on `lastResizableColumn`, which executes `this.style.setProperty("width", null)`. Simply setting `--<colId>Splitter-width` on that cell would have no visual effect without also setting `width: var(--<colId>Splitter-width)`. `colwidth_api.js` sets both on Apply, and removes `width` when that column is unchecked.
- **Forward compatibility with post-153 builds:** `comm-central` wraps `restoreColumnsWidths` with `treeTable.header.rememberColumnWidths(false/true)`. `colwidth_api.js` guards that call with a `typeof === "function"` check so it works on 128–153 and newer builds.
- **Preserving hidden columns:** Because `xulstore.json` widths are global, `mergeColumnEdits()` only modifies or removes IDs present in the current folder's visible column list, leaving columns used by other folders (such as `receivedCol` in RSS feeds) intact.
- **Zero dependencies:** No npm packages are used. Tests run with plain `node`, and packaging uses Python's standard library `zipfile` module.

## Build and test

```bash
# Build dist/tb_colwidth-0.1.0-tb.xpi
bash scripts/build-xpi.sh

# Run all unit, popup-DOM, manifest, and XPI packaging tests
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
