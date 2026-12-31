# Roadmap (Potential v2+ Features)

The items below are **ideas for future versions, not commitments**. Version 0.1.0 focuses on a small, reliable global column-width editor first.

## Emulated per-folder widths (named width sets)

Mozilla tracks native per-folder column widths as an open feature request ([Bug 1930058](https://bugzilla.mozilla.org/show_bug.cgi?id=1930058)). Until Thunderbird/Betterbird supports that natively, a future version could emulate it:

- Save named width sets (for example, **Mail** and **Feeds**).
- Assign a width set to a folder, folder type (e.g. RSS feeds vs IMAP/local mail), or account.
- Watch folder selection changes in `about:3pane` and automatically apply the matching width set when switching folders.

## Rightmost column persistence across folder switches

- Observe `#updateView()` / folder changes and re-apply `width: var(--<colId>Splitter-width)` to the rightmost resizable column when it has a saved width, working around Thunderbird clearing inline `width` on `lastResizableColumn` when horizontal scroll is off.

## Import and export of width sets

- Export saved width sets (or the current `xulstore` widths string) to JSON and import them on another machine or profile.

## Per-account and per-folder-type defaults

- Define default width sets by account or folder type (Inbox, Sent, Feeds, News) so new folders inherit a sensible layout automatically.

## Keyboard-accessible column resizing

- Add keyboard shortcuts or quick nudge controls (e.g. +/- 10 px) inside the popup for fine-tuning widths without reaching for the mouse.

## Column visibility and order editing

- Optionally show hidden columns or allow reordering columns from the same dialog, complementing Thunderbird's built-in column picker.

## Other column-based views

- Evaluate extending the editor to other `TreeViewTable` views such as the Address Book (`about:addressbook`), which uses the same `XULStoreUtils` helper.
