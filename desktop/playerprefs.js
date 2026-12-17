'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const saves = require('./saves');

const SYSTEM_KEY_RE = /^(Screenmanager\b|unity\.|__unity)/i;

function readAppInfo(gameDir) {
  const found = saves.unity(gameDir);
  if (!found) return null;
  const dataDir = path.join(gameDir, path.parse(found.exe).name + '_Data');
  const infoPath = path.join(dataDir, 'app.info');
  const stat = fs.lstatSync(infoPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 4096) return null;
  const lines = fs.readFileSync(infoPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const company = (lines[0] || '').trim();
  const product = (lines[1] || '').trim();
  if (!company || !product) return null;
  if (/[\\/\x00-\x1f]/.test(company) || /[\\/\x00-\x1f]/.test(product)) return null;
  return {
    company,
    product,
    regPath: `HKCU:\\Software\\${company}\\${product}`
  };
}

function stripUnityHash(rawName) {
  return rawName.replace(/_h\d+$/, '');
}

function runPs(script) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message || '注册表操作失败。').trim()));
        resolve(stdout.trim());
      }
    );
  });
}

function psLiteral(str) {
  return "'" + String(str).replace(/'/g, "''") + "'";
}

async function listPlayerPrefs(gameDir) {
  const info = readAppInfo(gameDir);
  if (!info) return { supported: false, reason: '未检测到 Unity app.info 信息。', entries: [] };
  if (process.platform !== 'win32') return { supported: false, reason: 'PlayerPrefs 注册表读取仅支持 Windows。', entries: [] };

  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $path = ${psLiteral(info.regPath)}
    if (-not (Test-Path -LiteralPath $path)) {
      Write-Output '{"exists":false,"entries":[]}'
      exit 0
    }
    $key = Get-Item -LiteralPath $path
    $list = @()
    foreach ($name in $key.GetValueNames()) {
      $kind = $key.GetValueKind($name).ToString()
      $val = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($kind -eq 'Binary' -and $val -is [byte[]]) {
        $b64 = [Convert]::ToBase64String($val)
        $list += @{ rawName = $name; kind = $kind; base64 = $b64 }
      } elseif ($kind -eq 'DWord' -or $kind -eq 'QWord') {
        $list += @{ rawName = $name; kind = $kind; num = [string]$val }
      } elseif ($kind -eq 'String' -or $kind -eq 'ExpandString') {
        $list += @{ rawName = $name; kind = $kind; str = [string]$val }
      }
    }
    $out = @{ exists = $true; entries = $list }
    $out | ConvertTo-Json -Depth 4 -Compress
  `;

  const raw = await runPs(script);
  const parsed = raw ? JSON.parse(raw) : { exists: false, entries: [] };
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : parsed.entries ? [parsed.entries] : [];

  const entries = [];
  for (const item of rawEntries) {
    const rawName = String(item.rawName || '');
    if (!rawName) continue;
    const name = stripUnityHash(rawName);
    const isSystem = SYSTEM_KEY_RE.test(name);
    if (item.kind === 'DWord') {
      entries.push({
        rawName,
        name,
        kind: 'DWord',
        valueType: 'int',
        value: Number(item.num),
        isSystem
      });
    } else if (item.kind === 'QWord') {
      const bi = BigInt(item.num);
      const buf = Buffer.alloc(8);
      buf.writeBigInt64LE(bi);
      const asDouble = buf.readDoubleLE(0);
      // Heuristic: Unity stores floats as IEEE-754 double bits in QWord, ints as small integers.
      const looksLikeInt = bi >= -2147483648n && bi <= 2147483647n;
      const looksLikeFloat = !looksLikeInt && Number.isFinite(asDouble) && Math.abs(asDouble) > 1e-12 && Math.abs(asDouble) < 1e15;
      entries.push({
        rawName,
        name,
        kind: 'QWord',
        valueType: looksLikeFloat ? 'float' : 'int',
        value: looksLikeFloat ? Number(asDouble.toPrecision(7)) : Number(bi),
        isSystem
      });
    } else if (item.kind === 'Binary' && typeof item.base64 === 'string') {
      const bytes = Buffer.from(item.base64, 'base64');
      const trimmed = bytes.length && bytes[bytes.length - 1] === 0 ? bytes.subarray(0, bytes.length - 1) : bytes;
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(trimmed); }
      catch { continue; }
      if (text.length > 4000) continue;
      entries.push({
        rawName,
        name,
        kind: 'Binary',
        valueType: 'string',
        value: text,
        isSystem
      });
    } else if (item.kind === 'String' || item.kind === 'ExpandString') {
      entries.push({
        rawName,
        name,
        kind: 'String',
        valueType: 'string',
        value: String(item.str || ''),
        isSystem
      });
    }
  }

  entries.sort((a, b) => Number(a.isSystem) - Number(b.isSystem) || a.name.localeCompare(b.name));
  return {
    supported: true,
    exists: !!parsed.exists,
    company: info.company,
    product: info.product,
    regPath: `HKCU\\Software\\${info.company}\\${info.product}`,
    entries
  };
}

async function updatePlayerPref(gameDir, input, backupDir) {
  const info = readAppInfo(gameDir);
  if (!info) throw new Error('未检测到 Unity app.info 信息。');
  const rawName = String(input.rawName || '');
  if (!rawName || rawName.length > 256 || /[\x00-\x1f]/.test(rawName)) throw new Error('注册表键名无效。');

  const current = await listPlayerPrefs(gameDir);
  const existing = current.entries.find(e => e.rawName === rawName);
  if (!existing) throw new Error('该 PlayerPrefs 键不存在，请重新检测。');

  let backupFile = '';
  if (backupDir) {
    fs.mkdirSync(backupDir, { recursive: true });
    backupFile = path.join(backupDir, `playerprefs-${Date.now()}.json`);
    fs.writeFileSync(backupFile, JSON.stringify({
      regPath: current.regPath,
      time: new Date().toISOString(),
      entries: current.entries
    }, null, 2), 'utf8');
  }

  let writeCmd = '';
  if (existing.kind === 'DWord') {
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) throw new Error('请输入有效的 32 位整数。');
    writeCmd = `Set-ItemProperty -LiteralPath $path -Name $name -Value ([int]${n}) -Type DWord`;
  } else if (existing.kind === 'QWord') {
    const n = Number(input.value);
    if (!Number.isFinite(n)) throw new Error('请输入有效数字。');
    let bi;
    if (existing.valueType === 'float' || !Number.isInteger(n)) {
      const buf = Buffer.alloc(8);
      buf.writeDoubleLE(n, 0);
      bi = buf.readBigInt64LE(0);
    } else {
      bi = BigInt(n);
    }
    writeCmd = `Set-ItemProperty -LiteralPath $path -Name $name -Value ([long]${bi.toString()}) -Type QWord`;
  } else if (existing.kind === 'Binary') {
    const text = String(input.value ?? '');
    if (text.length > 4000) throw new Error('字符串长度不能超过 4000 字符。');
    const bytes = Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])]);
    writeCmd = `$bytes = [Convert]::FromBase64String(${psLiteral(bytes.toString('base64'))}); Set-ItemProperty -LiteralPath $path -Name $name -Value $bytes -Type Binary`;
  } else {
    const text = String(input.value ?? '');
    if (text.length > 4000) throw new Error('字符串长度不能超过 4000 字符。');
    writeCmd = `Set-ItemProperty -LiteralPath $path -Name $name -Value ${psLiteral(text)} -Type String`;
  }

  const script = `
    $ErrorActionPreference = 'Stop'
    $path = ${psLiteral(info.regPath)}
    $name = ${psLiteral(rawName)}
    if (-not (Test-Path -LiteralPath $path)) { throw '注册表路径不存在。' }
    ${writeCmd}
    Write-Output 'OK'
  `;

  await runPs(script);
  return { ok: true, backupFile, rawName, name: existing.name };
}

module.exports = {
  readAppInfo,
  stripUnityHash,
  listPlayerPrefs,
  updatePlayerPref
};
