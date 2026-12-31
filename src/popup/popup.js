import {
  MIN_WIDTH_PX,
  MAX_WIDTH_PX,
  validateWidthInput,
  mergeColumnEdits,
} from "../lib/widths.js";

export const BACKUP_STORAGE_KEY = "lastWidthsBackup";

/**
 * Create the popup controller bound to a document and WebExtension browser API.
 * Exported so automated tests can exercise the controller against a mock DOM.
 */
export function createPopupController(doc, api, closeWindow) {
  const folderBadge = doc.getElementById("folder-badge");
  const noticeEl = doc.getElementById("notice");
  const formEl = doc.getElementById("columns-form");
  const listEl = doc.getElementById("column-list");
  const statusEl = doc.getElementById("status");
  const btnReset = doc.getElementById("btn-reset");
  const btnUndo = doc.getElementById("btn-undo");
  const btnCancel = doc.getElementById("btn-cancel");
  const btnApply = doc.getElementById("btn-apply");

  let state = null;
  let rows = [];

  function setStatus(message, kind = "") {
    statusEl.textContent = message;
    statusEl.className = kind ? `status ${kind}` : "status";
  }

  function showNotice(message) {
    noticeEl.textContent = message;
    noticeEl.hidden = false;
  }

  function hideNotice() {
    noticeEl.textContent = "";
    noticeEl.hidden = true;
  }

  async function refreshUndoButton() {
    const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
    const hasBackup = typeof stored?.[BACKUP_STORAGE_KEY] === "string";
    btnUndo.disabled = !hasBackup;
  }

  function renderColumns(columns) {
    listEl.textContent = "";
    rows = [];

    for (const col of columns) {
      const rowEl = doc.createElement("div");
      rowEl.className = "col-row";
      rowEl.setAttribute("role", "listitem");

      const nameWrap = doc.createElement("div");
      nameWrap.className = "col-name-wrap";

      const nameEl = doc.createElement("span");
      nameEl.className = "col-name";
      nameEl.textContent = col.label;
      nameEl.title = `${col.label} (${col.id})`;
      nameWrap.appendChild(nameEl);

      if (col.isLastResizable) {
        const tag = doc.createElement("span");
        tag.className = "col-tag";
        tag.textContent = "rightmost";
        nameWrap.appendChild(tag);
      }

      const checkLabel = doc.createElement("label");
      checkLabel.className = "col-check";
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = col.savedPx !== null;
      const checkText = doc.createElement("span");
      checkText.textContent = "Set width";
      checkLabel.appendChild(checkbox);
      checkLabel.appendChild(checkText);

      const pxWrap = doc.createElement("div");
      pxWrap.className = "col-px-wrap";
      const pxInput = doc.createElement("input");
      pxInput.type = "number";
      pxInput.className = "col-px-input";
      pxInput.min = String(MIN_WIDTH_PX);
      pxInput.max = String(MAX_WIDTH_PX);
      pxInput.step = "1";
      pxInput.value = String(
        col.savedPx !== null ? col.savedPx : col.currentPx || 120
      );
      pxInput.disabled = !checkbox.checked;
      pxInput.setAttribute("aria-label", `${col.label} width in pixels`);

      const unit = doc.createElement("span");
      unit.className = "col-unit";
      unit.textContent = "px";
      pxWrap.appendChild(pxInput);
      pxWrap.appendChild(unit);

      checkbox.addEventListener("change", () => {
        pxInput.disabled = !checkbox.checked;
        pxInput.classList.remove("invalid");
        if (checkbox.checked && !pxInput.value) {
          pxInput.value = String(col.currentPx || 120);
        }
        setStatus("");
      });

      pxInput.addEventListener("input", () => {
        pxInput.classList.remove("invalid");
        setStatus("");
      });

      rowEl.appendChild(nameWrap);
      rowEl.appendChild(checkLabel);
      rowEl.appendChild(pxWrap);
      listEl.appendChild(rowEl);

      rows.push({ col, checkbox, pxInput });
    }
  }

  async function load() {
    setStatus("");
    hideNotice();
    await refreshUndoButton();

    state = await api.colWidth.getState();

    if (state.folderName) {
      folderBadge.textContent = state.folderName;
      folderBadge.hidden = false;
    } else {
      folderBadge.hidden = true;
    }

    if (!state.ok) {
      showNotice("Open a mail folder tab in Table View to edit column widths.");
      listEl.textContent = "";
      rows = [];
      btnApply.disabled = true;
      btnReset.disabled = true;
      return state;
    }

    if (state.isCardsView || state.columns.length === 0) {
      showNotice(
        "The current folder is in Cards View (no table columns visible). Switch to Table View to edit column widths."
      );
      listEl.textContent = "";
      rows = [];
      btnApply.disabled = true;
      btnReset.disabled = true;
      return state;
    }

    btnApply.disabled = false;
    btnReset.disabled = false;
    renderColumns(state.columns);
    return state;
  }

  function handleResetAll() {
    for (const row of rows) {
      row.checkbox.checked = false;
      row.pxInput.disabled = true;
      row.pxInput.classList.remove("invalid");
    }
    setStatus("Unchecked all visible columns. Click Apply to save.");
  }

  async function handleApply(event) {
    if (event) event.preventDefault();
    if (!state || !state.ok) return false;

    const edits = [];
    for (const row of rows) {
      if (row.checkbox.checked) {
        const check = validateWidthInput(row.pxInput.value);
        if (!check.valid) {
          row.pxInput.classList.add("invalid");
          setStatus(`${row.col.label}: ${check.error}`, "error");
          return false;
        }
        edits.push({ id: row.col.id, fixed: true, width: check.value });
      } else {
        edits.push({ id: row.col.id, fixed: false });
      }
    }

    const previousWidths = state.widthsString || "";
    const merged = mergeColumnEdits(previousWidths, edits);

    await api.storage.local.set({ [BACKUP_STORAGE_KEY]: previousWidths });
    await api.colWidth.applyWidths(merged.widthsString);
    await load();
    setStatus("Widths applied.", "success");
    return true;
  }

  async function handleUndo() {
    const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
    if (typeof stored?.[BACKUP_STORAGE_KEY] !== "string") {
      return false;
    }
    const backup = stored[BACKUP_STORAGE_KEY];
    await api.colWidth.applyWidths(backup);
    await api.storage.local.remove(BACKUP_STORAGE_KEY);
    await load();
    setStatus("Restored previous widths.", "success");
    return true;
  }

  function handleCancel() {
    if (typeof closeWindow === "function") {
      closeWindow();
    }
  }

  btnReset.addEventListener("click", handleResetAll);
  btnUndo.addEventListener("click", handleUndo);
  btnCancel.addEventListener("click", handleCancel);
  formEl.addEventListener("submit", handleApply);

  return {
    load,
    handleResetAll,
    handleApply,
    handleUndo,
    handleCancel,
    getRows: () => rows,
  };
}

// Auto-wire when loaded inside the real Thunderbird/Betterbird extension popup.
if (typeof document !== "undefined" && typeof browser !== "undefined") {
  const controller = createPopupController(document, browser, () =>
    window.close()
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      window.close();
    }
  });
  controller.load().catch((err) => {
    const noticeEl = document.getElementById("notice");
    if (noticeEl) {
      noticeEl.textContent = `Failed to load columns: ${err.message || err}`;
      noticeEl.hidden = false;
    }
  });
}
