'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const MAX_SAVE_SIZE = 16 * 1024 * 1024;
const PACKAGE_FILE_TAG = 0x9E2A83C1;
const UE_64_MARKER = 0x22222222;

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function findShippingExe(projectDir) {
  for (const arch of ['Win64', 'Win32']) {
    const binDir = path.join(projectDir, 'Binaries', arch);
    if (!fs.lstatSync(binDir, { throwIfNoEntry: false })?.isDirectory()) continue;
    const files = fs.readdirSync(binDir, { withFileTypes: true })
      .filter(e => e.isFile() && /\.exe$/i.test(e.name))
      .map(e => e.name);
    const shipping = files.find(n => /-Shipping\.exe$/i.test(n)) || files.find(n => !/CrashReportClient/i.test(n));
    if (shipping) return path.join(binDir, shipping);
  }
  return '';
}

function detect(root) {
  const full = path.resolve(root);
  const engineDir = path.join(full, 'Engine');
  if (!fs.lstatSync(engineDir, { throwIfNoEntry: false })?.isDirectory()) return null;
  if (!fs.lstatSync(path.join(engineDir, 'Binaries'), { throwIfNoEntry: false })?.isDirectory()) return null;

  const entries = fs.readdirSync(full, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'Engine' || entry.name.startsWith('.')) continue;
    const projDir = path.join(full, entry.name);
    const shippingExe = findShippingExe(projDir);
    if (shippingExe) {
      return {
        root: full,
        projectName: entry.name,
        exe: path.relative(full, shippingExe),
        shippingExe,
        name: path.basename(full),
        engine: 'Unreal'
      };
    }
  }
  return null;
}

function findSaveDirs(gameDir) {
  const info = detect(gameDir);
  if (!info) return [];
  const dirs = [];
  const candidates = [
    path.join(info.root, info.projectName, 'Saved', 'SaveGames')
  ];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, info.projectName, 'Saved', 'SaveGames'));
  }
  for (const dir of candidates) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) dirs.push(dir);
  }
  return dirs;
}

function decodeCompressedArchive(buf, hasFlagByte) {
  let p = 0;
  let blockSize = 131072;
  let flag = 0;
  const parts = [];

  while (p < buf.length) {
    if (p + 16 > buf.length) return null;
    if (buf.readUInt32LE(p) !== PACKAGE_FILE_TAG || buf.readUInt32LE(p + 4) !== UE_64_MARKER) return null;
    const bs = Number(buf.readBigUInt64LE(p + 8));
    if (!bs || bs > 16 * 1024 * 1024) return null;
    blockSize = bs;
    p += 16;
    if (hasFlagByte) {
      if (p >= buf.length) return null;
      flag = buf[p];
      p += 1;
    }
    if (p + 16 > buf.length) return null;
    const compTotal = Number(buf.readBigUInt64LE(p));
    const uncompTotal = Number(buf.readBigUInt64LE(p + 8));
    p += 16;
    if (compTotal <= 0 || compTotal > buf.length - p || uncompTotal <= 0 || uncompTotal > 64 * 1024 * 1024) return null;

    const chunks = [];
    let sumComp = 0;
    let sumUncomp = 0;
    while (sumComp < compTotal && p + 16 <= buf.length) {
      const c = Number(buf.readBigUInt64LE(p));
      const u = Number(buf.readBigUInt64LE(p + 8));
      if (c <= 0 || u <= 0 || c > compTotal) return null;
      chunks.push({ c, u });
      sumComp += c;
      sumUncomp += u;
      p += 16;
    }
    if (sumComp !== compTotal || sumUncomp !== uncompTotal || p + compTotal > buf.length) return null;

    for (const ch of chunks) {
      const inflated = zlib.inflateSync(buf.subarray(p, p + ch.c));
      if (inflated.length !== ch.u) return null;
      parts.push(inflated);
      p += ch.c;
    }
  }

  if (p !== buf.length || !parts.length) return null;
  return {
    format: hasFlagByte ? 'ue-zlib-v2' : 'ue-zlib-v1',
    blockSize,
    flag,
    raw: Buffer.concat(parts)
  };
}

function decodeSav(buf) {
  if (buf.length < 16) throw new Error('存档文件过小。');
  if (buf.subarray(0, 4).toString('ascii') === 'GVAS') {
    return { format: 'gvas', raw: Buffer.from(buf) };
  }
  if (buf.readUInt32LE(0) === PACKAGE_FILE_TAG && buf.readUInt32LE(4) === UE_64_MARKER) {
    const v2 = decodeCompressedArchive(buf, true);
    if (v2) return v2;
    const v1 = decodeCompressedArchive(buf, false);
    if (v1) return v1;
  }
  throw new Error('暂不支持此虚幻存档格式（可能已加密或使用非 Zlib 压缩）。');
}

function encodeSav(decoded, updatedRaw) {
  if (decoded.format === 'gvas') return Buffer.from(updatedRaw);
  const hasFlagByte = decoded.format === 'ue-zlib-v2';
  const blockSize = decoded.blockSize || 131072;
  const blocks = [];
  for (let off = 0; off < updatedRaw.length; off += blockSize) {
    const slice = updatedRaw.subarray(off, Math.min(off + blockSize, updatedRaw.length));
    const comp = zlib.deflateSync(slice);
    const headerSize = 16 + (hasFlagByte ? 1 : 0) + 16 + 16;
    const header = Buffer.alloc(headerSize);
    header.writeUInt32LE(PACKAGE_FILE_TAG, 0);
    header.writeUInt32LE(UE_64_MARKER, 4);
    header.writeBigUInt64LE(BigInt(blockSize), 8);
    let p = 16;
    if (hasFlagByte) {
      header[p] = decoded.flag || 3;
      p += 1;
    }
    header.writeBigUInt64LE(BigInt(comp.length), p);
    header.writeBigUInt64LE(BigInt(slice.length), p + 8);
    header.writeBigUInt64LE(BigInt(comp.length), p + 16);
    header.writeBigUInt64LE(BigInt(slice.length), p + 24);
    blocks.push(header, comp);
  }
  return Buffer.concat(blocks);
}

function readNameBefore(buf, typePos) {
  if (typePos >= 6 && buf[typePos - 1] === 0 && buf[typePos - 2] === 0) {
    for (let start = Math.max(0, typePos - 260); start <= typePos - 6; start++) {
      const len = buf.readInt32LE(start);
      if (len < -1 && len > -130 && start + 4 + (-len) * 2 === typePos) {
        return buf.subarray(start + 4, typePos - 2).toString('utf16le');
      }
    }
  }
  if (typePos >= 5 && buf[typePos - 1] === 0) {
    for (let start = Math.max(0, typePos - 140); start <= typePos - 5; start++) {
      const len = buf.readInt32LE(start);
      if (len > 1 && len < 130 && start + 4 + len === typePos) {
        const s = buf.subarray(start + 4, typePos - 1).toString('utf8');
        if (/^[\x20-\x7e]+$/.test(s)) return s;
      }
    }
  }
  return null;
}

function cleanPropName(rawName) {
  return rawName.replace(/_\d+_[0-9A-F]{32}$/i, '');
}

const TYPE_SPECS = [
  { type: 'int', needle: Buffer.from('\x0c\x00\x00\x00IntProperty\x00', 'latin1'), size: 4 },
  { type: 'float', needle: Buffer.from('\x0e\x00\x00\x00FloatProperty\x00', 'latin1'), size: 4 },
  { type: 'double', needle: Buffer.from('\x0f\x00\x00\x00DoubleProperty\x00', 'latin1'), size: 8 },
  { type: 'bool', needle: Buffer.from('\x0d\x00\x00\x00BoolProperty\x00', 'latin1'), size: 0 }
];

function parseProperties(raw) {
  const found = [];
  for (const spec of TYPE_SPECS) {
    let idx = 0;
    while ((idx = raw.indexOf(spec.needle, idx)) !== -1) {
      const after = idx + spec.needle.length;
      if (after + 10 > raw.length) break;
      const size = raw.readInt32LE(after);
      const arrIdx = raw.readInt32LE(after + 4);
      if (size === spec.size && arrIdx >= 0 && arrIdx < 10000) {
        const rawName = readNameBefore(raw, idx);
        if (rawName && !/^(StructProperty|ArrayProperty|MapProperty|SetProperty|StrProperty|NameProperty|ObjectProperty)$/.test(rawName)) {
          if (spec.type === 'bool') {
            const b = raw[after + 8];
            const hasGuid = raw[after + 9];
            if ((b === 0 || b === 1) && (hasGuid === 0 || hasGuid === 1)) {
              found.push({
                name: cleanPropName(rawName),
                type: 'bool',
                offset: after + 8,
                value: b === 1
              });
            }
          } else {
            const hasGuid = raw[after + 8];
            const valOffset = after + 9 + (hasGuid ? 16 : 0);
            if ((hasGuid === 0 || hasGuid === 1) && valOffset + spec.size <= raw.length) {
              let value;
              if (spec.type === 'int') value = raw.readInt32LE(valOffset);
              else if (spec.type === 'float') value = Number(raw.readFloatLE(valOffset).toPrecision(7));
              else value = Number(raw.readDoubleLE(valOffset).toPrecision(12));
              if (Number.isFinite(value)) {
                found.push({
                  name: cleanPropName(rawName),
                  type: spec.type,
                  offset: valOffset,
                  value
                });
              }
            }
          }
        }
      }
      idx = after;
    }
  }
  found.sort((a, b) => a.offset - b.offset);
  return found.map((item, i) => ({ id: `${item.type}:${item.offset}`, index: i + 1, ...item }));
}

function listSaves(gameDir) {
  const dirs = findSaveDirs(gameDir);
  const files = [];
  for (const dir of dirs) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !/\.sav$/i.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const stat = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size || stat.size > MAX_SAVE_SIZE) continue;
      const bytes = fs.readFileSync(full);
      let format = 'unknown';
      let propCount = 0;
      let readable = false;
      try {
        const dec = decodeSav(bytes);
        format = dec.format;
        propCount = parseProperties(dec.raw).length;
        readable = propCount > 0;
      } catch {}
      files.push({
        id: hash(full),
        name: e.name,
        folder: dir,
        fullPath: full,
        mtime: stat.mtimeMs,
        size: stat.size,
        revision: hash(bytes),
        format,
        propCount,
        readable
      });
    }
  }
  files.sort((a, b) => Number(b.readable) - Number(a.readable) || b.mtime - a.mtime);
  return { dirs, files: files.map(({ fullPath, ...pub }) => pub) };
}

function resolveSaveById(gameDir, saveId) {
  if (typeof saveId !== 'string' || !/^[a-f0-9]{64}$/.test(saveId)) throw new Error('请选择已识别的虚幻存档。');
  const dirs = findSaveDirs(gameDir);
  for (const dir of dirs) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !/\.sav$/i.test(e.name)) continue;
      const full = path.join(dir, e.name);
      if (hash(full) === saveId) return { full, name: e.name, folder: dir };
    }
  }
  throw new Error('找不到对应的存档文件，请重新检测。');
}

function inspectSave(gameDir, saveId) {
  const { full, name, folder } = resolveSaveById(gameDir, saveId);
  const bytes = fs.readFileSync(full);
  const decoded = decodeSav(bytes);
  const properties = parseProperties(decoded.raw);
  return {
    id: saveId,
    name,
    folder,
    format: decoded.format,
    revision: hash(bytes),
    properties
  };
}

function isGameRunning(gameDir) {
  if (process.platform !== 'win32') return false;
  const info = detect(gameDir);
  if (!info?.shippingExe) return false;
  const exeName = path.basename(info.shippingExe);
  try {
    const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${exeName}`, '/NH'], { encoding: 'utf8', windowsHide: true });
    return out.toLowerCase().includes(exeName.toLowerCase());
  } catch {
    return false;
  }
}

function updateSave(gameDir, input) {
  if (isGameRunning(gameDir)) {
    throw new Error('检测到游戏正在运行！请先彻底关闭游戏窗口再保存存档，否则游戏会把修改覆盖回原值。');
  }
  const { full } = resolveSaveById(gameDir, input.id);
  const bytes = fs.readFileSync(full);
  const currentRev = hash(bytes);
  if (input.revision && input.revision !== currentRev) throw new Error('存档已变化，请重新检测后再修改。');

  const decoded = decodeSav(bytes);
  const props = parseProperties(decoded.raw);
  const byId = new Map(props.map(p => [p.id, p]));
  const changes = input.changes && typeof input.changes === 'object' ? Object.entries(input.changes) : [];
  if (!changes.length) throw new Error('没有需要保存的改动。');

  const nextRaw = Buffer.from(decoded.raw);
  for (const [propId, newVal] of changes) {
    const p = byId.get(propId);
    if (!p) throw new Error(`找不到属性 ${propId}，请重新加载存档。`);
    if (p.type === 'bool') {
      nextRaw[p.offset] = newVal ? 1 : 0;
    } else if (p.type === 'int') {
      const n = Number(newVal);
      if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) throw new Error(`${p.name} 需要输入 32 位整数。`);
      nextRaw.writeInt32LE(n, p.offset);
    } else if (p.type === 'float') {
      const n = Number(newVal);
      if (!Number.isFinite(n)) throw new Error(`${p.name} 需要输入有效数字。`);
      nextRaw.writeFloatLE(n, p.offset);
    } else if (p.type === 'double') {
      const n = Number(newVal);
      if (!Number.isFinite(n)) throw new Error(`${p.name} 需要输入有效数字。`);
      nextRaw.writeDoubleLE(n, p.offset);
    }
  }

  if (nextRaw.equals(decoded.raw)) throw new Error('数值没有变化。');

  const nextBytes = encodeSav(decoded, nextRaw);
  // Round-trip verify before touching disk
  const verifyDec = decodeSav(nextBytes);
  const verifyProps = new Map(parseProperties(verifyDec.raw).map(p => [p.id, p]));
  for (const [propId, newVal] of changes) {
    const vp = verifyProps.get(propId);
    if (!vp) throw new Error('写入校验失败，未修改原档。');
    if (vp.type === 'bool' && vp.value !== !!newVal) throw new Error('布尔校验失败，未修改原档。');
    if (vp.type === 'int' && vp.value !== Number(newVal)) throw new Error('整数校验失败，未修改原档。');
  }

  const backup = `${full}.agy-${Date.now()}.bak`;
  const tmp = `${full}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(backup, bytes, { flag: 'wx' });
  fs.writeFileSync(tmp, nextBytes, { flag: 'wx' });
  try {
    if (!fs.readFileSync(full).equals(bytes)) throw new Error('写入期间存档被游戏改动，已取消。');
    fs.renameSync(tmp, full);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return { ok: true, backup, revision: hash(nextBytes), changedCount: changes.length };
}

module.exports = {
  detect,
  findSaveDirs,
  decodeSav,
  encodeSav,
  parseProperties,
  listSaves,
  inspectSave,
  updateSave
};
