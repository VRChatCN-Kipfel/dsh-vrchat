'use strict';
/**
 * Pure-logic checks for lib/updates.js. No network: both channels are driven with an
 * injected `fetch` that returns atom XML.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
function check(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); pass += 1; }
  catch (e) { console.error(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
}

function tagsXml(tags) {
  const entries = tags.map((t) => `
    <entry><id>tag:github.com,2008:Repository/1432198816/${t}</id><title>${t}</title></entry>`).join('');
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`;
}
function commitsXml(sha) {
  return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
    <entry><id>tag:github.com,2008:Grit::Commit/${sha}</id><title>head</title></entry></feed>`;
}
const okXml = (xml) => async () => ({ ok: true, status: 200, text: async () => xml });

(async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'lib', 'updates.js')).href);
  const { checkUpdate, targetUrl, localVersion, CHANNELS, PLUGIN_REPO } = mod;

  check('channels 固定为 stable/preview', () => {
    assert.deepEqual([...CHANNELS], ['stable', 'preview']);
  });

  check('仓库指向本插件', () => {
    assert.equal(PLUGIN_REPO, 'VRChatCN-Kipfel/dsh-vrchat');
  });

  check('本地版本从 package.json 读到', () => {
    assert.equal(localVersion(), '1.0.1-alpha.2');
  });

  // tags.atom may list tags in commit-time order; the checker must pick the highest
  // SEMVER, not the first entry. alpha.10 must beat alpha.2 (numeric compare).
  const xml = tagsXml(['v1.0.0-beta.1', 'v1.0.1-alpha.2', 'v1.0.1-alpha.10', 'v1.0.0-alpha.4']);
  const stableSame = await checkUpdate('stable', {
    version: '1.0.1-alpha.10', fetchImpl: okXml(xml),
  });
  check('stable 按 semver 取最高 tag（alpha.10 > alpha.2）→ upToDate', () => {
    assert.equal(stableSame.upToDate, true);
    assert.equal(stableSame.latest, '1.0.1-alpha.10');
    assert.equal(stableSame.error, null);
    assert.ok(stableSame.url.includes('/tree/'));
  });

  const stableOld = await checkUpdate('stable', {
    version: '1.0.0-alpha.4', fetchImpl: okXml(xml),
  });
  check('stable 本地落后 → upToDate=false', () => {
    assert.equal(stableOld.upToDate, false);
    assert.equal(stableOld.latest, '1.0.1-alpha.10');
  });

  // local ahead of every remote tag → development build (exactly this repo's real state).
  const ahead = await checkUpdate('stable', {
    version: '1.0.1-alpha.2',
    fetchImpl: okXml(tagsXml(['v1.0.0-beta.1', 'v1.0.0-alpha.4'])),
  });
  check('stable 本地领先所有 tag → unreleased 开发态，error=null', () => {
    assert.equal(ahead.unreleased, true);
    assert.equal(ahead.error, null);
    assert.equal(ahead.upToDate, null);
    assert.equal(ahead.latest, '1.0.0-beta.1');
  });

  const noTags = await checkUpdate('stable', {
    version: '1.0.1-alpha.2', fetchImpl: okXml(tagsXml([])),
  });
  check('stable 无 tag → unreleased，不是故障', () => {
    assert.equal(noTags.unreleased, true);
    assert.equal(noTags.error, null);
    assert.equal(noTags.latest, null);
  });

  const preview = await checkUpdate('preview', {
    version: '1.0.1-alpha.2',
    fetchImpl: okXml(commitsXml('abcdef1234567890abcdef1234567890abcdef12')),
  });
  check('preview 用 commit sha，显示 7 位、链接用全 sha、upToDate=null', () => {
    assert.equal(preview.latest, 'abcdef1');
    assert.equal(preview.upToDate, null);
    assert.equal(preview.unreleased, false);
    assert.ok(preview.url.includes('/commit/abcdef1234567890abcdef1234567890abcdef12'));
    assert.ok(!preview.latest.includes('abcdef12'));
    assert.ok(!String(preview.current).includes('abcdef12'));
  });

  const failed = await checkUpdate('stable', {
    version: '1.0.1-alpha.2',
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => '' }),
  });
  check('网络失败 → error 有值，字段齐全（strict codec 友好）', () => {
    assert.match(failed.error, /500/);
    assert.equal(failed.unreleased, false);
    for (const k of ['channel', 'current', 'latest', 'upToDate', 'unreleased', 'url', 'error']) {
      assert.ok(Object.hasOwn(failed, k), `缺字段 ${k}`);
    }
  });

  check('targetUrl 两个渠道分开', () => {
    assert.match(targetUrl('stable', 'v1.2.3'), /\/tree\/v1\.2\.3$/);
    assert.match(targetUrl('preview', 'abc1234'), /\/commit\/abc1234$/);
  });

  console.log(`\n全部 ${pass} 条通过`);
})();
