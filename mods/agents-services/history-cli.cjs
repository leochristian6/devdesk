// Bridge from Herdr's exec() to Codex, Claude Code, and Antigravity subagent protocols.
const { spawn } = require('node:child_process');
const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, join } = require('node:path');
const { createInterface } = require('node:readline');
const { DatabaseSync } = require('node:sqlite');

const SESSION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const clean = (value) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, 180) : '';

function truncateText(value, max = 12000) {
  if (typeof value !== 'string') return '';
  if (value.length <= max) return value;
  return value.slice(0, max) + '\n… (truncated)';
}

function previewJson(value, max = 2000) {
  if (value == null) return '';
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    return truncateText(text, max);
  } catch {
    return '';
  }
}

function previewMcpResult(result, max = 4000) {
  if (!result) return '';
  if (Array.isArray(result.content)) {
    const parts = result.content.map((c) => {
      if (c?.type === 'text' && typeof c.text === 'string') return c.text;
      return previewJson(c, max);
    }).filter(Boolean);
    if (parts.length) return truncateText(parts.join('\n'), max);
  }
  return previewJson(result.structuredContent ?? result, max);
}

function previewDynamicResult(contentItems, max = 4000) {
  if (!Array.isArray(contentItems)) return '';
  const parts = contentItems.map((c) => {
    if (c?.type === 'inputText' && typeof c.text === 'string') return c.text;
    return previewJson(c, max);
  }).filter(Boolean);
  return truncateText(parts.join('\n'), max);
}

function readCodex(child, ready, options = {}) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    let requestId = 0;
    let receive;
    let notifyHandler = null;
    let done = false;
    const timeoutMs = options.timeoutMs ?? 12000;
    const timer = setTimeout(() => finish(new Error('Codex request timed out.')), timeoutMs);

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
    const onNotification = (handler) => { notifyHandler = handler; };

    child.on('error', () => finish(new Error('Could not start Codex.')));
    child.on('exit', () => finish(new Error('Codex closed before returning data.')));
    child.stdin.on('error', () => finish(new Error('Could not communicate with Codex.')));
    lines.on('line', (line) => {
      if (done) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply?.method && reply.id == null) {
        if (notifyHandler) {
          try { notifyHandler(reply.method, reply.params); } catch (error) { finish(error); }
        }
        return;
      }
      if (reply?.id !== requestId) return;
      if (reply.error) return finish(new Error(reply.error?.message || 'Codex could not complete the request.'));
      try { receive(reply.result); } catch (error) { finish(error); }
    });
    request('initialize', { clientInfo: { name: 'herdr_codex_history', version: '1.0.0' } }, () => {
      send({ method: 'initialized' });
      ready(request, finish, onNotification);
    });
  });
}

function codexHistory(child, cursor = null) {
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
          id: entry.id, sessionId: entry.id, provider: 'codex',
          cwd: entry.cwd, title: clean(entry.name) || clean(entry.preview) || 'Untitled session',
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

const PROVIDERS = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', opencode: 'OpenCode' };

const titleOf = (text, fallback) => {
  const title = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 80) : fallback;
};

const decode = (value) => {
  try { return decodeURIComponent(value); } catch { return value; }
};

// Claude Code writes one jsonl per session under a folder named after its cwd.
// The title is the first prompt; cwd rides on the message entries.
function claudeHistory() {
  const root = join(homedir(), '.claude', 'projects');
  let folders = [];
  try { folders = readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const rows = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || folder.name === 'memory') continue;
    const dir = join(root, folder.name);
    let files = [];
    try { files = readdirSync(dir).filter((name) => name.endsWith('.jsonl')); } catch { continue; }
    for (const file of files) {
      const id = basename(file, '.jsonl');
      if (!SESSION_ID.test(id)) continue;
      const path = join(dir, file);
      let raw;
      try { raw = readFileSync(path, 'utf8'); } catch { continue; }
      let title = null;
      let cwd = null;
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        if (!cwd && typeof entry.cwd === 'string' && entry.cwd.startsWith('/')) cwd = entry.cwd;
        if (title || entry.isMeta || entry.type !== 'user') continue;
        const content = entry.message?.content;
        const text = typeof content === 'string' ? content
          : Array.isArray(content) ? content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join(' ') : '';
        if (!text.trim() || text.trimStart().startsWith('<')) continue;
        title = titleOf(text, null);
      }
      let updatedAt = 0;
      try { updatedAt = Math.round(statSync(path).mtimeMs / 1000); } catch {}
      rows.push({ id: `claude:${id}`, sessionId: id, provider: 'claude', cwd, title: title || titleOf(null, `Claude session ${id.slice(0, 8)}`), updatedAt });
    }
  }
  return rows;
}

// Antigravity keeps transcripts in brain/<id>; the conversation db holds the
// workspace as a file:// URI. Trailing protobuf bytes can stick to the string,
// so trim until the path exists.
function agyWorkspace(id) {
  const path = join(homedir(), '.gemini', 'antigravity-cli', 'conversations', `${id}.db`);
  if (!existsSync(path)) return null;
  let db;
  try { db = new DatabaseSync(path, { readOnly: true }); } catch { return null; }
  try {
    const row = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
    if (!row?.data) return null;
    const text = Buffer.from(row.data).toString('utf8');
    const match = /file:\/\/([^\s"\\\u0000-\u001f]+)/.exec(text);
    if (!match) return null;
    let candidate = decode('/' + match[1].replace(/^\/+/, ''));
    for (let i = 0; i < 4 && candidate; i++) {
      if (existsSync(candidate)) return candidate;
      candidate = candidate.slice(0, -1);
    }
  } catch {} finally { db.close(); }
  return null;
}

function agyHistory() {
  const brain = join(process.env.AGY_HOME || join(homedir(), '.gemini', 'antigravity-cli'), 'brain');
  let folders = [];
  try { folders = readdirSync(brain, { withFileTypes: true }); } catch { return []; }
  const rows = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !SESSION_ID.test(folder.name)) continue;
    const transcript = join(brain, folder.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(transcript)) continue;
    let raw;
    try { raw = readFileSync(transcript, 'utf8'); } catch { continue; }
    let title = null;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.type === 'USER_INPUT' && typeof entry.content === 'string') {
        const match = /<USER_REQUEST>\s*([\s\S]*?)<\/USER_REQUEST>/.exec(entry.content);
        title = titleOf(match?.[1] ?? entry.content, null);
        if (title) break;
      } else if (!title && entry.type === 'SYSTEM_MESSAGE' && typeof entry.content === 'string') {
        const match = /content=([^\n]+)/.exec(entry.content);
        title = titleOf(match?.[1], null);
      }
    }
    let updatedAt = 0;
    try { updatedAt = Math.round(statSync(transcript).mtimeMs / 1000); } catch {}
    rows.push({
      id: `agy:${folder.name}`, sessionId: folder.name, provider: 'antigravity',
      cwd: agyWorkspace(folder.name), title: title || titleOf(null, `Antigravity session ${folder.name.slice(0, 8)}`),
      updatedAt,
    });
  }
  return rows;
}

// opencode-ai installs under whichever node prefix the user ran; PATH here is
// the app's, so resolve the binary once and let the view reuse it.
function opencodeCommand() {
  if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
  const home = homedir();
  const candidates = [
    join(home, '.local', 'bin', 'opencode'),
    '/opt/homebrew/bin/opencode',
    '/usr/local/bin/opencode',
    join(home, '.bun', 'bin', 'opencode'),
  ];
  for (const root of [join(home, '.nvm', 'versions', 'node'), join(home, 'Library', 'Application Support', 'Herd', 'config', 'nvm', 'versions', 'node')]) {
    try { for (const version of readdirSync(root)) candidates.push(join(root, version, 'bin', 'opencode')); } catch {}
  }
  return candidates.find((path) => existsSync(path)) || 'opencode';
}

function opencodeHistory() {
  const path = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');
  if (!existsSync(path)) return [];
  let db;
  try { db = new DatabaseSync(path, { readOnly: true }); } catch { return []; }
  try {
    const command = opencodeCommand();
    return db.prepare('SELECT id, title, directory, time_updated AS updatedAt FROM session WHERE time_archived IS NULL ORDER BY time_updated DESC').all()
      .filter((session) => typeof session.id === 'string' && typeof session.directory === 'string')
      .map((session) => ({
        id: `opencode:${session.id}`, sessionId: session.id, provider: 'opencode',
        cwd: session.directory, command,
        title: titleOf(session.title, `OpenCode session ${session.id.slice(-6)}`),
        updatedAt: Math.round((session.updatedAt || 0) / 1000),
      }));
  } catch { return []; } finally { db.close(); }
}

// Local providers are cheap to scan; Codex pages over its app server. A missing
// Codex still leaves the other providers' history usable.
async function listHistory(child, cursor = null) {
  const local = [];
  for (const scan of [claudeHistory, agyHistory, opencodeHistory]) {
    try { local.push(...scan()); } catch {}
  }
  let codex = { rows: [], nextCursor: null };
  try { codex = await codexHistory(child, cursor); } catch {}
  return { rows: [...local, ...codex.rows], nextCursor: codex.nextCursor };
}

function formatItem(item) {
  if (!item || typeof item !== 'object') return null;
  switch (item.type) {
    case 'agentMessage': {
      if (typeof item.text !== 'string' || !item.text.trim()) return null;
      return { id: item.id, type: 'agentMessage', role: 'Agent', text: item.text, phase: item.phase };
    }
    case 'userMessage': {
      let images = 0;
      const text = (item.content ?? []).flatMap((part) => {
        if (part.type === 'text') return [part.text];
        if (part.type === 'image' || part.type === 'localImage') return ['[Image #' + ++images + ']'];
        return [];
      }).join('\n');
      if (!text.trim()) return null;
      return { id: item.id, type: 'userMessage', role: 'User', text };
    }
    case 'reasoning': {
      const summary = Array.isArray(item.summary) ? item.summary.filter((s) => typeof s === 'string' && s.trim()) : [];
      const content = Array.isArray(item.content) ? item.content.filter((s) => typeof s === 'string' && s.trim()) : [];
      if (!summary.length && !content.length) return null;
      return { id: item.id, type: 'reasoning', summary, content };
    }
    case 'commandExecution': {
      return {
        id: item.id,
        type: 'commandExecution',
        command: item.command || '',
        cwd: item.cwd || '',
        status: item.status || 'completed',
        exitCode: Number.isInteger(item.exitCode) ? item.exitCode : null,
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
        output: truncateText(item.aggregatedOutput ?? '', 12000),
      };
    }
    case 'fileChange': {
      const changes = (item.changes ?? []).map((change) => ({
        path: change.path || '',
        kind: typeof change.kind === 'string' ? change.kind : (change.kind?.type || 'update'),
        movePath: change.kind?.move_path || null,
        diff: truncateText(change.diff ?? '', 20000),
      }));
      if (!changes.length) return null;
      return { id: item.id, type: 'fileChange', status: item.status || 'completed', changes };
    }
    case 'mcpToolCall': {
      return {
        id: item.id,
        type: 'mcpToolCall',
        server: item.server || '',
        tool: item.tool || '',
        status: item.status || 'completed',
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
        args: previewJson(item.arguments, 2000),
        result: previewMcpResult(item.result, 4000),
        error: item.error?.message || null,
      };
    }
    case 'dynamicToolCall': {
      return {
        id: item.id,
        type: 'dynamicToolCall',
        tool: item.tool || '',
        status: item.status || 'completed',
        durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
        success: item.success ?? null,
        args: previewJson(item.arguments, 2000),
        output: previewDynamicResult(item.contentItems, 4000),
      };
    }
    case 'collabAgentToolCall': {
      return {
        id: item.id,
        type: 'collabAgentToolCall',
        tool: item.tool || '',
        status: item.status || 'completed',
        prompt: truncateText(item.prompt ?? '', 1000),
        receiverThreadIds: Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [],
        agentsStates: item.agentsStates ?? null,
      };
    }
    case 'webSearch': {
      return { id: item.id, type: 'webSearch', query: item.query || '' };
    }
    case 'plan': {
      if (typeof item.text !== 'string' || !item.text.trim()) return null;
      return { id: item.id, type: 'plan', text: item.text };
    }
    case 'imageView': {
      return { id: item.id, type: 'imageView', path: item.path || '' };
    }
    case 'enteredReviewMode':
    case 'exitedReviewMode': {
      return { id: item.id, type: item.type, review: item.review || '' };
    }
    case 'contextCompaction': {
      return { id: item.id, type: 'contextCompaction' };
    }
    default: {
      return { id: item.id, type: String(item.type || 'unknown'), raw: previewJson(item, 2000) };
    }
  }
}

function readMessages(child, threadId) {
  return readCodex(child, (request, finish) => {
    request('thread/turns/list', { threadId, limit: 25, sortDirection: 'desc', itemsView: 'full' }, (result) => {
      if (!Array.isArray(result?.data)) return finish(new Error('Unrecognized Codex messages response.'));
      const turns = result.data.toReversed().map((turn) => {
        const items = [];
        for (const raw of turn.items ?? []) {
          const formatted = formatItem(raw);
          if (formatted) items.push(formatted);
        }
        return {
          id: turn.id,
          status: turn.status,
          durationMs: turn.durationMs,
          completedAt: turn.completedAt,
          items,
        };
      });
      const running = result.data.length ? result.data[0].status === 'inProgress' : null;
      finish(null, { turns, running, hasMore: Boolean(result.nextCursor) });
    });
  });
}

function sendInstruction(child, threadId, text) {
  return readCodex(child, (request, finish, onNotification) => {
    let activeTurnId = null;
    onNotification((method, params) => {
      if (method === 'turn/completed') {
        const completedId = params?.turn?.id;
        if (!activeTurnId || !completedId || completedId === activeTurnId) {
          finish(null, { ok: true, turnId: completedId ?? activeTurnId, status: params?.turn?.status ?? 'completed' });
        }
      } else if (method === 'error' && params?.willRetry === false) {
        finish(new Error(params?.error?.message || 'Subagent turn failed.'));
      }
    });
    request('thread/resume', { threadId }, () => {
      request('turn/start', { threadId, input: [{ type: 'text', text }] }, (result) => {
        activeTurnId = result?.turn?.id ?? null;
      });
    });
  }, { timeoutMs: 590000 });
}

function buildSimpleDiff(oldStr, newStr) {
  const lines = [];
  if (typeof oldStr === 'string' && oldStr.length) {
    for (const l of oldStr.split('\n')) lines.push('-' + l);
  }
  if (typeof newStr === 'string' && newStr.length) {
    for (const l of newStr.split('\n')) lines.push('+' + l);
  }
  return truncateText(lines.join('\n'), 20000);
}

function readClaudeMessages(transcriptPath) {
  if (!transcriptPath || !transcriptPath.endsWith('.jsonl') || !existsSync(transcriptPath)) {
    throw new Error('Claude subagent transcript not found.');
  }
  const raw = readFileSync(transcriptPath, 'utf8');
  const turns = [];
  let currentTurn = null;
  const toolIndex = new Map();
  let seq = 0;

  const ensureTurn = () => {
    if (!currentTurn) {
      currentTurn = { id: `claude-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
      turns.push(currentTurn);
    }
    return currentTurn;
  };

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const msg = entry.message || entry;
    const content = msg?.content;

    if (entry.type === 'user') {
      if (typeof content === 'string' && content.trim()) {
        currentTurn = { id: entry.uuid || `claude-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
        turns.push(currentTurn);
        currentTurn.items.push({ id: `u-${++seq}`, type: 'userMessage', role: 'User', text: content });
      } else if (Array.isArray(content)) {
        const textParts = [];
        for (const part of content) {
          if (part?.type === 'tool_result' && part.tool_use_id && toolIndex.has(part.tool_use_id)) {
            const target = toolIndex.get(part.tool_use_id);
            const outText = typeof part.content === 'string'
              ? part.content
              : Array.isArray(part.content)
                ? part.content.map((c) => c?.text || previewJson(c, 2000)).filter(Boolean).join('\n')
                : previewJson(part.content, 4000);
            if (target.type === 'commandExecution') {
              target.output = truncateText(outText, 12000);
              target.status = part.is_error ? 'failed' : 'completed';
              target.exitCode = part.is_error ? 1 : 0;
            } else if (target.type === 'dynamicToolCall') {
              target.output = truncateText(outText, 4000);
              target.status = part.is_error ? 'failed' : 'completed';
            } else if (target.type === 'fileChange') {
              target.status = part.is_error ? 'failed' : 'completed';
            }
          } else if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
            textParts.push(part.text);
          }
        }
        if (textParts.length) {
          currentTurn = { id: entry.uuid || `claude-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
          turns.push(currentTurn);
          currentTurn.items.push({ id: `u-${++seq}`, type: 'userMessage', role: 'User', text: textParts.join('\n') });
        }
      }
    } else if (entry.type === 'assistant' && Array.isArray(content)) {
      const turn = ensureTurn();
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim()) {
          turn.items.push({ id: `r-${++seq}`, type: 'reasoning', summary: [part.thinking.split('\n')[0].slice(0, 120)], content: [truncateText(part.thinking, 6000)] });
        } else if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          turn.items.push({ id: `a-${++seq}`, type: 'agentMessage', role: 'Agent', text: part.text });
        } else if (part.type === 'tool_use') {
          const id = part.id || `t-${++seq}`;
          const name = part.name || 'tool';
          const input = part.input || {};
          let formatted;
          if (name === 'Bash') {
            formatted = { id, type: 'commandExecution', command: input.command || '', cwd: '', status: 'completed', exitCode: null, durationMs: null, output: '' };
          } else if (name === 'Edit' || name === 'MultiEdit' || name === 'Write') {
            const diff = name === 'Write'
              ? buildSimpleDiff('', input.content || '')
              : buildSimpleDiff(input.old_string || '', input.new_string || '');
            formatted = { id, type: 'fileChange', status: 'completed', changes: [{ path: input.file_path || '', kind: name === 'Write' ? 'add' : 'update', movePath: null, diff }] };
          } else if (name === 'WebSearch') {
            formatted = { id, type: 'webSearch', query: input.query || '' };
          } else {
            formatted = { id, type: 'dynamicToolCall', tool: name, status: 'completed', durationMs: null, success: null, args: previewJson(input, 2000), output: '' };
          }
          toolIndex.set(id, formatted);
          turn.items.push(formatted);
        }
      }
    }
  }

  let running = false;
  try {
    running = Date.now() - statSync(transcriptPath).mtimeMs < 5000;
  } catch {}
  return { turns: turns.slice(-25), running, hasMore: turns.length > 25 };
}

function unquoteArg(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v); } catch {}
  }
  return v;
}

function mapAgyToolCall(name, rawArgs, id) {
  const args = {};
  for (const [k, v] of Object.entries(rawArgs || {})) args[k] = unquoteArg(v);
  if (name === 'run_command') {
    return { id, type: 'commandExecution', command: args.CommandLine || '', cwd: '', status: 'completed', exitCode: null, durationMs: null, output: '' };
  }
  if (name === 'edit_file' || name === 'write_file') {
    const diff = name === 'write_file'
      ? buildSimpleDiff('', args.Content || '')
      : buildSimpleDiff(args.Target || '', args.Replacement || '');
    return { id, type: 'fileChange', status: 'completed', changes: [{ path: args.Path || '', kind: name === 'write_file' ? 'add' : 'update', movePath: null, diff }] };
  }
  if (name === 'search_web') {
    return { id, type: 'webSearch', query: args.query || '' };
  }
  if (name === 'invoke_subagent') {
    return { id, type: 'collabAgentToolCall', tool: args.Role || args.TypeName || 'invoke_subagent', status: 'completed', prompt: truncateText(args.Prompt || '', 1000), receiverThreadIds: [], agentsStates: null };
  }
  return { id, type: 'dynamicToolCall', tool: name, status: 'completed', durationMs: null, success: null, args: previewJson(args, 2000), output: '' };
}

function readAgyMessages(transcriptPath) {
  if (!transcriptPath || !transcriptPath.endsWith('.jsonl') || !existsSync(transcriptPath)) {
    throw new Error('Antigravity subagent transcript not found.');
  }
  const raw = readFileSync(transcriptPath, 'utf8');
  const turns = [];
  let currentTurn = null;
  const toolIndex = new Map();
  const pendingGenerics = [];
  let seq = 0;

  const ensureTurn = () => {
    if (!currentTurn) {
      currentTurn = { id: `agy-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
      turns.push(currentTurn);
    }
    return currentTurn;
  };

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }

    // Real Antigravity transcript.jsonl format (USER_INPUT / PLANNER_RESPONSE / GENERIC)
    if (entry.type === 'USER_INPUT') {
      const rawText = typeof entry.content === 'string' ? entry.content : '';
      const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(rawText);
      const text = (reqMatch ? reqMatch[1] : rawText).trim();
      if (text) {
        currentTurn = { id: `agy-turn-${entry.step_index ?? ++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
        turns.push(currentTurn);
        currentTurn.items.push({ id: `u-${++seq}`, type: 'userMessage', role: 'User', text });
      }
      continue;
    }

    if (entry.type === 'PLANNER_RESPONSE') {
      const turn = ensureTurn();
      if (typeof entry.thinking === 'string' && entry.thinking.trim()) {
        turn.items.push({ id: `r-${++seq}`, type: 'reasoning', summary: [entry.thinking.split('\n')[0].slice(0, 120)], content: [truncateText(entry.thinking, 6000)] });
      }
      if (Array.isArray(entry.tool_calls)) {
        for (const call of entry.tool_calls) {
          const name = call?.name || 'tool';
          const formatted = mapAgyToolCall(name, call?.args, `fc-${++seq}`);
          pendingGenerics.push(formatted);
          turn.items.push(formatted);
        }
      }
      if (typeof entry.content === 'string' && entry.content.trim()) {
        turn.items.push({ id: `a-${++seq}`, type: 'agentMessage', role: 'Agent', text: entry.content });
      }
      continue;
    }

    if (entry.type === 'GENERIC' && typeof entry.content === 'string') {
      const target = pendingGenerics.shift();
      if (target) {
        const out = truncateText(entry.content, 8000);
        target.output = out;
        if (target.type === 'commandExecution') {
          const codeMatch = /Command exited with code (\d+)/.exec(entry.content);
          if (codeMatch) {
            target.exitCode = Number(codeMatch[1]);
            target.status = target.exitCode === 0 ? 'completed' : 'failed';
          }
        }
      }
      continue;
    }

    // Legacy / generic { role, parts } format
    const role = entry.role || entry.author || entry.type;
    const parts = Array.isArray(entry.parts) ? entry.parts : (Array.isArray(entry.content) ? entry.content : null);

    if (role === 'user') {
      const text = typeof entry.text === 'string' ? entry.text
        : typeof entry.content === 'string' ? entry.content
        : parts ? parts.map((p) => p?.text).filter(Boolean).join('\n') : '';
      if (text.trim() && text.includes('<USER_REQUEST>')) {
        currentTurn = { id: `agy-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
        turns.push(currentTurn);
        currentTurn.items.push({ id: `u-${++seq}`, type: 'userMessage', role: 'User', text: text.replace(/<\/?USER_REQUEST>/g, '').trim() });
      } else if (text.trim()) {
        currentTurn = { id: `agy-turn-${++seq}`, status: 'completed', durationMs: null, completedAt: null, items: [] };
        turns.push(currentTurn);
        currentTurn.items.push({ id: `u-${++seq}`, type: 'userMessage', role: 'User', text: text.trim() });
      }
      if (parts) {
        for (const p of parts) {
          const queue = p?.functionResponse && toolIndex.get(p.functionResponse.name);
          if (queue && queue.length) {
            const target = queue.shift();
            const out = previewJson(p.functionResponse.response, 8000);
            if (target.type === 'commandExecution' || target.type === 'dynamicToolCall') target.output = out;
          }
        }
      }
    } else if (role === 'model' || role === 'assistant') {
      const turn = ensureTurn();
      if (typeof entry.text === 'string' && entry.text.trim()) {
        turn.items.push({ id: `a-${++seq}`, type: 'agentMessage', role: 'Agent', text: entry.text });
      }
      for (const part of parts ?? []) {
        if (!part || typeof part !== 'object') continue;
        if (part.thought && typeof part.text === 'string' && part.text.trim()) {
          turn.items.push({ id: `r-${++seq}`, type: 'reasoning', summary: [part.text.split('\n')[0].slice(0, 120)], content: [truncateText(part.text, 6000)] });
        } else if (typeof part.text === 'string' && part.text.trim()) {
          turn.items.push({ id: `a-${++seq}`, type: 'agentMessage', role: 'Agent', text: part.text });
        } else if (part.functionCall) {
          const fc = part.functionCall;
          const name = fc.name || 'tool';
          const formatted = mapAgyToolCall(name, fc.args, `fc-${++seq}`);
          if (!toolIndex.has(name)) toolIndex.set(name, []);
          toolIndex.get(name).push(formatted);
          turn.items.push(formatted);
        }
      }
    }
  }

  let running = false;
  try {
    running = Date.now() - statSync(transcriptPath).mtimeMs < 8000;
  } catch {}
  return { turns: turns.slice(-25), running, hasMore: turns.length > 25 };
}

function runCliPrompt(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: cwd || undefined, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => reject(new Error(`Could not start ${cmd}: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve({ ok: true, stdout });
      else reject(new Error(stderr.trim() || `${cmd} exited with code ${code}.`));
    });
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const [mode, target, ...rest] = args;

  if (mode === '--claude-messages') {
    try { process.stdout.write(JSON.stringify(readClaudeMessages(target))); }
    catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
  } else if (mode === '--agy-messages') {
    try { process.stdout.write(JSON.stringify(readAgyMessages(target))); }
    catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
  } else if (mode === '--claude-send') {
    const [cwd, ...promptParts] = rest;
    const text = promptParts.join(' ');
    if (!target || !text.trim()) { process.stderr.write('Missing Claude session id or instruction.\n'); process.exit(1); }
    runCliPrompt('claude', ['--resume', target, '-p', text], cwd || null).then(
      (result) => process.stdout.write(JSON.stringify(result)),
      (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
    );
  } else if (mode === '--agy-send') {
    const [cwd, ...promptParts] = rest;
    const text = promptParts.join(' ');
    if (!target || !text.trim()) { process.stderr.write('Missing Antigravity conversation id or instruction.\n'); process.exit(1); }
    runCliPrompt('agy', ['--conversation', target, text], cwd || null).then(
      (result) => process.stdout.write(JSON.stringify(result)),
      (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
    );
  } else {
    if ((mode === '--messages' || mode === '--send') && !SESSION_ID.test(target ?? '')) {
      process.stderr.write('Invalid Codex session id.\n');
      process.exit(1);
    }
    const promptText = mode === '--send' ? rest.join(' ') : '';
    if (mode === '--send' && !promptText.trim()) {
      process.stderr.write('Instruction cannot be empty.\n');
      process.exit(1);
    }
    const child = spawn('codex', ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = mode === '--messages'
      ? readMessages(child, target)
      : mode === '--send'
        ? sendInstruction(child, target, promptText)
        : listHistory(child, mode);
    pending.then(
      (result) => process.stdout.write(JSON.stringify(result)),
      (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
    );
  }
}

module.exports = {
  listHistory,
  claudeHistory,
  agyHistory,
  opencodeHistory,
  readMessages,
  sendInstruction,
  formatItem,
  readClaudeMessages,
  readAgyMessages,
};
