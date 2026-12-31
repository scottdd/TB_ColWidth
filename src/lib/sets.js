/**
 * Pure helpers for named column-width sets and folder/account assignments.
 * Stored in browser.storage.local under SETS_STORAGE_KEY.
 *
 * Set widths: { colId: px } fixed, { colId: null } explicit auto, missing key
 * falls back to Betterbird's global xulstore width for that column.
 */

export const SETS_STORAGE_KEY = "widthSets";
export const SETS_VERSION = 1;

export function emptyStore() {
  return { version: SETS_VERSION, sets: [], folders: {}, accounts: {} };
}

function cleanWidths(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, val] of Object.entries(raw)) {
    if (!id) continue;
    if (val === null) {
      out[id] = null;
      continue;
    }
    const px = Math.round(Number(val));
    if (Number.isFinite(px) && px > 0) out[id] = px;
  }
  return out;
}

/**
 * Normalize stored data. Missing or invalid data becomes an empty store so
 * 0.1.x profiles keep global-only behavior until the user creates a set.
 */
export function normalizeStore(raw) {
  const store = emptyStore();
  if (!raw || typeof raw !== "object") return store;
  const ids = new Set();
  if (Array.isArray(raw.sets)) {
    for (const set of raw.sets) {
      if (!set || typeof set.id !== "string" || !set.id || ids.has(set.id)) continue;
      ids.add(set.id);
      store.sets.push({
        id: set.id,
        name: typeof set.name === "string" && set.name.trim() ? set.name.trim() : "Set",
        widths: cleanWidths(set.widths),
      });
    }
  }
  if (raw.folders && typeof raw.folders === "object") {
    for (const [folderId, asg] of Object.entries(raw.folders)) {
      if (!folderId || !asg || !ids.has(asg.setId)) continue;
      store.folders[folderId] = {
        setId: asg.setId,
        includeSubfolders: Boolean(asg.includeSubfolders),
      };
    }
  }
  if (raw.accounts && typeof raw.accounts === "object") {
    for (const [accountId, setId] of Object.entries(raw.accounts)) {
      if (!accountId || !ids.has(setId)) continue;
      store.accounts[accountId] = setId;
    }
  }
  return store;
}

export function findSet(store, setId) {
  return store.sets.find((s) => s.id === setId) || null;
}

/**
 * Split a MailExtension folder id ("account1://Inbox/Sub") into account and path.
 * Path always starts with "/".
 */
export function splitFolderId(folderId) {
  if (typeof folderId !== "string") return null;
  const sep = folderId.indexOf(":/");
  if (sep <= 0) return null;
  return { accountId: folderId.slice(0, sep), path: folderId.slice(sep + 1) };
}

/**
 * Parent folder ids, nearest first. Stops before the account root ("/").
 */
export function ancestorFolderIds(folderId) {
  const parts = splitFolderId(folderId);
  if (!parts) return [];
  const segments = parts.path.split("/").filter(Boolean);
  const ancestors = [];
  for (let n = segments.length - 1; n >= 1; n--) {
    ancestors.push(`${parts.accountId}:/${"/" + segments.slice(0, n).join("/")}`);
  }
  return ancestors;
}

/**
 * Resolution: own folder assignment, nearest ancestor with includeSubfolders,
 * account assignment, else global.
 *
 * folder: { id, accountId, accountName, name }
 */
export function resolveAssignment(store, folder) {
  if (!folder || !folder.id) {
    return { setId: null, source: "global", reason: "Global default" };
  }
  const own = store.folders[folder.id];
  if (own && findSet(store, own.setId)) {
    const set = findSet(store, own.setId);
    return {
      setId: own.setId,
      source: "folder",
      reason: `${set.name}, assigned to this folder`,
    };
  }
  for (const ancestorId of ancestorFolderIds(folder.id)) {
    const asg = store.folders[ancestorId];
    if (asg && asg.includeSubfolders && findSet(store, asg.setId)) {
      const set = findSet(store, asg.setId);
      const ancestorName = ancestorId.split("/").filter(Boolean).pop() || ancestorId;
      return {
        setId: asg.setId,
        source: "ancestor",
        ancestorId,
        reason: `${set.name}, inherited from ${ancestorName} (includes subfolders)`,
      };
    }
  }
  const accountId = folder.accountId || splitFolderId(folder.id)?.accountId;
  if (accountId && store.accounts[accountId] && findSet(store, store.accounts[accountId])) {
    const set = findSet(store, store.accounts[accountId]);
    const label = folder.accountName || accountId;
    return {
      setId: store.accounts[accountId],
      source: "account",
      reason: `${set.name}, inherited from account ${label}`,
    };
  }
  return { setId: null, source: "global", reason: "Global default" };
}

/**
 * Build the effective colId -> px map.
 * Start from global. Keys present in the set override: number pins, null unsets (auto).
 */
export function effectiveWidthsMap(globalMap, setWidths) {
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

export function mergeSetEdits(setWidths, edits) {
  const next = { ...(setWidths || {}) };
  for (const edit of edits || []) {
    if (!edit || typeof edit.id !== "string" || !edit.id) continue;
    next[edit.id] = edit.fixed ? Math.round(Number(edit.width)) : null;
  }
  return next;
}

export function createSet(store, name, widths, id) {
  const next = normalizeStore(store);
  const setId = id || `set-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  next.sets.push({
    id: setId,
    name: String(name || "Set").trim() || "Set",
    widths: cleanWidths(widths),
  });
  return { store: next, setId };
}

export function renameSet(store, setId, name) {
  const next = normalizeStore(store);
  const set = findSet(next, setId);
  if (set && String(name || "").trim()) set.name = String(name).trim();
  return next;
}

/** Delete a set and every folder/account assignment that pointed at it. */
export function deleteSet(store, setId) {
  const next = normalizeStore(store);
  next.sets = next.sets.filter((s) => s.id !== setId);
  for (const [folderId, asg] of Object.entries(next.folders)) {
    if (asg.setId === setId) delete next.folders[folderId];
  }
  for (const [accountId, id] of Object.entries(next.accounts)) {
    if (id === setId) delete next.accounts[accountId];
  }
  return next;
}

export function countAssignments(store, setId) {
  let n = 0;
  for (const asg of Object.values(store.folders)) if (asg.setId === setId) n += 1;
  for (const id of Object.values(store.accounts)) if (id === setId) n += 1;
  return n;
}

/**
 * mode: "folder" | "subfolders" | "account" | "remove"
 * "remove" clears this folder's own assignment and this account's assignment
 * only when the caller asks; here it clears the folder assignment. Account
 * removal is mode "remove-account".
 */
export function assignSet(store, folder, setId, mode) {
  const next = normalizeStore(store);
  if (!folder || !folder.id) return next;
  if (mode === "remove") {
    delete next.folders[folder.id];
    return next;
  }
  if (mode === "remove-account") {
    const accountId = folder.accountId || splitFolderId(folder.id)?.accountId;
    if (accountId) delete next.accounts[accountId];
    return next;
  }
  if (!findSet(next, setId)) return next;
  if (mode === "account") {
    const accountId = folder.accountId || splitFolderId(folder.id)?.accountId;
    if (accountId) next.accounts[accountId] = setId;
    return next;
  }
  next.folders[folder.id] = {
    setId,
    includeSubfolders: mode === "subfolders",
  };
  return next;
}

function isDescendantId(key, parentId) {
  if (key === parentId) return true;
  if (parentId.endsWith("/")) return key.startsWith(parentId);
  return key.startsWith(parentId + "/");
}

/**
 * Remap folder assignment keys after rename or move.
 * originalFolder / renamedFolder are MailExtension folder objects.
 */
export function remapFolderIds(store, oldId, newId) {
  const next = normalizeStore(store);
  if (!oldId || !newId || oldId === newId) return next;
  const moved = {};
  for (const [key, asg] of Object.entries(next.folders)) {
    if (!isDescendantId(key, oldId)) continue;
    const suffix = key.slice(oldId.length);
    moved[newId + suffix] = asg;
    delete next.folders[key];
  }
  Object.assign(next.folders, moved);
  return next;
}

export function dropFolderIds(store, folderId) {
  const next = normalizeStore(store);
  if (!folderId) return next;
  for (const key of Object.keys(next.folders)) {
    if (isDescendantId(key, folderId)) delete next.folders[key];
  }
  return next;
}

/** Record a dragged width into the active set. */
export function captureDragIntoSet(store, setId, columnId, width) {
  const next = normalizeStore(store);
  const set = findSet(next, setId);
  const px = Math.round(Number(width));
  if (!set || !columnId || !Number.isFinite(px) || px <= 0) return next;
  set.widths[columnId] = px;
  return next;
}

/**
 * Snapshot of currently displayed widths for "Save current as new set".
 * Visible columns are stored explicitly: fixed px, or null when auto.
 */
export function snapshotVisibleWidths(columns, effectiveMap) {
  const widths = {};
  for (const col of columns || []) {
    widths[col.id] = effectiveMap.has(col.id) ? effectiveMap.get(col.id) : null;
  }
  return widths;
}
