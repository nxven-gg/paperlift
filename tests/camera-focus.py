"""Playwright checks for the live guides. Uses synthetic frames without camera permission."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(engine, url):
    browser = engine.launch()
    page = browser.new_page(service_workers='block')
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(url)
    readings = page.evaluate("""() => {
      const sheet=Scan.canvas(1080,1440), ctx=Scan.pixels(sheet);
      const camera=Scan.canvas(1080,1440), draw=Scan.pixels(camera);
      Object.assign(camera,{videoWidth:1080,videoHeight:1440,readyState:4});
      ctx.fillStyle='#111';
      ctx.fillRect(0,0,1080,1440);
      const dark=FocusGuide.measure(sheet);
      ctx.fillStyle='#ccc';
      ctx.fillRect(90,70,900,1300);
      const blank=FocusGuide.measure(sheet);
      ctx.fillStyle='#333';
      ctx.font='17px Arial';
      for (let y=130; y<1300; y+=26) {
        ctx.fillText('Statement of work. Code 0021. Quantity 101. Amount due 19.24. Tax 1.33. Thank you.',140,y);
      }
      // Average consecutive exposures. Perpendicular strokes stay sharp
      // when the phone moves along just one axis.
      window.expose=(dx,dy,steps=1)=>{
        for (let i=0; i<steps; i++) {
          draw.globalAlpha=1/(i+1);
          draw.drawImage(sheet,(i+1)*dx,(i+1)*dy);
        }
        draw.globalAlpha=1;
        return FocusGuide.measure(camera);
      };
      const horizontal=expose(1,0,12), vertical=expose(0,1,12), sharp=expose(0,0);
      window.live=camera;
      return {dark,blank,horizontal,vertical,sharp};
    }""")
    assert readings == dict(dark='dark', blank='blank', horizontal='soft', vertical='soft', sharp='clear'), readings

    # A matching high-resolution exposure can replace the frozen frame.
    # A later page, failed request or cancelled session must never do so.
    hd = page.evaluate("""async () => {
      const frame=copyImage(live,live.width,live.height,720);
      const shot=await new Promise(resolve=>live.toBlob(resolve));
      const other=Scan.canvas(live.width,live.height), ctx=Scan.pixels(other);
      ctx.fillStyle='white';
      ctx.fillRect(0,0,other.width,other.height);
      const changed=await new Promise(resolve=>other.toBlob(resolve));
      const attempt=state.cameraAttempt;
      const take=(blob,id=attempt)=>selectStill({camera:{takePhoto:async()=>blob}},frame,id);
      const accepted=await take(shot);
      const different=await take(changed);
      const cancelled=await take(shot,attempt-1);
      const failed=await selectStill({camera:{takePhoto:async()=>{throw Error('offline');}}},frame,attempt);
      return [accepted?.photo.width,!!different,!!cancelled,!!failed];
    }""")
    assert hd == [1080, False, False, False], hd

    page.evaluate("""() => {
      const ctx=Scan.pixels(live), guide=$('focus-guide');
      const frame=ctx.getImageData(0,0,live.width,live.height);
      for (let i=0; i<frame.data.length; i+=4) {
        frame.data[i]+=38;
        frame.data[i+1]+=38;
        frame.data[i+2]+=38;
      }
      window.stopExposureGuide=FocusGuide.start(live,guide);
      window.lighten=()=>ctx.putImageData(frame,0,0);
    }""")
    page.wait_for_function("$('focus-guide').dataset.focus==='clear'")
    page.evaluate("""() => {
      window.falseMotion=0;
      live.addEventListener('paperlift-motion',()=>falseMotion++);
      lighten();
    }""")
    page.wait_for_timeout(380)
    assert page.evaluate("falseMotion===0 && $('focus-guide').dataset.focus==='clear'")
    page.evaluate("stopExposureGuide(); expose(0,0)")

    # Keep an outline request pending while the page moves. Its result
    # must never reappear, even if the next frame is already stable.
    page.evaluate("""() => {
      window.shots=0;
      window.pending=[];
      Processing.process=()=>new Promise(resolve=>pending.push(resolve));
      window.resolveFrame=()=>pending.shift()({points:Scan.box(.09),review:false});
      window.stopGuide=FocusGuide.start(live,$('focus-guide'));
      window.stopOutline=liveEdges(live);
      captureFrame=()=>{ shots++; stopOutline(); stopGuide(); };
    }""")
    page.wait_for_function("pending.length && $('focus-guide').dataset.focus==='clear'")
    page.evaluate("resolveFrame()")
    page.wait_for_function("pending.length && !$('live-crop').hasAttribute('hidden')")
    page.evaluate("expose(70,40)")
    page.wait_for_function("$('focus-guide').dataset.focus==='soft'")
    assert page.evaluate("$('live-crop').hasAttribute('hidden')")
    page.evaluate("resolveFrame()")
    page.wait_for_function("pending.length")
    assert page.evaluate("$('live-crop').hasAttribute('hidden')")
    page.evaluate("expose(1,0,12)")
    page.locator('#auto-snap').evaluate("(auto) => { auto.checked=true; auto.dispatchEvent(new Event('change')); }")
    page.wait_for_function("$('focus-guide').dataset.focus==='soft'")
    page.evaluate("window.flush=setInterval(()=>{ if (pending.length) resolveFrame(); },25)")
    page.wait_for_function("!$('live-crop').hasAttribute('hidden')")
    page.wait_for_timeout(950)
    assert page.evaluate('shots===0')
    page.wait_for_function("!$('auto-snap').checked && $('camera-status').textContent.includes('Tap Take photo')")
    assert page.evaluate('shots===0')
    page.evaluate('expose(0,0)')
    page.locator('#auto-snap').evaluate("(auto) => { auto.checked=true; auto.dispatchEvent(new Event('change')); }")
    page.wait_for_function('shots===1')
    page.evaluate('clearInterval(flush)')
    assert page.evaluate("!$('focus-guide').textContent && $('live-crop').hasAttribute('hidden')")
    assert not errors, errors
    print(engine.name, 'passed', flush=True)
    browser.close()


if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(ROOT))) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                for engine in (pw.chromium,pw.webkit):
                    check(engine, f'http://127.0.0.1:{server.server_port}/')
        finally:
            server.shutdown()
