'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ue-test-'));
process.env.AGY_DATA_DIR = data;

const { server } = require('../server.js');
const unreal = require('../unreal.js');

function fstringAscii(s) {
  const b = Buffer.from(s + '\0', 'utf8');
  const len = Buffer.alloc(4);
  len.writeInt32LE(b.length, 0);
  return Buffer.concat([len, b]);
}

function fstringUtf16(s) {
  const b = Buffer.from(s + '\0', 'utf16le');
  const len = Buffer.alloc(4);
  len.writeInt32LE(-(b.length / 2), 0);
  return Buffer.concat([len, b]);
}

function makeIntProp(name, val, utf16 = false) {
  const meta = Buffer.alloc(13, 0);
  meta.writeInt32LE(4, 0); // size
  meta.writeInt32LE(0, 4); // arrayIndex
  meta[8] = 0; // hasGuid
  meta.writeInt32LE(val, 9);
  return Buffer.concat([utf16 ? fstringUtf16(name) : fstringAscii(name), fstringAscii('IntProperty'), meta]);
}

function makeFloatProp(name, val) {
  const meta = Buffer.alloc(13, 0);
  meta.writeInt32LE(4, 0);
  meta.writeInt32LE(0, 4);
  meta[8] = 0;
  meta.writeFloatLE(val, 9);
  return Buffer.concat([fstringAscii(name), fstringAscii('FloatProperty'), meta]);
}

function makeBoolProp(name, val) {
  const meta = Buffer.alloc(10, 0);
  meta.writeInt32LE(0, 0);
  meta.writeInt32LE(0, 4);
  meta[8] = val ? 1 : 0;
  meta[9] = 0; // hasGuid
  return Buffer.concat([fstringAscii(name), fstringAscii('BoolProperty'), meta]);
}

(async () => {
  const ueRoot = path.join(data, 'MyUnrealGame');
  fs.mkdirSync(path.join(ueRoot, 'Engine', 'Binaries'), { recursive: true });
  fs.mkdirSync(path.join(ueRoot, 'DemoProj', 'Binaries', 'Win64'), { recursive: true });
  fs.mkdirSync(path.join(ueRoot, 'DemoProj', 'Saved', 'SaveGames'), { recursive: true });
  fs.writeFileSync(path.join(ueRoot, 'DemoProj.exe'), 'stub');
  fs.writeFileSync(path.join(ueRoot, 'DemoProj', 'Binaries', 'Win64', 'DemoProj-Win64-Shipping.exe'), 'real');

  // Create both an uncompressed GVAS save and a UE5 compressed zlib save
  const rawPayload = Buffer.concat([
    Buffer.from('GVAS\x02\x00\x00\x00', 'latin1'),
    makeIntProp('金币_3_0123456789ABCDEF0123456789ABCDEF', 500, true),
    makeFloatProp('PlayerHP', 88.5),
    makeBoolProp('UnlockGallery', false),
    fstringAscii('None')
  ]);
  const gvasPath = path.join(ueRoot, 'DemoProj', 'Saved', 'SaveGames', 'Slot1.sav');
  fs.writeFileSync(gvasPath, rawPayload);

  const compPayload = unreal.encodeSav({ format: 'ue-zlib-v2', blockSize: 131072, flag: 3 }, rawPayload.subarray(8));
  const compPath = path.join(ueRoot, 'DemoProj', 'Saved', 'SaveGames', 'CompressedSlot.sav');
  fs.writeFileSync(compPath, compPayload);

  const det = unreal.detect(ueRoot);
  assert.equal(det.engine, 'Unreal');
  assert.ok(det.shippingExe.endsWith('DemoProj-Win64-Shipping.exe'));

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
    let r = await call('/api/scan', 'POST', { path: data });
    assert.equal(r.status, 200);
    assert.equal(r.data.found.filter(x => x.engine === 'Unreal').length, 1);

    r = await call('/api/games', 'POST', { path: ueRoot });
    assert.equal(r.status, 200);
    assert.equal(r.data.game.engine, 'Unreal');
    const id = r.data.game.id;

    r = await call(`/api/games/${id}/unreal`);
    assert.equal(r.status, 200);
    assert.equal(r.data.files.length, 2);

    const compFile = r.data.files.find(f => f.name === 'CompressedSlot.sav');
    assert.equal(compFile.format, 'ue-zlib-v2');
    assert.equal(compFile.propCount, 3);

    r = await call(`/api/games/${id}/unreal?id=${compFile.id}`);
    assert.equal(r.status, 200);
    const gold = r.data.properties.find(p => p.name === '金币');
    const hp = r.data.properties.find(p => p.name === 'PlayerHP');
    const flag = r.data.properties.find(p => p.name === 'UnlockGallery');
    assert.equal(gold.value, 500);
    assert.equal(hp.value, 88.5);
    assert.equal(flag.value, false);

    // Update compressed UE save and verify backup + round-trip
    r = await call(`/api/games/${id}/unreal`, 'POST', {
      id: compFile.id,
      revision: r.data.revision,
      changes: { [gold.id]: 99999, [hp.id]: 999.5, [flag.id]: true }
    });
    assert.equal(r.status, 200);
    assert.ok(fs.existsSync(r.data.backup));

    r = await call(`/api/games/${id}/unreal?id=${compFile.id}`);
    assert.equal(r.data.properties.find(p => p.name === '金币').value, 99999);
    assert.equal(r.data.properties.find(p => p.name === 'PlayerHP').value, 999.5);
    assert.equal(r.data.properties.find(p => p.name === 'UnlockGallery').value, true);

    console.log('PASS: Unreal detect (Shipping exe), GVAS & zlib-compressed .sav parse/edit/backup');
  } finally {
    server.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
