// Join Herdr terminals to Codex, Claude Code, and Antigravity subagent metadata.
const { spawnSync } = require('node:child_process');
const { existsSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, dirname, join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const rolloutId = /\/rollout-[^/\n]*-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i;
const threadIdRe = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const claudeSessionRe = /\/\.claude\/projects\/[^/\n]+\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i;
const agyConvRe = /\/brain\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/|$)/i;
const statuses = { inProgress: 'working', completed: 'done', failed: 'done' };

function detectKind(app, fgName, progKey = '', progName = '') {
  const fields = [app, fgName, progKey, progName].map((s) => (s || '').toLowerCase());
  if (fields.some((s) => s === 'codex' || s.includes('codex'))) return 'codex';
  if (fields.some((s) => s === 'claude-code' || s === 'claude' || s.includes('claude'))) return 'claude';
  if (fields.some((s) => s === 'antigravity' || s === 'antigravity-cli' || s === 'agy' || s.includes('antigravity'))) return 'antigravity';
  return null;
}

function resumedThreadId(argv) {
  if (!Array.isArray(argv)) return null;
  const resumeIndex = argv.findIndex((arg) => arg === 'resume');
  if (resumeIndex < 0) return null;
  return argv.slice(resumeIndex + 1).find((arg) => typeof arg === 'string' && threadIdRe.test(arg)) ?? null;
}

function agentProcesses(addresses) {
  const processes = new Map();
  for (const address of new Set(addresses)) {
    if (!/^t[0-9a-z]+$/.test(address)) continue;
    const result = spawnSync('hc', ['get', address, '--json'], { encoding: 'utf8', timeout: 750 });
    if (result.status !== 0) continue;
    let terminal;
    try { terminal = JSON.parse(result.stdout); } catch { continue; }
    const foreground = terminal.foreground;
    const kind = detectKind(terminal.status?.app, foreground?.name, terminal.program?.key, terminal.program?.name);
    if (terminal.state === 'live' && kind && Number.isInteger(foreground?.pid) && foreground.pid > 0) {
      processes.set(address, {
        pid: foreground.pid,
        kind,
        cwd: terminal.cwd || null,
        status: terminal.status?.state ?? null,
        argv: Array.isArray(foreground.argv) ? foreground.argv : [],
      });
    }
  }
  return processes;
}

function openFiles(processes) {
  const files = new Map();
  if (!processes.size) return files;
  const pids = [...new Set([...processes.values()].map((p) => p.pid))].join(',');
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pids, '-Fpn'], {
    encoding: 'utf8', timeout: 1500,
  });
  let pid;
  for (const line of (result.stdout ?? '').split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
      if (!files.has(pid)) files.set(pid, []);
    } else if (line.startsWith('n') && files.has(pid)) {
      files.get(pid).push(line.slice(1));
    }
  }
  return files;
}

function codexSubagents(processes, files) {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const statePath = join(codexHome, 'state_5.sqlite');
  if (!existsSync(statePath)) return [];

  const state = new DatabaseSync(statePath, { readOnly: true });
  const historyPath = join(codexHome, 'thread_history_1.sqlite');
  let history;
  try {
    const thread = state.prepare(`
      SELECT t.id, t.rollout_path, e.parent_thread_id
      FROM threads t LEFT JOIN thread_spawn_edges e ON e.child_thread_id = t.id
      WHERE t.id = ? AND t.archived = 0
    `);
    const children = state.prepare(`
      SELECT t.id, t.agent_path, t.agent_nickname, t.agent_role
      FROM thread_spawn_edges e JOIN threads t ON t.id = e.child_thread_id
      WHERE e.parent_thread_id = ? AND e.status = 'open' AND t.archived = 0
      ORDER BY t.created_at_ms, t.id
    `);
    if (existsSync(historyPath)) history = new DatabaseSync(historyPath, { readOnly: true });
    const latestTurn = history?.prepare(`
      SELECT status FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1
    `);
    const rows = [];
    for (const [address, proc] of processes) {
      if (proc.kind !== 'codex') continue;
      const resumedId = resumedThreadId(proc.argv);
      let root = resumedId ? thread.get(resumedId) : null;
      if (!root) {
        const open = new Map();
        for (const path of files.get(proc.pid) ?? []) {
          const id = rolloutId.exec(path)?.[1];
          if (id) open.set(id, path);
        }
        if (!open.size) continue;
        const roots = [...open].map(([id, path]) => {
          const entry = thread.get(id);
          return entry?.rollout_path === path ? entry : null;
        }).filter((entry) => entry && !open.has(entry.parent_thread_id));
        if (roots.length !== 1) continue;
        root = roots[0];
      }

      const seen = new Set([root.id]);
      const pending = [{ id: root.id, address }];
      for (const parent of pending) {
        for (const child of children.all(parent.id)) {
          if (seen.has(child.id)) continue;
          seen.add(child.id);
          const key = 'codex:' + address + ':' + child.id;
          const name = child.agent_path?.split('/').at(-1) || child.agent_nickname || child.agent_role || 'Codex subagent';
          const status = statuses[latestTurn?.get(child.id)?.status] ?? 'idle';
          rows.push({ address: key, parent: parent.address, threadId: child.id, name, status, kind: 'codex', cwd: proc.cwd });
          pending.push({ id: child.id, address: key });
        }
      }
    }
    return rows;
  } finally {
    history?.close();
    state.close();
  }
}

// Claude Code names each session folder after its cwd, non-alphanumerics as "-".
const claudeProjectDir = (cwd) => join(homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));

// Subagent transcripts sit in the session's subagents folder, or one level down under
// workflows/wf_* for workflow-launched agents.
function claudeAgentFiles(dir, depth = 2) {
  const out = [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) out.push(...claudeAgentFiles(path, depth - 1));
    } else if (/^agent-.+\.jsonl$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

function claudeSessions(proc, files, claimed) {
  const sessions = new Set();
  for (const p of files.get(proc.pid) ?? []) {
    if (claudeSessionRe.test(p)) sessions.add(p);
  }
  if (sessions.size || !proc.cwd) return sessions;
  // The CLI appends to its transcript per write and holds no handle, so lsof rarely
  // sees it: fall back to the newest session file in the terminal's folder. Every
  // terminal in a folder finds the same file, so the caller has active terminals
  // claim first and each file claimed once — idle terminals then pick up their own,
  // which keeps finished sub-agents on screen instead of dropping them.
  const dir = claudeProjectDir(proc.cwd);
  let entries = [];
  try { entries = readdirSync(dir); } catch { return sessions; }
  let best = null;
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue;
    try {
      const path = join(dir, name);
      const mtimeMs = statSync(path).mtimeMs;
      if (claimed.has(path)) continue;
      if (!best || mtimeMs > best.mtimeMs) best = { path, mtimeMs };
    } catch {}
  }
  if (best) {
    claimed.add(best.path);
    sessions.add(best.path);
  }
  return sessions;
}

function claudeSubagents(processes, files) {
  const rows = [];
  const now = Date.now();
  const claimed = new Set();
  // Active terminals claim the file being written first, so an idle sibling picks
  // from the leftovers instead of stealing the live session.
  const active = (p) => (p.status === 'working' || p.status === 'blocked' ? 0 : 1);
  const order = [...processes].filter(([, p]) => p.kind === 'claude').sort((a, b) => active(a[1]) - active(b[1]));
  for (const [address, proc] of order) {
    for (const sessionFile of claudeSessions(proc, files, claimed)) {
      const sessionId = basename(sessionFile, '.jsonl');
      const subDir = join(dirname(sessionFile), sessionId, 'subagents');
      for (const transcriptPath of claudeAgentFiles(subDir)) {
        const file = basename(transcriptPath);
        const agentId = file.slice('agent-'.length, -'.jsonl'.length);
        let name = `Claude ${agentId}`;
        const metaPath = transcriptPath.replace(/\.jsonl$/, '.meta.json');
        if (existsSync(metaPath)) {
          try {
            const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
            name = meta.description || meta.agentType || name;
          } catch {}
        }
        let status = 'idle';
        try {
          if (now - statSync(transcriptPath).mtimeMs < 8000) status = 'working';
        } catch {}
        rows.push({
          address: `claude:${address}:${agentId}`,
          parent: address,
          threadId: agentId,
          transcriptPath,
          cwd: proc.cwd,
          name,
          status,
          kind: 'claude',
        });
      }
    }
  }
  return rows;
}

function unquoteArg(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v); } catch {}
  }
  return v;
}

function parseAgySubagents(transcriptPath, brainDir) {
  let raw;
  try { raw = readFileSync(transcriptPath, 'utf8'); } catch { return []; }
  const pendingRoles = [];
  const children = new Map();

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.type === 'PLANNER_RESPONSE' && Array.isArray(entry.tool_calls)) {
      for (const call of entry.tool_calls) {
        if (call?.name === 'invoke_subagent') {
          const role = unquoteArg(call.args?.Role) || unquoteArg(call.args?.TypeName) || 'Subagent';
          pendingRoles.push(String(role));
        }
      }
    } else if (entry.type === 'GENERIC' && typeof entry.content === 'string' && entry.content.includes('Created the following subagent:')) {
      const m = /"conversationId"\s*:\s*"([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})"/i.exec(entry.content);
      const role = pendingRoles.shift();
      if (m) {
        const cid = m[1];
        const childTranscript = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
        if (!children.has(cid)) {
          children.set(cid, {
            id: cid,
            name: role || `Subagent ${cid.slice(0, 8)}`,
            transcriptPath: existsSync(childTranscript) ? childTranscript : null,
          });
        }
      }
    }
  }
  return [...children.values()];
}

function recentAgyTranscripts(brainDir) {
  const uuidRe = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
  let dirs = [];
  try { dirs = readdirSync(brainDir); } catch { return []; }
  const items = [];
  for (const d of dirs) {
    if (!uuidRe.test(d)) continue;
    const transcript = join(brainDir, d, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(transcript)) continue;
    try {
      items.push({ id: d, transcript, mtimeMs: statSync(transcript).mtimeMs });
    } catch {}
  }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 15);
}

function antigravitySubagents(processes, files) {
  const rows = [];
  const now = Date.now();
  const agyHome = process.env.AGY_HOME || join(homedir(), '.gemini', 'antigravity-cli');
  const brainDir = join(agyHome, 'brain');
  if (!existsSync(brainDir)) return rows;

  const agyProcs = [...processes].filter(([, proc]) => proc.kind === 'antigravity');
  if (!agyProcs.length) return rows;

  const recent = recentAgyTranscripts(brainDir);
  const childIds = new Set();
  const childrenByConv = new Map();
  for (const item of recent) {
    const kids = parseAgySubagents(item.transcript, brainDir);
    childrenByConv.set(item.id, kids);
    for (const k of kids) childIds.add(k.id);
  }
  const rootRecent = recent.filter((item) => !childIds.has(item.id));

  for (const [address, proc] of agyProcs) {
    const convIds = new Set();
    for (const p of files.get(proc.pid) ?? []) {
      const m = agyConvRe.exec(p);
      if (m) convIds.add(m[1]);
    }
    if (!convIds.size) {
      const ps = spawnSync('ps', ['-p', String(proc.pid), '-o', 'args='], { encoding: 'utf8', timeout: 500 });
      const m = agyConvRe.exec(ps.stdout || '') || /([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})/i.exec(ps.stdout || '');
      if (m && existsSync(join(brainDir, m[1]))) convIds.add(m[1]);
    }
    if (!convIds.size && rootRecent.length) {
      const cwdMatch = proc.cwd ? rootRecent.find((item) => {
        try { return readFileSync(item.transcript, 'utf8').slice(0, 16000).includes(proc.cwd); } catch { return false; }
      }) : null;
      const picked = cwdMatch || rootRecent[0];
      if (picked) convIds.add(picked.id);
    }

    for (const convId of convIds) {
      const transcript = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      const kids = childrenByConv.get(convId) ?? parseAgySubagents(transcript, brainDir);
      for (const info of kids) {
        let status = 'idle';
        if (info.transcriptPath) {
          try {
            const st = statSync(info.transcriptPath);
            if (now - st.mtimeMs < 8000) status = 'working';
          } catch {}
        }
        rows.push({
          address: `agy:${address}:${info.id}`,
          parent: address,
          threadId: info.id,
          transcriptPath: info.transcriptPath,
          cwd: proc.cwd,
          name: info.name,
          status,
          kind: 'antigravity',
        });
      }
    }
  }
  return rows;
}

function subagents(addresses) {
  const processes = agentProcesses(addresses);
  if (!processes.size) return [];
  const files = openFiles(processes);
  return [
    ...codexSubagents(processes, files),
    ...claudeSubagents(processes, files),
    ...antigravitySubagents(processes, files),
  ];
}

if (process.argv[2] === '--self-check') {
  const assert = require('node:assert');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const root = mkdtempSync(join(tmpdir(), 'subagents-'));
  const sub = join(root, 's1', 'subagents');
  mkdirSync(join(sub, 'workflows', 'wf_a'), { recursive: true });
  writeFileSync(join(sub, 'agent-a.jsonl'), '');
  writeFileSync(join(sub, 'workflows', 'wf_a', 'agent-b.jsonl'), '');
  writeFileSync(join(sub, 'workflows', 'wf_a', 'journal.jsonl'), '');
  const found = claudeAgentFiles(sub).map((p) => basename(p)).sort();
  rmSync(root, { recursive: true, force: true });
  assert.deepEqual(found, ['agent-a.jsonl', 'agent-b.jsonl']);
  assert.ok(claudeProjectDir('/Users/x/My Repo.v2').endsWith('/projects/-Users-x-My-Repo-v2'));
  // An idle (finished) claude terminal still finds its session, so the sub-agents it
  // ran stay on screen instead of vanishing when the parent stops working.
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  const sid = '11111111-1111-1111-1111-111111111111';
  const proj = join(home, '.claude', 'projects', '/tmp/proj'.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(join(proj, sid, 'subagents'), { recursive: true });
  writeFileSync(join(proj, `${sid}.jsonl`), '');
  writeFileSync(join(proj, sid, 'subagents', 'agent-abc.jsonl'), '');
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  const idleRows = claudeSubagents(new Map([['t1', { kind: 'claude', status: 'idle', cwd: '/tmp/proj', pid: 1, argv: [] }]]), new Map());
  process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
  assert.equal(idleRows.length, 1);
  assert.equal(idleRows[0].parent, 't1');
  console.log('self-check ok');
} else if (require.main === module) {
  process.stdout.write(JSON.stringify(subagents(process.argv.slice(2))));
}

module.exports = { subagents, detectKind, parseAgySubagents, claudeSubagents };
