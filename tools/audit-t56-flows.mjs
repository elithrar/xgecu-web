import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const [dist, algDir] = process.argv.slice(2);
const { createProgrammer, createAlgorithmXmlProvider } = await import(pathToFileURL(resolve(dist,'index.js')));
const wasmUrl = 'data:application/wasm;base64,' + readFileSync(join(dist,'xgecu_web.wasm')).toString('base64');
const names = ['ROM28P31','ROM28P32','ROM28P33','ROM28P41'];
const xml = '<root><algorithms_T56>' + names.map(name => {
  const file = readFileSync(join(algDir,name+'.ALG'));
  return '<algorithm name="'+name+'" description="'+file.subarray(0,file.indexOf(0)).toString()+'" bitstream="'+gzipSync(file.subarray(544)).toString('base64')+'"/>';
}).join('\n') + '</algorithms_T56></root>';
const provider = createAlgorithmXmlProvider(xml);
const api = await createProgrammer({wasmUrl,algorithmProvider:provider});

function fake(profile, extraByte) {
  const required = profile.algorithms.find(a=>a.programmer==='t56');
  const rom = Buffer.alloc(profile.codeMemorySize,0xff);
  const eeprom = profile.canErase;
  const blank = Buffer.alloc(rom.length);
  const stats = {uploads:0, writes:0, reads:0, erases:0, ids:0, begin:0, end:0};
  let cmd, needPayload=false, needWrite=false, powered=false, needStatus=false;
  let fault, wrote=false;
  const endpoints = ['in','out'].map(direction=>({direction,endpointNumber:1,type:'bulk'}));
  const alternate = {alternateSetting:0,endpoints};
  const device = {
    vendorId:0xa466,productId:0x0a53,opened:false,
    configuration:{configurationValue:1,interfaces:[{claimed:false,interfaceNumber:0,alternate,alternates:[alternate]}]},
    async open(){this.opened=true;}, async close(){this.opened=false;},
    async claimInterface(n){assert.equal(n,0);this.configuration.interfaces[0].claimed=true;},
    async releaseInterface(n){assert.equal(n,0);this.configuration.interfaces[0].claimed=false;},
    async transferOut(ep, data) {
      assert.equal(ep,1); const b=Buffer.from(data);
      if (needPayload) {
        assert.equal(b.length,required.size);
        assert.equal(createHash('sha256').update(b).digest('hex'),required.sha256);
        stats.uploads++;needPayload=false;wrote=false;
      } else if (needWrite) {
        assert.equal(b.length,128);assert(powered);assert(blank.every(x=>x===1));
        const len=cmd.readUInt16LE(2),addr=cmd.readUInt32LE(4);
        assert(len>0&&len<=128&&addr+len<=rom.length);
        assert(b.subarray(len).every(x=>x===0));
        for(let i=0;i<len;i++) rom[addr+i]=eeprom?b[i]:rom[addr+i]&b[i];
        stats.writes++;wrote=true;needWrite=false;needStatus=true;
      } else {
        cmd=Buffer.from(b);
        if(needStatus && !(fault==='blank-overcurrent' && cmd[0]===4)) assert.equal(cmd[0],0x39);
        switch(cmd[0]) {
          case 0: assert(!powered);assert.equal(cmd.length,5);break;
          case 0x26: assert(!powered);assert.equal(cmd.length,8);assert.equal(cmd.readUInt32LE(4),required.size);needPayload=true;break;
          case 0x03: assert(!powered);assert(stats.uploads>0);assert.equal(cmd.length,64);assert.equal(cmd[1],7);powered=true;needStatus=true;stats.begin++;break;
          case 0x04: assert(powered);assert.equal(cmd.length,8);powered=false;stats.end++;break;
          case 0x0d: assert(powered);assert.equal(cmd.length,8);break;
          case 0x05: assert(powered);stats.ids++;break;
          case 0x39: assert(powered);break;
          case 0x0e: assert(powered&&eeprom);assert.equal(cmd.length,15);rom.fill(0xff);blank.fill(0);stats.erases++;break;
          case 0x0c: assert(powered);assert.equal(cmd.length,8);needWrite=true;break;
          default: throw Error('Unexpected OUT '+cmd[0].toString(16));
        }
      }
      return {status:'ok',bytesWritten:b.length};
    },
    async transferIn(ep,n) {
      assert.equal(ep,1);let b=Buffer.alloc(n);
      switch(cmd[0]) {
        case 0: assert.equal(n,80);b[4]=73;b[5]=1;b[6]=6;break;
        case 0x39: if (fault==='blank-overcurrent'&&stats.reads>0) b[12]=1;needStatus=false;break;
        case 0x05: b[0]=fault==='unknown-id'?0xff:1;b[1]=2;b.writeUInt16BE(profile.chipId,2);break;
        case 0x0e: assert.equal(n,64);break;
        case 0x0d: {
          const len=cmd.readUInt16LE(2),addr=cmd.readUInt32LE(4);
          assert(len>0&&len<=64&&addr+len<=rom.length);assert.equal(n,len+16);
          b=b.subarray(0,len+extraByte);rom.copy(b,0,addr,addr+len);
          if(!wrote) blank.fill(1,addr,addr+len);
          if(fault==='readback'&&wrote&&addr===rom.length-len) b[0]^=1;
          stats.reads++;needStatus=true;break;
        }
        default: throw Error('Unexpected IN '+cmd[0].toString(16));
      }
      return {status:'ok',data:new DataView(b.buffer,b.byteOffset,b.byteLength)};
    }
  };
  return {device,rom,stats,blank,setFault(value){fault=value;}};
}
let tested=0;
const selectFault = process.argv[4];
for(const p of selectFault?[]:api.deviceList({programmer:'t56'})) {
  for(const extra of [0,1]) {
    const f=fake(p,extra), programmer=await api.connectProgrammer(f.device);
    const options={programmer,device:p.name};
    for(let i=0;i<f.rom.length;i++)f.rom[i]=(i^(i>>7))&255;
    assert.deepEqual(Buffer.from(await api.readROM(options)), f.rom);
    const image = Uint8Array.from({length:f.rom.length},(_,i)=>(i*3^(i>>8))&255);
    if(!p.canErase)f.rom.fill(0xff);
    f.blank.fill(0);
    await api.writeROM({...options,data:image,erase:p.canErase,verify:true});
    assert.deepEqual(f.rom, Buffer.from(image));
    assert.equal(f.stats.uploads,2);assert.equal(f.stats.begin,f.stats.end);
    assert.equal(f.stats.writes,image.length/128);assert.equal(f.stats.erases,Number(p.canErase));
    if(p.chipIdBytesCount)assert.equal(f.stats.ids,2);
    f.setFault('readback');f.rom.fill(0xff);f.blank.fill(0);
    await assert.rejects(api.writeROM({...options,data:image,erase:p.canErase,verify:true}),{code:'VerifyFailed'});
    assert.equal(f.stats.begin,f.stats.end);
    await programmer.close();tested++;
    console.log(p.name,'trailer',extra,JSON.stringify(f.stats));
  }
}
const uv = api.resolveDevice('M27C256B','t56');
for (const [fault,code] of [['blank-overcurrent','Overcurrent'],['unknown-id','ChipIdMismatch']]) {
  if(selectFault && selectFault!==fault) continue;
  const f = fake(uv,0);
  f.setFault(fault);
  if(fault==='blank-overcurrent')f.rom[0]=0;
  const programmer = await api.connectProgrammer(f.device);
  await assert.rejects(api.writeROM({programmer,device:uv.name,data:new Uint8Array(uv.codeMemorySize),erase:false}),{code});
  assert.equal(f.stats.writes,0);
  assert.equal(f.stats.erases,0);
  assert.equal(f.stats.begin,f.stats.end);
  await programmer.close();
  console.log(fault,code,'without writes');
}
const eeprom = api.resolveDevice('AT28C64B','t56');
for(const stage of ['short-algorithm-header','short-algorithm-payload','short-page-header','short-page-payload']){
  if(selectFault && selectFault!==stage)continue;
  const f = fake(eeprom,0), transfer = f.device.transferOut.bind(f.device);
  let hit=false, further=0;
  f.device.transferOut=async (ep,data)=>{
    const bytes=Buffer.from(data);
    if(hit){ further++;return {status:'ok',bytesWritten:bytes.length}; }
    const target= stage==='short-algorithm-header'? bytes[0]===0x26 && bytes.length===8 :
                  stage==='short-algorithm-payload'?bytes.length===60416 :
                  stage==='short-page-header'?bytes[0]===0x0c && bytes.length===8 :
                  bytes.length===128;
    if(target){hit=true;return {status:'ok',bytesWritten:bytes.length-1};}
    return transfer(ep,data);
  };
  const programmer = await api.connectProgrammer(f.device);
  const error = await api.writeROM({programmer,device:eeprom.name,data:new Uint8Array(eeprom.codeMemorySize)}).then(()=>null,e=>e);
  assert(error);
  assert(hit);
  assert.equal(further,0,stage+' caused additional EP1 writes');
  assert.equal(f.device.opened,false,stage+' left USB session open');
  await assert.rejects(api.connectProgrammer(f.device));
  assert.equal(further,0);
  console.log(stage,error.code,'quarantined; zero subsequent EP1 writes');
}
if(!selectFault){assert.equal(tested,20);console.log('All',tested,'profile/trailer combinations passed');}
