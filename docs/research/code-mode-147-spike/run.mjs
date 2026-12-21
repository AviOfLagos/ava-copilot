import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/package.json') // run from the repo root, after bundling entry.mjs to ext/entry.js;
const puppeteer = require('puppeteer-core');
const S=process.env.SPIKE_DIR;
import fs from 'node:fs';
const d=process.env.HOME+'/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/';
const path=d+'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const ext=S+'/qjs/ext';
const b=await puppeteer.launch({executablePath:path,headless:true,pipe:true,userDataDir:fs.mkdtempSync('./qjs/prof-'),args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--no-first-run','--enable-unsafe-extension-debugging','--enable-precise-memory-info','--mute-audio']});
await new Promise(r=>setTimeout(r,1500));
let id; { const sw=await b.waitForTarget(t=>t.url().startsWith('chrome-extension://'),{timeout:5000}).catch(()=>null); id=sw&&new URL(sw.url()).host; }
console.log('id',id, b.targets().map(t=>t.type()+' '+t.url()).join(' | '));
const p=await b.newPage(); p.on('console',m=>console.log('console',m.text())); p.on('pageerror',e=>console.log('pageerror',e.message));
await p.goto(`chrome-extension://${id}/t.html`);
await p.waitForFunction(()=>document.getElementById('out').textContent!=='wait',{timeout:30000,polling:300});
console.log(await p.$eval('#out',e=>e.textContent));
const m=await p.metrics(); console.log('JSHeapUsedMB',(m.JSHeapUsedSize/1048576).toFixed(1));
const cdp=await p.createCDPSession(); const mm=await cdp.send('Performance.getMetrics').catch(()=>null);
await b.close();
