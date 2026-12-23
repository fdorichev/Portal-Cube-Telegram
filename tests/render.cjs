// Run with Node and Playwright. The optional directory argument selects another build.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ args: [
    '--enable-gpu', '--enable-unsafe-swiftshader',
    ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])
  ] });
  try {
    const page = await browser.newPage({
      viewport: {width: 390, height: 844}, deviceScaleFactor: 2, hasTouch: true
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.route('https://**/*', route => route.fulfill({body:''}));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'hardwareConcurrency', {value: 4});
      let seed = 12345;
      Math.random = () => (seed = seed*16807 % 2147483647)/2147483647;
      const callbacks = new Map(), idle = [];
      let time = 100, id = 0;
      window.requestAnimationFrame = fn => { callbacks.set(++id,fn); return id; };
      window.cancelAnimationFrame = key => callbacks.delete(key);
      window.requestIdleCallback = fn => idle.push(fn);
      performance.now = () => time;
      window.step = (ms=1000/60) => {
        time += ms;
        const frame = Array.from(callbacks.values());
        callbacks.clear();
        for (const fn of frame) fn(time);
      };
      window.warm = () => { while (idle.length) idle.shift()({timeRemaining:()=>0}); };
    });
    const root = process.argv[2] || path.join(__dirname,'..');
    await page.goto(pathToFileURL(path.resolve(root,'index.html')).href);
    assert.equal(await page.evaluate(() => window.__portalBooted),true);
    // Allow the original build's delayed sky bake to enter its idle queue.
    if (process.argv[2]) await page.waitForTimeout(750);
    const report = await page.evaluate(() => {
      const d = window.__portalDebug, r = d.renderer, gl = r.getContext();
      warm();
      step(2500);
      const pixel = new Uint8Array(4);
      function center() {
        gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        return pixel[0]+pixel[1]+pixel[2];
      }
      window.center = center;
      const results = [];
      r.info.autoReset = false;
      const render = r.render.bind(r);
      let covered = 0, area = 0;
      r.render = (scene, camera) => {
        const t = r.getRenderTarget();
        if (d.portals.some(p => p.world.scene === scene)) {
          area += t.width*t.height;
          covered += t.scissorTest ? t.scissor.z*t.scissor.w : t.width*t.height;
        }
        render(scene,camera);
      };
      for (const [label, x, z] of [['Canyon',0,11],['Corner',8,8],['Ocean',11,0],['City',0,-11],['Aurora',-11,0]]) {
        d.state.lastInteraction = performance.now();
        d.camera.position.set(x,.8,z);
        for (let k=0;k<4;k++) step();
        covered = area = 0;
        r.info.reset();
        for (let k=0;k<24;k++) step();
        results.push({label, calls: +(r.info.render.calls/24).toFixed(2), triangles: Math.round(r.info.render.triangles/24),
          portalAreaPercent: Math.round(100*covered/area)});
      }
      d.camera.position.set(0,.72,11.9);
      const samples = [];
      for (const quality of [0,1,0,2,3,4,2,1,0]) {
        d.setQuality(quality);
        step();
        samples.push(center());
      }
      for (let k=0;k<80;k++) {
        d.camera.position.set(Math.sin(k*.22)*9,Math.sin(k*.13)*3,Math.cos(k*.22)*9);
        step();
        const faces = d.portals.filter(p=>p.visible);
        if (new Set(faces.map(p=>p.target)).size !== faces.length) throw Error('Aliased visible faces');
        for (const p of faces) {
          const b = p.bounds, s = p.target.scissor;
          if (b && (p.dirty || b.x<s.x || b.y<s.y || b.z>s.x+s.z || b.w>s.y+s.w))
            throw Error('Incomplete image for '+p.name);
        }
      }
      d.camera.position.set(0,.72,11.9);
      step();
      return {results, samples, error:gl.getError()};
    });
    console.table(report.results);
    console.log('Canyon center RGB sums',report.samples);
    assert.equal(report.error,0);
    assert.ok(report.samples.every(value=>value>30),'Black portal frame after target resize');
    for (const [width,height] of [[844,390],[393,851],[390,844]]) {
      await page.setViewportSize({width,height});
      const sample = await page.evaluate(() => {
        const d = window.__portalDebug;
        d.resize(); d.resize(); step();
        return [d.renderer.domElement.width,d.renderer.domElement.height,center()];
      });
      assert.deepEqual(sample.slice(0,2),[width,height]);
      assert.ok(sample[2]>30);
    }
    await page.touchscreen.tap(195,422);
    assert.equal(await page.evaluate(()=>{step(950);return window.__portalDebug.state.focused?.name;}),'CANYON');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>{step(950);return window.__portalDebug.state.focused;}),null);
    await page.evaluate(()=>{
      let hidden = true;
      Object.defineProperty(document,'hidden',{get:()=>hidden,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      const r = window.__portalDebug.renderer;
      const frame = r.info.render.frame;
      step(5000);
      if (r.info.render.frame !== frame) throw Error('Rendered in background');
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      step();
      if (r.info.render.frame === frame || center()<30) throw Error('Failed to resume');
    });
    const frames = await page.evaluate(() => {
      const d = window.__portalDebug;
      const counts = [];
      const draw = d.composer.render.bind(d.composer);
      let count = 0;
      d.composer.render = dt => { count++; draw(dt); };
      for (const hz of [90,120,144]) {
        count = 0;
        for (let k=0;k<hz;k++) step(1000/hz);
        counts.push(count);
      }
      d.composer.render = draw;
      return counts;
    });
    assert.ok(frames.every(n => Math.abs(n-60)<=1),'Frame pacing: '+frames);
    const restored = await page.evaluate(async () => {
      const r = window.__portalDebug.renderer;
      const gl = r.getContext();
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext) return null;
      await new Promise(resolve => {
        r.domElement.addEventListener('webglcontextlost', resolve, {once:true});
        ext.loseContext();
      });
      await new Promise(resolve => {
        r.domElement.addEventListener('webglcontextrestored', resolve, {once:true});
        setTimeout(()=>ext.restoreContext(),100);
      });
      step();
      return [gl.getError(),center()];
    });
    if (restored) {
      assert.equal(restored[0],0);
      assert.ok(restored[1]>30);
    }
    assert.deepEqual(errors,[]);
    console.log('OK');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
