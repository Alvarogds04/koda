'use strict';
// Minimal QP/1 island receiver mirroring apps/desktop-harness/test/fake-receiver.cjs (own copy; no cross-app require).
// The socket lives in an excluded `.test-*` dir inside this package because the island endpoint checks refuse a
// world-writable directory chain like /tmp; the test removes it in teardown.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { EventEmitter } = require('node:events');

async function fakeReceiver(t, { refuseQuestions = false, cwdCapability = true, dropReady = 0 } = {}) {
  const grantsCwd = frame => cwdCapability && frame.cwd === 1;
  const runtime = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), '.test-'));
  fs.chmodSync(runtime, 0o700);
  const directory = fs.mkdtempSync(path.join(runtime, 'p-'));
  fs.chmodSync(directory, 0o700);
  const endpoint = path.join(directory, 's');
  const clients = new Set(), frames = [], rawFrames = [], events = new EventEmitter();
  const server = net.createServer(socket => {
    clients.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => clients.delete(socket));
    let bytes = '';
    socket.on('data', chunk => {
      bytes += chunk.toString('utf8');
      let end;
      while ((end = bytes.indexOf('\n')) >= 0) {
        const raw = bytes.slice(0, end); rawFrames.push(raw + '\n');
        bytes = bytes.slice(end + 1);
        const frame = JSON.parse(raw);
        // A baseline (pre-T7) receiver refuses any frame carrying the unknown `cwd` key and closes the socket.
        if (!cwdCapability && Object.hasOwn(frame, 'cwd')) return socket.destroy();
        frames.push(frame); events.emit('frame', frame);
        if (frame.type === 'hello') {
          const ready = grantsCwd(frame) ? '{"v":1,"type":"ready","cwd":true}\n' : '{"v":1,"type":"ready"}\n';
          if (dropReady > 0) { dropReady -= 1; socket.write(ready, () => socket.destroy()); return; }
          socket.write(ready);
        }
        if (frame.type === 'questions_hello') {
          if (refuseQuestions) { socket.destroy(); return; }
          socket.write(JSON.stringify({ v: 1, type: 'questions_ready', questionVersion: 1, ...(grantsCwd(frame) ? { cwd: true } : {}) }) + '\n');
        }
      }
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint, resolve); });
  fs.chmodSync(endpoint, 0o600);
  t.after(async () => {
    for (const client of clients) client.destroy();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(runtime, { recursive: true, force: true });
  });
  function next(type) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { events.off('frame', handler); reject(new Error('No frame: ' + type)); }, 1500);
      function handler(frame) {
        if (frame.type !== type) return;
        clearTimeout(timer); events.off('frame', handler); resolve(frame);
      }
      events.on('frame', handler);
    });
  }
  const write = value => { for (const client of clients) client.write(JSON.stringify(value) + '\n'); };
  return {
    runtime, endpoint, clients, frames, rawFrames, next,
    count: type => frames.filter(frame => frame.type === type).length,
    answer: (q, answer, over = {}) => write({ v: 1, type: 'answer', questionVersion: 1, project: q.project,
      sessionId: q.sessionId, at: Date.now(), id: q.id, source: 'human', answer, ...over }),
    closed: (q, reason, source = 'system') => write({ v: 1, type: 'question_closed', questionVersion: 1,
      project: q.project, sessionId: q.sessionId, at: Date.now(), id: q.id, source, reason }),
  };
}
module.exports = { fakeReceiver };
