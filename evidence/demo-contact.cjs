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
    const write=page.getByRole('button',{name:/Write ROM with/});
    await read.click();
    await page.getByText('Read 8192 bytes from AT28C64B@DIP28.',{exact:true}).waitFor();
    await page.locator('input[type=file]').setInputFiles({name:'test.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(8192,0xaa)});
    await page.getByRole('checkbox',{name:/I saved/}).check();
    assert.equal(await write.isEnabled(),true,'positive setup check');
    const check=page.getByRole('button',{name:'Check pin contacts'});
    await check.click();
    await page.getByText('Check contact on device pins: 2.',{exact:true}).waitFor();
    console.log('after pin 2 loss', {writeEnabled:await write.isEnabled(),readEnabled:await read.isEnabled()});
    assert.equal(await write.isEnabled(),false,'write blocked after pin failure');
    assert.equal(await read.isEnabled(),false,'read blocked after pin failure');
    await page.getByRole('combobox').click();
    await page.getByRole('option',{name:/AT28C256/}).click();
    await page.getByRole('combobox').click();
    await page.getByRole('option',{name:/AT28C64B/}).click();
    assert.equal(await read.isEnabled(),false,'still blocked after visiting another target');
    await page.evaluate(()=>{window.badContact=false;});
    await check.click();
    await page.getByText(/Contact check passed on \d+ device pins\./,{exact:true}).first().waitFor();
    assert.equal(await read.isEnabled(),true,'read allowed after pass');
    assert.equal(await write.isEnabled(),false,'fresh backup required after reseating');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
