/* global ExtensionCommon, ChromeUtils, Services */
"use strict";

var { XULStoreUtils } = ChromeUtils.importESModule(
  "resource:///modules/XULStoreUtils.sys.mjs"
);

/**
 * Parse "colId:px,colId:px" into a Map<string, number>.
 */
function parseWidths(raw) {
  const map = new Map();
  if (typeof raw !== "string" || !raw.trim()) {
    return map;
  }
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(":");
    if (sep <= 0) continue;
    const id = trimmed.slice(0, sep).trim();
    const px = Number(trimmed.slice(sep + 1).trim());
    if (id && Number.isFinite(px) && px > 0) {
      map.set(id, Math.round(px));
    }
  }
  return map;
}

/**
 * Return the active about:3pane contentWindow from the most recent mail:3pane window.
 */
function getActiveAbout3Pane() {
  const win = Services.wm.getMostRecentWindow("mail:3pane");
  if (!win) return null;
  const tabmail = win.document.getElementById("tabmail");
  if (!tabmail) return null;

  const current = tabmail.currentTabInfo;
  if (current?.mode?.name === "mail3PaneTab" && current.chromeBrowser?.contentWindow) {
    return current.chromeBrowser.contentWindow;
  }
  for (const tab of tabmail.tabInfo || []) {
    if (tab?.mode?.name === "mail3PaneTab" && tab.chromeBrowser?.contentWindow) {
      return tab.chromeBrowser.contentWindow;
    }
  }
  return null;
}

/**
 * Collect all open about:3pane contentWindows across all mail:3pane windows
 * so global width changes take effect live everywhere.
 */
function getAllAbout3PaneWindows() {
  const results = [];
  for (const win of Services.wm.getEnumerator("mail:3pane")) {
    const tabmail = win.document.getElementById("tabmail");
    if (!tabmail) continue;
    for (const tab of tabmail.tabInfo || []) {
      if (tab?.mode?.name === "mail3PaneTab" && tab.chromeBrowser?.contentWindow) {
        results.push(tab.chromeBrowser.contentWindow);
      }
    }
  }
  return results;
}

/**
 * Apply the saved widths map live to a single about:3pane treeTable.
 * Sets or removes --<colId>Splitter-width on each header cell. Also updates inline
 * width on the rightmost column because TreeViewTable.#updateView clears it when
 * horizontal scroll is off.
 */
function applyWidthsToTreeTable(treeTable, savedMap) {
  if (!treeTable) return;

  // Guard for post-153 builds (comm-central) that expose rememberColumnWidths.
  const hasRemember = typeof treeTable.header?.rememberColumnWidths === "function";
  if (hasRemember) {
    treeTable.header.rememberColumnWidths(false);
  }
  try {
    const headerCells = treeTable.querySelectorAll(
      'th[is="tree-view-table-header-cell"]'
    );
    for (const cell of headerCells) {
      if (!cell.id || cell.dataset.type === "icon") continue;
      const varName = `--${cell.id}Splitter-width`;
      if (savedMap.has(cell.id)) {
        cell.style.setProperty(varName, `${savedMap.get(cell.id)}px`);
        cell.style.setProperty("width", `var(${varName})`);
      } else {
        cell.style.removeProperty(varName);
        if (cell.dataset.resizable === "false") {
          cell.style.removeProperty("width");
        }
      }
    }
  } finally {
    if (hasRemember) {
      treeTable.header.rememberColumnWidths(true);
    }
  }
}

var colWidth = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    return {
      colWidth: {
        async getState() {
          const widthsString =
            XULStoreUtils.getValue("messenger", "columns", "widths") || "";
          const savedMap = parseWidths(widthsString);

          const about3Pane = getActiveAbout3Pane();
          if (!about3Pane) {
            return {
              ok: false,
              reason: "no-mail-tab",
              widthsString,
              folderName: "",
              isCardsView: false,
              columns: [],
            };
          }

          const treeTable =
            about3Pane.threadPane?.treeTable ||
            about3Pane.document.getElementById("threadTree");
          if (!treeTable) {
            return {
              ok: false,
              reason: "no-thread-tree",
              widthsString,
              folderName: about3Pane.gFolder?.name || "",
              isCardsView: false,
              columns: [],
            };
          }

          const headerCells = Array.from(
            treeTable.querySelectorAll('th[is="tree-view-table-header-cell"]')
          );
          const thead = treeTable.querySelector("thead");
          const isCardsView =
            Boolean(thead?.hidden) ||
            (headerCells.length > 0 &&
              headerCells.every((c) => c.hidden || c.offsetParent === null));

          // Preserve visible DOM order; skip hidden and fixed icon columns.
          const visibleCells = headerCells.filter(
            (cell) =>
              cell.id &&
              !cell.hidden &&
              cell.dataset.type !== "icon"
          );

          const columns = visibleCells.map((cell, index) => {
            const button = cell.querySelector("button");
            const label =
              button?.textContent?.trim() ||
              cell.getAttribute("aria-label")?.trim() ||
              cell.title?.trim() ||
              cell.id;
            const rect = cell.getBoundingClientRect();
            const currentPx = Math.max(0, Math.round(rect.width));
            const savedPx = savedMap.has(cell.id) ? savedMap.get(cell.id) : null;
            return {
              id: cell.id,
              label,
              currentPx,
              savedPx,
              isLastResizable: index === visibleCells.length - 1,
            };
          });

          return {
            ok: true,
            widthsString,
            folderName: about3Pane.gFolder?.name || "",
            isCardsView,
            columns,
          };
        },

        async applyWidths(widthsString) {
          const normalized = typeof widthsString === "string" ? widthsString.trim() : "";
          if (normalized) {
            XULStoreUtils.setValue("messenger", "columns", "widths", normalized);
          } else {
            XULStoreUtils.removeValue("messenger", "columns", "widths");
          }

          const savedMap = parseWidths(normalized);
          let updatedTabs = 0;
          for (const about3Pane of getAllAbout3PaneWindows()) {
            const treeTable =
              about3Pane.threadPane?.treeTable ||
              about3Pane.document.getElementById("threadTree");
            if (treeTable) {
              applyWidthsToTreeTable(treeTable, savedMap);
              updatedTabs += 1;
            }
          }

          return {
            ok: true,
            widthsString: normalized,
            updatedTabs,
          };
        },
      },
    };
  }
};
