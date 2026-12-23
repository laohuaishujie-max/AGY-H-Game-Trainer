'use strict';

const fs = require('node:fs');
const path = require('node:path');

const IL2CPP_MAGIC = 0xFAB11BAF;
const MAX_META_SIZE = 64 * 1024 * 1024;
const SKIP_NS_RE = /^(Unity|UnityEngine|UnityEditor|System|TMPro|Mono|Microsoft|Internal|MS\.|Newtonsoft|Google|Steamworks|Valve|FMOD|DOTween|DG\.|Cinemachine|Rewired|Spine|Live2D)/;
const SKIP_CLASS_RE = /^(UnityWebRequest|CharacterType|UnicodeCategory|NTSTATUS|IO_STATUS|SpeechSystemStatus)/;
const CLASS_KW_RE = /player|hero|chara|save|gallery|recollect|album|status|money|gold|coin|currency|inventory|item|shop|store|wallet|party|unit|gamemanager|gamedata|gamecontrol|unlock|cg\b|replay/i;
const ID_KW_RE = /^(player|hero|chara|savedata|gamedata|gallery|recollect|unlock|inventory|gold|money|coin|hp|maxhp|mp|maxmp|stamina|energy|atk|level|exp)\w*$/i;
const SKIP_KW_RE = /^(default|expected|expect|lv\d|level\d|characterlimit|status_|unity)/i;

function findDataDir(gameDir) {
  const full = path.resolve(gameDir);
  try {
    for (const e of fs.readdirSync(full, { withFileTypes: true })) {
      if (e.isDirectory() && /_Data$/i.test(e.name)) return path.join(full, e.name);
    }
  } catch {}
  return '';
}

function detectUnityBackend(gameDir) {
  const dataDir = findDataDir(gameDir);
  if (!dataDir) return { backend: 'unknown', dataDir: '', metaPath: '', assemblyPath: '' };
  const metaPath = path.join(dataDir, 'il2cpp_data', 'Metadata', 'global-metadata.dat');
  if (fs.existsSync(metaPath)) {
    return { backend: 'il2cpp', dataDir, metaPath, assemblyPath: '' };
  }
  const assemblyPath = path.join(dataDir, 'Managed', 'Assembly-CSharp.dll');
  if (fs.existsSync(assemblyPath)) {
    return { backend: 'mono', dataDir, metaPath: '', assemblyPath };
  }
  return { backend: 'unknown', dataDir, metaPath: '', assemblyPath: '' };
}

function parseIl2CppMetadata(metaPath) {
  const st = fs.lstatSync(metaPath, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size < 256) return { ok: false, encrypted: false, error: '元数据文件不存在或过小。' };
  if (st.size > MAX_META_SIZE) return { ok: false, encrypted: false, error: '元数据文件过大（超过 64 MB）。' };

  const buf = fs.readFileSync(metaPath);
  const magic = buf.readUInt32LE(0);
  if (magic !== IL2CPP_MAGIC) {
    return { ok: false, encrypted: true, version: 0, size: st.size, error: 'global-metadata.dat 已加密或混淆，暂无法直接解析类名。' };
  }
  const version = buf.readInt32LE(4);
  if (version < 24 || version > 39) {
    return { ok: false, encrypted: false, version, size: st.size, error: `暂未适配的 IL2CPP 元数据版本（v${version}）。` };
  }

  // Standard IL2CPP v24-v31 header offsets (table pairs: offset, size)
  const stringOff = buf.readUInt32LE(24);
  const stringSize = buf.readUInt32LE(28);
  const fieldsOff = buf.readUInt32LE(96);
  const fieldsSize = buf.readUInt32LE(100);
  const typeDefsOff = buf.readUInt32LE(160);
  const typeDefsSize = buf.readUInt32LE(164);

  if (stringOff + stringSize > buf.length || typeDefsOff + typeDefsSize > buf.length) {
    return { ok: false, encrypted: true, version, size: st.size, error: '元数据表偏移异常（可能已部分混淆）。' };
  }

  const getStr = off => {
    const start = stringOff + off;
    if (start < stringOff || start >= stringOff + stringSize) return '';
    const end = buf.indexOf(0, start);
    const limit = Math.min(end === -1 ? stringOff + stringSize : end, start + 128);
    return buf.subarray(start, limit).toString('utf8');
  };

  // Detect Il2CppTypeDefinition stride (v27+: 88 bytes, v24: 92 or 100 bytes)
  let tdSize = 88;
  let fieldCountOff = 68;
  if (version < 27) {
    tdSize = typeDefsSize % 92 === 0 ? 92 : (typeDefsSize % 100 === 0 ? 100 : 88);
    fieldCountOff = tdSize === 100 ? 76 : 72;
  }
  const fdSize = 12;
  const totalTypes = Math.floor(typeDefsSize / tdSize);
  const totalFields = Math.floor(fieldsSize / fdSize);

  const classes = [];
  for (let i = 0; i < totalTypes; i++) {
    const o = typeDefsOff + i * tdSize;
    const name = getStr(buf.readUInt32LE(o));
    const ns = getStr(buf.readUInt32LE(o + 4));
    if (!name || name.startsWith('<') && !CLASS_KW_RE.test(name)) continue;
    if (SKIP_CLASS_RE.test(name)) continue;
    if (ns && SKIP_NS_RE.test(ns)) continue;
    if (!CLASS_KW_RE.test(name)) continue;

    const fieldStart = buf.readInt32LE(o + 32);
    const fieldCount = buf.readUInt16LE(o + fieldCountOff);
    const fields = [];
    if (fieldStart >= 0 && fieldCount > 0 && fieldCount <= 80 && fieldStart + fieldCount <= totalFields) {
      for (let f = 0; f < fieldCount; f++) {
        const fname = getStr(buf.readUInt32LE(fieldsOff + (fieldStart + f) * fdSize));
        if (fname && !/^</.test(fname)) fields.push(fname);
      }
    }
    if (!fields.length && /^<.*>d__/.test(name)) continue;
    classes.push({
      name: ns ? `${ns}.${name}` : name,
      fieldCount: fields.length,
      fields: fields.slice(0, 24)
    });
  }

  // Sort: classes with real game fields first, then alphabetical
  classes.sort((a, b) => Number(b.fieldCount > 0) - Number(a.fieldCount > 0) || b.fieldCount - a.fieldCount || a.name.localeCompare(b.name));

  // Extract standalone notable identifiers from string table
  const strBuf = buf.subarray(stringOff, stringOff + stringSize);
  const keywords = new Set();
  let pos = 0;
  while (pos < strBuf.length && keywords.size < 60) {
    const end = strBuf.indexOf(0, pos);
    const tokEnd = end === -1 ? strBuf.length : end;
    const len = tokEnd - pos;
    if (len >= 2 && len <= 28) {
      const s = strBuf.subarray(pos, tokEnd).toString('utf8');
      if (ID_KW_RE.test(s) && !SKIP_KW_RE.test(s)) keywords.add(s);
    }
    pos = tokEnd + 1;
  }

  return {
    ok: true,
    encrypted: false,
    backend: 'il2cpp',
    version,
    size: st.size,
    totalTypes,
    totalFields,
    classes: classes.slice(0, 48),
    keywords: [...keywords].slice(0, 40)
  };
}

function inspectUnityGame(gameDir) {
  const info = detectUnityBackend(gameDir);
  if (info.backend === 'il2cpp') {
    const parsed = parseIl2CppMetadata(info.metaPath);
    return { ...parsed, backend: 'il2cpp', metaPath: info.metaPath };
  }
  if (info.backend === 'mono') {
    const st = fs.lstatSync(info.assemblyPath, { throwIfNoEntry: false });
    return {
      ok: true,
      encrypted: false,
      backend: 'mono',
      version: 0,
      size: st?.size || 0,
      assemblyPath: info.assemblyPath,
      totalTypes: 0,
      classes: [],
      keywords: [],
      note: '检测到 Unity Mono（Assembly-CSharp.dll），未混淆且支持后续脚本反射适配。'
    };
  }
  return { ok: false, encrypted: false, backend: 'unknown', error: '未检测到 IL2CPP 或 Mono 元数据文件。' };
}

module.exports = {
  detectUnityBackend,
  parseIl2CppMetadata,
  inspectUnityGame
};
