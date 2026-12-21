'use strict';
// RESULT.md §6 normalized model for Gentle Shell sessions and dialogs. Bot vs session identity is not
// available from the GS web payloads (/api/events, /api/session): it is never invented here.
const path = require('node:path');
const DIALOG_METHODS = ['select', 'confirm', 'input', 'editor'];
const WIRE_NAME = /^[A-Za-z0-9._ -]{1,64}$/;
const ALLOW_RE = /^(allow\b|permitir\b|aprobar\b)/i;
const DENY_RE = /^(deny\b|denegar\b|rechazar\b|no$)/i;
const str = value => (typeof value === 'string' ? value : null);

// source `record.rs` UiMethod::is_dialog: fire-and-forget notify/setStatus/... are not dialogs.
const isDialog = record => record !== null && typeof record === 'object' && record.type === 'extension_ui_request' &&
  DIALOG_METHODS.includes(record.method) && typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 128;

function projectNameOf(title, cwd) {
  if (typeof title === 'string' && title.trim() === title && WIRE_NAME.test(title)) return title;
  if (typeof cwd === 'string' && cwd.length > 0) {
    const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
    const clean = base.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 64).trim();
    if (clean.length > 0) return clean;
  }
  return null;
}

function normalizeSession(machine, raw) {
  const title = str(raw.title), cwd = str(raw.cwd);
  return {
    machine: machine.id, machineName: str(machine.name), session: raw.id, title, cwd,
    projectName: projectNameOf(title, cwd), state: str(raw.state),
    since: Number.isSafeInteger(raw.since) ? raw.since : null,
  };
}

// confirm => "confirm"; select carrying Allow/Deny labels (GS guarded-command permission) => "permission".
function kindOf(method, options) {
  if (method === 'confirm') return 'confirm';
  if (method === 'select' && options.some(option => DENY_RE.test(option.trim())) &&
      options.some(option => ALLOW_RE.test(option.trim()))) return 'permission';
  return method;
}

function normalizeQuestion(session, raw) {
  const method = raw.method;
  const options = method === 'select' && Array.isArray(raw.options) ? raw.options.filter(option => typeof option === 'string') : [];
  const title = str(raw.title) ?? str(raw.message) ?? '';
  return {
    id: raw.id, machine: session.machine, session: session.session,
    projectName: session.projectName, cwd: session.cwd,
    kind: kindOf(method, options), method, title, options,
    message: str(raw.message),
    timeout: Number.isSafeInteger(raw.timeout) && raw.timeout > 0 ? raw.timeout : null,
  };
}

// The folder the island may open in Gentle Shell Desktop (T7): only the LOCAL machine's folder, absolute, bounded and
// without control characters (the same rule the island receiver enforces on the optional QP/1 `cwd` field).
const wireCwd = (machine, cwd) => (machine === 'this' && typeof cwd === 'string' && cwd.length > 0 && Buffer.byteLength(cwd) <= 2048 &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(cwd) && path.isAbsolute(cwd) ? cwd : null);

module.exports = { isDialog, normalizeSession, normalizeQuestion, projectNameOf, wireCwd };
