'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isDialog, normalizeQuestion, normalizeSession, projectNameOf, wireCwd } = require('../src/normalize.cjs');

const SESSION = { machine: 'this', machineName: 'alvaro-ai', session: '6ccc4a5fe9c9a3d4', title: 'workspace', cwd: '/work/workspace', projectName: 'workspace' };
const dialog = (method, extra = {}) => ({ type: 'extension_ui_request', id: 'q-1', method, title: 'T', ...extra });

test('isDialog accepts only extension_ui_request select/confirm/input/editor records with a usable id', () => {
  for (const method of ['select', 'confirm', 'input', 'editor']) assert.equal(isDialog(dialog(method)), true, method);
  for (const bad of [{ ...dialog('select'), method: 'notify' }, { ...dialog('select'), method: 'setStatus' }, { ...dialog('input'), method: undefined },
    { ...dialog('input'), id: '' }, { ...dialog('input'), id: 7 }, { ...dialog('input'), type: 'message' }, null, 'x', []]) assert.equal(isDialog(bad), false, JSON.stringify(bad));
});

test('normalizeQuestion maps kind, options, timeout from RESULT §6 and never invents a bot identity', () => {
  const select = normalizeQuestion(SESSION, dialog('select', { id: 'q-1', method: 'select', title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'] }));
  assert.deepEqual(select, { id: 'q-1', machine: 'this', session: '6ccc4a5fe9c9a3d4', projectName: 'workspace', cwd: '/work/workspace',
    kind: 'select', method: 'select', title: 'Choose a color', options: ['Alpha', 'Beta', 'Gamma'], message: null, timeout: null });
  const permissionSelect = normalizeQuestion(SESSION, dialog('select', { id: 'q-2', title: 'Run?', options: ['Allow once', 'Allow for this session', 'Always allow', 'Deny'] }));
  assert.equal(permissionSelect.kind, 'permission'); assert.equal(permissionSelect.method, 'select');
  const confirm = normalizeQuestion(SESSION, dialog('confirm', { id: 'q-3', title: 'Allow access outside the session worktree?', message: 'cwd /tmp', timeout: 2000 }));
  assert.equal(confirm.kind, 'confirm'); assert.equal(confirm.method, 'confirm'); assert.equal(confirm.message, 'cwd /tmp'); assert.equal(confirm.timeout, 2000);
  assert.deepEqual(confirm.options, []);
  const input = normalizeQuestion(SESSION, dialog('input', { id: 'q-4', title: 'Your name', placeholder: 'Ada' }));
  assert.equal(input.kind, 'input'); assert.deepEqual(input.options, []);
  const editor = normalizeQuestion(SESSION, dialog('editor', { id: 'q-5', title: 'Edit text', prefill: 'x' }));
  assert.equal(editor.kind, 'editor');
  assert.equal(normalizeQuestion(SESSION, dialog('select', { id: 'q-6', title: 'Odd', options: [1, 'Yes', 'No', 'Deny', 'Allow'] })).options.length, 4);
  assert.equal('bot' in select, false);
});

test('wireCwd carries only the local machine absolute folder, bounded and without control characters', () => {
  assert.equal(wireCwd('this', '/work/workspace'), '/work/workspace');
  for (const [machine, cwd] of [['other', '/work/workspace'], ['this', 'work/workspace'], ['this', ''], ['this', null],
    ['this', '/w/a\nb'], ['this', '/w/a\u001bb'], ['this', '/w/a\u007fb'], ['this', `/${'a'.repeat(2048)}`],
    ['this', `/${'é'.repeat(1100)}`]]) {
    assert.equal(wireCwd(machine, cwd), null, `${machine} ${JSON.stringify(cwd)}`);
  }
  assert.equal(wireCwd('this', `/${'é'.repeat(1023)}`), `/${'é'.repeat(1023)}`, 'bounded in UTF-8 bytes, not code units');
});

test('normalizeSession keeps raw identifiers and derives a bounded projectName', () => {
  assert.deepEqual(normalizeSession({ id: 'this', name: 'alvaro-ai' }, { id: '6ccc4a5fe9c9a3d4', title: 'workspace', cwd: '/w/workspace', state: 'waiting', since: 12 }),
    { machine: 'this', machineName: 'alvaro-ai', session: '6ccc4a5fe9c9a3d4', title: 'workspace', cwd: '/w/workspace', projectName: 'workspace', state: 'waiting', since: 12 });
  assert.equal(normalizeSession({ id: 'm2' }, { id: 's2', title: 'bad/name\n', cwd: '/x/a b?c', state: 'idle' }).projectName, 'a b_c');
  assert.equal(projectNameOf('workspace', '/x/y'), 'workspace');
  assert.equal(projectNameOf(undefined, undefined), null);
  assert.equal(normalizeSession({ id: 'm2' }, { id: 's2', state: 'idle' }).machineName, null);
});
