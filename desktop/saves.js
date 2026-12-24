'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const limit = 8 * 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const allowed = new Set(['Money','Level','Exp','Medal','RLMLevel','RLMExp','RLMWinTokenRemain']);

// Read only the root member layout. Never instantiate serialized game objects.
function yokai(bytes, slot) {
  let p=0;
  function check(ok) { if (!ok) throw Error('存档结构不匹配，已停止。'); }
  function take(n) { check(n>=0 && p+n<=bytes.length); p+=n; return bytes.subarray(p-n,p); }
  function byte() { return take(1)[0]; }
  function int() { return take(4).readInt32LE(); }
  function str() {
    let n=byte();
    if (n>=128) { const hi=byte(); check(hi<128); n=n-128+128*hi; }
    return take(n).toString('utf8');
  }
  check(take(17).toString('hex')==='0001000000ffffffff0100000000000000' && bytes.at(-1)===11);
  check(byte()===12);
  const lib=int();
  check(str().startsWith('Assembly-CSharp,') && byte()===5 && int()===1 && str()==='SaveData');
  const count=int();
  check(count>10 && count<=512);
  const names=Array.from({length:count},str);
  check(new Set(names).size===count && names.slice(0,8).join(',')==='SaveUnixTime,Slot,PlayerName,InitDifficultyMode,TimeSave,Money,Level,Exp');
  const types=take(count);
  const info=Array.from(types,t=>{
    check(t<=7);
    if (t===0 || t===7) return byte();
    if (t===3) return str();
    if (t===4) {const name=str();check(int()===lib);return name;}
  });
  check(int()===lib);
  const fields={};
  const widths={1:1,2:1,6:8,7:2,8:4,9:8,10:1,11:4,12:8,13:8,14:2,15:4,16:8};
  for (const [i,key] of names.entries()) {
    if (types[i]===0) {
      const offset=p, raw=take(widths[info[i]]);
      if (key==='Slot') check(info[i]===8 && raw.readInt32LE()===slot);
      if (allowed.has(key) && info[i]===8) fields[key]={offset,value:raw.readInt32LE()};
    } else {
      const record=byte();
      if (record===9) int();
      else if (record===6) {int();str();}
      else if (record===5) {
        int();
        check(types[i]===4 && str()===info[i]);
        check(int()===1 && str()==='value__' && byte()===0 && byte()===8 && int()===lib);
        int();
      } else check(record===10);
    }
  }
  check(fields.Money && fields.Level && fields.Exp);
  return fields;
}

function unity(root) {
  const names=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isFile() && /\.exe$/i.test(e.name)
    && fs.statSync(path.join(root,path.parse(e.name).name+'_Data'),{throwIfNoEntry:false})?.isDirectory());
  if (names.length!==1) return;
  const dataDir = path.join(root, path.parse(names[0].name).name + '_Data');
  const hasPlayerDll = fs.existsSync(path.join(root, 'UnityPlayer.dll'));
  const hasUnityData = fs.existsSync(path.join(dataDir, 'globalgamemanagers'))
    || fs.existsSync(path.join(dataDir, 'Managed', 'Assembly-CSharp.dll'))
    || fs.existsSync(path.join(dataDir, 'Managed', 'UnityEngine.dll'))
    || fs.existsSync(path.join(dataDir, 'Mono'));
  if (!hasPlayerDll && !hasUnityData) return;
  return {root,name:path.basename(root),exe:names[0].name,engine:'Unity',launchOnly:true};
}
function folder(root,...parts) {
  let dir=root;
  for(const part of parts) {
    if(!part || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part)) return;
    dir=path.join(dir,part);
    if(!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) return;
  }
  return dir;
}
function locations(game) {
  const root=game.dir;
  const dirs=new Set();
  const add=(dir)=>{if(dir) dirs.add(dir);};
  for(const name of ['SaveData','save','saves']) add(folder(root,name));
  const found=unity(root);
  let specific, knownEncrypted=false;
  if(found) {
    const data=folder(root,path.parse(found.exe).name+'_Data');
    if(data) {
      for(const name of ['SaveData','save','saves']) add(folder(data,name));
      const info=path.join(data,'app.info');
      const stat=fs.lstatSync(info,{throwIfNoEntry:false});
      if(stat?.isFile() && stat.size<2048){
        const [company,product]=fs.readFileSync(info,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/);
        if(company==='Secret Labo' && product==='Yokai Art 2') specific=folder(data,'SaveData');
        knownEncrypted=company==='Playmeow' && product==='CaoCaosAmbition';
        if(process.env.USERPROFILE) {
          const low=folder(process.env.USERPROFILE,'AppData','LocalLow',company,product);
          if(low){
            add(low);
            for(const sub of ['SaveData','save','saves']) add(folder(low,sub));
            try {
              for(const ent of fs.readdirSync(low,{withFileTypes:true})) {
                if(ent.isDirectory() && !/^(unity|analytics|cache|crashes|logs)$/i.test(ent.name)) {
                  const subDir = path.join(low, ent.name);
                  add(subDir);
                  for(const sub of ['SaveData','save','saves']) add(folder(subDir,sub));
                }
              }
            } catch {}
          }
        }
      }
    }
  }
  return {dirs,specific,knownEncrypted};
}
function inspect(game, key) {
  const {dirs,specific,knownEncrypted}=locations(game);
  const files=[];
  let incompatible=0, encrypted=false,checked=0;
  for(const dir of dirs) {
    for(const e of fs.readdirSync(dir,{withFileTypes:true})) {
      if(!e.isFile() || !/\.(gd|dat|save|sav|json|es3)$/i.test(e.name) || /^(savedSetting|settings|config)\./i.test(e.name)) continue;
      const full=path.join(dir,e.name), id=hash(full);
      if(key && id!==key) continue;
      if(++checked>100) break;
      if(knownEncrypted && /-sys\.dat$/i.test(e.name)){encrypted=true;continue;}
      const slot=dir===specific && /^newSave([1-4])\.gd$/.exec(e.name);
      try {
        const stat=fs.lstatSync(full);
        if(!stat.isFile() || stat.size>limit || !stat.size) throw Error();
        const bytes=fs.readFileSync(full);
        const item={id,name:e.name,folder:dir,mtime:stat.mtimeMs,revision:hash(bytes)};
        if(slot) {
          const fields=yokai(bytes,Number(slot[1]));
          if(key)return {full,bytes,fields,slot:Number(slot[1]),item};
          files.push({...item,slot:Number(slot[1]),values:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]))});
        } else {
          const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
          const obj=JSON.parse(raw);
          if(!obj || typeof obj!=='object') throw Error();
          if(key)return {raw,item};
          files.push(item);
        }
      } catch {incompatible++;}
    }
  }
  if(key)throw Error('存档已变化或格式不支持，请重新检测。');
  files.sort((a,b)=>Number(!!b.slot)-Number(!!a.slot)||b.mtime-a.mtime);
  return {files,encrypted,incompatible,limited:checked>100};
}
function update(game,input) {
  if(typeof input.id!=='string'||!/^[a-f0-9]{64}$/.test(input.id))throw Error('请选择已识别的存档。');
  const {full,bytes,fields,slot,item,raw}=inspect(game,input.id);
  if(input.revision!==item.revision)throw Error('存档已变化，请重新检测。');
  if(!fields) return {raw};
  const next=Buffer.from(bytes);
  for(const [key,value] of Object.entries(input.values||{})){
    if(!allowed.has(key)||!fields[key]||!Number.isInteger(value)||value<0||value>2147483647)
      throw Error('字段或数值无效。');
    next.writeInt32LE(value,fields[key].offset);
  }
  if(next.equals(bytes))throw Error('数值没有变化。');
  const verify=yokai(next,slot);
  for(const [k,v] of Object.entries(input.values))if(verify[k].value!==v)throw Error('校验失败。');
  const backup=full+'.agy-'+Date.now()+'.bak', tmp=full+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(backup,bytes,{flag:'wx'});
  if(!fs.readFileSync(backup).equals(bytes))throw Error('备份失败，未写入。');
  fs.writeFileSync(tmp,next,{flag:'wx'});
  try {
    if(!fs.readFileSync(full).equals(bytes))throw Error('进度已变化，未写入。');
    fs.renameSync(tmp,full);
  } finally {if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  if(!fs.readFileSync(full).equals(next))throw Error('无法确认写入，请检查备份。');
  return {backup,revision:hash(next)};
}
module.exports={unity,locations,inspect,update};
