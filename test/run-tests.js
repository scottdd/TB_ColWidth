/**
 * Pure-Node test suite for TB_ColWidth (run as needed via `node test/run-tests.js`).
 * Covers: widths parse/serialize/merge/reset, realistic xulstore fixture, popup DOM
 * controller simulation, experiment API VM lifecycle/re-apply simulation, manifest/schema
 * validation, syntax checks, and XPI packaging.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  MIN_WIDTH_PX,
  MAX_WIDTH_PX,
  parseWidthsString,
  serializeWidthsMap,
  validateWidthInput,
  mergeColumnEdits,
  buildResetVisibleEdits,
} from "../src/lib/widths.js";
import {
  BACKUP_STORAGE_KEY,
  createPopupController,
} from "../src/popup/popup.js";
import {
  normalizeStore,
  resolveAssignment,
  effectiveWidthsMap,
  deleteSet,
  captureDragIntoSet,
  remapFolderIds,
  ancestorFolderIds,
} from "../src/lib/sets.js";
import { parseWidthsString as parseGlobal } from "../src/lib/widths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err}`);
  }
}

/* ---------- Minimal DOM mock for popup controller simulation ---------- */

class MockClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    for (const n of names) this.set.add(n);
    this.el._syncClass();
  }
  remove(...names) {
    for (const n of names) this.set.delete(n);
    this.el._syncClass();
  }
  contains(name) {
    return this.set.has(name);
  }
}

class MockElement {
  constructor(tag, id = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.classList = new MockClassList(this);
    this._className = "";
    this._textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = "";
    this.type = "";
    this.title = "";
    this.min = "";
    this.max = "";
    this.step = "";
  }
  get className() {
    return this._className;
  }
  set className(val) {
    this._className = String(val || "");
    this.classList.set = new Set(this._className.split(/\s+/).filter(Boolean));
  }
  _syncClass() {
    this._className = Array.from(this.classList.set).join(" ");
  }
  get textContent() {
    return this._textContent;
  }
  set textContent(val) {
    this._textContent = String(val ?? "");
    if (this._textContent === "") {
      this.children = [];
    }
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  async dispatch(type, event = { preventDefault() {} }) {
    for (const fn of this.listeners.get(type) || []) {
      await fn(event);
    }
  }
}

function createMockPopupDoc() {
  const ids = [
    "folder-badge",
    "notice",
    "columns-form",
    "column-list",
    "status",
    "btn-reset",
    "btn-undo",
    "btn-cancel",
    "btn-apply",
  ];
  const byId = new Map(ids.map((id) => [id, new MockElement("div", id)]));
  byId.get("btn-undo").disabled = true;
  return {
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
  };
}

function createMockApi(initialState) {
  const storageData = new Map();
  let currentWidths = initialState.widthsString || "";
  const applyCalls = [];

  const api = {
    storage: {
      local: {
        async get(key) {
          return storageData.has(key) ? { [key]: storageData.get(key) } : {};
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) storageData.set(k, v);
        },
        async remove(key) {
          storageData.delete(key);
        },
      },
    },
    colWidth: {
      async getState() {
        const parsed = parseWidthsString(currentWidths);
        return {
          ...initialState,
          widthsString: currentWidths,
          columns: (initialState.columns || []).map((c) => ({
            ...c,
            savedPx: parsed.has(c.id) ? parsed.get(c.id) : null,
          })),
        };
      },
      async applyWidths(widthsString) {
        currentWidths = widthsString;
        applyCalls.push(widthsString);
        return { ok: true, widthsString, updatedTabs: 1 };
      },
    },
  };

  return {
    api,
    getWidths: () => currentWidths,
    getApplyCalls: () => applyCalls,
  };
}

/* ---------- Mock Thunderbird Experiment environment for colwidth_api.js ---------- */

class MockStyle {
  constructor(onMutate) {
    this.map = new Map();
    this._onMutate = onMutate;
  }
  getPropertyValue(name) {
    return this.map.get(name) || "";
  }
  setProperty(name, value) {
    if (value === null || value === undefined || value === "") {
      this.map.delete(name);
    } else {
      this.map.set(name, String(value));
    }
    this._onMutate("style");
  }
  removeProperty(name) {
    this.map.delete(name);
    this._onMutate("style");
  }
}

class MockHeaderCell {
  constructor(id, { label, icon = false, resizable = true, hidden = false, widthPx = 120 }, notify) {
    this.id = id;
    this.dataset = {};
    if (icon) this.dataset.type = "icon";
    this.dataset.resizable = String(resizable);
    this.hidden = hidden;
    this.offsetParent = hidden ? null : {};
    this._widthPx = widthPx;
    this._label = label;
    this._attrs = new Map();
    this._notify = notify;
    this.style = new MockStyle((attr) => this._notify(attr));
  }
  querySelector(sel) {
    if (sel === "button") return { textContent: this._label };
    return null;
  }
  getBoundingClientRect() {
    return { width: this._widthPx };
  }
  getAttribute(name) {
    return this._attrs.get(name) ?? null;
  }
  setAttribute(name, val) {
    this._attrs.set(name, String(val));
  }
  hasAttribute(name) {
    return this._attrs.has(name);
  }
  removeAttribute(name) {
    this._attrs.delete(name);
  }
}

function createMockTreeTable(columnDefs) {
  const observers = new Set();
  const notify = () => {
    for (const obs of observers) {
      obs._trigger();
    }
  };

  let cells = columnDefs.map((def) => new MockHeaderCell(def.id, def, notify));
  const thead = {
    hidden: false,
    _observers: observers,
  };

  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this._connected = false;
      this._pending = false;
    }
    observe(target) {
      this._target = target;
      this._connected = true;
      target._observers.add(this);
    }
    disconnect() {
      this._connected = false;
      if (this._target) this._target._observers.delete(this);
    }
    takeRecords() {
      this._pending = false;
      return [];
    }
    _trigger() {
      if (!this._connected || this._pending) return;
      this._pending = true;
      queueMicrotask(() => {
        if (!this._connected || !this._pending) return;
        this._pending = false;
        this._cb([{ type: "attributes" }], this);
      });
    }
  }

  const treeTable = {
    querySelector(sel) {
      if (sel === "thead") return thead;
      if (sel.startsWith("#")) {
        const id = sel.slice(1);
        return cells.find((c) => c.id === id) || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'th[is="tree-view-table-header-cell"]') return cells;
      if (sel === 'th[data-tb-colwidth-applied="true"]') {
        return cells.filter((c) => c.getAttribute("data-tb-colwidth-applied") === "true");
      }
      return [];
    },
    /**
     * Simulate Thunderbird ESR 153 TreeViewTable.#updateView() + restoreColumnsWidths().
     * Finds lastResizableColumn (skipping icon/non-resizable columns like junkStatusCol),
     * clears inline width on it, and sets --<id>Splitter-width from xulstore.
     */
    simulateThunderbirdUpdateView(xulWidthsString) {
      const lastResizable = [...cells]
        .reverse()
        .find((c) => !c.hidden && c.dataset.type !== "icon");
      for (const cell of cells) {
        if (cell.dataset.type === "icon") continue;
        const isRes = cell !== lastResizable;
        cell.dataset.resizable = String(isRes);
        cell.style.setProperty("width", isRes ? `var(--${cell.id}Splitter-width)` : null);
      }
      if (xulWidthsString) {
        for (const pair of xulWidthsString.split(",")) {
          const [id, px] = pair.split(":");
          const cell = cells.find((c) => c.id === id);
          if (cell && px) {
            cell.style.setProperty(`--${id}Splitter-width`, `${px}px`);
          }
        }
      }
    },
    getCell(id) {
      return cells.find((c) => c.id === id);
    },
    getObserverCount() {
      return observers.size;
    },
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!this.listeners.has(type)) return;
      this.listeners.set(
        type,
        this.listeners.get(type).filter((f) => f !== fn)
      );
    },
    dispatch(type, event) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    },
  };

  const listeners = new Map();
  const about3PaneWin = {
    gFolder: { name: "Inbox" },
    threadPane: { treeTable },
    document: {
      getElementById(id) {
        return id === "threadTree" ? treeTable : null;
      },
    },
    MutationObserver: MockMutationObserver,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((f) => f !== fn));
    },
  };

  return { treeTable, about3PaneWin };
}

function loadExperimentInSandbox(initialWidthsString) {
  let storedWidths = initialWidthsString;
  const windowListeners = new Map();
  const mailWindows = [];

  function createMailWindow(tabs) {
    const monitors = new Set();
    const tabmail = {
      tabInfo: tabs,
      currentTabInfo: tabs[0] || null,
      registerTabMonitor(m) {
        monitors.add(m);
      },
      unregisterTabMonitor(m) {
        monitors.delete(m);
      },
      openTab(tab) {
        tabs.push(tab);
        for (const m of monitors) m.onTabOpened?.(tab);
      },
      getMonitorCount() {
        return monitors.size;
      },
    };
    const win = {
      document: {
        getElementById(id) {
          return id === "tabmail" ? tabmail : null;
        },
      },
      _tabmail: tabmail,
    };
    mailWindows.push(win);
    return win;
  }

  const sandbox = {
    Map,
    Set,
    Array,
    Number,
    Math,
    String,
    Boolean,
    queueMicrotask,
    ExtensionCommon: {
      ExtensionAPI: class {
        constructor(ext) {
          this.extension = ext;
        }
      },
      EventManager: class {
        constructor() {}
        api() {
          return { addListener() {}, removeListener() {} };
        }
      },
    },
    Services: {
      wm: {
        getMostRecentWindow() {
          return mailWindows[mailWindows.length - 1] || null;
        },
        getEnumerator() {
          return mailWindows;
        },
      },
    },
    ChromeUtils: {
      importESModule(uri) {
        if (uri === "resource:///modules/XULStoreUtils.sys.mjs") {
          return {
            XULStoreUtils: {
              getValue() {
                return storedWidths;
              },
              setValue(_u, _e, _a, val) {
                storedWidths = val;
              },
              removeValue() {
                storedWidths = "";
              },
            },
          };
        }
        if (uri === "resource:///modules/MailServices.sys.mjs") {
          return {
            MailServices: {
              accounts: {
                findAccountForServer(server) {
                  return server?.account || null;
                },
              },
            },
          };
        }
        if (uri === "resource:///modules/ExtensionSupport.sys.mjs") {
          return {
            ExtensionSupport: {
              registerWindowListener(id, hook) {
                windowListeners.set(id, hook);
                for (const win of mailWindows) {
                  hook.onLoadWindow(win);
                }
              },
              unregisterWindowListener(id) {
                windowListeners.delete(id);
              },
            },
          };
        }
        throw new Error("Unexpected module: " + uri);
      },
    },
  };

  const apiCode = fs.readFileSync(
    path.join(ROOT, "src/experiment/colwidth_api.js"),
    "utf8"
  );
  vm.runInNewContext(apiCode, sandbox, { filename: "colwidth_api.js" });

  return {
    ColWidthClass: sandbox.colWidth,
    createMailWindow,
    getStoredWidths: () => storedWidths,
    setStoredWidths: (value) => {
      storedWidths = value;
    },
    getWindowListenerCount: () => windowListeners.size,
  };
}

function makeTab(about3PaneWin, readyState = "complete") {
  const listeners = new Map();
  return {
    mode: { name: "mail3PaneTab" },
    chromeBrowser: {
      contentWindow: about3PaneWin,
      contentDocument: { readyState },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners.has(type)) return;
        listeners.set(type, listeners.get(type).filter((f) => f !== fn));
      },
      fireLoad() {
        this.contentDocument.readyState = "complete";
        for (const fn of listeners.get("load") || []) fn();
      },
    },
  };
}

/* ---------- 1. Unit tests for widths.js ---------- */
console.log("\n[1] Widths string logic");

await test("clean install: empty/null/undefined widths string parses to empty Map", () => {
  assert.equal(parseWidthsString("").size, 0);
  assert.equal(parseWidthsString(null).size, 0);
  assert.equal(parseWidthsString(undefined).size, 0);
  assert.equal(parseWidthsString("   ").size, 0);
  assert.equal(serializeWidthsMap(new Map()), "");
});

await test("parseWidthsString handles whitespace, duplicates (last wins), and malformed tokens", () => {
  const map = parseWidthsString(" dateCol:132 , badtoken, :50, zeroCol:0, negCol:-10, dateCol:145 , subjectCol:500.4 ");
  assert.deepEqual(Array.from(map.entries()), [
    ["dateCol", 145],
    ["subjectCol", 500],
  ]);
  assert.equal(serializeWidthsMap(map), "dateCol:145,subjectCol:500");
});

await test("validateWidthInput enforces integer bounds", () => {
  assert.equal(validateWidthInput("").valid, false);
  assert.equal(validateWidthInput("abc").valid, false);
  assert.equal(validateWidthInput("120.5").valid, false);
  assert.equal(validateWidthInput(MIN_WIDTH_PX - 1).valid, false);
  assert.equal(validateWidthInput(MAX_WIDTH_PX + 1).valid, false);
  assert.deepEqual(validateWidthInput(MIN_WIDTH_PX), { valid: true, value: MIN_WIDTH_PX });
  assert.deepEqual(validateWidthInput("152"), { valid: true, value: 152 });
  assert.deepEqual(validateWidthInput(MAX_WIDTH_PX), { valid: true, value: MAX_WIDTH_PX });
});

await test("pre-existing xulstore fixture: unpinning subjectCol preserves hidden receivedCol", () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test/fixtures/xulstore-sample.json"), "utf8")
  );
  const existing = fixture["chrome://messenger/content/messenger.xhtml"].columns.widths;
  assert.equal(
    existing,
    "subjectCol:489,dateCol:132,correspondentCol:152,receivedCol:130"
  );

  const merged = mergeColumnEdits(existing, [
    { id: "subjectCol", fixed: false },
    { id: "correspondentCol", fixed: true, width: 180 },
    { id: "dateCol", fixed: true, width: 132 },
  ]);

  assert.equal(merged.changed, true);
  assert.deepEqual(merged.removed, ["subjectCol"]);
  assert.deepEqual(merged.applied, ["correspondentCol", "dateCol"]);
  assert.equal(
    merged.widthsString,
    "dateCol:132,correspondentCol:180,receivedCol:130"
  );
});

await test("clean install merge: pinning columns from empty string", () => {
  const merged = mergeColumnEdits("", [
    { id: "subjectCol", fixed: false },
    { id: "correspondentCol", fixed: true, width: 160 },
    { id: "dateCol", fixed: true, width: 130 },
  ]);
  assert.equal(merged.changed, true);
  assert.equal(merged.widthsString, "correspondentCol:160,dateCol:130");
});

await test("buildResetVisibleEdits unchecks visible columns without nuking hidden ones", () => {
  const existing = "dateCol:132,correspondentCol:152,receivedCol:130";
  const edits = buildResetVisibleEdits([
    { id: "subjectCol" },
    { id: "correspondentCol" },
    { id: "dateCol" },
  ]);
  const merged = mergeColumnEdits(existing, edits);
  assert.equal(merged.widthsString, "receivedCol:130");
});

/* ---------- 2. Popup controller DOM simulation ---------- */
console.log("\n[2] Popup controller DOM simulation");

await test("popup loads existing widths, applies edit, saves backup, and Undo restores previous widths", async () => {
  const doc = createMockPopupDoc();
  const initialWidths = "subjectCol:489,dateCol:132,correspondentCol:152,receivedCol:130";
  let closed = false;
  const { api, getWidths, getApplyCalls } = createMockApi({
    ok: true,
    widthsString: initialWidths,
    folderName: "Inbox",
    isCardsView: false,
    columns: [
      { id: "subjectCol", label: "Subject", currentPx: 489, isLastResizable: false },
      { id: "correspondentCol", label: "Correspondents", currentPx: 152, isLastResizable: false },
      { id: "dateCol", label: "Date", currentPx: 132, isLastResizable: true },
    ],
  });

  const ctrl = createPopupController(doc, api, () => {
    closed = true;
  });
  await ctrl.load();

  assert.equal(doc.getElementById("folder-badge").textContent, "Inbox");
  assert.equal(doc.getElementById("btn-undo").disabled, true);
  assert.equal(ctrl.getRows().length, 3);
  assert.equal(ctrl.getRows()[0].checkbox.checked, true);
  assert.equal(ctrl.getRows()[0].pxInput.value, "489");

  ctrl.getRows()[0].checkbox.checked = false;
  await ctrl.getRows()[0].checkbox.dispatch("change");
  assert.equal(ctrl.getRows()[0].pxInput.disabled, true);

  ctrl.getRows()[1].pxInput.value = "175";

  const ok = await ctrl.handleApply();
  assert.equal(ok, true);
  assert.equal(getWidths(), "dateCol:132,correspondentCol:175,receivedCol:130");
  assert.equal(doc.getElementById("btn-undo").disabled, false);

  const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
  assert.equal(stored[BACKUP_STORAGE_KEY], initialWidths);

  const undone = await ctrl.handleUndo();
  assert.equal(undone, true);
  assert.equal(getWidths(), initialWidths);
  assert.equal(doc.getElementById("btn-undo").disabled, true);
  assert.equal(getApplyCalls().length, 2);

  ctrl.handleCancel();
  assert.equal(closed, true);
  assert.equal(getApplyCalls().length, 2);
});

await test("popup rejects invalid pixel width without calling applyWidths", async () => {
  const doc = createMockPopupDoc();
  const { api, getApplyCalls } = createMockApi({
    ok: true,
    widthsString: "dateCol:132",
    folderName: "Inbox",
    isCardsView: false,
    columns: [{ id: "dateCol", label: "Date", currentPx: 132, isLastResizable: true }],
  });

  const ctrl = createPopupController(doc, api, () => {});
  await ctrl.load();
  ctrl.getRows()[0].pxInput.value = "5";

  const ok = await ctrl.handleApply();
  assert.equal(ok, false);
  assert.equal(getApplyCalls().length, 0);
  assert.equal(ctrl.getRows()[0].pxInput.classList.contains("invalid"), true);
  assert.match(doc.getElementById("status").textContent, /between 20 and 4000/);
});

await test("popup Reset all unchecks all visible columns", async () => {
  const doc = createMockPopupDoc();
  const { api } = createMockApi({
    ok: true,
    widthsString: "dateCol:132,correspondentCol:152",
    folderName: "Inbox",
    isCardsView: false,
    columns: [
      { id: "correspondentCol", label: "Correspondents", currentPx: 152, isLastResizable: false },
      { id: "dateCol", label: "Date", currentPx: 132, isLastResizable: true },
    ],
  });

  const ctrl = createPopupController(doc, api, () => {});
  await ctrl.load();
  ctrl.handleResetAll();
  for (const row of ctrl.getRows()) {
    assert.equal(row.checkbox.checked, false);
    assert.equal(row.pxInput.disabled, true);
  }
});

await test("popup shows notice and disables Apply in Cards View", async () => {
  const doc = createMockPopupDoc();
  const { api } = createMockApi({
    ok: true,
    widthsString: "",
    folderName: "Inbox",
    isCardsView: true,
    columns: [],
  });

  const ctrl = createPopupController(doc, api, () => {});
  await ctrl.load();
  assert.equal(doc.getElementById("notice").hidden, false);
  assert.match(doc.getElementById("notice").textContent, /Cards View/);
  assert.equal(doc.getElementById("btn-apply").disabled, true);
});

/* ---------- 3. Experiment API VM lifecycle & auto re-apply ---------- */
console.log("\n[3] Experiment API lifecycle & automatic re-apply");

await test("onStartup applies saved widths to rightmost Date even with Spam icon rightmost, and re-applies after #updateView rebuild", async () => {
  const initialWidths = "dateCol:132,correspondentCol:152,receivedCol:130";
  const env = loadExperimentInSandbox(initialWidths);

  // Mail folder with Subject, Correspondents, Date, and Spam (icon) on the far right
  const { treeTable, about3PaneWin } = createMockTreeTable([
    { id: "subjectCol", label: "Subject", widthPx: 500 },
    { id: "correspondentCol", label: "Correspondents", widthPx: 152 },
    { id: "dateCol", label: "Date", widthPx: 250 },
    { id: "junkStatusCol", label: "Spam", icon: true, resizable: false, widthPx: 24 },
  ]);

  // Simulate Betterbird's own startup #updateView() before extension loads:
  // dateCol gets resizable=false and width=null even though junkStatusCol is to its right.
  treeTable.simulateThunderbirdUpdateView(initialWidths);
  assert.equal(treeTable.getCell("dateCol").dataset.resizable, "false");
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("width"), "");
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "132px");

  const tab = makeTab(about3PaneWin, "complete");
  const mailWin = env.createMailWindow([tab]);

  const ext = new env.ColWidthClass({});
  ext.onStartup();

  // Immediately after startup, dateCol must have inline width restored and marked as applied
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("width"), "var(--dateColSplitter-width)");
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "132px");
  assert.equal(treeTable.getCell("dateCol").getAttribute("data-tb-colwidth-applied"), "true");
  assert.equal(treeTable.getCell("subjectCol").style.getPropertyValue("width"), "var(--subjectColSplitter-width)");
  assert.equal(treeTable.getCell("subjectCol").style.getPropertyValue("--subjectColSplitter-width"), "");

  // Now simulate a folder switch where Betterbird runs #updateView() again, wiping dateCol's inline width
  treeTable.simulateThunderbirdUpdateView(initialWidths);
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("width"), "");

  // Flush microtask queue so MutationObserver runs
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("width"), "var(--dateColSplitter-width)");
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "132px");

  // Open a new Feeds tab (still loading) with receivedCol rightmost
  const feeds = createMockTreeTable([
    { id: "subjectCol", label: "Subject", widthPx: 500 },
    { id: "receivedCol", label: "Received", widthPx: 250 },
  ]);
  feeds.treeTable.simulateThunderbirdUpdateView(initialWidths);
  const feedsTab = makeTab(feeds.about3PaneWin, "loading");
  mailWin._tabmail.openTab(feedsTab);
  // Before load finishes, width is still unset
  assert.equal(feeds.treeTable.getCell("receivedCol").style.getPropertyValue("width"), "");
  // Once about:3pane finishes loading, saved width is applied automatically
  feedsTab.chromeBrowser.fireLoad();
  assert.equal(feeds.treeTable.getCell("receivedCol").style.getPropertyValue("width"), "var(--receivedColSplitter-width)");
  assert.equal(feeds.treeTable.getCell("receivedCol").style.getPropertyValue("--receivedColSplitter-width"), "130px");

  // Disable/uninstall (onShutdown(false)) must clean up listeners, observers, and inline overrides
  ext.onShutdown(false);
  assert.equal(env.getWindowListenerCount(), 0);
  assert.equal(mailWin._tabmail.getMonitorCount(), 0);
  assert.equal(treeTable.getObserverCount(), 0);
  assert.equal(feeds.treeTable.getObserverCount(), 0);
  assert.equal(treeTable.getCell("dateCol").style.getPropertyValue("width"), "");
  assert.equal(treeTable.getCell("dateCol").hasAttribute("data-tb-colwidth-applied"), false);
  assert.equal(feeds.treeTable.getCell("receivedCol").style.getPropertyValue("width"), "");
});

/* ---------- 4. Manifest, schema, syntax, and XPI packaging ---------- */
console.log("\n[4] Manifest, schema, syntax, and XPI checks");

await test("manifest.json has valid gecko bounds, id, startup event, allowed_spaces, and existing files", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "src/manifest.json"), "utf8")
  );
  assert.equal(manifest.manifest_version, 2);
  assert.equal(manifest.name, "TB_ColWidth");
  assert.equal(manifest.version, "0.2.1");
  assert.equal(manifest.browser_specific_settings.gecko.id, "tb_colwidth@dowlen.net");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "128.0");
  assert.equal(manifest.browser_specific_settings.gecko.strict_max_version, "160.*");
  assert.deepEqual(manifest.browser_action.allowed_spaces, ["mail"]);
  assert.deepEqual(manifest.experiment_apis.colWidth.parent.events, ["startup"]);
  assert.ok(fs.existsSync(path.join(ROOT, "src", manifest.browser_action.default_popup)));
  assert.ok(fs.existsSync(path.join(ROOT, "src", manifest.experiment_apis.colWidth.schema)));
  assert.ok(fs.existsSync(path.join(ROOT, "src", manifest.experiment_apis.colWidth.parent.script)));
  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(ROOT, "src", iconPath)), `Missing icon ${iconPath}`);
  }
});

await test("experiment schema.json declares colWidth.getState and colWidth.applyWidths", () => {
  const schema = JSON.parse(
    fs.readFileSync(path.join(ROOT, "src/experiment/schema.json"), "utf8")
  );
  assert.equal(schema.length, 1);
  assert.equal(schema[0].namespace, "colWidth");
  const fnNames = schema[0].functions.map((f) => f.name);
  assert.deepEqual(fnNames, ["getState", "applyWidths", "setConfig", "refresh"]);
  assert.deepEqual(schema[0].events.map((e) => e.name), ["onSetDrag"]);
});

await test("node --check passes on all JS source files", () => {
  const jsFiles = [
    "src/lib/widths.js",
    "src/popup/popup.js",
    "src/experiment/colwidth_api.js",
    "test/run-tests.js",
  ];
  for (const rel of jsFiles) {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)]);
  }
});

await test("built XPI exists, contains required src/ files, and excludes docs/tests/repo files", () => {
  const xpiPath = path.join(ROOT, "dist/tb_colwidth-0.2.1-tb.xpi");
  assert.ok(fs.existsSync(xpiPath), `Missing ${xpiPath}; run scripts/build-xpi.sh first`);

  const listing = execFileSync(
    "python3",
    [
      "-c",
      "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(chr(10).join(sorted(z.namelist())))",
      xpiPath,
    ],
    { encoding: "utf8" }
  )
    .trim()
    .split("\n");

  const required = [
    "manifest.json",
    "lib/widths.js",
    "experiment/schema.json",
    "experiment/colwidth_api.js",
    "background.js",
    "lib/sets.js",
    "popup/popup.html",
    "popup/popup.css",
    "popup/popup.js",
    "images/icon-16.png",
    "images/icon-32.png",
    "images/icon-64.png",
  ];
  for (const req of required) {
    assert.ok(listing.includes(req), `XPI missing ${req}`);
  }

  const forbiddenPrefixes = ["docs/", "test/", "scripts/", "dist/"];
  const forbiddenExact = ["README.md", "DEVELOPERS.md", "CHANGELOG.md", "package.json"];
  for (const entry of listing) {
    for (const p of forbiddenPrefixes) {
      assert.ok(!entry.startsWith(p), `XPI should not include ${entry}`);
    }
    assert.ok(!forbiddenExact.includes(entry), `XPI should not include ${entry}`);
  }
});


/* ---------- 5. Named width sets ---------- */
console.log("\n[5] Named width sets");

await test("storage migration: missing 0.1.x data becomes an empty store", () => {
  const store = normalizeStore(undefined);
  assert.deepEqual(store.sets, []);
  assert.deepEqual(store.folders, {});
  assert.deepEqual(store.accounts, {});
  const resolved = resolveAssignment(store, { id: "account1://Inbox", accountId: "account1" });
  assert.equal(resolved.setId, null);
  assert.equal(resolved.reason, "Global default");
});

await test("resolution order: folder, nearest include-subfolders ancestor, account, global", () => {
  const store = normalizeStore({
    sets: [
      { id: "mail", name: "Mail", widths: { dateCol: 140 } },
      { id: "deleg", name: "Delegated", widths: { dateCol: 180 } },
      { id: "feeds", name: "Feeds", widths: { receivedCol: 160 } },
      { id: "parent", name: "Parent", widths: { subjectCol: 300 } },
    ],
    folders: {
      "account1://Inbox": { setId: "mail", includeSubfolders: false },
      "account1://Projects": { setId: "parent", includeSubfolders: true },
      "account1://Projects/A/B": { setId: "feeds", includeSubfolders: false },
    },
    accounts: { account1: "deleg", account2: "feeds" },
  });

  assert.equal(resolveAssignment(store, { id: "account1://Inbox", accountId: "account1", accountName: "Mine" }).setId, "mail");
  assert.equal(resolveAssignment(store, { id: "account1://Projects/A", accountId: "account1" }).setId, "parent");
  assert.equal(resolveAssignment(store, { id: "account1://Projects/A/B", accountId: "account1" }).setId, "feeds");
  const acct = resolveAssignment(store, { id: "account1://Sent", accountId: "account1", accountName: "Mine" });
  assert.equal(acct.setId, "deleg");
  assert.match(acct.reason, /inherited from account Mine/);
  assert.equal(resolveAssignment(store, { id: "account3://Inbox", accountId: "account3" }).setId, null);
  assert.deepEqual(ancestorFolderIds("account1://Projects/A/B"), [
    "account1://Projects/A",
    "account1://Projects",
  ]);
});

await test("missing column in a set falls back to the global width; null means auto", () => {
  const globalMap = parseGlobal("dateCol:132,correspondentCol:152,receivedCol:130");
  const effective = effectiveWidthsMap(globalMap, { dateCol: 200, correspondentCol: null });
  assert.equal(effective.get("dateCol"), 200);
  assert.equal(effective.has("correspondentCol"), false);
  assert.equal(effective.get("receivedCol"), 130);
});

await test("deleting a set removes its folder and account assignments", () => {
  const store = normalizeStore({
    sets: [
      { id: "a", name: "A", widths: {} },
      { id: "b", name: "B", widths: {} },
    ],
    folders: {
      "account1://Inbox": { setId: "a", includeSubfolders: true },
      "account1://Sent": { setId: "b", includeSubfolders: false },
    },
    accounts: { account1: "a", account2: "b" },
  });
  const next = deleteSet(store, "a");
  assert.equal(next.sets.length, 1);
  assert.equal(next.folders["account1://Inbox"], undefined);
  assert.equal(next.folders["account1://Sent"].setId, "b");
  assert.equal(next.accounts.account1, undefined);
  assert.equal(next.accounts.account2, "b");
});

await test("rename/move remaps assignment keys including descendants", () => {
  const store = normalizeStore({
    sets: [{ id: "a", name: "A", widths: {} }],
    folders: {
      "account1://Inbox": { setId: "a", includeSubfolders: true },
      "account1://Inbox/Sub": { setId: "a", includeSubfolders: false },
      "account1://Inbox2": { setId: "a", includeSubfolders: false },
    },
    accounts: {},
  });
  const next = remapFolderIds(store, "account1://Inbox", "account1://Archive");
  assert.ok(next.folders["account1://Archive"]);
  assert.ok(next.folders["account1://Archive/Sub"]);
  assert.equal(next.folders["account1://Inbox"], undefined);
  assert.ok(next.folders["account1://Inbox2"]);
});

await test("drag capture writes the column into the active set", () => {
  const store = normalizeStore({
    sets: [{ id: "a", name: "A", widths: { dateCol: 100 } }],
    folders: {},
    accounts: {},
  });
  const next = captureDragIntoSet(store, "a", "dateCol", 188);
  assert.equal(next.sets[0].widths.dateCol, 188);
});

await test("lifecycle: assigned folder uses its set, unassigned folder restores global, drag restores global xulstore", async () => {
  const globalWidths = "dateCol:132,correspondentCol:152";
  const env = loadExperimentInSandbox(globalWidths);
  const view = createMockTreeTable([
    { id: "subjectCol", label: "Subject", widthPx: 500 },
    { id: "correspondentCol", label: "Correspondents", widthPx: 152 },
    { id: "dateCol", label: "Date", widthPx: 132 },
  ]);
  const folder = (path, name) => ({
    URI: "mailbox://acct" + path,
    prettyName: name,
    isServer: false,
    server: {
      type: "none",
      hostName: "local",
      prettyName: "Mine",
      rootFolder: { URI: "mailbox://acct" },
      account: { key: "account1" },
    },
  });
  // filePath path derivation uses Services.io; use imap-style URI subtraction instead.
  const imapFolder = (path, name) => ({
    URI: "imap://acct" + path,
    prettyName: name,
    isServer: false,
    server: {
      type: "imap",
      hostName: "imap",
      prettyName: "Mine",
      rootFolder: { URI: "imap://acct" },
      account: { key: "account1" },
    },
  });

  view.about3PaneWin.gFolder = imapFolder("/Inbox", "Inbox");
  view.treeTable.simulateThunderbirdUpdateView(globalWidths);
  const tab = makeTab(view.about3PaneWin, "complete");
  env.createMailWindow([tab]);
  const ext = new env.ColWidthClass({});
  ext.onStartup();
  const api = ext.getAPI({}).colWidth;

  await api.setConfig({
    sets: [{ id: "deleg", name: "Delegated", widths: { dateCol: 210, correspondentCol: null } }],
    folders: {},
    accounts: { account1: "deleg" },
  });

  assert.equal(view.treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "210px");
  assert.equal(view.treeTable.getCell("correspondentCol").style.getPropertyValue("--correspondentColSplitter-width"), "");
  assert.equal(env.getStoredWidths(), globalWidths);

  // Switch to an unassigned account folder.
  view.about3PaneWin.gFolder = {
    ...imapFolder("/Inbox", "Inbox"),
    server: {
      type: "imap",
      hostName: "imap",
      prettyName: "Other",
      rootFolder: { URI: "imap://acct" },
      account: { key: "account9" },
    },
  };
  view.treeTable.simulateThunderbirdUpdateView(globalWidths);
  await Promise.resolve();
  await Promise.resolve();
  await api.refresh();
  assert.equal(view.treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "132px");
  assert.equal(view.treeTable.getCell("correspondentCol").style.getPropertyValue("--correspondentColSplitter-width"), "152px");
  assert.equal(env.getStoredWidths(), globalWidths);

  // Back to assigned account and drag Date.
  view.about3PaneWin.gFolder = imapFolder("/Inbox", "Inbox");
  await api.refresh();
  view.treeTable.dispatch("pointerdown", { target: { closest: () => ({}) } });
  // Betterbird's column-resized listener writes the dragged width into global xulstore first.
  view.treeTable.addEventListener("column-resized", () => {
    env.setStoredWidths("dateCol:240,correspondentCol:152");
  });
  view.treeTable.dispatch("column-resized", {
    detail: { column: "dateCol", splitter: { width: 240 } },
  });
  assert.equal(env.getStoredWidths(), "dateCol:240,correspondentCol:152");
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(env.getStoredWidths(), globalWidths);
  assert.equal(view.treeTable.getCell("dateCol").style.getPropertyValue("--dateColSplitter-width"), "240px");

  ext.onShutdown(false);
});


/* ---------- 6. Inline set create/rename/delete ---------- */
console.log("\n[6] Inline set editor");

function installBlockedDialogs() {
  const boom = (name) => () => {
    throw new Error(name + " is not available in a Thunderbird toolbar popup");
  };
  globalThis.prompt = boom("prompt");
  globalThis.confirm = boom("confirm");
  globalThis.alert = boom("alert");
}

function createSetPopupDoc() {
  const doc = createMockPopupDoc();
  const extraIds = [
    "active-set",
    "set-select",
    "assign-select",
    "btn-save-as",
    "btn-assign",
    "btn-rename",
    "btn-delete",
    "name-editor",
    "name-input",
    "name-editor-label",
    "btn-name-save",
    "btn-name-cancel",
    "delete-confirm",
    "delete-confirm-text",
    "btn-delete-confirm",
    "btn-delete-cancel",
    "set-error",
  ];
  const extra = new Map(extraIds.map((id) => [id, new MockElement("div", id)]));
  extra.get("name-editor").hidden = true;
  extra.get("delete-confirm").hidden = true;
  const originalGet = doc.getElementById.bind(doc);
  doc.getElementById = (id) => extra.get(id) || originalGet(id);
  doc._extra = extra;
  return doc;
}

function optionValues(select) {
  return select.children.map((c) => c.value || c.textContent);
}

await test("save, rename, and delete persist across a simulated popup reload without prompt/confirm", async () => {
  installBlockedDialogs();
  const doc = createSetPopupDoc();
  const { api } = createMockApi({
    ok: true,
    widthsString: "dateCol:132,correspondentCol:152",
    folderName: "Inbox",
    folder: { id: "account1://Inbox", accountId: "account1", accountName: "Mine", name: "Inbox" },
    isCardsView: false,
    columns: [
      { id: "correspondentCol", label: "Correspondents", currentPx: 152, isLastResizable: false },
      { id: "dateCol", label: "Date", currentPx: 132, isLastResizable: true },
    ],
  });
  api.colWidth.setConfig = async () => ({ ok: true });

  const ctrl = createPopupController(doc, api, () => {});
  await ctrl.load();
  assert.equal(ctrl.handleSaveAs(), true);
  assert.equal(doc.getElementById("name-editor").hidden, false);

  doc.getElementById("name-input").value = "   ";
  assert.equal(await ctrl.commitName(), false);
  assert.match(doc.getElementById("set-error").textContent, /Enter a name/);

  doc.getElementById("name-input").value = "Mail";
  assert.equal(await ctrl.commitName(), true);
  const stored = await api.storage.local.get("widthSets");
  assert.equal(stored.widthSets.sets.length, 1);
  assert.equal(stored.widthSets.sets[0].name, "Mail");
  assert.equal(ctrl.getEditTarget(), stored.widthSets.sets[0].id);
  assert.ok(optionValues(doc.getElementById("set-select")).includes(stored.widthSets.sets[0].id));

  // Simulated reload: new controller, same storage.
  const doc2 = createSetPopupDoc();
  const ctrl2 = createPopupController(doc2, api, () => {});
  await ctrl2.load();
  assert.ok(optionValues(doc2.getElementById("set-select")).includes(stored.widthSets.sets[0].id));

  doc2.getElementById("set-select").value = stored.widthSets.sets[0].id;
  await ctrl2.handleSetChange();
  assert.equal(ctrl2.handleRename(), true);
  doc2.getElementById("name-input").value = "Mail";
  // same name is allowed for the set being renamed
  assert.equal(await ctrl2.commitName(), true);

  ctrl2.handleRename();
  doc2.getElementById("name-input").value = "Inbox mail";
  assert.equal(await ctrl2.commitName(), true);
  const renamed = await api.storage.local.get("widthSets");
  assert.equal(renamed.widthSets.sets[0].name, "Inbox mail");

  const doc3 = createSetPopupDoc();
  const ctrl3 = createPopupController(doc3, api, () => {});
  await ctrl3.load();
  const labels = doc3.getElementById("set-select").children.map((c) => c.textContent);
  assert.ok(labels.includes("Inbox mail"));

  doc3.getElementById("set-select").value = renamed.widthSets.sets[0].id;
  await ctrl3.handleSetChange();
  assert.equal(ctrl3.handleDelete(), true);
  assert.equal(doc3.getElementById("delete-confirm").hidden, false);
  assert.match(doc3.getElementById("delete-confirm-text").textContent, /assignment/);
  assert.equal(await ctrl3.confirmDelete(), true);
  const afterDelete = await api.storage.local.get("widthSets");
  assert.equal(afterDelete.widthSets.sets.length, 0);

  const doc4 = createSetPopupDoc();
  const ctrl4 = createPopupController(doc4, api, () => {});
  await ctrl4.load();
  const labels4 = doc4.getElementById("set-select").children.map((c) => c.textContent);
  assert.deepEqual(labels4, ["Global default"]);
});

await test("duplicate set name is rejected inline and existing 0.2.0 sets stay stored", async () => {
  installBlockedDialogs();
  const doc = createSetPopupDoc();
  const { api } = createMockApi({
    ok: true,
    widthsString: "dateCol:132",
    folderName: "Inbox",
    folder: { id: "account1://Inbox", accountId: "account1", name: "Inbox" },
    isCardsView: false,
    columns: [{ id: "dateCol", label: "Date", currentPx: 132, isLastResizable: true }],
  });
  await api.storage.local.set({
    widthSets: {
      version: 1,
      sets: [{ id: "feeds", name: "Feeds", widths: { receivedCol: 140 } }],
      folders: {},
      accounts: {},
    },
  });
  const ctrl = createPopupController(doc, api, () => {});
  await ctrl.load();
  const labels = doc.getElementById("set-select").children.map((c) => c.textContent);
  assert.ok(labels.includes("Feeds"));
  ctrl.handleSaveAs();
  doc.getElementById("name-input").value = "feeds";
  assert.equal(await ctrl.commitName(), false);
  assert.match(doc.getElementById("set-error").textContent, /already exists/);
  const stored = await api.storage.local.get("widthSets");
  assert.equal(stored.widthSets.sets.length, 1);
});

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
