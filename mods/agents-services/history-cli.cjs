// Local, read-only bridge from Herdr's exec() to Codex's stdio protocol.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const SESSION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const clean = (value) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 180) : '';

function readCodex(child, ready) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    let requestId = 0;
    let receive;
    let done = false;
    const timer = setTimeout(() => finish(new Error('Codex read timed out.')), 12000);

    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(result);
    }

    const send = (request) => child.stdin.write(`${JSON.stringify(request)}\n`);
    const request = (method, params, callback) => {
      receive = callback;
      send({ method, id: ++requestId, params });
    };

    child.on('error', () => finish(new Error('Could not start Codex.')));
    child.on('exit', () => finish(new Error('Codex closed before returning data.')));
    child.stdin.on('error', () => finish(new Error('Could not communicate with Codex.')));
    lines.on('line', (line) => {
      if (done) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply?.id !== requestId) return;
      if (reply.error) return finish(new Error('Codex could not read the requested data.'));
      try { receive(reply.result); } catch (error) { finish(error); }
    });
    request('initialize', { clientInfo: { name: 'herdr_codex_history', version: '1.0.0' } }, () => {
      send({ method: 'initialized' });
      ready(request, finish);
    });
  });
}

function listHistory(child, cursor = null) {
  return readCodex(child, (request, finish) => {
    const rows = new Map();
    const cursors = new Set(cursor ? [cursor] : []);
    let pages = 0;
    const page = () => request('thread/list', {
      cursor, limit: 100, sortKey: 'updated_at', sortDirection: 'desc', archived: false, currentAccountOnly: true,
    }, (result) => {
      if (!Array.isArray(result?.data)) return finish(new Error('Unrecognized Codex history response.'));
      for (const entry of result.data) {
        if (typeof entry?.id !== 'string' || !SESSION_ID.test(entry.id) || rows.has(entry.id)) continue;
        if (typeof entry.cwd !== 'string' || !entry.cwd.startsWith('/') || entry.cwd.includes('\0')) continue;
        rows.set(entry.id, {
          id: entry.id, cwd: entry.cwd, title: clean(entry.name) || clean(entry.preview) || 'Untitled session',
          updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        });
      }
      const next = result.nextCursor;
      if (typeof next !== 'string' || !next || cursors.has(next)) return finish(null, { rows: [...rows.values()], nextCursor: null });
      if (++pages >= 4) return finish(null, { rows: [...rows.values()], nextCursor: next });
      cursors.add(next);
      cursor = next;
      page();
    });
    page();
  });
}

function readMessages(child, threadId) {
  return readCodex(child, (request, finish) => {
    request('thread/turns/list', { threadId, limit: 10, sortDirection: 'desc', itemsView: 'full' }, (result) => {
      if (!Array.isArray(result?.data)) return finish(new Error('Unrecognized Codex messages response.'));
      const turns = result.data.toReversed().map((turn) => {
        const messages = [];
        for (const item of turn.items ?? []) {
          let text, role;
          if (item.type === 'agentMessage') {
            text = item.text;
            role = 'Agent';
          } else if (item.type === 'userMessage') {
            let images = 0;
            text = (item.content ?? []).flatMap((part) => {
              if (part.type === 'text') return [part.text];
              if (part.type === 'image' || part.type === 'localImage') return ['[Image #' + ++images + ']'];
              return [];
            }).join('\n');
            role = 'User';
          }
          if (typeof text === 'string' && text.trim()) messages.push({ id: item.id, role, text, phase: item.phase });
        }
        return { id: turn.id, durationMs: turn.durationMs, completedAt: turn.completedAt, messages };
      });
      const running = result.data.length ? result.data[0].status === 'inProgress' : null;
      finish(null, { turns, running, hasMore: Boolean(result.nextCursor) });
    });
  });
}

if (require.main === module) {
  const [mode, threadId] = process.argv.slice(2);
  if (mode === '--messages' && !SESSION_ID.test(threadId ?? '')) {
    process.stderr.write('Invalid Codex session id.\n');
    process.exit(1);
  }
  const child = spawn('codex', ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = mode === '--messages' ? readMessages(child, threadId) : listHistory(child, mode);
  pending.then(
    (result) => process.stdout.write(JSON.stringify(result)),
    (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
  );
}

module.exports = { listHistory, readMessages };
