import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const repo=resolve(process.argv[2]??'.');
const {WasmBridge}=await import(pathToFileURL(repo+'/dist/index.js'));
const {instance}=await WebAssembly.instantiate(await fs.readFile(repo+'/dist/xgecu_web.wasm'));
const bridge=new WasmBridge(instance.exports);
const targets=JSON.parse(await fs.readFile(repo+'/data/catalog.json')).devices.filter(d=>d.pinCheck);
let cases=0;
for(const target of targets){
  const simulate = async ({length=48,low=0,oc=0,resetFails=false}={})=>{
    let last=null,resetCount=0,quarantined=false;
    const outs=[];
    const handle=bridge.startPinCheck({programmer:'auto',device:target.canonicalName});
    const result=await bridge.runOperation(handle,async t=>{
      assert.equal(t.endpoint,1);
      if(t.direction==='out'){
        last=t.data[0];outs.push(last);
        if(last===0x2d && ++resetCount>=2 && resetFails)throw Error('injected reset failure');
        if(last===0x36)assert.equal(t.data[4],target.pinCheck.gndPins[0]-1);
        return;
      }
      if(last===0){assert.equal(t.length,80);const data=new Uint8Array(t.length);data[4]=1;data[6]=7;return data;}
      assert.equal(last,0x35);assert.equal(t.length,48);
      const data=new Uint8Array(length);
      if(length>1)data[1]=oc;
      data.fill(255,8);
      if(low)data[8+Math.floor((low-1)/8)]&=~(1<<((low-1)%8));
      return data;
    },{onCleanupFailure:()=>{quarantined=true;}}).then(bytes=>JSON.parse(new TextDecoder().decode(bytes)),e=>({error:e.code}));
    assert.deepEqual(outs,resetFails?[0,0x2d,0x32,0x36,0x35,0x2d,0x2d]:[0,0x2d,0x32,0x36,0x35,0x2d]);
    assert.equal(quarantined,resetFails);cases++;
    return result;
  };
  const packagePin=p=>p<=14?p:p-12;
  const checked=target.pinCheck.mask.map(packagePin);
  for(let p=1;p<=40;p++){
    const bad=target.pinCheck.mask.includes(p)?[packagePin(p)]:[];
    assert.deepEqual(await simulate({low:p}),{passed:!bad.length,checkedPins:checked,badPins:bad});
  }
  for(let n=0;n<=48;n++){
    const actual=await simulate({length:n});
    if(n<13)assert.equal(actual.error,'ShortRead');else assert.equal(actual.passed,true);
  }
  for(const oc of [1,2,0x80,0xff])assert.equal((await simulate({oc})).error,'Overcurrent');
  assert.equal((await simulate({resetFails:true})).error,'WebUSBLifecycleFailed');
}
console.log(cases,'contact fixtures passed; targets:',targets.map(d=>d.canonicalName));
