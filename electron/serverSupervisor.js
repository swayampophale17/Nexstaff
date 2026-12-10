/**
 * Supervises the server child process (Electron utilityProcess): forwards its output, restarts it when it
 * crashes (at most `maxRestarts` per `windowMs`) and stops it on request. `fork` is injected so it is testable.
 */
export function createServerSupervisor({
  fork, log = console, maxRestarts = 3, windowMs = 60000, restartDelayMs = 1000, now = Date.now, onGiveUp = () => {}, onMessage = () => {}
}) {
  let child = null;
  let stopping = false;
  let restarts = [];
  let timer = null;

  function forward(stream, level) {
    if (!stream) return;
    let buf = '';
    stream.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (l) log[level](`[Server] ${l}`);
    });
  }

  function start() {
    if (stopping) return null;
    const c = fork();
    child = c;
    forward(c.stdout, 'log');
    forward(c.stderr, 'error');
    c.on('message', (m) => { try { onMessage(m); } catch { /* ignore */ } });
    c.on('exit', (code) => {
      if (child === c) child = null;
      if (stopping) return;
      log.error(`[Electron] Server process exited unexpectedly (code ${code}).`);
      const t = now();
      restarts = restarts.filter((x) => t - x < windowMs);
      if (restarts.length >= maxRestarts) {
        log.error(`[Electron] Server crashed ${maxRestarts} times within ${Math.round(windowMs / 1000)} s; not restarting again.`);
        onGiveUp();
        return;
      }
      restarts.push(t);
      timer = setTimeout(() => { timer = null; start(); }, restartDelayMs);
    });
    return c;
  }

  /** Ask the child to exit (graceful), kill it after `graceMs`. Resolves once it is gone. */
  function stop(graceMs = 2500) {
    stopping = true;
    if (timer) { clearTimeout(timer); timer = null; }
    const c = child;
    if (!c) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(killTimer); resolve(); } };
      const killTimer = setTimeout(() => { try { c.kill(); } catch { /* already gone */ } setTimeout(finish, 300); }, graceMs);
      c.once('exit', finish);
      try { c.postMessage({ type: 'shutdown' }); } catch { try { c.kill(); } catch { /* gone */ } }
    });
  }

  /** Immediate, synchronous kill (last resort on exit paths where nothing can be awaited). */
  function killNow() {
    stopping = true;
    if (timer) { clearTimeout(timer); timer = null; }
    try { child?.kill(); } catch { /* already gone */ }
  }

  /** Send a message to the running child (used to answer its key-protection requests). */
  function send(msg) { try { child?.postMessage(msg); } catch { /* child gone */ } }

  return { start, stop, killNow, send, get running() { return child !== null; }, get pid() { return child?.pid; } };
}