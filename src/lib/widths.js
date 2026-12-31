/**
 * Pure helpers for Thunderbird/Betterbird xulstore column width strings.
 * Format stored at chrome://messenger/content/messenger.xhtml -> columns -> widths:
 *   "dateCol:132,correspondentCol:152,receivedCol:130"
 */

export const MIN_WIDTH_PX = 20;
export const MAX_WIDTH_PX = 4000;

/**
 * Parse a xulstore widths string into an ordered Map<colId, widthPx>.
 * Duplicate keys keep the last valid value, matching restoreColumnsWidths().
 */
export function parseWidthsString(raw) {
  const map = new Map();
  if (typeof raw !== "string" || raw.trim() === "") {
    return map;
  }
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(":");
    if (sep <= 0) continue;
    const colId = trimmed.slice(0, sep).trim();
    const px = Number(trimmed.slice(sep + 1).trim());
    if (!colId || !Number.isFinite(px) || px <= 0) continue;
    map.set(colId, Math.round(px));
  }
  return map;
}

/**
 * Serialize a Map<colId, widthPx> (or [colId, widthPx][] iterable) into xulstore format.
 */
export function serializeWidthsMap(entries) {
  const parts = [];
  for (const [colId, rawPx] of entries) {
    if (typeof colId !== "string" || !colId.trim()) continue;
    const px = Math.round(Number(rawPx));
    if (!Number.isFinite(px) || px <= 0) continue;
    parts.push(`${colId.trim()}:${px}`);
  }
  return parts.join(",");
}

/**
 * Validate a user-entered pixel width.
 * Returns { valid: true, value: number } or { valid: false, error: string }.
 */
export function validateWidthInput(rawValue) {
  if (rawValue === "" || rawValue === null || rawValue === undefined) {
    return { valid: false, error: "Width is required when Set width is checked." };
  }
  const num = Number(rawValue);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { valid: false, error: "Width must be a whole number of pixels." };
  }
  if (num < MIN_WIDTH_PX || num > MAX_WIDTH_PX) {
    return {
      valid: false,
      error: `Width must be between ${MIN_WIDTH_PX} and ${MAX_WIDTH_PX} px.`,
    };
  }
  return { valid: true, value: num };
}

/**
 * Merge edits for visible columns into the existing global widths string.
 * Columns not present in `edits` (hidden in the current folder) are preserved untouched.
 *
 * @param {string} existingRaw
 * @param {Array<{ id: string, fixed: boolean, width?: number }>} edits
 * @returns {{ widthsString: string, changed: boolean, applied: string[], removed: string[] }}
 */
export function mergeColumnEdits(existingRaw, edits) {
  const map = parseWidthsString(existingRaw);
  const before = serializeWidthsMap(map);
  const applied = [];
  const removed = [];

  for (const edit of edits) {
    if (!edit || typeof edit.id !== "string" || !edit.id.trim()) continue;
    const id = edit.id.trim();
    if (edit.fixed) {
      const check = validateWidthInput(edit.width);
      if (!check.valid) {
        throw new Error(`Invalid width for ${id}: ${check.error}`);
      }
      map.set(id, check.value);
      applied.push(id);
    } else {
      if (map.delete(id)) {
        removed.push(id);
      }
    }
  }

  const widthsString = serializeWidthsMap(map);
  return {
    widthsString,
    changed: widthsString !== before,
    applied,
    removed,
  };
}

/**
 * Build edits that uncheck every given visible column (auto-size).
 */
export function buildResetVisibleEdits(columns) {
  return columns.map((col) => ({
    id: col.id,
    fixed: false,
  }));
}
