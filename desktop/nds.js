'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// R4 / usrcheat.dat identifies ROMs by bitwise-inverted IEEE CRC32 of the first 512 bytes.
function romHeaderCrc32(header512) {
  return (~crc32(header512)) >>> 0;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const gbDecoder = new TextDecoder('gb18030');

function decodeText(bytes) {
  if (!bytes.length) return '';
  try { return utf8Decoder.decode(bytes); }
  catch { return gbDecoder.decode(bytes); }
}

function readCString(buf, pos) {
  let end = pos;
  while (end < buf.length && buf[end] !== 0) end++;
  const text = decodeText(buf.subarray(pos, end));
  return { text, next: Math.min(end + 1, buf.length) };
}

function align4(pos) {
  return (pos + 3) & ~3;
}

function readRom(romPath) {
  const full = path.resolve(romPath);
  if (!/\.nds$/i.test(full)) throw new Error('请选择 .nds 格式的 ROM 文件。');
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.size < 512) throw new Error('NDS ROM 文件不存在或长度无效。');
  const fd = fs.openSync(full, 'r');
  try {
    const header = Buffer.alloc(512);
    if (fs.readSync(fd, header, 0, 512, 0) < 512) throw new Error('无法读取 NDS ROM 文件头。');
    const romTitle = header.subarray(0, 12).toString('ascii').replace(/\0.*$/, '').trim();
    const gameCode = header.subarray(12, 16).toString('ascii').replace(/\0/g, '').trim().toUpperCase();
    const makerCode = header.subarray(16, 18).toString('ascii').replace(/\0/g, '').trim();
    const romVersion = header[0x1E];
    const crcNum = romHeaderCrc32(header);
    const crcHex = crcNum.toString(16).toUpperCase().padStart(8, '0');
    const fileName = path.basename(full);
    const stem = path.basename(full, path.extname(full));
    return {
      romPath: full,
      dir: path.dirname(full),
      fileName,
      name: stem || romTitle || gameCode || 'NDS Game',
      romTitle: romTitle || stem,
      gameCode: gameCode || 'XXXX',
      makerCode,
      romVersion,
      crc32: crcNum,
      crc32Hex: crcHex
    };
  } finally {
    fs.closeSync(fd);
  }
}

function findRomsInDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries
    .filter(e => e.isFile() && /\.nds$/i.test(e.name))
    .map(e => path.join(dir, e.name));
}

function inspectUsrcheatDb(filePath) {
  const full = path.resolve(filePath);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.size < 0x110) throw new Error('金手指数据库文件不存在或无效。');
  const buf = fs.readFileSync(full);
  const magic = buf.subarray(0, 12).toString('ascii');
  if (magic !== 'R4 CheatCode') throw new Error('不是有效的 R4 usrcheat.dat 文件（文件头不匹配）。');
  const title = readCString(buf, 0x10).text.trim();
  let gameCount = 0;
  for (let p = 0x100; p + 16 <= buf.length; p += 16) {
    const offset = buf.readUInt32LE(p + 8);
    if (offset === 0) break;
    gameCount++;
  }
  return { valid: true, path: full, title: title || path.basename(full), gameCount };
}

function parseGameBlock(buf, offset) {
  if (offset <= 0 || offset >= buf.length) return null;
  let pos = offset;
  const titleRes = readCString(buf, pos);
  pos = align4(titleRes.next);
  if (pos + 36 > buf.length) return null;
  const gameHeader = buf.readUInt32LE(pos);
  pos += 4;
  const itemCount = gameHeader & 0x0FFFFFFF;
  const masterCodes = [];
  for (let i = 0; i < 8; i++) {
    masterCodes.push(buf.readUInt32LE(pos));
    pos += 4;
  }

  const cheats = [];
  let currentFolder = '';
  let folderRemaining = 0;
  let folderOneHot = false;

  for (let i = 0; i < itemCount && pos + 4 <= buf.length; i++) {
    const flag = buf.readUInt32LE(pos);
    pos += 4;
    const isFolder = (flag & 0x10000000) !== 0;
    if (isFolder) {
      const childCount = flag & 0x00FFFFFF;
      const oneHot = (flag & 0x01000000) !== 0;
      const nameRes = readCString(buf, pos);
      const noteRes = readCString(buf, nameRes.next);
      pos = align4(noteRes.next);
      currentFolder = nameRes.text.trim() || '默认分组';
      folderRemaining = childCount;
      folderOneHot = oneHot;
      continue;
    }

    const entryWords = flag & 0x00FFFFFF;
    const nextPos = pos + entryWords * 4;
    const enabled = (flag & 0x01000000) !== 0;
    const nameRes = readCString(buf, pos);
    const noteRes = readCString(buf, nameRes.next);
    pos = align4(noteRes.next);
    const codes = [];
    if (pos + 4 <= buf.length) {
      const wordCount = buf.readUInt32LE(pos);
      pos += 4;
      for (let w = 0; w + 1 < wordCount && pos + 8 <= buf.length; w += 2) {
        const left = buf.readUInt32LE(pos).toString(16).toUpperCase().padStart(8, '0');
        const right = buf.readUInt32LE(pos + 4).toString(16).toUpperCase().padStart(8, '0');
        codes.push(`${left} ${right}`);
        pos += 8;
      }
    }
    if (nextPos > pos && nextPos <= buf.length) pos = nextPos;

    const folder = folderRemaining > 0 ? currentFolder : '常用金手指';
    const oneHot = folderRemaining > 0 ? folderOneHot : false;
    if (folderRemaining > 0) folderRemaining--;

    if (codes.length) {
      const hashInput = `${folder}|${nameRes.text}|${codes.join(',')}`;
      const id = 'db-' + crypto.createHash('sha1').update(hashInput).digest('hex').slice(0, 12);
      cheats.push({
        id,
        folder,
        oneHot,
        name: nameRes.text.trim() || '未命名金手指',
        note: noteRes.text.trim(),
        codes,
        enabled,
        source: 'db'
      });
    }
  }

  return { gameTitle: titleRes.text.trim(), masterCodes, cheats };
}

function lookupUsrcheat(filePath, gameCode, crc32Num) {
  const full = path.resolve(filePath);
  if (!fs.existsSync(full)) return { matchType: 'none', gameTitle: '', cheats: [] };
  const buf = fs.readFileSync(full);
  if (buf.length < 0x110 || buf.subarray(0, 12).toString('ascii') !== 'R4 CheatCode') {
    throw new Error('金手指数据库格式无效，请选择标准的 usrcheat.dat。');
  }
  const targetCode = String(gameCode || '').toUpperCase();
  let exactOffset = 0;
  let fallbackOffset = 0;

  for (let p = 0x100; p + 16 <= buf.length; p += 16) {
    const offset = buf.readUInt32LE(p + 8);
    if (offset === 0) break;
    const code = buf.subarray(p, p + 4).toString('ascii').replace(/\0/g, '').toUpperCase();
    if (code !== targetCode) continue;
    const entryCrc = buf.readUInt32LE(p + 4);
    if (entryCrc === (crc32Num >>> 0)) {
      exactOffset = offset;
      break;
    }
    if (!fallbackOffset) fallbackOffset = offset;
  }

  const chosen = exactOffset || fallbackOffset;
  if (!chosen) return { matchType: 'none', gameTitle: '', cheats: [] };
  const parsed = parseGameBlock(buf, chosen);
  if (!parsed) return { matchType: 'none', gameTitle: '', cheats: [] };
  return {
    matchType: exactOffset ? 'exact' : 'gameCode',
    gameTitle: parsed.gameTitle,
    cheats: parsed.cheats
  };
}

function normalizeCodes(input) {
  const rawLines = Array.isArray(input) ? input : String(input || '').split(/\r?\n/);
  const normalized = [];
  for (const raw of rawLines) {
    const line = String(raw || '').split(/[;#]/)[0].trim();
    if (!line) continue;
    const hex = line.replace(/[\s,]+/g, '').toUpperCase();
    if (!/^[0-9A-F]+$/.test(hex) || hex.length % 16 !== 0) {
      throw new Error(`金手指代码格式无效：「${line}」，每行应为 16 位十六进制（如 02000000 000F423F）。`);
    }
    for (let i = 0; i < hex.length; i += 16) {
      normalized.push(`${hex.slice(i, i + 8)} ${hex.slice(i + 8, i + 16)}`);
    }
  }
  if (!normalized.length) throw new Error('请输入至少一行有效的 Action Replay 金手指代码。');
  return normalized;
}

function cleanLine(text, fallback) {
  const s = String(text || '').replace(/[\r\n]+/g, ' ').trim();
  return s || fallback;
}

function formatMelonDS(cheats) {
  const groups = new Map();
  for (const c of cheats) {
    const cat = cleanLine(c.folder, 'AGY Cheats');
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(c);
  }
  const lines = [];
  for (const [cat, list] of groups.entries()) {
    lines.push(`CAT ${cat}`);
    for (const c of list) {
      lines.push(`CODE ${c.enabled ? 1 : 0} ${cleanLine(c.name, 'Cheat')}`);
      for (const codeLine of c.codes) lines.push(codeLine);
    }
    lines.push('');
  }
  return lines.join('\r\n');
}

function formatDeSmuME(cheats) {
  const lines = ['; cheats list', '; Generated by AGY Box'];
  for (const c of cheats) {
    const blob = c.codes.map(line => line.replace(/\s+/g, '')).join(',');
    const desc = cleanLine(c.folder ? `[${c.folder}] ${c.name}` : c.name, 'Cheat');
    lines.push(`AR ${c.enabled ? 1 : 0} ${blob} ; ${desc}`);
  }
  lines.push('');
  return lines.join('\r\n');
}

function detectEmulatorKind(exePath) {
  const name = path.basename(String(exePath || '')).toLowerCase();
  if (name.includes('melon')) return 'melonds';
  if (name.includes('desmume')) return 'desmume';
  return 'other';
}

function resolveDeSmuMECheatDir(emuPath, romDir) {
  if (!emuPath) return romDir;
  const emuDir = path.dirname(path.resolve(emuPath));
  const iniPath = path.join(emuDir, 'desmume.ini');
  try {
    if (fs.existsSync(iniPath)) {
      const text = fs.readFileSync(iniPath, 'utf8');
      const m = /^Cheats\s*=\s*(.+)$/im.exec(text);
      if (m && m[1].trim()) {
        const target = path.resolve(emuDir, m[1].trim());
        fs.mkdirSync(target, { recursive: true });
        return target;
      }
    }
  } catch {}
  const defaultDir = path.join(emuDir, 'Cheats');
  try {
    fs.mkdirSync(defaultDir, { recursive: true });
    return defaultDir;
  } catch {
    return romDir;
  }
}

function atomicWrite(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function syncCheatsToEmulator(game, cheats, emuPath, preferredFormat) {
  const romPath = game.romPath || game.dir;
  const romDir = path.dirname(romPath);
  const stem = path.basename(romPath, path.extname(romPath));
  const kind = preferredFormat || detectEmulatorKind(emuPath);
  const format = kind === 'desmume' ? 'dct' : 'mch';
  let targetFile;
  if (format === 'dct') {
    const cheatDir = resolveDeSmuMECheatDir(emuPath, romDir);
    targetFile = path.join(cheatDir, `${stem}.dct`);
  } else {
    targetFile = path.join(romDir, `${stem}.mch`);
  }
  const content = format === 'dct' ? formatDeSmuME(cheats) : formatMelonDS(cheats);
  atomicWrite(targetFile, content);
  return {
    format,
    filePath: targetFile,
    enabledCount: cheats.filter(c => c.enabled).length,
    totalCount: cheats.length
  };
}

module.exports = {
  crc32,
  romHeaderCrc32,
  readRom,
  findRomsInDir,
  inspectUsrcheatDb,
  lookupUsrcheat,
  normalizeCodes,
  formatMelonDS,
  formatDeSmuME,
  detectEmulatorKind,
  syncCheatsToEmulator
};
