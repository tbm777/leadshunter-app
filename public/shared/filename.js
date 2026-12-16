// Export file names: a readable default, and a typed name made safe for Windows, macOS and Linux.

export const APP_NAME = 'LeadsHunter';
export const MAX_NAME = 120;
const EXTS = /\.(csv|xlsx|xls|tsv|txt)$/i;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;   // Windows won't save these names

// "LeadsHunter - Law Firms in Texas - 2026-12-16". `what` says which leads; falls back to "All leads".
export function defaultExportName(what, day) {
  const w = safeFileName(what) || 'All leads';
  return safeFileName(`${APP_NAME} - ${w} - ${day}`);
}

// What the person typed, made safe: no characters that break a file name, no extension (the format adds it),
// no leading/trailing dots or spaces, at most MAX_NAME characters. Empty when nothing usable is left.
export function safeFileName(s) {
  let v = String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 3 && EXTS.test(v); i++) v = v.replace(EXTS, '').trim();
  v = v.slice(0, MAX_NAME).replace(/^[.\s-]+|[.\s]+$/g, '');
  if (RESERVED.test(v)) v += '_';
  return v;
}

// The name used for the download: the typed one if anything usable is left, otherwise the default.
export function exportFileName(typed, fallback, ext) {
  return (safeFileName(typed) || safeFileName(fallback) || APP_NAME) + '.' + ext;
}
