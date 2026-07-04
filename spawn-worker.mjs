#!/usr/bin/env node
/**
 * foreman spawn-worker — run ONE headless `claude` CLI worker in its own git worktree.
 *
 * Creates a worktree + branch off <base>, runs `claude -p` there (autonomous,
 * budget-capped, time-capped), commits whatever the worker changed onto the branch,
 * and writes a result JSON the orchestrator reads. Isolated: the worker can only touch
 * its worktree. Safe to run many of these concurrently — worktree creation is
 * serialized with a cross-process lock (see ① below).
 *
 * Usage:
 *   node spawn-worker.mjs --name <slug> [--prompt "..." | --prompt-file <path>] \
 *     [--repo <root>] [--base <ref>] [--model sonnet] [--effort medium] \
 *     [--budget 2.0] [--idle-ms 600000] [--timeout-ms 0] [--run-dir <dir>] \
 *     [--copy "apps/v3/.env other/file"] [--allowed-tools "..."] [--dry-run]
 *
 * Flags of note:
 *   --copy <paths>     Space/comma-separated repo-relative files to copy from the main
 *                      checkout into the fresh worktree AFTER creation — for gitignored
 *                      runtime files a worker needs (e.g. apps/v3/.env). ②
 *   --idle-ms <n>      ③ IDLE timeout: kill the worker only if it emits NO output for n
 *                      ms (default 600000 = 10 min) — i.e. genuinely hung. An actively
 *                      working worker streams events and is never killed, however long
 *                      the task legitimately takes. Set 0 to disable. (Caveat: a single
 *                      long *silent* op inside the worker — e.g. a 12-min build — emits
 *                      nothing; raise --idle-ms or disable it for build-heavy workers.)
 *   --timeout-ms <n>   Optional ABSOLUTE wall-clock backstop (default 0 = off). Use only
 *                      if you want a hard ceiling regardless of activity.
 *
 * Prints the result JSON to stdout (diagnostics go to stderr). Also writes it to
 * <run-dir>/<name>.result.json, with the raw claude log at <run-dir>/<name>.log.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, statSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';

// ---- arg parsing ---------------------------------------------------------
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) continue;
    const key = t.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { a[key] = true; }
    else { a[key] = next; i++; }
  }
  return a;
}
const args = parseArgs(process.argv.slice(2));
const isWin = process.platform === 'win32';

function die(msg) { console.error(`[foreman] ERROR: ${msg}`); process.exit(2); }
function git(cwd, ...rest) {
  return execFileSync('git', ['-C', cwd, ...rest], { encoding: 'utf8' }).trim();
}
function gitTry(cwd, ...rest) {
  try {
    return execFileSync('git', ['-C', cwd, ...rest], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return null; }
}
function str(v, d) { return v && v !== true ? String(v) : d; }

// ---- ① cross-process lock so concurrent workers don't race on `git worktree add` ---
// Worktrees share .git/objects and the main repo's worktree registry; creating one
// touches shared state, so N parallel `worktree add` calls race on index.lock. Local
// ops (add/commit) in *separate* worktrees are safe — only creation needs the lock.
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function withLock(lockPath, timeoutMs, fn) {
  const start = Date.now();
  for (;;) {
    try { mkdirSync(lockPath); break; }              // mkdir is atomic → a mutex
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lockPath).mtimeMs > timeoutMs) { rmSync(lockPath, { recursive: true, force: true }); continue; } } catch {}
      if (Date.now() - start > timeoutMs) throw new Error(`worktree lock timeout (${lockPath})`);
      sleepSync(150);
    }
  }
  try { return fn(); } finally { try { rmSync(lockPath, { recursive: true, force: true }); } catch {} }
}

// ---- resolve inputs ------------------------------------------------------
const name = args.name;
if (!name || name === true) die('--name <slug> is required');
if (!/^[A-Za-z0-9._-]+$/.test(name)) die('--name must be [A-Za-z0-9._-]');

const repo = gitTry(str(args.repo, process.cwd()), 'rev-parse', '--show-toplevel');
if (!repo) die(`not a git repo: ${args.repo || process.cwd()}`);

let prompt = '';
if (args['prompt-file'] && args['prompt-file'] !== true) prompt = readFileSync(String(args['prompt-file']), 'utf8');
else if (args.prompt && args.prompt !== true) prompt = String(args.prompt);
else if (!args['dry-run']) die('provide --prompt "..." or --prompt-file <path>');

const model     = str(args.model, 'sonnet');
const effort    = str(args.effort, 'medium');
const budget    = str(args.budget, '2.0');
const idleMs    = Number(str(args['idle-ms'], '600000')) || 0; // ③ kill only after this long with NO output (0=off)
const hardMs    = Number(str(args['timeout-ms'], '0')) || 0;   // optional absolute wall-clock backstop (0=off)
const base      = str(args.base, gitTry(repo, 'rev-parse', '--abbrev-ref', 'HEAD') || 'HEAD');
const copyList  = str(args.copy, '').split(/[,\s]+/).filter(Boolean);  // ②

const runDir = args['run-dir'] && args['run-dir'] !== true
  ? path.resolve(String(args['run-dir']))
  : path.join(path.dirname(repo), '.foreman', String(Date.now()));
mkdirSync(runDir, { recursive: true });

const worktree = path.join(runDir, name);     // outside the repo → no `git status` noise
const resultPath = path.join(runDir, `${name}.result.json`);
const logPath = path.join(runDir, `${name}.log`);

const result = {
  name, branch: null, worktree, base, model, effort, budget: Number(budget),
  idleMs, hardMs, isError: false, exitCode: null, timedOut: false, timeoutReason: null,
  cost: null, numTurns: null, sessionId: null, copied: [], resultText: '',
  changedFiles: [], commit: null, log: logPath,
};
function finish(extra = {}) {
  Object.assign(result, extra);
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exit(result.isError ? 1 : 0);
}

// ---- create worktree (serialized) + copy runtime files -------------------
try {
  withLock(path.join(runDir, '.wt.lock'), 120000, () => {
    let branch = `foreman/${name}`;                       // pick a free branch name inside the lock
    for (let n = 2; gitTry(repo, 'rev-parse', '--verify', branch) !== null; n++) branch = `foreman/${name}-${n}`;
    git(repo, 'worktree', 'add', '-b', branch, worktree, base);
    result.branch = branch;
  });
  console.error(`[foreman] worktree ${worktree} on ${result.branch} (base ${base})`);
} catch (e) {
  die(`git worktree add failed: ${e.message}`);
}

// ② copy gitignored runtime files the worker needs (e.g. apps/v3/.env)
for (const rel of copyList) {
  const from = path.join(repo, rel), to = path.join(worktree, rel);
  try {
    if (!existsSync(from)) { console.error(`[foreman] --copy skip (missing): ${rel}`); continue; }
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
    result.copied.push(rel);
  } catch (e) { console.error(`[foreman] --copy failed for ${rel}: ${e.message}`); }
}
if (result.copied.length) console.error(`[foreman] copied into worktree: ${result.copied.join(', ')}`);

function commitAndReport(extra) {
  try {
    git(worktree, 'add', '-A');
    const staged = gitTry(worktree, 'diff', '--cached', '--name-only');
    if (staged) {
      const msg = `foreman(${name}): ${prompt.split('\n')[0].slice(0, 72) || name}`;
      try { git(worktree, 'commit', '-m', msg); }
      catch { git(worktree, 'commit', '-m', msg, '--no-verify'); }   // hooks failed → retry
      result.commit = gitTry(worktree, 'rev-parse', 'HEAD');
    }
    const diff = gitTry(worktree, 'diff', '--name-only', base, 'HEAD');
    result.changedFiles = diff ? diff.split('\n').filter(Boolean) : [];
  } catch (e) { console.error(`[foreman] commit/diff warning: ${e.message}`); }
  finish(extra);
}

// ---- dry run: prove the git plumbing without spending on the API ---------
if (args['dry-run']) {
  writeFileSync(path.join(worktree, 'FOREMAN_DRYRUN.txt'), `dry run ${name}\n`);
  console.error('[foreman] dry-run: wrote FOREMAN_DRYRUN.txt, skipping claude');
  commitAndReport({ resultText: '(dry run — claude not invoked)', exitCode: 0 });
}

// ---- run the worker ------------------------------------------------------
// stream-json (ndjson) so we see per-step events → the idle timer resets on each one,
// and a worker that keeps working is never mistaken for hung.
const claudeArgs = [
  '-p', '--output-format', 'stream-json', '--verbose',
  '--model', model, '--effort', effort,
  '--permission-mode', 'bypassPermissions',
  '--max-budget-usd', budget,
];
if (args['allowed-tools'] && args['allowed-tools'] !== true) claudeArgs.push('--allowedTools', String(args['allowed-tools']));

console.error(`[foreman] claude ${claudeArgs.join(' ')}  (cwd=${worktree}${idleMs ? `, idle=${idleMs}ms` : ''}${hardMs ? `, hardcap=${hardMs}ms` : ''})`);
const child = spawn('claude', claudeArgs, { cwd: worktree, shell: isWin, stdio: ['pipe', 'pipe', 'pipe'] });

let out = '', err = '', killedReason = null, idleTimer = null, hardTimer = null;
function killChild(reason) {
  killedReason = reason;
  try { if (isWin) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else child.kill('SIGKILL'); } catch {}
}
function armIdle() {                                  // reset on every byte of output = "still alive"
  if (!idleMs) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => killChild('idle'), idleMs);
}
function clearTimers() { if (idleTimer) clearTimeout(idleTimer); if (hardTimer) clearTimeout(hardTimer); }
armIdle();
if (hardMs) hardTimer = setTimeout(() => killChild('hardcap'), hardMs);   // absolute backstop

child.stdout.on('data', d => { out += d; armIdle(); });
child.stderr.on('data', d => { err += d; armIdle(); });
child.on('error', e => {
  clearTimers();
  writeFileSync(logPath, `spawn error: ${e.message}\n`);
  result.isError = true;
  commitAndReport({ resultText: `spawn error: ${e.message}`, exitCode: -1 });
});
child.stdin.write(prompt); child.stdin.end();

child.on('close', code => {
  clearTimers();
  writeFileSync(logPath, `--- STDOUT ---\n${out}\n--- STDERR ---\n${err}\n`);
  if (killedReason) {
    const ms = killedReason === 'idle' ? idleMs : hardMs;
    result.timedOut = true; result.timeoutReason = killedReason; result.isError = true;
    commitAndReport({ exitCode: code, resultText: killedReason === 'idle'
      ? `worker killed: no output for ${ms}ms (hung)`
      : `worker killed: exceeded ${ms}ms hard cap` });
    return;
  }
  // ndjson: the last `type:result` event carries the outcome
  let res = null;
  for (const line of out.split('\n')) {
    const t = line.trim(); if (!t) continue;
    try { const j = JSON.parse(t); if (j.type === 'result') res = j; } catch {}
  }
  if (res) {
    result.resultText = res.result ?? '';
    result.cost = res.total_cost_usd ?? null;
    result.numTurns = res.num_turns ?? null;
    result.sessionId = res.session_id ?? null;
    result.isError = Boolean(res.is_error) || code !== 0;
  } else {
    result.resultText = err.trim() || '(no result event)';
    result.isError = true;
  }
  commitAndReport({ exitCode: code });
});
