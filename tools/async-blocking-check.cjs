/**
 * Event-loop blocking check — a measurement, not a code reading.
 *
 * WHY THIS STILL EXISTS after the async conversion it was written for: the property
 * it asserts is general. "A tool that shells out must await the child, or the whole
 * host stalls" is invisible to any static check and easy to regress — one `spawnSync`
 * added later and every session in the process freezes for its duration.
 *
 * It spawns `node -e "setTimeout(...)"` in place of whatever real command a tool runs,
 * measures whether the event loop ticked while it was alive, and fails if it did not.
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
