/* global ExtensionCommon, ChromeUtils, Services */
"use strict";

var { XULStoreUtils } = ChromeUtils.importESModule(
  "resource:///modules/XULStoreUtils.sys.mjs"
);
var { ExtensionSupport } = ChromeUtils.importESModule(
  "resource:///modules/ExtensionSupport.sys.mjs"
);
var { MailServices } = ChromeUtils.importESModule(
  "resource:///modules/MailServices.sys.mjs"
);

const WINDOW_LISTENER_ID = "tb_colwidth@dowlen.net";
const APPLIED_ATTR = "data-tb-colwidth-applied";

// Shared between startup hooks and API calls in this experiment instance.
const runtime = {
  config: emptyConfig(),
  dragListeners: new Set(),
  owner: null,
  // Last global widths string that was not produced by a drag inside an assigned folder.
  lastGlobal: null,
};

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

function getSavedWidthsMap() {
  const raw = XULStoreUtils.getValue("messenger", "columns", "widths") || "";
  return parseWidths(raw);
}

function getGlobalWidthsString() {
  return XULStoreUtils.getValue("messenger", "columns", "widths") || "";
}

/**
 * Build the same folder id MailExtension folders use: "accountId:/path".
 * Schema notes that rename/move change this id; background remaps assignments.
 */
function folderIdentity(folder) {
  if (!folder || !folder.server) return null;
  try {
    const server = folder.server;
    const account = MailServices.accounts.findAccountForServer(server);
    if (!account) return null;
    const accountId = account.key;
    const rootURI = server.rootFolder.URI;
    let nativePath;
    if (rootURI === folder.URI) {
      nativePath = "/";
    } else if (server.type === "imap") {
      nativePath = folder.URI.substring(rootURI.length);
    } else {
      const filePath = Services.io.newURI(folder.URI).filePath;
      nativePath = filePath.split("/").map(decodeURIComponent).join("/");
    }
    const smart = server.hostName === "smart mailboxes";
    let id = `${accountId}:/${nativePath}`;
    let path = nativePath;
    if (smart) {
      const unified = nativePath === "/unified" || nativePath.startsWith("/unified/");
      id = unified ? `unified:/${nativePath}` : `tag:/${nativePath.substring(5)}`;
      path = unified ? `/unified${nativePath}` : `/tag${nativePath.substring(5)}`;
    }
    return {
      id,
      accountId: smart ? "" : accountId,
      path,
      name: folder.isServer ? "Root" : folder.prettyName || folder.name || "",
      accountName: smart ? "" : server.prettyName || "",
    };
  } catch (_) {
    return null;
  }
}

function splitFolderId(folderId) {
  if (typeof folderId !== "string") return null;
  const sep = folderId.indexOf(":/");
  if (sep <= 0) return null;
  return { accountId: folderId.slice(0, sep), path: folderId.slice(sep + 1) };
}

function ancestorFolderIds(folderId) {
  const parts = splitFolderId(folderId);
  if (!parts) return [];
  const segments = parts.path.split("/").filter(Boolean);
  const ancestors = [];
  for (let n = segments.length - 1; n >= 1; n--) {
    ancestors.push(`${parts.accountId}:/${"/" + segments.slice(0, n).join("/")}`);
  }
  return ancestors;
}

function emptyConfig() {
  return { sets: [], folders: {}, accounts: {} };
}

function findSet(config, setId) {
  return (config.sets || []).find((s) => s.id === setId) || null;
}

function resolveAssignment(config, folder) {
  if (!folder || !folder.id) {
    return { setId: null, source: "global", reason: "Global default" };
  }
  const own = config.folders?.[folder.id];
  if (own && findSet(config, own.setId)) {
    return {
      setId: own.setId,
      source: "folder",
      reason: `${findSet(config, own.setId).name}, assigned to this folder`,
    };
  }
  for (const ancestorId of ancestorFolderIds(folder.id)) {
    const asg = config.folders?.[ancestorId];
    if (asg && asg.includeSubfolders && findSet(config, asg.setId)) {
      const ancestorName = ancestorId.split("/").filter(Boolean).pop() || ancestorId;
      return {
        setId: asg.setId,
        source: "ancestor",
        reason: `${findSet(config, asg.setId).name}, inherited from ${ancestorName} (includes subfolders)`,
      };
    }
  }
  const accountId = folder.accountId || splitFolderId(folder.id)?.accountId;
  if (accountId && config.accounts?.[accountId] && findSet(config, config.accounts[accountId])) {
    const set = findSet(config, config.accounts[accountId]);
    const label = folder.accountName || accountId;
    return {
      setId: config.accounts[accountId],
      source: "account",
      reason: `${set.name}, inherited from account ${label}`,
    };
  }
  return { setId: null, source: "global", reason: "Global default" };
}

function effectiveWidthsMap(globalMap, setWidths) {
  const map = new Map(globalMap);
  if (!setWidths) return map;
  for (const [id, val] of Object.entries(setWidths)) {
    if (val === null) map.delete(id);
    else {
      const px = Math.round(Number(val));
      if (Number.isFinite(px) && px > 0) map.set(id, px);
    }
  }
  return map;
}

function widthsMapToObject(map) {
  const out = {};
  for (const [k, v] of map) out[k] = v;
  return out;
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

function getTreeTable(about3Pane) {
  return (
    about3Pane?.threadPane?.treeTable ||
    about3Pane?.document?.getElementById("threadTree") ||
    null
  );
}

/**
 * Apply the saved widths map live to a single about:3pane treeTable.
 * TreeViewTable.#updateView() sets resizable=false on lastResizableColumn when
 * horizontal scroll is off, which clears inline width (tree-view.mjs:2840) so
 * restoreColumnsWidths()'s --<colId>Splitter-width has no effect. Setting both
 * the CSS variable and inline width ensures saved widths are honored everywhere.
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
        const pxValue = `${savedMap.get(cell.id)}px`;
        const widthExpr = `var(${varName})`;
        if (cell.style.getPropertyValue(varName) !== pxValue) {
          cell.style.setProperty(varName, pxValue);
        }
        if (cell.style.getPropertyValue("width") !== widthExpr) {
          cell.style.setProperty("width", widthExpr);
        }
        // Mark cells where we had to supply inline width over Thunderbird's resizable=false.
        if (cell.dataset.resizable === "false") {
          cell.setAttribute(APPLIED_ATTR, "true");
        } else {
          cell.removeAttribute(APPLIED_ATTR);
        }
      } else {
        if (cell.style.getPropertyValue(varName)) {
          cell.style.removeProperty(varName);
        }
        if (cell.dataset.resizable === "false" || cell.hasAttribute(APPLIED_ATTR)) {
          if (cell.style.getPropertyValue("width")) {
            cell.style.removeProperty("width");
          }
          cell.removeAttribute(APPLIED_ATTR);
        }
      }
    }
  } finally {
    if (hasRemember) {
      treeTable.header.rememberColumnWidths(true);
    }
  }
}

/**
 * Remove inline width overrides that this extension added to non-resizable cells,
 * used when the extension is disabled or uninstalled.
 */
function revertAppliedWidths(treeTable) {
  if (!treeTable) return;
  const cells = treeTable.querySelectorAll(`th[${APPLIED_ATTR}="true"]`);
  for (const cell of cells) {
    if (cell.dataset.resizable === "false") {
      cell.style.removeProperty("width");
    }
    cell.removeAttribute(APPLIED_ATTR);
  }
}


function widthsForAbout3Pane(about3Pane) {
  const globalMap = getSavedWidthsMap();
  const folder = folderIdentity(about3Pane?.gFolder);
  const resolved = resolveAssignment(runtime.config, folder);
  if (!resolved.setId) return globalMap;
  const set = findSet(runtime.config, resolved.setId);
  return effectiveWidthsMap(globalMap, set?.widths);
}

function restoreGlobalXulstore(snapshot) {
  if (snapshot) {
    XULStoreUtils.setValue("messenger", "columns", "widths", snapshot);
  } else {
    XULStoreUtils.removeValue("messenger", "columns", "widths");
  }
}

function emitDrag(info) {
  for (const listener of runtime.dragListeners) {
    try {
      listener(info);
    } catch (_) {}
  }
}

var colWidth = class extends ExtensionCommon.ExtensionAPI {
  constructor(extension) {
    super(extension);
    this._windows = new Map();
    this._tabCleanups = new Map();
    this._started = false;
  }

  onStartup() {
    if (this._started) return;
    this._started = true;
    runtime.owner = this;
    runtime.lastGlobal = getGlobalWidthsString();

    ExtensionSupport.registerWindowListener(WINDOW_LISTENER_ID, {
      chromeURLs: ["chrome://messenger/content/messenger.xhtml"],
      onLoadWindow: (win) => {
        this._attachMailWindow(win);
      },
      onUnloadWindow: (win) => {
        this._detachMailWindow(win, false);
      },
    });
  }

  onShutdown(isAppShutdown) {
    if (!this._started) return;
    this._started = false;

    try {
      ExtensionSupport.unregisterWindowListener(WINDOW_LISTENER_ID);
    } catch (_) {
      // Ignore if already unregistered.
    }

    const shouldRevertStyles = !isAppShutdown;
    if (shouldRevertStyles) {
      const globalMap = getSavedWidthsMap();
      for (const about3Pane of getAllAbout3PaneWindows()) {
        const treeTable = getTreeTable(about3Pane);
        if (treeTable) applyWidthsToTreeTable(treeTable, globalMap);
      }
    }
    for (const win of Array.from(this._windows.keys())) {
      this._detachMailWindow(win, shouldRevertStyles);
    }
    runtime.owner = null;
    this._windows.clear();
    this._tabCleanups.clear();
  }

  _attachMailWindow(win) {
    if (!win || this._windows.has(win)) return;
    const tabmail = win.document.getElementById("tabmail");
    if (!tabmail) return;

    const tabMonitor = {
      monitorName: "tb_colwidth",
      onTabTitleChanged: () => {},
      onTabSwitched: (tab) => {
        if (tab?.mode?.name === "mail3PaneTab") {
          this._attachTab(tab);
        }
      },
      onTabOpened: (tab) => {
        if (tab?.mode?.name === "mail3PaneTab") {
          this._attachTab(tab);
        }
      },
      onTabClosing: (tab) => {
        this._detachTab(tab, false);
      },
      onTabPersist: () => {},
      onTabRestored: (tab) => {
        if (tab?.mode?.name === "mail3PaneTab") {
          this._attachTab(tab);
        }
      },
    };

    const attachedTabs = new Set();
    this._windows.set(win, { tabmail, tabMonitor, attachedTabs });

    if (typeof tabmail.registerTabMonitor === "function") {
      tabmail.registerTabMonitor(tabMonitor);
    }

    for (const tab of tabmail.tabInfo || []) {
      if (tab?.mode?.name === "mail3PaneTab") {
        this._attachTab(tab);
      }
    }
  }

  _detachMailWindow(win, revertStyles) {
    const entry = this._windows.get(win);
    if (!entry) return;
    this._windows.delete(win);

    try {
      if (typeof entry.tabmail.unregisterTabMonitor === "function") {
        entry.tabmail.unregisterTabMonitor(entry.tabMonitor);
      }
    } catch (_) {
      // Window may already be tearing down.
    }

    for (const tab of Array.from(entry.attachedTabs)) {
      this._detachTab(tab, revertStyles);
    }
    entry.attachedTabs.clear();
  }

  _attachTab(tab) {
    if (!tab || this._tabCleanups.has(tab)) return;
    const browser = tab.chromeBrowser;
    if (!browser) return;

    for (const entry of this._windows.values()) {
      if (entry.tabmail?.tabInfo?.includes(tab)) {
        entry.attachedTabs.add(tab);
      }
    }

    const state = {
      observer: null,
      treeTable: null,
      about3Pane: null,
      onLoad: null,
      onUnload: null,
      applying: false,
    };

    const wireAbout3Pane = () => {
      const about3Pane = browser.contentWindow;
      const treeTable = getTreeTable(about3Pane);
      if (!about3Pane || !treeTable) return false;

      state.about3Pane = about3Pane;
      state.treeTable = treeTable;

      const reapply = () => {
        if (state.applying) return;
        state.applying = true;
        try {
          applyWidthsToTreeTable(treeTable, widthsForAbout3Pane(about3Pane));
        } finally {
          // Discard mutations caused by our own style writes before re-arming.
          if (state.observer && typeof state.observer.takeRecords === "function") {
            state.observer.takeRecords();
          }
          state.applying = false;
        }
      };

      // Apply immediately for already-rendered columns.
      reapply();

      // Observe header rebuilds (setColumns) and #updateView attribute changes.
      const ObserverCtor = about3Pane.MutationObserver || globalThis.MutationObserver;
      if (ObserverCtor) {
        const target = treeTable.querySelector("thead") || treeTable;
        state.observer = new ObserverCtor(() => {
          reapply();
        });
        state.observer.observe(target, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-resizable", "hidden", "style"],
        });
      }

      // Snapshot global widths before a drag can overwrite xulstore.
      state.onPointerDown = (event) => {
        const splitter = event.target?.closest?.('hr[is="pane-splitter"]');
        if (!splitter) return;
        state.globalBeforeDrag = getGlobalWidthsString();
        runtime.lastGlobal = state.globalBeforeDrag;
      };
      treeTable.addEventListener("pointerdown", state.onPointerDown, true);

      state.onColumnResized = (event) => {
        const folder = folderIdentity(about3Pane.gFolder);
        const resolved = resolveAssignment(runtime.config, folder);
        if (!resolved.setId) {
          const remember = () => {
            runtime.lastGlobal = getGlobalWidthsString();
          };
          remember();
          Promise.resolve().then(remember);
          if (typeof about3Pane.setTimeout === "function") about3Pane.setTimeout(remember, 0);
          return;
        }
        const column = event.detail?.column;
        const width = Math.round(Number(event.detail?.splitter?.width));
        if (!column || !Number.isFinite(width) || width <= 0) return;

        const set = findSet(runtime.config, resolved.setId);
        if (set) {
          set.widths = { ...(set.widths || {}), [column]: width };
        }
        const snapshot =
          typeof state.globalBeforeDrag === "string"
            ? state.globalBeforeDrag
            : typeof runtime.lastGlobal === "string"
              ? runtime.lastGlobal
              : getGlobalWidthsString();

        const restore = () => restoreGlobalXulstore(snapshot);
        // about3Pane writes xulstore in its own column-resized listener.
        // Restore after this dispatch, and again on the next task in case we ran first.
        restore();
        Promise.resolve().then(restore);
        if (typeof about3Pane.setTimeout === "function") {
          about3Pane.setTimeout(restore, 0);
        }
        emitDrag({ setId: resolved.setId, columnId: column, width });
        applyWidthsToTreeTable(treeTable, widthsForAbout3Pane(about3Pane));
      };
      treeTable.addEventListener("column-resized", state.onColumnResized);

      state.onUnload = () => {
        this._detachTab(tab, false);
      };
      about3Pane.addEventListener("unload", state.onUnload, { once: true });
      return true;
    };

    this._tabCleanups.set(tab, state);

    if (
      browser.contentDocument?.readyState === "complete" &&
      wireAbout3Pane()
    ) {
      return;
    }

    // Tab's about:3pane is still loading; wire up as soon as load fires.
    state.onLoad = () => {
      state.onLoad = null;
      wireAbout3Pane();
    };
    browser.addEventListener("load", state.onLoad, { capture: true, once: true });
  }

  _detachTab(tab, revertStyles) {
    const state = this._tabCleanups.get(tab);
    if (!state) return;
    this._tabCleanups.delete(tab);

    if (state.onLoad && tab.chromeBrowser) {
      try {
        tab.chromeBrowser.removeEventListener("load", state.onLoad, { capture: true });
      } catch (_) {}
    }
    if (state.onUnload && state.about3Pane) {
      try {
        state.about3Pane.removeEventListener("unload", state.onUnload);
      } catch (_) {}
    }
    if (state.observer) {
      try {
        state.observer.disconnect();
      } catch (_) {}
    }
    if (state.treeTable && state.onPointerDown) {
      try {
        state.treeTable.removeEventListener("pointerdown", state.onPointerDown, true);
      } catch (_) {}
    }
    if (state.treeTable && state.onColumnResized) {
      try {
        state.treeTable.removeEventListener("column-resized", state.onColumnResized);
      } catch (_) {}
    }
    if (revertStyles && state.treeTable) {
      try {
        revertAppliedWidths(state.treeTable);
      } catch (_) {}
    }
  }

  getAPI(context) {
    return {
      colWidth: {
        onSetDrag: new ExtensionCommon.EventManager({
          context,
          name: "colWidth.onSetDrag",
          register: (fire) => {
            const listener = (info) => {
              fire.async(info);
            };
            runtime.dragListeners.add(listener);
            return () => {
              runtime.dragListeners.delete(listener);
            };
          },
        }).api(),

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

          const treeTable = getTreeTable(about3Pane);
          if (!treeTable) {
            return {
              ok: false,
              reason: "no-thread-tree",
              widthsString,
              folderName: about3Pane.gFolder?.name || "",
              folder: folderIdentity(about3Pane.gFolder),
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

          const folder = folderIdentity(about3Pane.gFolder);
          const resolved = resolveAssignment(runtime.config, folder);
          return {
            ok: true,
            widthsString,
            folderName: about3Pane.gFolder?.name || folder?.name || "",
            folder,
            activeSetId: resolved.setId,
            activeReason: resolved.reason,
            activeSource: resolved.source,
            isCardsView,
            columns,
          };
        },

        async setConfig(config) {
          runtime.config = config && typeof config === "object" ? config : emptyConfig();
          if (!Array.isArray(runtime.config.sets)) runtime.config.sets = [];
          if (!runtime.config.folders) runtime.config.folders = {};
          if (!runtime.config.accounts) runtime.config.accounts = {};
          let updatedTabs = 0;
          for (const about3Pane of getAllAbout3PaneWindows()) {
            const treeTable = getTreeTable(about3Pane);
            if (treeTable) {
              applyWidthsToTreeTable(treeTable, widthsForAbout3Pane(about3Pane));
              updatedTabs += 1;
            }
          }
          return { ok: true, updatedTabs };
        },

        async refresh() {
          let updatedTabs = 0;
          for (const about3Pane of getAllAbout3PaneWindows()) {
            const treeTable = getTreeTable(about3Pane);
            if (treeTable) {
              applyWidthsToTreeTable(treeTable, widthsForAbout3Pane(about3Pane));
              updatedTabs += 1;
            }
          }
          return { ok: true, updatedTabs };
        },

        async applyWidths(widthsString) {
          const normalized = typeof widthsString === "string" ? widthsString.trim() : "";
          if (normalized) {
            XULStoreUtils.setValue("messenger", "columns", "widths", normalized);
          } else {
            XULStoreUtils.removeValue("messenger", "columns", "widths");
          }
          runtime.lastGlobal = normalized;

          let updatedTabs = 0;
          for (const about3Pane of getAllAbout3PaneWindows()) {
            const treeTable = getTreeTable(about3Pane);
            if (treeTable) {
              applyWidthsToTreeTable(treeTable, widthsForAbout3Pane(about3Pane));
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
