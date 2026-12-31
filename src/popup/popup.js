import {
  MIN_WIDTH_PX,
  MAX_WIDTH_PX,
  validateWidthInput,
  mergeColumnEdits,
  parseWidthsString,
} from "../lib/widths.js";
import {
  SETS_STORAGE_KEY,
  normalizeStore,
  findSet,
  resolveAssignment,
  effectiveWidthsMap,
  mergeSetEdits,
  createSet,
  renameSet,
  deleteSet,
  countAssignments,
  assignSet,
  snapshotVisibleWidths,
} from "../lib/sets.js";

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
  const activeSetEl = doc.getElementById("active-set");
  const setSelect = doc.getElementById("set-select");
  const assignSelect = doc.getElementById("assign-select");
  const btnSaveAs = doc.getElementById("btn-save-as");
  const btnAssign = doc.getElementById("btn-assign");
  const btnRename = doc.getElementById("btn-rename");
  const btnDelete = doc.getElementById("btn-delete");
  const nameEditor = doc.getElementById("name-editor");
  const nameInput = doc.getElementById("name-input");
  const nameLabel = doc.getElementById("name-editor-label");
  const btnNameSave = doc.getElementById("btn-name-save");
  const btnNameCancel = doc.getElementById("btn-name-cancel");
  const deleteConfirm = doc.getElementById("delete-confirm");
  const deleteText = doc.getElementById("delete-confirm-text");
  const btnDeleteConfirm = doc.getElementById("btn-delete-confirm");
  const btnDeleteCancel = doc.getElementById("btn-delete-cancel");
  const setError = doc.getElementById("set-error");

  let nameMode = null; // "create" | "rename"

  let state = null;
  let rows = [];
  let store = normalizeStore(null);
  let editTarget = "global";
  let editTargetInitialized = false;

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

  async function readStore() {
    const stored = await api.storage.local.get(SETS_STORAGE_KEY);
    store = normalizeStore(stored?.[SETS_STORAGE_KEY]);
    return store;
  }

  function showSetError(message) {
    if (setError) {
      setError.textContent = message;
      setError.hidden = !message;
    }
    setStatus(message, "error");
  }

  function clearSetError() {
    if (setError) {
      setError.textContent = "";
      setError.hidden = true;
    }
  }

  async function writeStore(next) {
    const normalized = normalizeStore(next);
    await api.storage.local.set({ [SETS_STORAGE_KEY]: normalized });
    // Confirm the write before updating the dropdown.
    const stored = await api.storage.local.get(SETS_STORAGE_KEY);
    const confirmed = normalizeStore(stored?.[SETS_STORAGE_KEY]);
    if (JSON.stringify(confirmed) !== JSON.stringify(normalized)) {
      throw new Error("The width set was not saved.");
    }
    store = confirmed;
    if (api.colWidth.setConfig) {
      try {
        await api.colWidth.setConfig(store);
      } catch (err) {
        // Storage already holds the set; live apply can catch up on the next refresh.
        showSetError(`Saved, but the message list was not updated: ${err.message || err}`);
      }
    }
  }

  function hideInlineEditors() {
    if (nameEditor) nameEditor.hidden = true;
    if (deleteConfirm) deleteConfirm.hidden = true;
    nameMode = null;
  }

  function openNameEditor(mode, initial) {
    if (!nameEditor || !nameInput) return;
    if (deleteConfirm) deleteConfirm.hidden = true;
    nameMode = mode;
    nameEditor.hidden = false;
    if (nameLabel) nameLabel.textContent = mode === "rename" ? "Rename" : "Name";
    nameInput.value = initial || "";
    clearSetError();
    if (typeof nameInput.focus === "function") nameInput.focus();
  }

  function duplicateName(name, exceptId) {
    const needle = name.toLowerCase();
    return store.sets.some((s) => s.id !== exceptId && s.name.toLowerCase() === needle);
  }

  async function refreshUndoButton() {
    const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
    const backup = stored?.[BACKUP_STORAGE_KEY];
    const hasBackup = typeof backup === "string" || (backup && typeof backup === "object");
    btnUndo.disabled = !hasBackup;
  }

  function fillSelect(select, options, value) {
    if (!select) return;
    select.textContent = "";
    for (const opt of options) {
      const el = doc.createElement("option");
      el.value = opt.value;
      el.textContent = opt.label;
      select.appendChild(el);
    }
    select.value = value;
  }

  function renderSetControls() {
    if (!setSelect) return;
    const options = [{ value: "global", label: "Global default" }].concat(
      store.sets.map((s) => ({ value: s.id, label: s.name }))
    );
    if (editTarget !== "global" && !findSet(store, editTarget)) {
      editTarget = "global";
    }
    fillSelect(setSelect, options, editTarget);
    const editingSet = editTarget !== "global";
    if (btnRename) btnRename.disabled = !editingSet;
    if (btnDelete) btnDelete.disabled = !editingSet;
    if (btnAssign) btnAssign.disabled = !state?.folder?.id;
  }

  function renderActiveLine() {
    if (!activeSetEl) return;
    const resolved = resolveAssignment(store, state?.folder);
    activeSetEl.textContent = `Active: ${resolved.reason}`;
  }

  function widthsForEditTarget() {
    const globalMap = parseWidthsString(state?.widthsString || "");
    if (editTarget === "global") return { map: globalMap, setWidths: null };
    const set = findSet(store, editTarget);
    return { map: effectiveWidthsMap(globalMap, set?.widths), setWidths: set?.widths || {} };
  }

  function renderColumns(columns) {
    listEl.textContent = "";
    rows = [];
    const { map, setWidths } = widthsForEditTarget();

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

      // For a set, a missing key shows the global value; an explicit null is auto.
      let savedPx = null;
      if (editTarget === "global") {
        savedPx = col.savedPx;
      } else if (setWidths && Object.prototype.hasOwnProperty.call(setWidths, col.id)) {
        savedPx = setWidths[col.id] === null ? null : setWidths[col.id];
      } else {
        savedPx = map.has(col.id) ? map.get(col.id) : null;
      }

      const checkLabel = doc.createElement("label");
      checkLabel.className = "col-check";
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = savedPx !== null && savedPx !== undefined;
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
        savedPx !== null && savedPx !== undefined ? savedPx : col.currentPx || 120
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
    await readStore();

    state = await api.colWidth.getState();

    if (state.folderName) {
      folderBadge.textContent = state.folderName;
      folderBadge.hidden = false;
    } else {
      folderBadge.hidden = true;
    }

    if (!editTargetInitialized) {
      const resolved = resolveAssignment(store, state.folder);
      editTarget = resolved.setId || "global";
      editTargetInitialized = true;
    }

    renderActiveLine();
    renderSetControls();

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

  function collectEdits() {
    const edits = [];
    for (const row of rows) {
      if (row.checkbox.checked) {
        const check = validateWidthInput(row.pxInput.value);
        if (!check.valid) {
          row.pxInput.classList.add("invalid");
          setStatus(`${row.col.label}: ${check.error}`, "error");
          return null;
        }
        edits.push({ id: row.col.id, fixed: true, width: check.value });
      } else {
        edits.push({ id: row.col.id, fixed: false });
      }
    }
    return edits;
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

    const edits = collectEdits();
    if (!edits) return false;

    if (editTarget === "global") {
      const previousWidths = state.widthsString || "";
      const merged = mergeColumnEdits(previousWidths, edits);
      // Keep the 0.1.x string backup shape for global widths.
      await api.storage.local.set({ [BACKUP_STORAGE_KEY]: previousWidths });
      await api.colWidth.applyWidths(merged.widthsString);
      await load();
      setStatus("Widths applied.", "success");
      return true;
    }

    const set = findSet(store, editTarget);
    if (!set) {
      setStatus("That width set no longer exists.", "error");
      return false;
    }
    const previous = { ...(set.widths || {}) };
    const next = normalizeStore(store);
    const target = findSet(next, editTarget);
    target.widths = mergeSetEdits(target.widths, edits);
    await api.storage.local.set({
      [BACKUP_STORAGE_KEY]: { kind: "set", setId: editTarget, widths: previous },
    });
    await writeStore(next);
    await load();
    setStatus("Width set applied.", "success");
    return true;
  }

  async function handleUndo() {
    const stored = await api.storage.local.get(BACKUP_STORAGE_KEY);
    const backup = stored?.[BACKUP_STORAGE_KEY];
    if (typeof backup === "string") {
      await api.colWidth.applyWidths(backup);
    } else if (backup && backup.kind === "global" && typeof backup.widths === "string") {
      await api.colWidth.applyWidths(backup.widths);
    } else if (backup && backup.kind === "set" && backup.setId) {
      const next = normalizeStore(store);
      const set = findSet(next, backup.setId);
      if (!set) return false;
      set.widths = backup.widths && typeof backup.widths === "object" ? backup.widths : {};
      await writeStore(next);
    } else {
      return false;
    }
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

  async function handleSetChange() {
    if (!setSelect) return;
    editTarget = setSelect.value || "global";
    if (state?.ok && !state.isCardsView) renderColumns(state.columns);
    renderSetControls();
  }

  function handleSaveAs() {
    if (!state?.ok) {
      showSetError("Open a mail folder in Table View before saving a set.");
      return false;
    }
    openNameEditor("create", "");
    return true;
  }

  async function commitName() {
    const name = String(nameInput?.value || "").trim();
    if (!name) {
      showSetError("Enter a name.");
      return false;
    }
    if (nameMode === "rename") {
      if (editTarget === "global") return false;
      if (duplicateName(name, editTarget)) {
        showSetError("A set with that name already exists.");
        return false;
      }
      try {
        await writeStore(renameSet(store, editTarget, name));
      } catch (err) {
        showSetError(err.message || String(err));
        return false;
      }
      hideInlineEditors();
      await load();
      editTarget = editTarget;
      renderSetControls();
      setStatus("Set renamed.", "success");
      return true;
    }

    if (nameMode !== "create") return false;
    if (duplicateName(name, null)) {
      showSetError("A set with that name already exists.");
      return false;
    }
    const globalMap = parseWidthsString(state?.widthsString || "");
    const resolved = resolveAssignment(store, state?.folder);
    const active = resolved.setId ? findSet(store, resolved.setId) : null;
    const effective = effectiveWidthsMap(globalMap, active?.widths);
    const widths = snapshotVisibleWidths(state?.columns || [], effective);
    const created = createSet(store, name, widths);
    try {
      await writeStore(created.store);
    } catch (err) {
      showSetError(err.message || String(err));
      return false;
    }
    hideInlineEditors();
    editTarget = created.setId;
    editTargetInitialized = true;
    await load();
    editTarget = created.setId;
    renderSetControls();
    setStatus(`Created set "${name}". Assign it to a folder or account.`, "success");
    return true;
  }

  async function handleAssign() {
    if (!state?.folder?.id || !assignSelect) return false;
    const mode = assignSelect.value;
    if (mode === "remove") {
      const resolved = resolveAssignment(store, state.folder);
      let next = store;
      let message = "No assignment to remove.";
      if (store.folders[state.folder.id]) {
        next = assignSet(store, state.folder, null, "remove");
        message = "Removed this folder's assignment.";
      } else if (resolved.source === "account") {
        next = assignSet(store, state.folder, null, "remove-account");
        message = "Removed this account's assignment.";
      } else if (resolved.source === "ancestor" && resolved.ancestorId) {
        next = assignSet(store, { id: resolved.ancestorId }, null, "remove");
        message = "Removed the parent folder's subfolder assignment.";
      }
      await writeStore(next);
      await load();
      setStatus(message, "success");
      return true;
    }
    if (editTarget === "global") {
      setStatus("Select a width set before assigning.", "error");
      return false;
    }
    const next = assignSet(store, state.folder, editTarget, mode);
    await writeStore(next);
    await load();
    setStatus("Assignment saved.", "success");
    return true;
  }

  function handleRename() {
    if (editTarget === "global") return false;
    const set = findSet(store, editTarget);
    if (!set) return false;
    openNameEditor("rename", set.name);
    return true;
  }

  function handleDelete() {
    if (editTarget === "global") return false;
    const set = findSet(store, editTarget);
    if (!set || !deleteConfirm) return false;
    if (nameEditor) nameEditor.hidden = true;
    nameMode = null;
    const n = countAssignments(store, editTarget);
    if (deleteText) {
      deleteText.textContent = `Delete "${set.name}"? ${n} assignment${n === 1 ? "" : "s"} will be removed.`;
    }
    deleteConfirm.hidden = false;
    clearSetError();
    return true;
  }

  async function confirmDelete() {
    if (editTarget === "global") return false;
    const deletedId = editTarget;
    try {
      await writeStore(deleteSet(store, deletedId));
    } catch (err) {
      showSetError(err.message || String(err));
      return false;
    }
    hideInlineEditors();
    editTarget = "global";
    await load();
    setStatus("Set deleted.", "success");
    return true;
  }

  btnReset.addEventListener("click", handleResetAll);
  btnUndo.addEventListener("click", handleUndo);
  btnCancel.addEventListener("click", handleCancel);
  formEl.addEventListener("submit", handleApply);
  if (setSelect) setSelect.addEventListener("change", handleSetChange);
  if (btnSaveAs) btnSaveAs.addEventListener("click", handleSaveAs);
  if (btnAssign) btnAssign.addEventListener("click", handleAssign);
  if (btnRename) btnRename.addEventListener("click", handleRename);
  if (btnDelete) btnDelete.addEventListener("click", handleDelete);
  if (btnNameSave) btnNameSave.addEventListener("click", () => commitName());
  if (btnNameCancel) btnNameCancel.addEventListener("click", () => hideInlineEditors());
  if (btnDeleteConfirm) btnDeleteConfirm.addEventListener("click", () => confirmDelete());
  if (btnDeleteCancel) btnDeleteCancel.addEventListener("click", () => hideInlineEditors());
  if (nameInput) {
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitName();
      }
    });
  }

  return {
    load,
    handleResetAll,
    handleApply,
    handleUndo,
    handleCancel,
    handleSaveAs,
    handleAssign,
    handleRename,
    handleDelete,
    commitName,
    confirmDelete,
    hideInlineEditors,
    isInlineOpen: () => Boolean((nameEditor && !nameEditor.hidden) || (deleteConfirm && !deleteConfirm.hidden)),
    handleSetChange,
    getRows: () => rows,
    getEditTarget: () => editTarget,
  };
}

// Auto-wire when loaded inside the real Thunderbird/Betterbird extension popup.
if (typeof document !== "undefined" && typeof browser !== "undefined") {
  const controller = createPopupController(document, browser, () =>
    window.close()
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (controller.isInlineOpen()) {
        controller.hideInlineEditors();
        return;
      }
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
