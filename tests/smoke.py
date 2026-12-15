"""Run with Python, pypdf and Playwright (Chromium and WebKit installed).
All data is synthetic. No camera, relay or live site is needed.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from base64 import b64decode
import tempfile
import threading
import zipfile

from playwright.sync_api import sync_playwright
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]


class Server(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def download(page, selector, path):
    with page.expect_download() as ticket:
        page.locator(selector).click()
    ticket.value.save_as(path)
    return path


def check_engine(engine, url, output):
    browser = engine.launch()
    mobile = engine.name == 'webkit'
    context = browser.new_context(viewport=dict(width=390, height=844) if mobile else dict(width=1366, height=860),
                                  is_mobile=mobile, has_touch=mobile, accept_downloads=True)
    if mobile:
        # Playwright's Windows WebKit reports a Mac user agent with zero touch points.
        context.add_init_script("Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5})")
    page = context.new_page()
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('response', lambda r: errors.append(r.url) if r.status >= 400 else None)
    page.goto(url)
    page.evaluate('navigator.serviceWorker?.ready.then(()=>true)')
    assert page.locator('.tool-card').count() == 12
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert page.is_visible('#phone-camera') != mobile
    assert page.is_visible('#live-camera') == mobile
    # On mobile the main shutter opens the native camera picker. A shadow
    # on a desk of similar tone must not become the bottom of that scan.
    if mobile:
        jpeg = page.evaluate("""() => {
          const sample=Scan.canvas(1800,2400), ctx=Scan.pixels(sample);
          ctx.scale(2,2);
          ctx.fillStyle='#696969';
          ctx.fillRect(0,0,900,1200);
          ctx.fillStyle='#eee';
          ctx.fillRect(90,90,720,1020);
          ctx.fillStyle='#404040';
          ctx.font='19px Arial';
          for (let y=146; y<1090; y+=45) {
            ctx.fillText('Statement no. 7234    Quantity 01    Amount RM 18.64',130,y);
          }
          ctx.fillStyle='rgba(18,18,18,.5)';
          ctx.fillRect(90,805,720,305);
          return sample.toDataURL('image/jpeg',.94).split(',')[1];
        }""")
        photo = output / 'native-shadow.jpg'
        photo.write_bytes(b64decode(jpeg))
        with page.expect_file_chooser() as picker:
            page.click('#camera')
        assert picker.value.element.get_attribute('capture') == 'environment'
        picker.value.set_files(photo)
        page.wait_for_function("state.pages.length === 1 && !state.busy")
        native = page.evaluate("""() => {
          const page=state.selected;
          return [page.cropping,page.autoCrop,page.photoSize.height,page.originalFile?.size,page.points];
        }""")
        assert native[:4] == [False,True,2400,photo.stat().st_size], native
        for corner, expected in zip(native[4], [[.10,.075],[.90,.075],[.90,.925],[.10,.925]]):
            assert max(abs(a-b) for a,b in zip(corner,expected)) < .012, native
        page.reload()
    page.fill('#tool-search', 'rotate')
    assert page.locator('.tool-card:visible').count() == 1
    page.fill('#tool-search', '')
    # The crease is inside a complete sheet. It must not become a receipt edge.
    result = page.evaluate("""async () => {
      const sample = Scan.canvas(900,1180), ctx = Scan.pixels(sample);
      ctx.fillStyle = '#a3855d';
      ctx.fillRect(0,0,900,1180);
      ctx.fillStyle = '#fdfcf7';
      ctx.fillRect(95,80,710,1020);
      for (let y=145;y<1080;y+=48) {
        ctx.fillStyle = '#919191';
        ctx.fillRect(124,y,651,2);
        ctx.fillStyle = '#24367f';
        ctx.font = '18px sans-serif';
        ctx.fillText('Pen input',140,y-12);
        ctx.fillText('Check this column',580,y-12);
      }
      const fold = ctx.createLinearGradient(365,0,433,0);
      fold.addColorStop(0,'transparent');
      fold.addColorStop(.55,'#16182b42');
      fold.addColorStop(1,'transparent');
      ctx.fillStyle = fold;
      ctx.fillRect(365,80,68,1020);
      const test = await newPage(sample,'test');
      const result = await rendered(test);
      return [test.cropping,test.filter,result.width,result.height];
    }""")
    assert not result[0] and result[1] == 'pro' and result[2] > 650 and result[3] > 960, result
    # A single rotation cannot align both ends of a curled receipt. Count
    # each printed row at three horizontal locations on the corrected image.
    rows = page.evaluate("""async () => {
      const sheet = Scan.canvas(360,1100), ctx = Scan.pixels(sheet);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,360,1100);
      for (let y=43;y<1090;y+=46) {
        ctx.fillStyle = y>600 ? '#999' : '#202020';
        for (let x=15;x<347;x++) {
          const angle=.084-.181*y/1100;
          const bend=5*Math.sin(y/210)*(1-((x-180)/180)**2);
          if (x%18 !== 0) ctx.fillRect(x, y + angle*(x-180) + bend, 1, 3);
        }
      }
      const test = pageFromImage(sheet, 'receipt');
      test.filter = 'receipt';
      const image = await rendered(test);
      const {width,height} = image;
      const data = Scan.pixels(image).getImageData(0,0,width,height).data;
      function lines(x) {
        const starts = [];
        let wasDark = false;
        for (let y=0;y<height;y++) {
          const dark = data[(y*width + x)*4] < 150;
          if (dark && !wasDark) starts.push(y);
          wasDark = dark;
        }
        return starts;
      }
      return [lines(32),lines(178),lines(327)];
    }""")
    assert all(len(column) == 23 for column in rows), rows
    assert max(max(line) - min(line) for line in zip(*rows)) <= 5, rows
    # Fold the left side of a printed form inward. The inner border should
    # become vertical without clipping off the start or end of the rule.
    left = page.evaluate("""async () => {
      const sheet=Scan.canvas(640,880), ctx=Scan.pixels(sheet);
      ctx.fillStyle='white';
      ctx.fillRect(0,0,640,880);
      ctx.beginPath();
      ctx.moveTo(42,42);
      ctx.quadraticCurveTo(88,438,42,838);
      ctx.lineTo(598,838);
      ctx.lineTo(598,42);
      ctx.closePath();
      ctx.lineWidth=2;
      ctx.stroke();
      const test=pageFromImage(sheet,'form');
      const image=await rendered(test);
      const data=Scan.pixels(image).getImageData(0,0,640,880).data;
      return [70,180,285,410,520,680,800].map(y=>{
        for (let x=10;x<100;x++) if (data[4*(640*y+x)]<150) return x;
        return -1;
      });
    }""")
    assert min(left) > 10 and max(left) - min(left) <= 3, left
    # A vertical divider crosses the center, so detecting the table by
    # searching only along the middle column would miss every row.
    result = page.evaluate("""async () => {
      const src=Scan.canvas(440,640), ctx=Scan.pixels(src);
      const shadow=ctx.createLinearGradient(100,0,187,0);
      shadow.addColorStop(0,'#858585');
      shadow.addColorStop(1,'#c8c8c8');
      ctx.fillStyle=shadow;
      ctx.fillRect(0,0,440,640);
      ctx.strokeStyle='#373737';
      ctx.beginPath();
      for (const y of [210,263,291,415]) {
        ctx.moveTo(15,y-5);
        ctx.quadraticCurveTo(220,y+4,425,y+5);
      }
      for (const x of [15,87,220,289,365,425]) {
        const t=(x-15)/410, dy=-5+18*t-8*t*t;
        // Inward lean at the outside, different bows in the middle.
        const dx=3*(1-2*t);
        ctx.moveTo(x-dx,210+dy);
        ctx.quadraticCurveTo(x+(x<240 ? 4 : -4),251+dy,x+dx,291+dy);
      }
      ctx.stroke();
      ctx.fillStyle='#a2a2a2';
      ctx.font='7px sans-serif';
      ctx.fillText('23.50',311,282);
      const points=Scan.box(), mids=Scan.edgeMidpoints(points);
      const model=Flatten.analyze(src,points,mids,false);
      const options={filter:'pro',points,mids,automatic:true,rotation:0,angle:0};
      const image=await Processing.process(src,options);
      const cached=await Processing.process(src,{...options,filter:'clean'});
      const disabled=await Processing.process(src,{...options,flatten:false});
      const {width:w,height:h}=image;
      const data=Scan.pixels(image).getImageData(0,0,w,h).data;
      const samples=[.1,.28,.59,.75,.91].map(x=>{
        let peak=0, pos=0;
        for(let y=Math.floor(.31*h);y<.35*h;y++){
          const ink=255-data[(y*w+Math.floor(x*w))*4];
          peak+=ink;
          pos+=y*ink;
        }
        return pos/peak;
      });
      let count=0;
      for(let y=Math.floor(.422*h);y<.445*h;y++) {
        for(let x=Math.floor(.692*w);x<.76*w;x++) count+=data[(y*w+x)*4]<165;
      }
      const drifts=[15,87,220,289,365,425].map(x=>{
        const positions=[225,238,249,278,282].map(y=>{
          const row=Math.round(y*h/640);
          let sum=0, pos=0;
          for(let i=Math.floor((x-9)*w/440);i<(x+9)*w/440;i++){
            const ink=Math.max(0,220-data[(row*w+i)*4]);
            sum+=ink;
            pos+=i*ink;
          }
          return pos/sum;
        });
        return Math.max(...positions)-Math.min(...positions);
      });
      return [model?.kind,Math.max(...samples)-Math.min(...samples),count,
        model?.columns.length,drifts,image.tableAligned,cached.tableAligned,!!disabled.tableAligned];
    }""")
    assert result[0] == 'grid' and result[1] < 3 and result[2] > 16, result
    assert result[3] == 6 and all(d is not None and d < 2.5 for d in result[4]), result
    assert result[5:] == [True, True, False], result
    # Phone grain in a dark shadow should disappear without erasing
    # a nearby thin divider. Use deterministic noise in both engines.
    grain = page.evaluate("""() => {
      const sheet=Scan.canvas(400,530), ctx=Scan.pixels(sheet);
      const frame=ctx.createImageData(400,530), data=frame.data;
      let seed=15;
      for (let i=0;i<data.length;i+=4) {
        seed=(Math.imul(1664525,seed)+1013904223)>>>0;
        data[i]=data[i+1]=data[i+2]=98+(seed>>>28);
        data[i+3]=255;
      }
      ctx.putImageData(frame,0,0);
      ctx.fillStyle='#444';
      ctx.fillRect(35,250,330,1);
      return ['pro','clean'].map(filter=>{
        const img=Clarity.enhance(sheet,filter,'normal',true);
        const ctx=Scan.pixels(img);
        const dark=y=>ctx.getImageData(40,y,320,1).data.filter((v,i)=>!(i%4) && v<175).length;
        return [dark(350),dark(250)];
      });
    }""")
    assert all(specks < 4 and line > 310 for specks,line in grain), grain
    # Sparse, dark islands in a phone shadow can survive the grain filter.
    # Keep a detached decimal, a lone page number, a dash, blue ink and rules.
    marks = page.evaluate("""() => {
      const sheet=Scan.canvas(900,1260), ctx=Scan.pixels(sheet);
      const bg=ctx.createLinearGradient(0,0,900,0);
      bg.addColorStop(0,'#686868'); bg.addColorStop(1,'#ccc');
      ctx.fillStyle=bg; ctx.fillRect(0,0,900,1260);
      ctx.fillStyle='#444';
      for(let n=0;n<18;n++) ctx.fillRect(50+(n*43)%350,830+20*n,1+n%3,1+n%2);
      ctx.fillStyle='#555';
      ctx.font='15px Arial';
      ctx.fillText('0',570,315);
      ctx.fillText('08',586,315);
      ctx.fillRect(581,313,2,2);
      ctx.fillText('1',451,1200);
      ctx.fillRect(730,874,12,1);
      ctx.fillRect(42,440,816,1);
      ctx.fillStyle='#203c94';
      ctx.fillRect(80,640,2,24);
      return ['pro','clean'].map(filter=>{
        const result=Clarity.enhance(sheet,filter,'normal',true);
        const out=Scan.pixels(result);
        const dark=(x,y,w,h)=>out.getImageData(x,y,w,h).data.filter((v,i)=>!(i%4) && v<165).length;
        return [dark(36,800,380,400),dark(581,313,2,2),dark(450,1180,11,24),
          dark(730,874,12,1),dark(42,440,816,1),dark(80,640,2,24)];
      });
    }""")
    for dust,dot,digit,dash,rule,pen in marks:
        assert dust == 0 and dot == 4 and digit > 8, marks
        assert dash == 12 and rule == 816 and pen == 48, marks
    # The opening in soft small print can fill in when sharpness is
    # estimated from an entire tile. Use two rows of blurred loops.
    strokes = page.evaluate("""() => {
      const sheet=Scan.canvas(1120,1600), ctx=Scan.pixels(sheet);
      const image=ctx.createImageData(1120,1600);
      for (let y=0,i=0;y<1600;y++) for (let x=0;x<1120;x++,i+=4) {
        const base=109+104/(1+Math.exp((560-x)/34));
        const d=Math.hypot(x%20-8,(y%24-10)*.8)-2.1;
        const ink=y>=600 && y<648 ? .34*Math.exp(-d*d/3) : 0;
        image.data[i]=image.data[i+1]=image.data[i+2]=base*(1-ink);
        image.data[i+3]=255;
      }
      ctx.putImageData(image,0,0);
      const result=Clarity.enhance(sheet,'pro');
      return [200,820].map(x=>{
        const row=Scan.pixels(result).getImageData(x,610,20,1).data;
        return [row[5*4],row[8*4],row[11*4]];
      });
    }""")
    for left,gap,right in strokes:
        assert max(left,right) < 90 and gap > 225, strokes
    # A sliver of white padding left by deskewing a shadowed page
    # should not create a dark band beside the footer.
    edge = page.evaluate("""() => {
      const w=900, h=1275, sheet=Scan.canvas(w,h), ctx=Scan.pixels(sheet);
      const f=ctx.createImageData(w,h);
      let seed=712;
      for (let y=0,i=0;y<h;y++) for(let x=0;x<w;x++,i+=4) {
        seed=(Math.imul(1664525,seed)+1013904223)>>>0;
        const paper=99+(seed>>>28)+108/(1+Math.exp((490-x)/20));
        const padding=Math.max(0,Math.min(1,y-h+1+20*(1-x/w)));
        f.data[i]=f.data[i+1]=f.data[i+2]=paper+(255-paper)*padding;
        f.data[i+3]=255;
      }
      ctx.putImageData(f,0,0);
      ctx.fillStyle='#333';ctx.fillRect(46,h-33,140,1);
      ctx.font='15px Arial';ctx.fillText('Footer / 123.45',46,h-38);
      return ['pro','clean'].map(filter=>{
        const result=Clarity.enhance(sheet,filter,'normal',true);
        const out=Scan.pixels(result);
        const dark=(x,y,w,h)=>out.getImageData(x,y,w,h).data.filter((v,i)=>!(i%4) && v<165).length;
        return [dark(230,h-55,194,55),dark(46,h-33,140,1),dark(46,h-55,125,18)];
      });
    }""")
    assert all(noise < 8 and line == 140 and footer > 400 for noise,line,footer in edge), edge
    # Retaking a low-detail scan replaces only that page. The previous
    # image is still available after the replacement has been rendered.
    page.evaluate("""async () => {
      const photo=Scan.canvas(500,720), ctx=Scan.pixels(photo);
      ctx.fillStyle='#601020'; ctx.fillRect(0,0,500,720);
      ctx.fillStyle='#eee'; ctx.fillRect(32,25,436,655);
      const test=await newPage(photo,'test');
      window.firstTest=test;
      append([test]);
    }""")
    page.wait_for_selector('#replace-photo')
    with page.expect_file_chooser() as picker:
        page.click('#replace-photo')
    picker.value.set_files(ROOT / 'app-192.png')
    page.wait_for_function('state.selected !== window.firstTest && !state.busy')
    if page.is_visible('#apply'):
        page.click('#apply')
    page.wait_for_function('state.selected?.preview?.image')
    page.click('#restore-photo')
    page.wait_for_function('state.pages.length===1 && state.selected === window.firstTest')
    page.click('#close-document')
    page.click('#discard button[value=close]')
    page.click('#demo')
    page.wait_for_function("state.selected?.preview?.image && !state.busy")
    assert page.is_checked('#flatten')
    page.uncheck('#flatten')
    page.wait_for_function('!state.selected.flatten && state.selected.preview?.image')
    page.check('#flatten')
    page.wait_for_function('state.selected.flatten && state.selected.preview?.image')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.click('#compare')
    assert page.evaluate('state.compare')
    page.click('#compare')
    page.click('#recrop')
    page.locator('.handle.mid').first.press('ArrowDown')
    assert page.evaluate('state.selected.pinned[0]')
    page.click('#undo-crop')
    page.click('#download')
    assert page.is_visible('#apply') and not page.is_visible('#pdf-result')
    page.click('#apply')
    for mode in ('bw', 'gray', 'receipt', 'color', 'clean', 'pro'):
        page.click(f'[data-filter={mode}]')
    page.wait_for_function('state.selected.preview?.image')
    assert page.evaluate('Processing.supported')
    page.click('#mode-edit')
    page.click('[data-pe-tool=field]')
    page.locator('#view').click()
    page.fill('#pe-value', 'Nadia')
    page.select_option('#paper-size', 'a5')
    page.click('#download')
    form = download(page, '#save-pdf', output / 'form.pdf')
    reader = PdfReader(form)
    assert any(field.get('/V') == 'Nadia' for field in reader.get_fields().values())
    assert any(a.get_object().get('/V') == 'Nadia' for a in reader.pages[0]['/Annots'])
    assert abs(float(reader.pages[0].mediabox.width) - 419.53) < 0.1
    page.select_option('#pdf-result .pt-continue', 'images')
    page.wait_for_selector('.pt-dialog [data-el=submit]:enabled')
    page.click('.pt-dialog [data-el=submit]')
    jpg = download(page, '.pt-dialog [data-el=download]', output / 'image.jpg')
    assert jpg.read_bytes().startswith(bytes.fromhex('ffd8'))
    page.click('.pt-dialog [data-el=close]')
    page.click('#share')
    project = download(page, '[data-action=save]', output / 'scan.paperlift')
    page.click('[data-action=close]')
    page.click('#close-document')
    page.click('#discard button[value=close]')
    with page.expect_file_chooser() as picker:
        page.click('#open-project')
    picker.value.set_files(project)
    page.wait_for_function("state.selected?.annotations?.[0]?.text === 'Nadia'")
    page.click('#close-document')
    page.click('#discard button[value=close]')
    # A vector form used for testing pen-and-paper scans.
    source = ROOT / 'assets' / 'pen-test.pdf'
    page.click('[data-tool=merge]')
    page.set_input_files('[data-el=picker]', [source, source])
    page.click('.pt-dialog [data-el=submit]')
    merged = download(page, '.pt-dialog [data-el=download]', output / 'merged.pdf')
    reader = PdfReader(merged)
    assert len(reader.pages) == 2
    assert 'Nama' in reader.pages[1].extract_text()
    page.select_option('.pt-dialog .pt-continue', 'images')
    page.click('.pt-dialog [data-el=submit]')
    archive = download(page, '.pt-dialog [data-el=download]', output / 'images.zip')
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None and len(z.namelist()) == 2
    page.click('.pt-dialog [data-el=close]')
    with page.expect_file_chooser() as picker:
        page.click('[data-tool=crop]')
    picker.value.set_files(source)
    page.wait_for_selector('#apply')
    page.click('#cancel-crop')
    assert page.evaluate('state.selected.filter') == 'color'
    page.click('#close-document')
    page.click('#discard button[value=close]')
    assert not errors, errors
    if engine.name == 'chromium':
        page.click('#demo')
        page.wait_for_function('state.selected?.preview?.image')
        page.check('#searchable')
        page.click('#download')
        page.wait_for_selector('#save-pdf', timeout=45000)
        ocr = download(page, '#save-pdf', output / 'searchable.pdf')
        assert 'Delivery' in PdfReader(ocr).pages[0].extract_text()
        context.set_offline(True)
        page.reload()
        page.click('#demo')
        page.wait_for_function('state.selected?.preview?.image')
        assert page.evaluate('Processing.supported')
    assert not errors, errors
    print(engine.name, 'passed', flush=True)
    browser.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(
            ('127.0.0.1', 0), partial(Server, directory=str(ROOT))) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as automation:
            for engine in (automation.chromium, automation.webkit):
                check_engine(engine, f'http://127.0.0.1:{server.server_port}/', Path(tmp))
        server.shutdown()
