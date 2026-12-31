# Roadmap

## Done in 0.2.0

### Named width sets

Mozilla tracks native per-folder column widths as an open feature request ([Bug 1930058](https://bugzilla.mozilla.org/show_bug.cgi?id=1930058)). TB_ColWidth 0.2.0 emulates per-folder widths with named sets that the user assigns to a folder, a folder and its subfolders, or an account. Unassigned folders keep Betterbird's global widths.

## Potential later features

The items below are **ideas, not commitments**.

## Import and export of width sets

- Export saved width sets (or the current `xulstore` widths string) to JSON and import them on another machine or profile.

## Per-folder-type defaults

- Optionally offer defaults by folder type (Inbox, Sent, Feeds, News). Account assignment already covers per-account defaults.

## Keyboard-accessible column resizing

- Add keyboard shortcuts or quick nudge controls (e.g. +/- 10 px) inside the popup for fine-tuning widths without reaching for the mouse.

## Column visibility and order editing

- Optionally show hidden columns or allow reordering columns from the same dialog, complementing Thunderbird's built-in column picker.

## Other column-based views

- Evaluate extending the editor to other `TreeViewTable` views such as the Address Book (`about:addressbook`), which uses the same `XULStoreUtils` helper.
