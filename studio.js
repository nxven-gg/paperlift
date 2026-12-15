// Tools that work on original PDF bytes open independently of a scan in progress.
// Tools that need a page canvas share the scanner's import and export controls.
const catalog = [
  ['merge','Merge PDF','Combine multiple files','files','purple','join combine'],
  ['split','Split PDF','Separate or extract pages','scissors','orange','divide extract'],
  ['compress','Compress PDF','Reduce file size','shrink','teal','shrink optimize'],
  ['edit','Edit & sign','Add text, fields or signatures','signature','blue','form fill draw annotate'],
  ['photos','Images to PDF','Turn photos into a PDF','image','pink','jpg png convert'],
  ['images','PDF to images','Save pages as JPG or PNG','file-image','blue','photos convert'],
  ['organize','Organize pages','Reorder, rotate or delete','layout-grid','orange','remove rearrange sort'],
  ['ocr','Searchable PDF','Recognize text with OCR','scan-text','purple','read scan rebuild'],
  ['crop','Crop PDF','Adjust the edges of a page','crop','blue','trim margins'],
  ['numbers','Page numbers','Number your pages','list-ordered','teal','footer header'],
  ['watermark','Watermark','Stamp text on pages','stamp','pink','label'],
  ['text','PDF to text','Extract selectable text','file-text','purple','txt copy']
];

function resetSettings() {
  state.mode = 'scan';
  $('filename').value = 'Paperlift scan';
  $('paper-size').value = 'a4';
  $('paper-orientation').value = 'portrait';
  $('paper-orientation').disabled = false;
  $('searchable').checked = false;
}

function viewTools(enabled) {
  document.body.classList.toggle('tools-only',enabled);
  $('nav-tools').setAttribute('aria-pressed',String(enabled));
  $('nav-scan').setAttribute('aria-pressed',String(!enabled));
  $('return-bar').hidden = !enabled || !state.pages.length;
  $('resume-name').textContent = $('filename').value;
  if (!enabled && state.selected) paint();
  window.scrollTo(0,0);
}
$('nav-tools').onclick = () => viewTools(true);
$('nav-scan').onclick = $('resume').onclick = () => viewTools(false);
document.querySelector('.brand').onclick = event => {
  if (!$('studio').hidden) { event.preventDefault(); viewTools(false); }
};
$('help').onclick = $('guide-link').onclick = ()=>$('guide').showModal();
$('close-document').onclick = () => {
  $('discard').returnValue = '';
  $('discard').showModal();
};
$('discard').onclose = () => {
  if ($('discard').returnValue !== 'close') return;
  state.pages.length = 0;
  resetSettings();
  showPage(null);
  status('');
  $('upload').focus({preventScroll:true});
};
$('paper-size').onchange = () => {
  $('paper-orientation').disabled = $('paper-size').value === 'fit';
};
$('apply-look').onclick = () => {
  for (const page of state.pages) {
    page.filter = state.selected.filter;
    page.inkStrength = state.selected.inkStrength;
  }
  status('Applied this filter and ink level to every page.');
};

// Do not silently commit a guessed crop during a batch export or share.
for (const id of ['download','share','rebuild']) $(id).addEventListener('click',event=>{
  const unconfirmed = state.pages.find(page=>page.cropping);
  if (!unconfirmed) return;
  event.stopImmediatePropagation();
  showPage(unconfirmed);
  $('crop-controls').scrollIntoView({block:'nearest'});
  status('Check the edges and choose Apply crop to continue.');
},true);

for (const [action,title,detail,symbol,tone,tags] of catalog) {
  const button = document.createElement('button');
  button.className = 'tool-card '+tone;
  button.dataset.tool = action;
  button.dataset.search = [title,detail,tags].join(' ').toLowerCase();
  button.innerHTML = '<span class="tool-icon">'+icon(symbol)+'</span><span class="tool-copy"><strong>'+title+'</strong><small>'+detail+'</small></span>'+icon('arrow-up-right');
  button.onclick = () => {
    if (['photos','edit','crop','ocr'].includes(action)) {
      if (state.pages.length && action !== 'photos') {
        viewTools(false);
        const page = state.selected;
        if (action === 'ocr') {
          $('searchable').checked = true;
          $('download').scrollIntoView({block:'center'});
          status('Recognize text enabled. Export to create a searchable PDF.');
        } else {
          state.mode = action === 'edit' ? 'edit' : 'scan';
          showPage(page);
          if (action === 'crop' && !page.cropping) {
            if ($('recrop').disabled) status('Remove marks before adjusting the edges.');
            else $('recrop').click();
          }
        }
      } else pickFiles(action);
    } else PdfTools.open(action);
  };
  $('tool-grid').append(button);
}
$('tool-search').oninput = () => {
  const words = $('tool-search').value.toLowerCase().trim().split(/\s+/);
  for (const button of $('tool-grid').children) button.hidden = !words.every(word=>button.dataset.search.includes(word));
  $('no-tools').hidden = Boolean($('tool-grid').querySelector('button:not([hidden])'));
};
$('clear-search').onclick = () => {
  $('tool-search').value = '';
  $('tool-search').oninput();
  $('tool-search').focus();
};

for (const button of document.querySelectorAll('[data-pe-tool]')) {
  const symbol = {select:'mouse-pointer-2',text:'type',field:'text-cursor-input',ink:'pencil',signature:'signature'}[button.dataset.peTool];
  button.insertAdjacentHTML('afterbegin',icon(symbol));
}

// Derive the guide from a small, current video frame. Never await detection
// on shutter press and always run a fresh detection on the captured photo.
function liveEdges(video) {
  const svg = $('live-crop'), feedback = $('camera-status'), auto = $('auto-snap');
  const focus = $('focus-guide');
  $('auto-option').hidden = !Processing.supported;
  auto.checked = false;
  let stopped = false, timer, autoTimer, autoExpired = false;
  let prior, steady = 0, scene = 0, movingUntil = 0;
  function hint(message) {
    if (autoExpired) message = 'Auto snap paused. Tap Take photo to capture now.';
    if (feedback.textContent !== message) feedback.textContent = message;
  }
  function updateAuto() {
    clearTimeout(autoTimer);
    autoExpired = false;
    steady = 0;
    if (auto.checked) {
      hint('Waiting for a steady, focused view. You can tap Take photo anytime.');
      autoTimer = setTimeout(() => {
        auto.checked = false;
        autoExpired = true;
        steady = 0;
        hint('');
      }, 4000);
    }
  }
  // A detection in the worker belongs to the frame that started it.
  // Discard it and the visible outline as soon as the page moves.
  function invalidate() {
    scene++;
    movingUntil = performance.now()+160;
    prior = null;
    steady = 0;
    svg.toggleAttribute('hidden',true);
    hint('Fit the full page in the frame.');
  }
  video.addEventListener('paperlift-motion',invalidate);
  video.addEventListener('resize',invalidate);
  auto.addEventListener('change',updateAuto);
  const sample = async () => {
    if (stopped || !Processing.supported) return;
    const started = performance.now(), id = scene;
    try {
      if (started<movingUntil) return;
      if (video.readyState < 2) { invalidate(); return; }
      const w = video.videoWidth, h = video.videoHeight;
      const frame = copyImage(video,w,h,400);
      const crop = await Processing.process(frame,{detect:true});
      if (stopped || id!==scene) return;
      const points = crop?.points;
      const confident = points && !crop.review && points.every(([x,y])=>x>.006 && y>.006 && x<.994 && y<.994);
      svg.toggleAttribute('hidden',!points);
      if (points) {
        const ratio = Math.min(video.clientWidth/w,video.clientHeight/h);
        svg.style.width = (w*ratio)+'px';
        svg.style.height = (h*ratio)+'px';
        svg.querySelector('polygon').setAttribute('points',points.map(([x,y])=>[x*100,y*100].join(',')).join(' '));
        svg.classList.toggle('uncertain',!confident);
      }
      const span = axis => Math.max(...points.map(p=>p[axis]))-Math.min(...points.map(p=>p[axis]));
      const pageWidth = confident && span(0), pageHeight = confident && span(1);
      const far = pageHeight<.65 && pageWidth<.72;
      const hd = !$('hd-option').hidden && $('hd-photo').checked;
      const small = !hd && Math.max(pageWidth*w,pageHeight*h)<1350;
      const stable = confident && !far && prior && points.every(([x,y],i)=>Math.hypot(prior[i][0]-x,prior[i][1]-y)<.012);
      const sharp = focus.dataset.focus === 'clear';
      steady = stable && auto.checked && sharp ? steady+1 : 0;
      prior = confident ? points : null;
      hint(!confident ? 'Leave space around all four edges.' :
        far ? 'Move closer. Keep all four edges in view.' :
        auto.checked && focus.dataset.focus === 'blank' ? 'Use Take photo for a blank page.' :
        small ? 'Use Device camera for finer print.' :
        auto.checked ? 'Waiting for a steady, focused view. You can tap Take photo anytime.' :
        'Check the outline, then tap Take photo.');
      if (steady>=3) return captureFrame();
    } catch {
      if (!stopped) invalidate();
    } finally {
      // Pace from the start of the last sample. At most one worker job is in flight.
      if (!stopped) timer = setTimeout(sample,Math.max(45,200-(performance.now()-started)));
    }
  };
  sample();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(autoTimer);
    auto.removeEventListener('change',updateAuto);
    video.removeEventListener('paperlift-motion',invalidate);
    video.removeEventListener('resize',invalidate);
    svg.toggleAttribute('hidden',true);
  };
}

if ($('studio').hidden) document.body.classList.add('sender');

$('dock-camera').onclick = ()=>$('more-camera').click();
$('dock-pages').onclick = ()=>document.querySelector('.pages').scrollIntoView({block:'start'});
$('dock-pdf').onclick = ()=>$('download').click();
PdfTools.next(document.querySelector('.pdf-result-body'), () => pdfFile);

function guideLanguage(malay) {
  $('english-tips').hidden = malay;
  $('malay-tips').hidden = !malay;
  $('guide-title').textContent = malay ? 'Panduan imbasan' : 'Get a clearer scan';
  $('guide-title').lang = malay ? 'ms' : 'en';
  $('guide-language').textContent = malay ? 'English' : 'Bahasa Melayu';
  $('guide-language').lang = malay ? 'en' : 'ms';
}
$('guide-language').onclick = ()=>guideLanguage(!$('english-tips').hidden);
if (/^ms(-|$)/i.test(navigator.language)) {
  guideLanguage(true);
  $('ocr-language').value = 'msa';
}
