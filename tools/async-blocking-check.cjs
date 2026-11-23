/**
 * Spike harness for the async conversion of `lib/mcp-install.js`.
 *
 * The point of the conversion is narrow and testable: while `vrc-get` is running,
 * the host must still be able to do other work. That cannot be asserted by reading
 * code — it needs a child process that takes real wall-clock time. This spawns
 * `node -e "setTimeout(...)"` in place of `vrc-get`, measures whether the event
 * loop ticked during it, and exits non-zero if the loop was blocked.
 *
 * Usage: node tools/async-blocking-check.cjs
 */
const { spawn, spawnSync } = require("node:child_process");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

const SLEEP_MS = 400;
const TICK_MS = 25;

/** Run a fake long `vrc-get` synchronously and see whether the loop ticked. */
function syncProbe() {
  let ticks = 0;
  const timer = setInterval(() => ticks++, TICK_MS);
  const started = Date.now();
  spawnSync(process.execPath, ["-e", `setTimeout(() => {}, ${SLEEP_MS})`], { encoding: "utf8" });
  clearInterval(timer);
  return { ticks, elapsed: Date.now() - started };
}

/** Same work, but awaited the way the converted implementation does it. */
function asyncProbe() {
  return new Promise((resolve) => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, TICK_MS);
    const started = Date.now();
    const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${SLEEP_MS})`], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.on("close", (status) => {
      clearInterval(timer);
      resolve({ ticks, elapsed: Date.now() - started, status });
    });
  });
}

const sync = syncProbe();
check("同步调用期间事件循环被阻塞", sync.ticks === 0, `ticks=${sync.ticks} elapsed=${sync.elapsed}ms`);

asyncProbe().then((as) => {
  check(
    "异步调用期间事件循环仍在跑",
    as.ticks > 0,
    `ticks=${as.ticks} elapsed=${as.elapsed}ms`,
  );
  check(
    "异步版本在同样的墙钟时间内完成",
    Math.abs(as.elapsed - sync.elapsed) <= SLEEP_MS / 2,
    `sync=${sync.elapsed}ms async=${as.elapsed}ms`,
  );
  check("子进程正常退出", as.status === 0, `status=${as.status}`);

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}  (${item.detail})`);
  }
  const failed = checks.filter((item) => !item.ok);
  console.log("");
  console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
  if (failed.length > 0) process.exitCode = 1;
});
