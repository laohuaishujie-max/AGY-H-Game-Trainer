'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-renpy-test-'));
process.env.AGY_DATA_DIR = data;

const { server } = require('../server.js');
const renpy = require('../renpy.js');

(async () => {
  const gameRoot = path.join(data, 'SummerMemo');
  fs.mkdirSync(path.join(gameRoot, 'game', 'saves'), { recursive: true });
  fs.mkdirSync(path.join(gameRoot, 'renpy'), { recursive: true });
  fs.writeFileSync(path.join(gameRoot, 'SummerMemo.exe'), '');
  fs.writeFileSync(path.join(gameRoot, 'game', 'options.rpy'), 'define config.name = _("夏日物语")\n');

  const detected = renpy.detect(gameRoot);
  assert.equal(detected.engine, 'RenPy');
  assert.equal(detected.name, '夏日物语');
  assert.equal(detected.exe, 'SummerMemo.exe');

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(base)).text();
  const token = page.match(/'X-AGY-Session':'([a-f0-9]+)'/)[1];

  async function call(route, method = 'GET', body) {
    const res = await fetch(base + route, {
      method,
      headers: { 'X-AGY-Session': token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    // 1. Scan discovers Ren'Py game
    let r = await call('/api/scan', 'POST', { path: data });
    assert.equal(r.status, 200);
    assert.equal(r.data.found.filter(x => x.engine === 'RenPy').length, 1);

    // 2. Add game to library
    r = await call('/api/games', 'POST', { path: gameRoot });
    assert.equal(r.status, 200);
    assert.equal(r.data.game.engine, 'RenPy');
    assert.equal(r.data.game.genre, 'ADV');
    assert.equal(r.data.game.installed, false);
    const id = r.data.game.id;

    // 3. Mount Ren'Py trainer script
    r = await call(`/api/games/${id}/mount`, 'POST');
    assert.equal(r.status, 200);
    const rpyPath = path.join(gameRoot, 'game', 'zz_agy_trainer.rpy');
    assert.ok(fs.existsSync(rpyPath));
    const scriptText = fs.readFileSync(rpyPath, 'utf8');
    assert.ok(scriptText.includes('screen agy_trainer_menu()'));
    assert.ok(scriptText.includes('config.developer = True'));

    // 4. Update options while mounted -> regenerates script
    r = await call(`/api/games/${id}/renpy`, 'POST', {
      developer: false,
      console: true,
      skipUnseen: true,
      rollback: true,
      inGameMenu: true
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.options.developer, false);
    assert.ok(fs.readFileSync(rpyPath, 'utf8').includes('if False:\n        config.developer = True'));

    // 5. Unmount removes both .rpy and compiled .rpyc
    const rpycPath = path.join(gameRoot, 'game', 'zz_agy_trainer.rpyc');
    fs.writeFileSync(rpycPath, 'compiled');
    r = await call(`/api/games/${id}/unmount`, 'POST');
    assert.equal(r.status, 200);
    assert.ok(!fs.existsSync(rpyPath));
    assert.ok(!fs.existsSync(rpycPath));

    // 6. Remove cleans up config
    r = await call(`/api/games/${id}/remove`, 'POST');
    assert.equal(r.status, 200);
    assert.ok(!fs.existsSync(path.join(data, 'config', `${id}.renpy.json`)));

    console.log("PASS: Ren'Py detect, scan, mount/unmount zz_agy_trainer.rpy, options regen, cleanup");
  } finally {
    server.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
