const {chromium} = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      let command = 0;
      window.badContact = true;
      window.commands = [];
      const endpoints = [1,2].flatMap(endpointNumber => ['in','out'].map(direction=>({endpointNumber,direction,type:'bulk'})));
      const alternate = {alternateSetting:0,endpoints};
      const usbInterface = {interfaceNumber:0,alternate,alternates:[alternate],claimed:false};
      const device = {
        vendorId:0xa466, productId:0x0a53, productName:'Simulated T48', opened:false,
        async open(){this.opened=true;},async close(){this.opened=false;},
        async selectConfiguration(configurationValue){this.configuration={configurationValue,interfaces:[usbInterface]};},
        async claimInterface(){usbInterface.claimed=true;},async releaseInterface(){usbInterface.claimed=false;},
        async transferOut(ep,data){if(ep===1){command=new Uint8Array(data)[0];window.commands.push(command);}return {status:'ok',bytesWritten:data.byteLength};},
        async transferIn(ep,len){
          const bytes=new Uint8Array(len);
          if(ep===1 && command===0){bytes[4]=1;bytes[6]=7;}
          else if(ep===1 && command===0x35){bytes.fill(255,8);if(window.badContact) bytes[8]&=~2;}
          else if(ep===1 && command===0x05){bytes[0]=1; bytes[2]=0xff; bytes[3]=0xff;}
          else if(ep===2 && command===0x0d){bytes.fill(255);}
          else if(ep!==1 || command!==0x39) throw new Error('unexpected IN '+ep+' '+command);
          return {status:'ok',data:new DataView(bytes.buffer)};
        },
      };
      Object.defineProperty(navigator,'usb',{value:{requestDevice:async()=>device,getDevices:async()=>[device]}});
    });
    await page.goto(process.argv[2] || 'http://127.0.0.1:4227');
    await page.getByRole('button',{name:'Connect programmer'}).click();
    const read=page.getByRole('button',{name:'Read ROM',exact:true});
    const skip=page.getByRole('checkbox',{name:/Skip chip ID/});
    await skip.check();
    await page.getByRole('textbox',{name:'Search target devices'}).fill('M27C64A');
    await page.getByRole('combobox').click();
    await page.getByRole('option',{name:/M27C64A/}).click();
    await read.click();
    await page.waitForFunction(() => document.body.textContent.includes('rom_read_completed') || document.body.textContent.includes('rom_read_failed'));
    const commands=await page.evaluate(()=>window.commands);
    console.log('target change',{skipChecked:await skip.isChecked(),idRequests:commands.filter(c=>c===0x05).length,dataReads:commands.filter(c=>c===0x0d).length});
    assert.equal(await skip.isChecked(),false,'previous target ID override cleared');
    assert.equal(commands.includes(0x05),true,'requested catalogued ID on new target');
    assert.equal(commands.includes(0x0d),false,'no data read past mismatch');
    await skip.check();
    await page.getByRole('button',{name:'Disconnect',exact:true}).click();
    await page.getByRole('button',{name:'Connect programmer'}).click();
    assert.equal(await skip.isChecked(),false,'new session requires renewed chip identification');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
