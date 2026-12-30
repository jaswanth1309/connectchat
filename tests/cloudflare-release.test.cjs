const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const script = 'cloudflare/scripts/preview.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'cloudflare/scripts'), { recursive: true });
  fs.copyFileSync(path.join(root, script), path.join(dir, script));
  fs.copyFileSync(path.join(root, 'vercel.json'), path.join(dir, 'vercel.json'));
  fs.cpSync(path.join(root, 'public'), path.join(dir, 'public'), { recursive: true });
  const build = (api, release = true) => spawnSync(process.execPath, [script, ...(release ? ['--release'] : [])], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, CHAT_API_ORIGIN: api }
  });
  const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
  return { dir, read, build };
}

test('release points REST, session rewrite and socket at the same backend', (t) => {
  const {read, build} = setup(t);
  const original = read('public/chat.js'), config = read('vercel.json');
  const api = 'https://connectchat-api.example.workers.dev';
  const result = build(api);
  assert.equal(result.status, 0, result.stderr);
  const js = read('cloudflare/.release/public/chat.js');
  const release = read('cloudflare/.release/vercel.json');
  assert.ok(js.includes(JSON.stringify(api)));
  assert.ok(js.includes("'/ws-native?as='+encodeURIComponent(state.me)"));
  assert.equal(JSON.parse(release).rewrites.find(x => x.source === '/auth/session/:action').destination, api + '/auth/session/:action');
  assert.doesNotMatch(js + release, /railway\.app/);
  assert.match(read('cloudflare/.release/public/index.html'), /chat\.js\?v=cf-[a-f0-9]{12}/);
  assert.equal(read('public/chat.js'), original);
  assert.equal(read('vercel.json'), config);
});

test('release and preview origins cannot be mixed', (t) => {
  const {dir, build} = setup(t);
  for (const origin of ['http://127.0.0.1:8080', 'https://connectchat-preview.example.workers.dev',
    'https://connectchat-api.example.workers.dev.attacker.invalid', 'https://connectchat-api.example.workers.dev/path']) {
    assert.notEqual(build(origin).status, 0);
  }
  assert.notEqual(build('https://connectchat-api.example.workers.dev', false).status, 0);
  assert.equal(fs.existsSync(path.join(dir, 'cloudflare/.release')), false);
  assert.equal(build('http://127.0.0.1:8080', false).status, 0);
});
