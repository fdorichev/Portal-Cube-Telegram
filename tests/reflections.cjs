// Compare identical 72-frame camera paths, sampling the portal before FXAA
// and grain. Pass a build directory and/or --desktop to change the profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

const args = process.argv.slice(2);
const root = path.resolve(args.find(arg=>!arg.startsWith('--')) || path.join(__dirname,'..'));
const desktop = args.includes('--desktop');

async function sample(page,index,moving) {
  return page.evaluate(({index,moving}) => {
    const d = window.__portalDebug, r = d.renderer, portal = d.portals[index];
    const target = portal.target;
    // Rectangles in the focused portal, measured from its top left.
    const [left,top,right,bottom] = {
      0:[.13,.78,.32,.97], 2:[.36,.71,.62,.97], 3:[.30,.71,.52,.96]
    }[index];
    const side = Math.min(target.width,target.height)*.705;
    const x = Math.floor(target.width/2+(left-.5)*side);
    const y = Math.floor(target.height/2+(.5-bottom)*side);
    const w = Math.floor(side*(right-left)), h = Math.floor(side*(bottom-top));
    const pixels = new Uint8Array(w*h*4);
    const prev = new Float32Array(w*h), old = new Float32Array(w*h);
    let sum = 0, squared = 0, count = 0, spikes = 0;
    r.info.reset();
    for (let frame=0;frame<72;frame++) {
      d.state.pointer.x = moving ? .5*Math.sin(frame*.055) : 0;
      step();
      r.readRenderTargetPixels(target,x,y,w,h,pixels);
      for (let k=0;k<w*h;k++) {
        const v = .2126*pixels[4*k]+.7152*pixels[4*k+1]+.0722*pixels[4*k+2];
        if (frame>1) {
          // Second differences suppress constant-rate changes in brightness.
          const delta = v-2*prev[k]+old[k];
          squared += delta*delta;
          if (Math.abs(delta)>10) spikes++;
          sum += v;
          count++;
        }
        old[k] = prev[k];
        prev[k] = v;
      }
    }
    return {name:portal.name,moving,mean:+(sum/count).toFixed(2),
      rms:+Math.sqrt(squared/count).toFixed(3),spikes,count,
      triangles:Math.round(r.info.render.triangles/72),error:r.getContext().getError()};
  },{index,moving});
}

(async()=>{
  const browser = await chromium.launch({args:[
    '--enable-gpu','--enable-unsafe-swiftshader',
    ...(process.platform==='darwin' ? ['--use-angle=metal'] : [])
  ]});
  try {
    const page = await browser.newPage({
      viewport:desktop ? {width:900,height:640} : {width:390,height:844},
      deviceScaleFactor:desktop ? 1.5 : 2
    });
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{ if (m.type()==='error') errors.push(m.text()); });
    await page.route('https://**/*',route=>route.fulfill({body:''}));
    // Keep UUID generation separate from procedural scenery so that adding
    // or batching meshes doesn't change the scene's random sequence.
    const source = fs.readFileSync(path.join(root,'gallery.js'),'utf8');
    await page.route('**/gallery.js*',route=>route.fulfill({
      contentType:'text/javascript',
      body:source.replaceAll('Math.random()*4294967295','window.uuidRng()*4294967295')
    }));
    await page.addInitScript(desktop=>{
      let ids=1, seed=12, time=100;
      window.uuidRng=()=> (ids=ids*16807%2147483647)/2147483647;
      Math.random=()=> (seed=seed*16807%2147483647)/2147483647;
      Object.defineProperty(navigator,'hardwareConcurrency',{value:desktop?8:4});
      const frames=[], idle=[];
      performance.now=()=>time;
      window.requestAnimationFrame=fn=>frames.push(fn);
      window.requestIdleCallback=fn=>idle.push(fn);
      window.warm=()=>{while (idle.length) idle.shift()({timeRemaining:()=>0});};
      window.step=(dt=1000/60)=>{time+=dt; frames.splice(0).forEach(fn=>fn(time));};
    },desktop);
    await page.goto(pathToFileURL(path.join(root,'index.html')).href);
    await page.evaluate(()=>{
      warm();
      window.__portalDebug.renderer.info.autoReset=false;
      step(2500);
      window.__portalDebug.setQuality(0);
    });
    const results=[];
    for (const index of [0,2,3]) {
      await page.evaluate(index=>{
        const d = window.__portalDebug;
        d.focusPortal(d.portals[index]);
        step(950);
        for (let k=0;k<120;k++) step();
      },index);
      for (const moving of [false,true]) {
        const result = await sample(page,index,moving);
        assert.equal(result.error,0);
        assert.ok(result.mean>10 && result.mean<220,'Unexpected reflector brightness');
        results.push(result);
      }
      await page.evaluate(()=>{
        const d = window.__portalDebug;
        d.state.pointer.x=0;
        d.releaseFocus();
        step(950);
      });
    }
    console.table(results);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
