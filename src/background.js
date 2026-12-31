/**
 * TB_ColWidth background: keep named width sets in storage.local in sync with
 * the experiment, follow displayed-folder changes, and remap assignments when
 * folders are renamed, moved, or deleted.
 * Runs at extension startup.
 */
import {
  SETS_STORAGE_KEY,
  normalizeStore,
  captureDragIntoSet,
  remapFolderIds,
  dropFolderIds,
} from "./lib/sets.js";

async function loadStore() {
  const stored = await browser.storage.local.get(SETS_STORAGE_KEY);
  return normalizeStore(stored?.[SETS_STORAGE_KEY]);
}

async function saveStore(store) {
  await browser.storage.local.set({ [SETS_STORAGE_KEY]: store });
}

async function pushConfig() {
  const store = await loadStore();
  await browser.colWidth.setConfig(store);
  return store;
}

async function refreshDisplayed() {
  // Touch mailTabs so folder identity comes from the standard API when available.
  // The experiment still reads gFolder, which stays in sync with the displayed folder.
  try {
    await browser.mailTabs.getCurrent();
  } catch (_) {
    // No current mail tab.
  }
  await browser.colWidth.refresh();
}

browser.runtime.onStartup.addListener(() => {
  pushConfig().catch(() => {});
});
browser.runtime.onInstalled.addListener(() => {
  pushConfig().catch(() => {});
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[SETS_STORAGE_KEY]) return;
  const store = normalizeStore(changes[SETS_STORAGE_KEY].newValue);
  browser.colWidth.setConfig(store).catch(() => {});
});

if (browser.mailTabs?.onDisplayedFolderChanged) {
  browser.mailTabs.onDisplayedFolderChanged.addListener(() => {
    refreshDisplayed().catch(() => {});
  });
}

if (browser.colWidth?.onSetDrag) {
  browser.colWidth.onSetDrag.addListener(async (info) => {
    if (!info?.setId || !info?.columnId) return;
    const store = await loadStore();
    const next = captureDragIntoSet(store, info.setId, info.columnId, info.width);
    await saveStore(next);
  });
}

async function remap(originalFolder, nextFolder) {
  if (!originalFolder?.id || !nextFolder?.id) return;
  const store = await loadStore();
  const next = remapFolderIds(store, originalFolder.id, nextFolder.id);
  await saveStore(next);
}

if (browser.folders?.onRenamed) {
  browser.folders.onRenamed.addListener((originalFolder, renamedFolder) => {
    remap(originalFolder, renamedFolder).catch(() => {});
  });
}
if (browser.folders?.onMoved) {
  browser.folders.onMoved.addListener((originalFolder, movedFolder) => {
    remap(originalFolder, movedFolder).catch(() => {});
  });
}
if (browser.folders?.onDeleted) {
  browser.folders.onDeleted.addListener(async (deletedFolder) => {
    if (!deletedFolder?.id) return;
    const store = await loadStore();
    await saveStore(dropFolderIds(store, deletedFolder.id));
  });
}

pushConfig().catch(() => {});
