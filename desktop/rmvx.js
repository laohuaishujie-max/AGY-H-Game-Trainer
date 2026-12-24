'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SAVE_SIZE = 16 * 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// --- Engine Detection: RPG Maker VX Ace / VX / XP, Wolf RPG, SRPG Studio, EasyRPG ---
function detectClassicEngine(root) {
  const full = path.resolve(root);
  if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isDirectory()) return null;

  const has = (...parts) => fs.existsSync(path.join(full, ...parts));
  const dataDir = path.join(full, 'Data');
  const hasDataDir = fs.lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory();

  // RPG Maker VX Ace / VX / XP
  if (has('Game.rgss3a') || (hasDataDir && has('Data', 'System.rvdata2'))) {
    return { root: full, name: readGameIniTitle(full) || path.basename(full), engine: 'VXAce', saveExt: '.rvdata2' };
  }
  if (has('Game.rgss2a') || (hasDataDir && has('Data', 'System.rvdata'))) {
    return { root: full, name: readGameIniTitle(full) || path.basename(full), engine: 'VX', saveExt: '.rvdata' };
  }
  if (has('Game.rgssad') || (hasDataDir && has('Data', 'System.rxdata'))) {
    return { root: full, name: readGameIniTitle(full) || path.basename(full), engine: 'XP', saveExt: '.rxdata' };
  }

  // Wolf RPG Editor
  if (has('Data.wolf') || (hasDataDir && (has('Data', 'BasicData') || has('Data', 'BasicData.wolf')))) {
    return { root: full, name: path.basename(full), engine: 'WolfRPG', launchOnly: true };
  }

  // SRPG Studio
  if (has('data.dts') && fs.readdirSync(full).some(n => /\.exe$/i.test(n))) {
    return { root: full, name: path.basename(full), engine: 'SRPGStudio', launchOnly: true };
  }

  // RPG Maker 2000 / 2003 / EasyRPG
  if (has('RPG_RT.ldb') || has('RPG_RT.lmt')) {
    return { root: full, name: path.basename(full), engine: 'EasyRPG', launchOnly: true };
  }

  // Additional popular indie / VN engines
  const rootFiles = (() => { try { return fs.readdirSync(full); } catch { return []; } })();
  const hasExe = rootFiles.some(n => /\.exe$/i.test(n));

  // KrKr / KiriKiri (吉里吉里)
  if (hasExe && (has('data.xp3') || rootFiles.some(n => /\.xp3$/i.test(n)))) {
    return { root: full, name: path.basename(full), engine: 'KrKr', launchOnly: true };
  }

  // TyranoScript / TyranoBuilder
  if (has('tyrano') || has('resources', 'app', 'tyrano')) {
    return { root: full, name: path.basename(full), engine: 'Tyrano', launchOnly: true };
  }

  // Godot
  if (hasExe && rootFiles.some(n => /\.pck$/i.test(n))) {
    return { root: full, name: path.basename(full), engine: 'Godot', launchOnly: true };
  }

  // GameMaker
  if (hasExe && has('data.win')) {
    return { root: full, name: path.basename(full), engine: 'GameMaker', launchOnly: true };
  }

  // RPG Developer Bakin
  if (hasExe && rootFiles.some(n => /\.rbpak$/i.test(n))) {
    return { root: full, name: path.basename(full), engine: 'Bakin', launchOnly: true };
  }

  // Electron (app.asar / resources/app)
  if (hasExe && (has('resources', 'app.asar') || has('LICENSE.electron.txt') || (has('resources', 'app', 'package.json') && has('resources.pak')))) {
    return { root: full, name: path.basename(full), engine: 'Electron', launchOnly: true };
  }

  return null;
}

function readGameIniTitle(root) {
  const ini = path.join(root, 'Game.ini');
  const stat = fs.lstatSync(ini, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 65536) return '';
  try {
    const raw = fs.readFileSync(ini);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); }
    catch { text = new TextDecoder('shift-jis').decode(raw); }
    const m = /^Title\s*=\s*(.+)$/im.exec(text);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

// --- Pure Node.js Ruby Marshal 4.8 Decoder & Encoder (for .rvdata2 / .rvdata / .rxdata) ---
function decodeMarshal(buf) {
  if (buf.length < 3 || buf[0] !== 4 || buf[1] !== 8) {
    throw new Error('不是有效的 Ruby Marshal 4.8 存档文件。');
  }
  let p = 2;
  const symbols = [];
  const objects = [];

  function readByte() {
    if (p >= buf.length) throw new Error('Marshal 数据意外结束。');
    return buf[p++];
  }
  function readBytes(n) {
    if (n < 0 || p + n > buf.length) throw new Error('Marshal 长度越界。');
    const slice = buf.subarray(p, p + n);
    p += n;
    return slice;
  }
  function readInt() {
    const c = readByte();
    const s = c > 127 ? c - 256 : c;
    if (s === 0) return 0;
    if (s >= 5) return s - 5;
    if (s <= -5) return s + 5;
    if (s > 0) {
      let val = 0;
      for (let i = 0; i < s; i++) val |= readByte() << (8 * i);
      return val;
    } else {
      const len = -s;
      let val = -1;
      for (let i = 0; i < len; i++) {
        val &= ~(0xff << (8 * i));
        val |= readByte() << (8 * i);
      }
      return val;
    }
  }
  function readSymbol() {
    const tag = readByte();
    if (tag === 0x3A) { // ':'
      const len = readInt();
      const name = readBytes(len).toString('utf8');
      symbols.push(name);
      return name;
    }
    if (tag === 0x3B) { // ';'
      const idx = readInt();
      if (idx < 0 || idx >= symbols.length) throw new Error('Marshal 符号引用越界。');
      return symbols[idx];
    }
    throw new Error(`期望符号标记，遇到 0x${tag.toString(16)}`);
  }

  function readValue() {
    const tag = readByte();
    switch (tag) {
      case 0x30: return null; // '0'
      case 0x54: return true; // 'T'
      case 0x46: return false; // 'F'
      case 0x69: return readInt(); // 'i' Fixnum
      case 0x3A: { // ':' Symbol
        const len = readInt();
        const name = readBytes(len).toString('utf8');
        symbols.push(name);
        return { __t: 'sym', v: name };
      }
      case 0x3B: { // ';' Symlink
        const idx = readInt();
        return { __t: 'sym', v: symbols[idx] };
      }
      case 0x40: { // '@' Object link
        const idx = readInt();
        return objects[idx];
      }
      case 0x66: { // 'f' Float
        const len = readInt();
        const raw = readBytes(len).toString('ascii');
        const node = { __t: 'float', raw };
        objects.push(node);
        return node;
      }
      case 0x6C: { // 'l' Bignum
        const sign = readByte();
        const len = readInt();
        const data = Buffer.from(readBytes(len * 2));
        const node = { __t: 'bignum', sign, data };
        objects.push(node);
        return node;
      }
      case 0x22: { // '"' Raw String
        const len = readInt();
        const data = Buffer.from(readBytes(len));
        const node = { __t: 'str', data };
        objects.push(node);
        return node;
      }
      case 0x5B: { // '[' Array
        const len = readInt();
        const arr = [];
        objects.push(arr);
        for (let i = 0; i < len; i++) arr.push(readValue());
        return arr;
      }
      case 0x7B: // '{' Hash
      case 0x7D: { // '}' Hash with default
        const len = readInt();
        const node = { __t: 'hash', pairs: [], hasDefault: tag === 0x7D, def: null };
        objects.push(node);
        for (let i = 0; i < len; i++) {
          const k = readValue();
          const v = readValue();
          node.pairs.push([k, v]);
        }
        if (tag === 0x7D) node.def = readValue();
        return node;
      }
      case 0x6F: { // 'o' Object
        const cls = readSymbol();
        const count = readInt();
        const node = { __t: 'obj', cls, ivars: [] };
        objects.push(node);
        for (let i = 0; i < count; i++) {
          const k = readSymbol();
          const v = readValue();
          node.ivars.push([k, v]);
        }
        return node;
      }
      case 0x49: { // 'I' IVAR wrapper (usually string + encoding)
        const inner = readValue();
        const count = readInt();
        const ivars = [];
        for (let i = 0; i < count; i++) {
          const k = readSymbol();
          const v = readValue();
          ivars.push([k, v]);
        }
        return { __t: 'ivar', inner, ivars };
      }
      case 0x75: { // 'u' UserDefined (_dump)
        const cls = readSymbol();
        const len = readInt();
        const data = Buffer.from(readBytes(len));
        const node = { __t: 'userdef', cls, data };
        objects.push(node);
        return node;
      }
      case 0x55: { // 'U' UserMarshal (marshal_dump)
        const cls = readSymbol();
        const node = { __t: 'usermarshal', cls, val: null };
        objects.push(node);
        node.val = readValue();
        return node;
      }
      case 0x43: { // 'C' UserClass
        const cls = readSymbol();
        const node = { __t: 'userclass', cls, val: null };
        objects.push(node);
        node.val = readValue();
        return node;
      }
      case 0x53: { // 'S' Struct
        const cls = readSymbol();
        const count = readInt();
        const node = { __t: 'struct', cls, members: [] };
        objects.push(node);
        for (let i = 0; i < count; i++) {
          const k = readSymbol();
          const v = readValue();
          node.members.push([k, v]);
        }
        return node;
      }
      case 0x2F: { // '/' Regexp
        const len = readInt();
        const data = Buffer.from(readBytes(len));
        const opts = readByte();
        const node = { __t: 'regexp', data, opts };
        objects.push(node);
        return node;
      }
      case 0x63: // 'c' Class
      case 0x6D: { // 'm' Module
        const len = readInt();
        const name = readBytes(len).toString('utf8');
        const node = { __t: tag === 0x63 ? 'class' : 'module', name };
        objects.push(node);
        return node;
      }
      default:
        throw new Error(`暂不支持的 Marshal 标记 0x${tag.toString(16)}（位置 ${p - 1}）。`);
    }
  }

  return readValue();
}

function encodeMarshal(root) {
  const chunks = [Buffer.from([4, 8])];
  const symMap = new Map();
  const objMap = new Map();
  let nextObjId = 0;

  function writeByte(b) { chunks.push(Buffer.from([b & 0xff])); }
  function writeBuf(b) { chunks.push(b); }
  function writeInt(n) {
    n = n | 0;
    if (n === 0) return writeByte(0);
    if (n > 0 && n < 123) return writeByte(n + 5);
    if (n < 0 && n > -124) return writeByte((n - 5) & 0xff);
    const bytes = [];
    let tmp = n;
    for (let i = 0; i < 4; i++) {
      bytes.push(tmp & 0xff);
      tmp >>= 8;
      if (n > 0 && tmp === 0) break;
      if (n < 0 && tmp === -1) break;
    }
    writeByte(n > 0 ? bytes.length : (-bytes.length) & 0xff);
    writeBuf(Buffer.from(bytes));
  }
  function writeSymbol(name) {
    if (symMap.has(name)) {
      writeByte(0x3B);
      writeInt(symMap.get(name));
    } else {
      symMap.set(name, symMap.size);
      const b = Buffer.from(name, 'utf8');
      writeByte(0x3A);
      writeInt(b.length);
      writeBuf(b);
    }
  }
  function checkObjLink(obj) {
    if (objMap.has(obj)) {
      writeByte(0x40);
      writeInt(objMap.get(obj));
      return true;
    }
    objMap.set(obj, nextObjId++);
    return false;
  }

  function writeValue(val) {
    if (val === null || val === undefined) return writeByte(0x30);
    if (val === true) return writeByte(0x54);
    if (val === false) return writeByte(0x46);
    if (typeof val === 'number') {
      writeByte(0x69);
      return writeInt(val);
    }
    if (Array.isArray(val)) {
      if (checkObjLink(val)) return;
      writeByte(0x5B);
      writeInt(val.length);
      for (const item of val) writeValue(item);
      return;
    }
    if (typeof val === 'object') {
      if (val.__t === 'sym') return writeSymbol(val.v);
      if (val.__t === 'ivar') {
        writeByte(0x49);
        writeValue(val.inner);
        writeInt(val.ivars.length);
        for (const [k, v] of val.ivars) { writeSymbol(k); writeValue(v); }
        return;
      }
      if (checkObjLink(val)) return;
      switch (val.__t) {
        case 'float': {
          const b = Buffer.from(val.raw, 'ascii');
          writeByte(0x66); writeInt(b.length); writeBuf(b); return;
        }
        case 'bignum': {
          writeByte(0x6C); writeByte(val.sign); writeInt(val.data.length / 2); writeBuf(val.data); return;
        }
        case 'str': {
          writeByte(0x22); writeInt(val.data.length); writeBuf(val.data); return;
        }
        case 'hash': {
          writeByte(val.hasDefault ? 0x7D : 0x7B);
          writeInt(val.pairs.length);
          for (const [k, v] of val.pairs) { writeValue(k); writeValue(v); }
          if (val.hasDefault) writeValue(val.def);
          return;
        }
        case 'obj': {
          writeByte(0x6F); writeSymbol(val.cls); writeInt(val.ivars.length);
          for (const [k, v] of val.ivars) { writeSymbol(k); writeValue(v); }
          return;
        }
        case 'userdef': {
          writeByte(0x75); writeSymbol(val.cls); writeInt(val.data.length); writeBuf(val.data); return;
        }
        case 'usermarshal': {
          writeByte(0x55); writeSymbol(val.cls); writeValue(val.val); return;
        }
        case 'userclass': {
          writeByte(0x43); writeSymbol(val.cls); writeValue(val.val); return;
        }
        case 'struct': {
          writeByte(0x53); writeSymbol(val.cls); writeInt(val.members.length);
          for (const [k, v] of val.members) { writeSymbol(k); writeValue(v); }
          return;
        }
        case 'regexp': {
          writeByte(0x2F); writeInt(val.data.length); writeBuf(val.data); writeByte(val.opts); return;
        }
        case 'class':
        case 'module': {
          const b = Buffer.from(val.name, 'utf8');
          writeByte(val.__t === 'class' ? 0x63 : 0x6D); writeInt(b.length); writeBuf(b); return;
        }
      }
    }
    throw new Error('无法编码的 Marshal 对象。');
  }

  writeValue(root);
  return Buffer.concat(chunks);
}

// --- Helper accessors for Ruby Marshal trees ---
function unwrapStr(v) {
  if (!v) return '';
  if (v.__t === 'ivar') return unwrapStr(v.inner);
  if (v.__t === 'str') return v.data.toString('utf8');
  return String(v);
}
function getHashVal(hashNode, symName) {
  if (!hashNode || hashNode.__t !== 'hash') return null;
  for (const [k, v] of hashNode.pairs) {
    if (k && k.__t === 'sym' && k.v === symName) return v;
  }
  return null;
}
function getIvar(obj, name) {
  if (!obj || obj.__t !== 'obj') return undefined;
  const pair = obj.ivars.find(([k]) => k === name);
  return pair ? pair[1] : undefined;
}
function setIvar(obj, name, value) {
  if (!obj || obj.__t !== 'obj') return false;
  const pair = obj.ivars.find(([k]) => k === name);
  if (pair) { pair[1] = value; return true; }
  return false;
}

function extractSaveSummary(root) {
  const party = getHashVal(root, 'party');
  const actorsObj = getHashVal(root, 'actors');
  const varsObj = getHashVal(root, 'variables');
  const swObj = getHashVal(root, 'switches');

  const gold = typeof getIvar(party, '@gold') === 'number' ? getIvar(party, '@gold') : null;
  const actors = [];
  const actorArr = getIvar(actorsObj, '@data');
  if (Array.isArray(actorArr)) {
    for (let i = 1; i < actorArr.length; i++) {
      const a = actorArr[i];
      if (!a || a.__t !== 'obj') continue;
      const name = unwrapStr(getIvar(a, '@name')) || `角色 #${i}`;
      const level = getIvar(a, '@level');
      const hp = getIvar(a, '@hp');
      const mp = getIvar(a, '@mp');
      if (typeof level === 'number' || typeof hp === 'number') {
        actors.push({ id: i, name, level: Number(level || 0), hp: Number(hp || 0), mp: Number(mp || 0) });
      }
    }
  }

  const variables = [];
  const varArr = getIvar(varsObj, '@data');
  if (Array.isArray(varArr)) {
    for (let i = 1; i < varArr.length; i++) {
      if (typeof varArr[i] === 'number') variables.push({ id: i, value: varArr[i] });
    }
  }

  const switches = [];
  const swArr = getIvar(swObj, '@data');
  if (Array.isArray(swArr)) {
    for (let i = 1; i < swArr.length; i++) {
      if (typeof swArr[i] === 'boolean' || swArr[i] === null) {
        switches.push({ id: i, value: !!swArr[i] });
      }
    }
  }

  return { gold, actors, variables, switches };
}

function listSaves(gameDir) {
  const full = path.resolve(gameDir);
  const dirs = [full];
  const subSave = path.join(full, 'Save');
  if (fs.lstatSync(subSave, { throwIfNoEntry: false })?.isDirectory()) dirs.push(subSave);
  const files = [];
  for (const dir of dirs) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || !/\.(rvdata2|rvdata|rxdata)$/i.test(e.name)) continue;
      if (!/^save/i.test(e.name)) continue;
      const fp = path.join(dir, e.name);
      const stat = fs.lstatSync(fp, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size || stat.size > MAX_SAVE_SIZE) continue;
      const bytes = fs.readFileSync(fp);
      let readable = false;
      let gold = null;
      try {
        const root = decodeMarshal(bytes);
        const sum = extractSaveSummary(root);
        readable = sum.gold !== null || sum.actors.length > 0 || sum.variables.length > 0;
        gold = sum.gold;
      } catch {}
      files.push({
        id: hash(fp),
        name: e.name,
        folder: dir,
        mtime: stat.mtimeMs,
        size: stat.size,
        revision: hash(bytes),
        readable,
        gold
      });
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { dirs, files };
}

function resolveSave(gameDir, saveId) {
  if (typeof saveId !== 'string' || !/^[a-f0-9]{64}$/.test(saveId)) throw new Error('请选择有效的 RPG Maker 存档。');
  const { files } = listSaves(gameDir);
  const hit = files.find(f => f.id === saveId);
  if (!hit) throw new Error('找不到对应的存档文件，请重新检测。');
  return { full: path.join(hit.folder, hit.name), name: hit.name, folder: hit.folder };
}

function inspectSave(gameDir, saveId) {
  const { full, name, folder } = resolveSave(gameDir, saveId);
  const bytes = fs.readFileSync(full);
  const root = decodeMarshal(bytes);
  const summary = extractSaveSummary(root);
  return { id: saveId, name, folder, revision: hash(bytes), ...summary };
}

function updateSave(gameDir, input) {
  const { full } = resolveSave(gameDir, input.id);
  const bytes = fs.readFileSync(full);
  if (input.revision && input.revision !== hash(bytes)) throw new Error('存档已变化，请重新检测。');

  const root = decodeMarshal(bytes);
  let changed = 0;

  if (typeof input.gold === 'number' && Number.isInteger(input.gold) && input.gold >= 0) {
    const party = getHashVal(root, 'party');
    if (setIvar(party, '@gold', input.gold)) changed++;
  }

  if (Array.isArray(input.actors)) {
    const actorsObj = getHashVal(root, 'actors');
    const actorArr = getIvar(actorsObj, '@data');
    if (Array.isArray(actorArr)) {
      for (const edit of input.actors) {
        const a = actorArr[edit.id];
        if (!a || a.__t !== 'obj') continue;
        if (Number.isInteger(edit.level) && edit.level >= 1 && edit.level <= 999 && setIvar(a, '@level', edit.level)) changed++;
        if (Number.isInteger(edit.hp) && edit.hp >= 1 && setIvar(a, '@hp', edit.hp)) changed++;
        if (Number.isInteger(edit.mp) && edit.mp >= 0 && setIvar(a, '@mp', edit.mp)) changed++;
      }
    }
  }

  if (input.variables && typeof input.variables === 'object') {
    const varsObj = getHashVal(root, 'variables');
    const varArr = getIvar(varsObj, '@data');
    if (Array.isArray(varArr)) {
      for (const [idStr, val] of Object.entries(input.variables)) {
        const id = Number(idStr);
        if (Number.isInteger(id) && id > 0 && id < varArr.length && Number.isInteger(Number(val))) {
          varArr[id] = Number(val);
          changed++;
        }
      }
    }
  }

  if (input.switches && typeof input.switches === 'object') {
    const swObj = getHashVal(root, 'switches');
    const swArr = getIvar(swObj, '@data');
    if (Array.isArray(swArr)) {
      for (const [idStr, val] of Object.entries(input.switches)) {
        const id = Number(idStr);
        if (Number.isInteger(id) && id > 0 && id < swArr.length) {
          swArr[id] = !!val;
          changed++;
        }
      }
    }
  }

  if (!changed) throw new Error('没有检测到有效的数值改动。');

  const nextBytes = encodeMarshal(root);
  // Verify round-trip decoding before touching disk
  decodeMarshal(nextBytes);

  const backup = `${full}.agy-${Date.now()}.bak`;
  const tmp = `${full}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(backup, bytes, { flag: 'wx' });
  fs.writeFileSync(tmp, nextBytes, { flag: 'wx' });
  try {
    if (!fs.readFileSync(full).equals(bytes)) throw new Error('写入期间存档已变化，已取消。');
    fs.renameSync(tmp, full);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
  return { ok: true, backup, revision: hash(nextBytes), changed };
}

module.exports = {
  detectClassicEngine,
  decodeMarshal,
  encodeMarshal,
  listSaves,
  inspectSave,
  updateSave
};
