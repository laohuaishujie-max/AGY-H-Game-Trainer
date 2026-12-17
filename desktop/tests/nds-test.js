'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-nds-test-'));
process.env.AGY_DATA_DIR = data;

const nds = require('../nds.js');
const { server } = require('../server.js');

function makeNdsRom(filePath, title, gameCode, extraByte = 0) {
  const buf = Buffer.alloc(1024, 0);
  buf.write(title.slice(0, 12), 0, 'ascii');
  buf.write(gameCode.slice(0, 4), 12, 'ascii');
  buf.write('01', 16, 'ascii');
  buf[0x1E] = extraByte;
  fs.writeFileSync(filePath, buf);
  return nds.readRom(filePath);
}

function pad4(buf) {
  const rem = buf.length % 4;
  return rem ? Buffer.concat([buf, Buffer.alloc(4 - rem, 0)]) : buf;
}

function buildUsrcheatDat(filePath, entries) {
  // Header: 0x100 bytes
  const header = Buffer.alloc(0x100, 0);
  header.write('R4 CheatCode', 0, 'ascii');
  header.writeUInt32LE(0x00010000, 0x0C);
  header.write('AGY Test Cheat DB', 0x10, 'utf8');

  const indexTableSize = (entries.length + 1) * 16;
  const blocks = [];
  let currentOffset = 0x100 + indexTableSize;
  const indexBuf = Buffer.alloc(indexTableSize, 0);

  entries.forEach((entry, idx) => {
    indexBuf.write(entry.gameCode.slice(0, 4), idx * 16, 'ascii');
    indexBuf.writeUInt32LE(entry.crc32 >>> 0, idx * 16 + 4);
    indexBuf.writeUInt32LE(currentOffset, idx * 16 + 8);

    const parts = [];
    parts.push(pad4(Buffer.concat([Buffer.from(entry.title, 'utf8'), Buffer.from([0])])));
    const totalItems = entry.items.length;
    const gameHeader = Buffer.alloc(4);
    gameHeader.writeUInt32LE((0xF0000000 | totalItems) >>> 0, 0);
    parts.push(gameHeader);
    parts.push(Buffer.alloc(32, 0)); // 8 master code uint32s

    for (const item of entry.items) {
      if (item.folder) {
        const flag = Buffer.alloc(4);
        const fVal = (0x10000000 | (item.oneHot ? 0x01000000 : 0) | (item.childCount & 0x00FFFFFF)) >>> 0;
        flag.writeUInt32LE(fVal, 0);
        const strings = pad4(Buffer.concat([
          Buffer.from(item.name, 'utf8'), Buffer.from([0]),
          Buffer.from(item.note || '', 'utf8'), Buffer.from([0])
        ]));
        parts.push(flag, strings);
      } else {
        const strings = pad4(Buffer.concat([
          Buffer.from(item.name, 'utf8'), Buffer.from([0]),
          Buffer.from(item.note || '', 'utf8'), Buffer.from([0])
        ]));
        const words = [];
        for (const line of item.codes) {
          const [l, r] = line.split(/\s+/);
          words.push(parseInt(l, 16) >>> 0, parseInt(r, 16) >>> 0);
        }
        const codeBuf = Buffer.alloc(4 + words.length * 4);
        codeBuf.writeUInt32LE(words.length, 0);
        words.forEach((w, wi) => codeBuf.writeUInt32LE(w, 4 + wi * 4));
        const body = Buffer.concat([strings, codeBuf]);
        const flag = Buffer.alloc(4);
        const fVal = ((item.enabled ? 0x01000000 : 0) | ((body.length / 4) & 0x00FFFFFF)) >>> 0;
        flag.writeUInt32LE(fVal, 0);
        parts.push(flag, body);
      }
    }

    const block = Buffer.concat(parts);
    blocks.push(block);
    currentOffset += block.length;
  });

  fs.writeFileSync(filePath, Buffer.concat([header, indexBuf, ...blocks]));
}

(async () => {
  const romDir = path.join(data, 'roms');
  fs.mkdirSync(romDir, { recursive: true });
  const romA = makeNdsRom(path.join(romDir, '口袋妖怪 心金.nds'), 'POKEMON HG', 'IPKE', 0);
  const romPatched = makeNdsRom(path.join(romDir, '口袋妖怪 心金 汉化版.nds'), 'POKEMON HG', 'IPKE', 1);
  assert.equal(romA.gameCode, 'IPKE');
  assert.notEqual(romA.crc32, romPatched.crc32);

  const dbPath = path.join(data, 'usrcheat.dat');
  buildUsrcheatDat(dbPath, [{
    gameCode: 'IPKE',
    crc32: romA.crc32,
    title: 'Pokemon HeartGold (U)',
    items: [
      { folder: true, name: '常用修改', note: '基础金手指', childCount: 1, oneHot: false },
      { name: '无限金钱', note: '按 Select 生效', enabled: false, codes: ['94000130 FFFB0000', '0211186C 000F423F', 'D2000000 00000000'] },
      { folder: true, name: '经验倍率', note: '只能选一个', childCount: 2, oneHot: true },
      { name: '经验 2 倍', note: '', enabled: false, codes: ['02001000 00000002'] },
      { name: '经验 4 倍', note: '', enabled: false, codes: ['02001000 00000004'] }
    ]
  }]);

  const dbInfo = nds.inspectUsrcheatDb(dbPath);
  assert.equal(dbInfo.valid, true);
  assert.equal(dbInfo.gameCount, 1);

  const exactLookup = nds.lookupUsrcheat(dbPath, romA.gameCode, romA.crc32);
  assert.equal(exactLookup.matchType, 'exact');
  assert.equal(exactLookup.cheats.length, 3);

  const patchedLookup = nds.lookupUsrcheat(dbPath, romPatched.gameCode, romPatched.crc32);
  assert.equal(patchedLookup.matchType, 'gameCode');
  assert.equal(patchedLookup.cheats.length, 3);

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
    // 1. Scan directory should find both .nds ROMs
    let r = await call('/api/scan', 'POST', { path: romDir });
    assert.equal(r.status, 200);
    assert.equal(r.data.found.filter(x => x.engine === 'NDS').length, 2);

    // 2. Configure usrcheat.dat and a dummy melonDS.exe
    const fakeMelon = path.join(data, 'melonDS.exe');
    fs.writeFileSync(fakeMelon, '');
    r = await call('/api/nds/config', 'POST', { emulatorPath: fakeMelon, cheatDbPath: dbPath });
    assert.equal(r.status, 200);
    assert.equal(r.data.emulatorKind, 'melonds');
    assert.equal(r.data.cheatDbInfo.gameCount, 1);

    // 3. Add NDS ROM to library
    r = await call('/api/games', 'POST', { path: romA.romPath });
    assert.equal(r.status, 200);
    assert.equal(r.data.game.engine, 'NDS');
    assert.equal(r.data.game.gameCode, 'IPKE');
    const id = r.data.game.id;

    // 4. Fetch NDS cheats
    r = await call(`/api/games/${id}/nds`);
    assert.equal(r.status, 200);
    assert.equal(r.data.matchType, 'exact');
    assert.equal(r.data.cheats.length, 3);

    // 5. Toggle cheats including oneHot exclusivity
    const moneyId = r.data.cheats.find(c => c.name === '无限金钱').id;
    const exp2Id = r.data.cheats.find(c => c.name === '经验 2 倍').id;
    const exp4Id = r.data.cheats.find(c => c.name === '经验 4 倍').id;

    r = await call(`/api/games/${id}/nds/toggle`, 'POST', { id: moneyId, enabled: true });
    assert.equal(r.data.cheats.find(c => c.id === moneyId).enabled, true);

    r = await call(`/api/games/${id}/nds/toggle`, 'POST', { id: exp2Id, enabled: true });
    assert.equal(r.data.cheats.find(c => c.id === exp2Id).enabled, true);
    r = await call(`/api/games/${id}/nds/toggle`, 'POST', { id: exp4Id, enabled: true });
    assert.equal(r.data.cheats.find(c => c.id === exp2Id).enabled, false);
    assert.equal(r.data.cheats.find(c => c.id === exp4Id).enabled, true);

    // 6. Add & delete custom AR cheat
    r = await call(`/api/games/${id}/nds/custom`, 'POST', {
      name: '穿墙',
      folder: '自定义',
      codes: '94000130 FCFD0200\n12060C20 00000200\nD2000000 00000000'
    });
    assert.equal(r.status, 200);
    const custom = r.data.cheats.find(c => c.name === '穿墙');
    assert.ok(custom && custom.enabled);

    // 7. Sync to melonDS (.mch) and DeSmuME (.dct)
    r = await call(`/api/games/${id}/nds/sync`, 'POST', {});
    assert.equal(r.status, 200);
    assert.equal(r.data.format, 'mch');
    assert.equal(r.data.enabledCount, 3);
    const mchText = fs.readFileSync(r.data.filePath, 'utf8');
    assert.ok(mchText.includes('CAT 常用修改'));
    assert.ok(mchText.includes('CODE 1 无限金钱'));
    assert.ok(mchText.includes('94000130 FFFB0000'));

    r = await call(`/api/games/${id}/nds/sync`, 'POST', { format: 'desmume' });
    assert.equal(r.status, 200);
    assert.equal(r.data.format, 'dct');
    const dctText = fs.readFileSync(r.data.filePath, 'utf8');
    assert.ok(dctText.includes('AR 1 94000130FFFB0000,0211186C000F423F,D200000000000000 ; [常用修改] 无限金钱'));

    // 8. Export endpoint
    r = await call(`/api/games/${id}/nds/export?format=dct`);
    assert.equal(r.status, 200);
    assert.ok(r.data.fileName.endsWith('.dct'));

    // 9. Delete custom cheat & remove game
    r = await call(`/api/games/${id}/nds/delete-custom`, 'POST', { id: custom.id });
    assert.equal(r.status, 200);
    assert.equal(r.data.cheats.length, 3);

    r = await call(`/api/games/${id}/remove`, 'POST');
    assert.equal(r.status, 200);
    assert.ok(!fs.existsSync(path.join(data, 'config', `${id}.nds.json`)));

    console.log('PASS: NDS ROM header/CRC32, usrcheat.dat exact & fallback match, one-hot toggles, custom AR, melonDS .mch & DeSmuME .dct sync');
  } finally {
    server.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
