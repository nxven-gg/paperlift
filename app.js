const $ = (id) => document.getElementById(id);
const state = {pages: [], selected: null, busy: false, stream: null, cameraAttempt: 0, detail: false, mode: 'scan'};
const view = $('view');
const context = view.getContext('2d');
const status = (message = '') => { $('status').textContent = message; };
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const labels = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

function pageFromImage(source, name, points = Scan.box()) {
  return {source, name, points, mids: Scan.edgeMidpoints(points), cropping: false, filter: 'clean', rotation: 0, annotations: [], straight: null, finished: null};
}

function newPage(source, name) {
  const detected = Scan.detect(source);
  const page = pageFromImage(source, name, detected ?? Scan.box());
  page.cropping = !detected;
  page.autoCrop = Boolean(detected);
  if (detected) page.mids = Scan.trace(source, detected);
  return page;
}

function rendered(page) {
  page.straight ??= Scan.deskew(Scan.straighten(page.source, page.points, page.mids, page.autoCrop ? .005 : 0),page.fineAngle);
  if (!page.rotation && page.filter === 'color') return page.straight;
  page.finished ??= Scan.finish(page.straight, page.filter, page.rotation);
  return page.finished;
}

// Keep only the visible page's full-resolution processing buffers between actions.
function releaseBuffers(page) {
  if (page && page !== state.selected) page.straight = page.finished = null;
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['upload','camera','demo','add','more-camera','phone-camera','more-phone']) $(id).disabled = busy;
  $('download').disabled = busy || state.pages.length === 0;
  $('rebuild').disabled = busy || state.pages.length === 0;
  $('share').disabled = busy || state.pages.length === 0;
  $('drop').setAttribute('aria-busy', String(busy));
}

function showPage(page) {
  const previous = state.selected;
  if (page !== previous || page?.cropping) state.detail = false;
  state.selected = page;
  releaseBuffers(previous);
  document.body.classList.toggle('has-pages', Boolean(page));
  $('viewbar').hidden = !page;
  $('zoom').hidden = Boolean(page?.cropping);
  $('empty').hidden = Boolean(page);
  $('editor').hidden = $('edit-controls').hidden = !page;
  $('workspace-title').textContent = page ? `Page ${state.pages.indexOf(page) + 1}` : 'Workspace';
  $('workspace-detail').textContent = !page ? 'Ready to capture' : page.cropping ? 'Review page edges' : 'Scan preview';
  $('crop-controls').hidden = !page?.cropping;
  $('scan-controls').hidden = !page || page.cropping;
  $('handles').hidden = !page?.cropping;
  syncMode();
  if (page) {
    for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === page.filter));
    paint();
  }
  updatePages();
}

function paint() {
  const page = state.selected;
  if (!page) return;
  const image = page.cropping ? page.source : rendered(page);
  const stage = $('editor');
  const dpi = Math.min(3, window.devicePixelRatio || 1);
  const maxHeight = Math.max(265, Math.min(620, window.innerHeight * .63));
  const fit = Math.min(1, maxHeight / image.height, Math.max(1, stage.clientWidth - 32) / image.width);
  // Detail mode shows a source pixel at least once per device pixel.
  const scale = state.detail ? Math.max(fit, 1 / dpi) : fit;
  const cssWidth = Math.max(1, Math.round(image.width * scale)), cssHeight = Math.max(1, Math.round(image.height * scale));
  const width = Math.max(1, Math.round(cssWidth * dpi)), height = Math.max(1, Math.round(cssHeight * dpi));
  stage.classList.toggle('detail', state.detail);
  $('zoom').textContent = state.detail ? 'Fit page' : 'Inspect detail';
  $('zoom').setAttribute('aria-pressed', String(state.detail));
  $('resolution').textContent = image.width.toLocaleString() + ' × ' + image.height.toLocaleString() + ' px';
  if (view.width !== width || view.height !== height) { view.width = width; view.height = height; }
  view.style.width = cssWidth + 'px';
  view.style.height = cssHeight + 'px';
  $('canvas-wrap').style.width = cssWidth + 'px';
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  if (!page.cropping) { PaperEditor.draw(context, page); return; }

  function outline() {
    context.moveTo(page.points[0][0]*width, page.points[0][1]*height);
    page.points.forEach(([x,y], i) => {
      const [nx,ny] = page.points[(i+1)%4];
      const [mx,my] = page.mids[i];
      context.quadraticCurveTo((2*mx-(x+nx)/2)*width, (2*my-(y+ny)/2)*height, nx*width, ny*height);
    });
    context.closePath();
  }
  context.beginPath();
  context.rect(0, 0, width, height);
  outline();
  context.fillStyle = '#07170da8';
  context.fill('evenodd');
  context.beginPath();
  outline();
  context.lineWidth = 2*dpi;
  context.strokeStyle = '#d9ff87';
  context.stroke();
  [...page.points, ...page.mids].forEach(([x,y], i) => {
    const handle = $('handles').children[i];
    handle.style.left = x*100 + '%';
    handle.style.top = y*100 + '%';
  });
}

function updatePages() {
  const list = $('pages');
  list.replaceChildren();
  $('count').textContent = state.pages.length + (state.pages.length === 1 ? ' page' : ' pages');
  $('share').disabled = state.busy || !state.pages.length;
  $('no-pages').hidden = state.pages.length > 0;
  $('add-controls').hidden = state.pages.length === 0;
  $('download').disabled = state.busy || state.pages.length === 0;
  state.pages.forEach((page, index) => {
    const row = document.createElement('li');
    row.className = `page-row${page === state.selected ? ' selected' : ''}`;
    const button = (text, label, className, handler) => {
      const control = document.createElement('button');
      control.className = className;
      control.textContent = text;
      if (label) control.setAttribute('aria-label', label);
      control.addEventListener('click', handler);
      row.append(control);
      return control;
    };
    const select = button(`${index + 1}. ${page.name}`, null, 'page-select', () => {
      showPage(page);
      list.children[index]?.firstElementChild.focus();
    });
    if (page === state.selected) select.setAttribute('aria-current','true');
    for (const [delta, direction, symbol] of [[-1,'earlier','↑'],[1,'later','↓']]) {
      const target = index + delta;
      button(symbol, `Move page ${index + 1} ${direction}`, 'page-action', () => {
        state.pages.splice(index, 1);
        state.pages.splice(target, 0, page);
        showPage(state.selected);
        list.children[target]?.firstElementChild.focus();
      }).disabled = target < 0 || target >= state.pages.length;
    }
    button('×', `Remove page ${index + 1}`, 'page-action', () => {
      state.pages.splice(index, 1);
      showPage(page === state.selected ? state.pages[Math.min(index,state.pages.length - 1)] ?? null : state.selected);
      (list.children[Math.min(index,state.pages.length - 1)]?.firstElementChild ?? $('upload')).focus();
    });
    list.append(row);
  });
}

function copyImage(image, width, height) {
  if (!width || !height) throw new Error('The image is empty.');
  const scale = Math.min(1, 4608 / Math.max(width,height), Math.sqrt(14_000_000 / (width*height)));
  const surface = Scan.canvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
  const ctx = Scan.pixels(surface);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,surface.width,surface.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image,0,0,surface.width,surface.height);
  return surface;
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return copyImage(image,image.naturalWidth,image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function append(pages) {
  if (!pages.length) return;
  state.pages.push(...pages);
  showPage(pages[0]);
}

async function importPdf(file, name) {
  const reader = await import('./pdf-reader/pdf.mjs');
  reader.GlobalWorkerOptions.workerSrc = new URL('pdf-reader/pdf.worker.mjs',location.href).href;
  const task = reader.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,enableXfa:false});
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 32) throw new Error('Import up to 32 PDF pages at a time.');
    const pages = [];
    for (let i=1; i<=pdf.numPages; i++) {
      status(`Opening PDF page ${i} of ${pdf.numPages}…`);
      const sheet = await pdf.getPage(i);
      const base = sheet.getViewport({scale:1});
      const scale = Math.min(300/72,4608/Math.max(base.width,base.height),Math.sqrt(80_000_000/(pdf.numPages*base.width*base.height)));
      const viewport = sheet.getViewport({scale});
      const image = Scan.canvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      await sheet.render({canvasContext:Scan.pixels(image),viewport}).promise;
      pages.push(pageFromImage(image,`${name} · ${i}`));
      sheet.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

async function importFiles(files) {
  if (!files.length || state.busy) return;
  setBusy(true);
  status('Opening documents…');
  const added = [], rejected = [];
  try {
    for (const file of files) {
      try {
        const name=file.name.replace(/\.[^.]+$/, '') || file.name;
        if (file.type==='application/pdf' || /\.pdf$/i.test(file.name)) added.push(...await importPdf(file,name));
        else added.push(newPage(await loadImage(file),name));
      }
      catch { rejected.push(file.name); }
    }
    append(added);
    const summary = added.length ? (added[0].cropping ? 'Review the page edges, then apply the crop.' : `Added ${added.length} ${added.length === 1 ? 'page' : 'pages'}.`) : '';
    status([summary, rejected.length ? `Could not open ${rejected.join(', ')}.` : ''].filter(Boolean).join(' '));
  } finally { setBusy(false); }
}

function setPoints(page, points, mids = Scan.edgeMidpoints(points)) {
  if (!Scan.valid(points)) return;
  page.points = points;
  page.autoCrop = false;
  page.mids = mids;
  page.straight = page.finished = null;
  paint();
}

[...labels.map(label => label + ' corner'), 'Top edge', 'Right edge', 'Bottom edge', 'Left edge'].forEach((label, index) => {
  const handle = document.createElement('button');
  handle.className = index < 4 ? 'handle' : 'handle mid';
  handle.setAttribute('aria-label', `${label} crop handle. Use arrow keys to move.`);
  $('handles').append(handle);
  let drag = null;
  function move(x, y) {
    const page = state.selected;
    if (!page?.cropping) return;
    const position = [Scan.clamp(x,0,1), Scan.clamp(y,0,1)];
    if (index < 4) {
      const points = page.points.slice();
      points[index] = position;
      if (!Scan.valid(points)) return;
      const oldNeutral = Scan.edgeMidpoints(page.points);
      const mids = Scan.edgeMidpoints(points).map((pair, side) =>
        pair.map((value, axis) => Scan.clamp(value + page.mids[side][axis] - oldNeutral[side][axis], 0, 1)));
      setPoints(page, points, mids);
    } else {
      const mids = page.mids.slice();
      const side = index - 4, neutral = Scan.edgeMidpoints(page.points)[side];
      const [ax,ay] = page.points[side], [bx,by] = page.points[(side+1)%4];
      // Constrain the handle to the edge normal to keep the warp well conditioned.
      const w = page.source.width, h = page.source.height;
      const nx = (ay-by)*h, ny = (bx-ax)*w;
      const length = Math.hypot(nx,ny);
      const distance = Scan.clamp(((position[0]-neutral[0])*w*nx+(position[1]-neutral[1])*h*ny)/length, -length*.2, length*.2);
      mids[side] = [Scan.clamp(neutral[0]+distance*nx/length/w,0,1), Scan.clamp(neutral[1]+distance*ny/length/h,0,1)];
      setPoints(page, page.points, mids);
    }
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag !== null) return;
    drag = event.pointerId;
    handle.setPointerCapture(drag);
  });
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== drag) return;
    const rect = view.getBoundingClientRect();
    move((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);
  });
  handle.addEventListener('lostpointercapture', () => { drag = null; });
  handle.addEventListener('keydown', event => {
    const steps = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const offset = steps[event.key];
    if (!offset || !state.selected) return;
    event.preventDefault();
    const [x,y] = [...state.selected.points, ...state.selected.mids][index], step = event.shiftKey ? .03 : .008;
    move(x+offset[0]*step,y+offset[1]*step);
  });
});

for (const id of ['upload','add']) $(id).addEventListener('click', () => $('files').click());
for (const id of ['files','capture']) $(id).addEventListener('change', event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  importFiles(files);
});
for (const type of ['dragenter','dragover']) $('drop').addEventListener(type,event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  $('drop').classList.add('dragging');
});
$('drop').addEventListener('dragleave',event => {
  if (!$('drop').contains(event.relatedTarget)) $('drop').classList.remove('dragging');
});
$('drop').addEventListener('drop',event => {
  event.preventDefault();
  $('drop').classList.remove('dragging');
  importFiles(Array.from(event.dataTransfer.files));
});

const sample = studioSample();
function thumbnail(id, image) {
  const thumb = $(id);
  thumb.width = 440;
  thumb.height = Math.round(440*image.height/image.width);
  const ctx = thumb.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, thumb.width, thumb.height);
  return thumb;
}
const smallPhoto = thumbnail('sample', sample);
const sampleCorners = Scan.detect(smallPhoto) ?? Scan.box();
thumbnail('sample-clean', Scan.finish(Scan.straighten(smallPhoto, sampleCorners, Scan.trace(smallPhoto, sampleCorners)), 'clean', 0));
$('demo').addEventListener('click', () => { append([newPage(sample,'Delivery note')]); status('Sample delivery note opened.'); });
$('zoom').addEventListener('click', () => { state.detail = !state.detail; paint(); });

$('detect').addEventListener('click', () => {
  const page = state.selected;
  const points = Scan.detect(page.source);
  if (points) { setPoints(page, points, Scan.trace(page.source, points)); status('Page edges detected.'); }
  else status('Automatic detection could not find the page. Drag the four corners to adjust the crop.');
});
$('full').addEventListener('click', () => { setPoints(state.selected,Scan.box()); status('Using the full image.'); });
$('apply').addEventListener('click', () => {
  state.selected.cropping = false;
  showPage(state.selected);
  status('Crop applied.');
  $('recrop').focus();
});
$('recrop').addEventListener('click', () => {
  state.selected.cropping = true;
  showPage(state.selected);
  $('handles').firstElementChild.focus();
});
for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click', () => {
  state.selected.filter = button.dataset.filter;
  state.selected.finished = null;
  showPage(state.selected);
});
$('rotate').addEventListener('click', () => {
  PaperEditor.rotate(state.selected);
  state.selected.rotation = (state.selected.rotation + 90) % 360;
  state.selected.finished = null;
  paint();
});
function syncMode() {
  const editing = state.mode === 'edit';
  $('mode-scan').setAttribute('aria-pressed', String(!editing));
  $('mode-edit').setAttribute('aria-pressed', String(editing));
  $('scan-settings').hidden = editing;
  $('rebuild-controls').hidden = !editing;
  const fine = $('fine-rotate');
  fine.value = state.selected?.fineAngle ?? 0;
  fine.disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  fine.title = fine.disabled && state.selected ? 'Fine rotate before adding marks.' : '';
  PaperEditor.refresh();
}
for (const mode of ['scan', 'edit']) {
  $('mode-' + mode).addEventListener('click', () => {
    state.mode = mode;
    syncMode();
    paint();
  });
}
$('fine-rotate').addEventListener('change',event=>{
  const page=state.selected;
  if (!page || PaperEditor.hasAnnotations(page)) return;
  page.fineAngle=Scan.clamp(event.target.valueAsNumber || 0,-8,8);
  event.target.value=page.fineAngle;
  page.straight=page.finished=null;
  paint();
});
window.addEventListener('resize',paint);

const dialog = $('camera-dialog'), video = $('video');
let stopFocusGuide;
function releaseCamera() {
  stopFocusGuide?.();
  stopFocusGuide = null;
  state.cameraAttempt++;
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = video.srcObject = null;
  $('take').disabled = true;
}
async function camera() {
  if (!navigator.mediaDevices?.getUserMedia) { $('capture').click(); return; }
  const attempt = ++state.cameraAttempt;
  dialog.showModal();
  $('camera-status').textContent = 'Waiting for camera access…';
  try {
    for (const width of [4096, 1920]) {
      const constraints = {facingMode:{ideal:'environment'},width:{ideal:width},height:{ideal:width*.75}};
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({video:constraints,audio:false});
        if (attempt !== state.cameraAttempt || !dialog.open) { stream.getTracks().forEach(track => track.stop()); return; }
        state.stream = video.srcObject = stream;
        const track = stream.getVideoTracks()[0];
        await video.play();
        if (attempt !== state.cameraAttempt || !dialog.open) return;
        if (track.readyState === 'ended' || Math.min(video.videoWidth,video.videoHeight) < 64) throw new Error('Empty camera frame');
        if (track.getCapabilities?.().focusMode?.includes('continuous')) {
          track.applyConstraints({...track.getConstraints(), advanced:[{focusMode:'continuous'}]}).catch(() => {});
        }
        track.addEventListener('ended', () => {
          if (attempt !== state.cameraAttempt) return;
          releaseCamera();
          $('camera-status').textContent = 'Camera disconnected. Open the device camera to take a photo.';
        }, {once:true});
        $('take').disabled = false;
        $('camera-status').textContent = 'Fit the full page in the frame.';
        stopFocusGuide = FocusGuide.start(video, $('focus-guide'));
        return;
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        if (attempt !== state.cameraAttempt || !dialog.open) return;
        if (width === 1920 || error.name === 'NotAllowedError') throw error;
      }
    }
  } catch {
    if (attempt === state.cameraAttempt && dialog.open) {
      releaseCamera();
      $('camera-status').textContent = 'Camera unavailable. Choose a photo with your device instead.';
    }
  }
}
for (const id of ['camera','more-camera']) $(id).addEventListener('click',camera);
function closeCamera() {
  releaseCamera();
  dialog.close();
}
dialog.addEventListener('cancel',releaseCamera);
$('close-camera').addEventListener('click',closeCamera);
$('native-camera').addEventListener('click',() => { closeCamera(); $('capture').click(); });
$('take').addEventListener('click', async () => {
  if (!video.videoWidth || $('take').disabled) return;
  const attempt = state.cameraAttempt;
  $('take').disabled = true;
  $('camera-status').textContent = 'Capturing the page…';
  try {
    let source;
    if (typeof ImageCapture === 'function') {
      try {
        const camera = new ImageCapture(state.stream.getVideoTracks()[0]);
        const caps = await camera.getPhotoCapabilities().catch(() => null);
        const settings = caps?.imageWidth?.max ? {imageWidth:caps.imageWidth.max} : {};
        source = await loadImage(await camera.takePhoto(settings));
      } catch { /* Devices without still capture use their highest negotiated video frame. */ }
    }
    if (attempt !== state.cameraAttempt || !dialog.open) return;
    const framePixels = video.videoWidth * video.videoHeight;
    if (!source || source.width*source.height < Math.min(framePixels, 14_000_000)*.85) {
      if (Math.min(video.videoWidth, video.videoHeight) < 64) throw new Error('No camera frame');
      source = copyImage(video, video.videoWidth, video.videoHeight);
    }
    if (Math.min(source.width, source.height) < 64) throw new Error('Empty camera image');
    closeCamera();
    append([newPage(source,'Camera photo')]);
    status('Camera photo added.');
  } catch {
    if (dialog.open && attempt === state.cameraAttempt) {
      $('camera-status').textContent = 'Capture failed. Try again or open the device camera.';
      $('take').disabled = false;
    }
  }
});

const paperSizes = {a4:[210,297],a5:[148,210],a3:[297,420],letter:[215.9,279.4],legal:[215.9,355.6]};

const pdfResult = $('pdf-result');
let pdfFile;

function showPdfResult(blob, filename) {
  pdfFile = new File([blob],filename,{type:'application/pdf'});
  $('pdf-result-name').textContent = filename;
  const canShareFiles = Boolean(navigator.share && navigator.canShare?.({files:[pdfFile]}));
  $('share-pdf').hidden = !canShareFiles;
  $('pdf-result-note').textContent = canShareFiles
    ? 'Choose Share PDF to send the file through WhatsApp or another app on your device.'
    : 'Download the PDF, then attach it as a document in WhatsApp or another app.';
  pdfResult.showModal();
}

pdfResult.addEventListener('close',()=>{ pdfFile = null; });
$('save-pdf').addEventListener('click',()=>{
  if (!pdfFile) return;
  const url = URL.createObjectURL(pdfFile);
  const link = document.createElement('a');
  link.href = url;
  link.download = pdfFile.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60_000);
  $('pdf-result-note').textContent = 'Check your browser’s downloads. You can attach the PDF as a document in WhatsApp.';
});
$('share-pdf').addEventListener('click',async ()=>{
  if (!pdfFile) return;
  const file = pdfFile;
  $('share-pdf').disabled = true;
  try {
    await navigator.share({files:[file]});
  } catch (error) {
    if (file === pdfFile && error.name !== 'AbortError') {
      $('pdf-result-note').textContent = 'File sharing could not open. Download the PDF and attach it as a document in WhatsApp.';
    }
  } finally {
    $('share-pdf').disabled = false;
  }
});

async function makeOcrWorker() {
  if (!window.Tesseract) {
    await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'ocr/tesseract.min.js';
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('OCR could not load.')); };
      document.head.append(script);
    });
  }
  const assets = new URL('ocr/',location.href);
  return Tesseract.createWorker('eng',1,{
    workerPath: new URL('worker.min.js',assets).href,
    corePath: new URL('tesseract-core-lstm.wasm.js',assets).href,
    langPath: assets.href.replace(/\/$/,''),
    workerBlobURL: false
  });
}

async function exportPdf(rebuild = false) {
  if (!state.pages.length || state.busy) return;
  const pages = state.pages.slice();
  const name = $('filename').value.trim().replace(/\.pdf$/i,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-') || 'paperlift-scan';
  setBusy(true);
  status(rebuild ? 'Loading on-device text recognition…' : 'Building PDF…');
  const paper=paperSizes[$('paper-size').value].map(mm=>mm*72/25.4);
  if ($('paper-orientation').value==='landscape') paper.reverse();
  let worker;
  let wordCount=0;
  try {
    await nextFrame();
    if (rebuild) worker=await makeOcrWorker();
    const blob = await PaperEditor.pdf(pages, page => {
      const image = rendered(page);
      releaseBuffers(page);
      return image;
    }, {
      paper,
      recognize: worker && (async (surface,index) => {
        status(`Recognizing text on page ${index+1} of ${pages.length}…`);
        const {data} = await worker.recognize(surface,{}, {blocks:true});
        const words = (data.blocks ?? []).flatMap(block=>block.paragraphs)
          .flatMap(paragraph=>paragraph.lines).flatMap(line=>line.words)
          .filter(word=>word.text.trim() && word.bbox.x1>word.bbox.x0 && word.bbox.y1>word.bbox.y0);
        wordCount+=words.length;
        return words;
      })
    });
    showPdfResult(blob,rebuild ? `${name} - searchable.pdf` : `${name}.pdf`);
    status(rebuild ? (wordCount ? `Searchable PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.` : 'PDF ready. Text recognition found no text.') : `PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.`);
  } catch {
    status(rebuild ? 'Could not rebuild the PDF. Try again or use Export PDF.' : 'Could not create the PDF. Try again.');
  } finally {
    if (worker) await worker.terminate().catch(()=>{});
    pages.forEach(releaseBuffers);
    setBusy(false);
  }
}
$('download').addEventListener('click',()=>exportPdf());
$('rebuild').addEventListener('click',()=>exportPdf(true));

PaperEditor.init({canvas:view, toolbar:$('annotation-tools'), getPage:() => state.mode === 'edit' ? state.selected : null, redraw:paint, status});
PaperShare.mount({
  getProject: () => ({
    name: $('filename').value,
    pages: state.pages.map(page => {
      const image = rendered(page);
      releaseBuffers(page);
      return {name:page.name, image, annotations:page.annotations};
    })
  }),
  onOpen: ({name, pages}) => {
    const imported = pages.map(({image, name, annotations}) => {
      const page = pageFromImage(image, name);
      page.straight = image;
      page.filter = 'color';
      page.annotations = annotations;
      return page;
    });
    if (!state.pages.length) $('filename').value = name;
    state.mode = 'edit';
    append(imported);
    status('Editable copy opened. Select a field or add your own marks.');
  },
  status
});
PhoneCapture.mount({
  loadImage,
  receive: pages => {
    state.mode = 'scan';
    append(pages.map(({image,name}) => newPage(image,name)));
    status(pages.length+' '+(pages.length===1?'phone photo added.':'phone photos added.'));
  }
});
