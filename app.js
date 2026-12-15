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

function detectCrop(source) {
  const detected = Scan.detect(source);
  return detected ? {points:detected,mids:Scan.trace(source,detected),review:Scan.needsCropReview(source,detected)} : null;
}

function newPage(source, name) {
  const crop = detectCrop(source);
  const page = pageFromImage(source, name, crop?.points ?? Scan.box());
  page.cropping = !crop || crop.review;
  page.autoCrop = Boolean(crop);
  if (crop) page.mids = crop.mids;
  page.detectedCrop = crop;
  return page;
}

function rendered(page) {
  page.straight ??= straightenPage(page,page.source);
  if (!page.rotation && page.filter === 'color') return page.straight;
  page.finished ??= Scan.finish(page.straight, page.filter, page.rotation,page.inkStrength);
  return page.finished;
}

function straightenPage(page,source) {
  const receipt = page.autoCrop && Scan.isReceipt(page.source,page.points);
  const inset = page.autoCrop && !receipt ? .005 : 0;
  const corrected = Scan.straighten(source,page.points,page.mids,inset);
  return Scan.deskew(corrected,page.fineAngle,!receipt);
}

function scanPreview(page) {
  const source = page.source;
  const scale = Math.min(1, 1280/Math.max(source.width,source.height));
  if (scale === 1 || state.detail) return rendered(page);
  const key = [page.points,page.mids,page.autoCrop,page.fineAngle,page.rotation,page.filter,page.inkStrength];
  if (page.preview?.key.every((value,index)=>value===key[index])) return page.preview.image;
  page.previewSource ??= copyImage(source,source.width,source.height,1280);
  const corrected = straightenPage(page,page.previewSource);
  const image = Scan.finish(corrected,page.filter,page.rotation,page.inkStrength);
  page.preview = {key,image};
  return image;
}

// Keep only the visible page's full-resolution processing buffers between actions.
function releaseBuffers(page) {
  if (page && page !== state.selected) page.straight = page.finished = page.preview = page.previewSource = null;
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
  $('crop-overlay').hidden = !page?.cropping;
  $('crop-lens').hidden = true;
  if (page?.cropping) syncCropTools(page);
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
  const image = page.cropping ? page.source : scanPreview(page);
  const stage = $('editor');
  const dpi = Math.min(3, window.devicePixelRatio || 1);
  const maxHeight = Math.max(265, Math.min(620, window.innerHeight * .63));
  const fit = Math.min(1, maxHeight / image.height, Math.max(1, stage.clientWidth - (page.cropping ? 48 : 32)) / image.width);
  // Detail mode shows a source pixel at least once per device pixel.
  const scale = state.detail ? Math.max(fit, 1 / dpi) : fit;
  const cssWidth = Math.max(1, Math.round(image.width * scale)), cssHeight = Math.max(1, Math.round(image.height * scale));
  const width = Math.max(1, Math.round(cssWidth * dpi)), height = Math.max(1, Math.round(cssHeight * dpi));
  stage.classList.toggle('detail', state.detail);
  $('zoom').textContent = state.detail ? 'Fit page' : 'Inspect detail';
  $('zoom').setAttribute('aria-pressed', String(state.detail));
  $('resolution').textContent = page.preview?.image === image ? 'Fast preview' : image.width.toLocaleString() + ' × ' + image.height.toLocaleString() + ' px';
  if (view.width !== width || view.height !== height) { view.width = width; view.height = height; }
  view.style.width = cssWidth + 'px';
  view.style.height = cssHeight + 'px';
  $('canvas-wrap').style.width = cssWidth + 'px';
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  if (!page.cropping) { PaperEditor.draw(context, page); return; }
  const overlay = $('crop-overlay');
  if (overlay.width !== width || overlay.height !== height) { overlay.width = width; overlay.height = height; }
  paintCrop(page);
}

function paintCrop(page, index) {
  const overlay = $('crop-overlay');
  const {width,height} = overlay, context = overlay.getContext('2d');
  context.clearRect(0,0,width,height);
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
  context.lineWidth = Math.min(3,window.devicePixelRatio || 1)*2;
  context.strokeStyle = '#d9ff87';
  context.stroke();
  [...page.points, ...page.mids].forEach(([x,y], i) => {
    const handle = $('handles').children[i];
    handle.style.left = x*100 + '%';
    handle.style.top = y*100 + '%';
    if (i >= 4) handle.classList.toggle('pinned',Boolean(page.pinned?.[i-4]));
  });
  if (index === undefined) return;
  const lens = $('crop-lens'), ctx = lens.getContext('2d');
  const [x,y] = [...page.points,...page.mids][index];
  const source = page.source, size = Math.min(source.width,source.height)*.105;
  const ratio = lens.width/size, center = lens.width/2;
  lens.classList.toggle('right',x<.5);
  lens.classList.toggle('bottom',y<.5);
  lens.hidden = false;
  ctx.fillStyle = '#273c35';
  ctx.fillRect(0,0,lens.width,lens.height);
  // Keep the crosshair on the selected point even when it is at the image boundary.
  const left = x*source.width - size/2, top = y*source.height - size/2;
  const sx = Math.max(0,left), sy = Math.max(0,top);
  const sw = Math.min(source.width,left+size)-sx, sh = Math.min(source.height,top+size)-sy;
  if (sw>0 && sh>0) ctx.drawImage(source,sx,sy,sw,sh,(sx-left)*ratio,(sy-top)*ratio,sw*ratio,sh*ratio);
  ctx.strokeStyle = '#234a38';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(center-18,center);
  ctx.lineTo(center+18,center);
  ctx.moveTo(center,center-18);
  ctx.lineTo(center,center+18);
  ctx.stroke();
  ctx.strokeStyle = '#d9ff87';
  ctx.lineWidth = 2;
  ctx.stroke();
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

function copyImage(image, width, height, maxSide = 4608) {
  if (!width || !height) throw new Error('The image is empty.');
  const scale = Math.min(1,maxSide/Math.max(width,height),Math.sqrt(14_000_000/(width*height)));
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

const cropSnapshot = page => ({points:page.points,mids:page.mids,autoCrop:page.autoCrop,pinned:page.pinned});
function syncCropTools(page) {
  $('undo-crop').disabled = !page.cropHistory?.length;
  $('cancel-crop').hidden = !page.cropBefore;
  $('curve-crop').setAttribute('aria-pressed',String(Boolean(page.showCurves)));
  $('crop-hint').textContent = page.showCurves
    ? 'Drag a square onto the curved edge. It stays there when you move a corner.'
    : 'Drag the four corners onto the paper. A close-up appears while you drag.';
  for (const handle of $('handles').querySelectorAll('.mid')) handle.hidden = !page.showCurves;
}

function rememberCrop(page) {
  page.cropHistory ??= [];
  page.cropHistory.push(cropSnapshot(page));
  if (page.cropHistory.length > 20) page.cropHistory.shift();
  $('undo-crop').disabled = false;
}

function setPoints(page, points, mids = Scan.edgeMidpoints(points), autoCrop = false, pinned = []) {
  if (!Scan.valid(points)) return;
  page.points = points;
  page.autoCrop = autoCrop;
  page.mids = mids;
  page.pinned = pinned;
  page.straight = page.finished = null;
}

[...labels.map(label => label + ' corner'), 'Top edge', 'Right edge', 'Bottom edge', 'Left edge'].forEach((label, index) => {
  const handle = document.createElement('button');
  handle.className = index < 4 ? 'handle' : 'handle mid';
  handle.setAttribute('aria-label', `${label} crop handle. Use arrow keys to move.`);
  $('handles').append(handle);
  let drag = null, rect, offset, pending, frame = 0, dragPage;
  function move(x, y) {
    const page = state.selected;
    if (!page?.cropping) return;
    const position = [Scan.clamp(x,0,1), Scan.clamp(y,0,1)];
    if (index < 4) {
      const points = page.points.slice();
      points[index] = position;
      if (!Scan.valid(points)) return;
      const oldNeutral = Scan.edgeMidpoints(page.points);
      const newNeutral = Scan.edgeMidpoints(points);
      const {width,height} = page.source;
      const distance = (a,b)=>Math.hypot((a[0]-b[0])*width,(a[1]-b[1])*height);
      if (page.pinned?.some((pinned,side)=>pinned &&
        distance(page.mids[side],newNeutral[side]) > .3*distance(points[side],points[(side+1)%4]))) return;
      const mids = newNeutral.map((pair, side) => page.pinned?.[side] ? page.mids[side] :
        pair.map((value, axis) => Scan.clamp(value + page.mids[side][axis] - oldNeutral[side][axis], 0, 1)));
      setPoints(page, points, mids, false, page.pinned);
    } else {
      const mids = page.mids.slice();
      const side = index - 4, neutral = Scan.edgeMidpoints(page.points)[side];
      const [ax,ay] = page.points[side], [bx,by] = page.points[(side+1)%4];
      const w = page.source.width, h = page.source.height;
      const distance = Math.hypot((position[0]-neutral[0])*w,(position[1]-neutral[1])*h);
      const limit = Math.hypot((bx-ax)*w,(by-ay)*h)*.2;
      const scale = distance>limit ? limit/distance : 1;
      mids[side] = neutral.map((value,axis)=>value+(position[axis]-value)*scale);
      const pinned = [...(page.pinned ?? [])];
      pinned[side] = true;
      setPoints(page, page.points, mids,false,pinned);
    }
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag !== null || !state.selected?.cropping) return;
    event.preventDefault();
    drag = event.pointerId;
    dragPage = state.selected;
    rect = view.getBoundingClientRect();
    const [x,y] = [...dragPage.points,...dragPage.mids][index];
    offset = [x-(event.clientX-rect.left)/rect.width,y-(event.clientY-rect.top)/rect.height];
    pending = null;
    rememberCrop(dragPage);
    handle.setPointerCapture(drag);
    paintCrop(dragPage,index);
  });
  function flush() {
    frame = 0;
    if (!pending || state.selected !== dragPage || !dragPage.cropping) return;
    move(...pending);
    pending = null;
    paintCrop(dragPage,index);
  }
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== drag) return;
    pending = [(event.clientX-rect.left)/rect.width+offset[0],(event.clientY-rect.top)/rect.height+offset[1]];
    if (!frame) frame = requestAnimationFrame(flush);
  });
  handle.addEventListener('lostpointercapture', () => {
    if (frame) cancelAnimationFrame(frame);
    flush();
    $('crop-lens').hidden = true;
    drag = dragPage = null;
  });
  handle.addEventListener('keydown', event => {
    const steps = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const offset = steps[event.key];
    if (!offset || !state.selected) return;
    event.preventDefault();
    const [x,y] = [...state.selected.points, ...state.selected.mids][index], step = event.shiftKey ? .03 : .008;
    rememberCrop(state.selected);
    move(x+offset[0]*step,y+offset[1]*step);
    paintCrop(state.selected);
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
  if (page.detectedCrop === undefined) page.detectedCrop = detectCrop(page.source);
  if (!page.detectedCrop) {
    status('Auto crop could not find the page. Drag the corners to set the crop.');
    return;
  }
  rememberCrop(page);
  setPoints(page,page.detectedCrop.points,page.detectedCrop.mids,true);
  paintCrop(page);
  status('Page edges detected.');
});
$('full').addEventListener('click', () => {
  const page = state.selected;
  rememberCrop(page);
  setPoints(page,Scan.box());
  paintCrop(page);
  status('Using the full photo.');
});
$('curve-crop').addEventListener('click',()=>{
  const page = state.selected;
  page.showCurves = !page.showCurves;
  syncCropTools(page);
});
$('undo-crop').addEventListener('click',()=>{
  const page = state.selected, prior = page.cropHistory?.pop();
  if (!prior) return;
  setPoints(page,prior.points,prior.mids,prior.autoCrop,prior.pinned);
  syncCropTools(page);
  paintCrop(page);
});
$('cancel-crop').addEventListener('click',()=>{
  const page = state.selected, prior = page.cropBefore;
  if (!prior) return;
  setPoints(page,prior.points,prior.mids,prior.autoCrop,prior.pinned);
  page.cropBefore = null;
  page.cropHistory = [];
  page.cropping = false;
  showPage(page);
  $('recrop').focus({preventScroll:true});
});
$('apply').addEventListener('click', () => {
  const page = state.selected;
  page.cropBefore = null;
  page.cropHistory = [];
  page.cropping = false;
  showPage(page);
  status('Crop applied.');
  $('recrop').focus({preventScroll:true});
});
$('recrop').addEventListener('click', () => {
  const page = state.selected;
  page.cropBefore = cropSnapshot(page);
  page.cropping = true;
  showPage(page);
  $('editor').scrollIntoView({block:'nearest'});
  $('handles').firstElementChild.focus({preventScroll:true});
});
$('auto-clean').addEventListener('click', () => {
  const page = state.selected;
  if (!page || PaperEditor.hasAnnotations(page)) return;
  if (page.detectedCrop === undefined) page.detectedCrop = detectCrop(page.source);
  const crop = page.detectedCrop;
  if (!crop || crop.review) {
    $('recrop').click();
    if (crop) $('detect').click();
    status('Check all four paper edges before applying the crop.');
    return;
  }
  setPoints(page,crop.points,crop.mids,true);
  page.fineAngle = 0;
  page.filter = 'clean';
  showPage(page);
  status('Page cropped, straightened, and cleaned.');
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
  $('auto-clean').disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  $('ink-strength').value = state.selected?.inkStrength ?? 'normal';
  $('ink-strength').disabled = !['clean','bw'].includes(state.selected?.filter);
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
$('ink-strength').addEventListener('change',event=>{
  state.selected.inkStrength = event.target.value;
  state.selected.finished = null;
  paint();
});
window.addEventListener('resize',paint);

const dialog = $('camera-dialog'), video = $('video');
let stopFocusGuide;
let cameraCapture;
let cameraFallback = 'capture';
function releaseCamera() {
  stopFocusGuide?.();
  stopFocusGuide = null;
  state.cameraAttempt++;
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = video.srcObject = null;
  $('take').disabled = true;
}
async function camera(onCapture, fallback = 'capture') {
  cameraCapture = onCapture;
  cameraFallback = fallback;
  if (!navigator.mediaDevices?.getUserMedia) { $(fallback).click(); return; }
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
for (const id of ['camera','more-camera']) $(id).addEventListener('click',()=>camera());
function closeCamera() {
  releaseCamera();
  dialog.close();
}
dialog.addEventListener('cancel',releaseCamera);
$('close-camera').addEventListener('click',closeCamera);
$('native-camera').addEventListener('click',() => { closeCamera(); $(cameraFallback).click(); });
$('take').addEventListener('click', async () => {
  if ($('take').disabled || state.busy) return;
  let source;
  try {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || Math.min(video.videoWidth,video.videoHeight) < 64) {
      throw new Error('No camera frame');
    }
    // Copy the displayed frame before yielding. At that point the photo is fixed.
    source = copyImage(video, video.videoWidth, video.videoHeight);
  } catch {
    $('camera-status').textContent = 'No camera frame yet. Try again or open the device camera.';
    return;
  }
  const receivePhoto = cameraCapture;
  closeCamera();
  if (receivePhoto) { receivePhoto(source); return; }
  setBusy(true);
  status('Photo taken. Straightening page…');
  try {
    await nextFrame();
    append([newPage(source,'Camera photo')]);
    status('Camera photo added.');
  } catch {
    status('Could not process the photo. Try taking it again.');
  } finally {
    setBusy(false);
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
  openCamera: receivePhoto => camera(receivePhoto,'phone-native'),
  receive: pages => {
    state.mode = 'scan';
    append(pages.map(({image,name}) => newPage(image,name)));
    status(pages.length+' '+(pages.length===1?'phone photo added.':'phone photos added.'));
  }
});
