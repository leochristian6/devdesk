// Join Herdr terminals to Codex session metadata without reading chat content.
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const rolloutId = /\/rollout-[^/\n]*-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i;
const statuses = { inProgress: 'working', completed: 'done', failed: 'done' };

function codexProcesses(addresses) {
  const processes = new Map();
  for (const address of new Set(addresses)) {
    if (!/^t[0-9a-z]+$/.test(address)) continue;
    const result = spawnSync('hc', ['get', address, '--json'], { encoding: 'utf8', timeout: 750 });
    if (result.status !== 0) continue;
    const terminal = JSON.parse(result.stdout);
    const foreground = terminal.foreground;
    if (terminal.state === 'live' && terminal.status?.app === 'codex' &&
        foreground?.name === 'codex' && Number.isInteger(foreground.pid) && foreground.pid > 0) {
      processes.set(address, foreground.pid);
    }
  }
  return processes;
}

function openRollouts(processes) {
  const files = new Map();
  if (!processes.size) return files;
  const pids = [...new Set(processes.values())].join(',');
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', pids, '-Fpn'], {
    encoding: 'utf8', timeout: 1500,
  });
  let pid;
  for (const line of (result.stdout ?? '').split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1));
      files.set(pid, new Map());
    } else if (line.startsWith('n') && files.has(pid)) {
      const path = line.slice(1);
      const id = rolloutId.exec(path)?.[1];
      if (id) files.get(pid).set(id, path);
    }
  }
  return files;
}

function subagents(addresses) {
  const processes = codexProcesses(addresses);
  const files = openRollouts(processes);
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const statePath = join(codexHome, 'state_5.sqlite');
  if (!files.size || !existsSync(statePath)) return [];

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
    for (const [address, pid] of processes) {
      const open = files.get(pid);
      if (!open) continue;
      const roots = [...open].map(([id, path]) => {
        const entry = thread.get(id);
        return entry?.rollout_path === path ? entry : null;
      }).filter((entry) => entry && !open.has(entry.parent_thread_id));
      if (roots.length !== 1) continue;

      const seen = new Set([roots[0].id]);
      const pending = [{ id: roots[0].id, address }];
      for (const parent of pending) {
        for (const child of children.all(parent.id)) {
          if (seen.has(child.id)) continue;
          seen.add(child.id);
          const key = 'codex:' + address + ':' + child.id;
          const name = child.agent_path?.split('/').at(-1) || child.agent_nickname || child.agent_role || 'Codex subagent';
          const status = statuses[latestTurn?.get(child.id)?.status] ?? 'idle';
          rows.push({ address: key, parent: parent.address, threadId: child.id, name, status });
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

process.stdout.write(JSON.stringify(subagents(process.argv.slice(2))));
