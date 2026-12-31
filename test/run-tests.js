/**
 * Pure-Node test suite for TB_ColWidth (run as needed via `node test/run-tests.js`).
 * Covers: widths parse/serialize/merge/reset, realistic xulstore fixture, popup DOM
 * controller simulation, manifest/schema validation, syntax checks, and XPI packaging.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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

  // Mail folder shows Subject, Correspondents, Date (receivedCol is hidden, used in Feeds)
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

  // Uncheck Subject and change Correspondents to 175
  ctrl.getRows()[0].checkbox.checked = false;
  await ctrl.getRows()[0].checkbox.dispatch("change");
  assert.equal(ctrl.getRows()[0].pxInput.disabled, true);

  ctrl.getRows()[1].pxInput.value = "175";

  const ok = await ctrl.handleApply();
  assert.equal(ok, true);
  assert.equal(getWidths(), "dateCol:132,correspondentCol:175,receivedCol:130");
  assert.equal(doc.getElementById("btn-undo").disabled, false);

  // Verify backup was stored
  const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
  assert.equal(stored[BACKUP_STORAGE_KEY], initialWidths);

  // Undo should restore initialWidths verbatim
  const undone = await ctrl.handleUndo();
  assert.equal(undone, true);
  assert.equal(getWidths(), initialWidths);
  assert.equal(doc.getElementById("btn-undo").disabled, true);
  assert.equal(getApplyCalls().length, 2);

  // Cancel closes without calling applyWidths again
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

/* ---------- 3. Manifest, schema, syntax, and XPI packaging ---------- */
console.log("\n[3] Manifest, schema, syntax, and XPI checks");

await test("manifest.json has valid gecko bounds, id, allowed_spaces, and existing files", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "src/manifest.json"), "utf8")
  );
  assert.equal(manifest.manifest_version, 2);
  assert.equal(manifest.name, "TB_ColWidth");
  assert.equal(manifest.version, "0.1.0");
  assert.equal(manifest.browser_specific_settings.gecko.id, "tb_colwidth@dowlen.net");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, "128.0");
  assert.equal(manifest.browser_specific_settings.gecko.strict_max_version, "160.*");
  assert.deepEqual(manifest.browser_action.allowed_spaces, ["mail"]);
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
  assert.deepEqual(fnNames, ["getState", "applyWidths"]);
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
  const xpiPath = path.join(ROOT, "dist/tb_colwidth-0.1.0-tb.xpi");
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

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
