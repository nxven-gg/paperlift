const PhoneCapture = (() => {
  const relay = 'https://ntfy.sh';
  const duration = 15 * 60 * 1000;
  const utf8 = new TextEncoder();
  const el = id => document.getElementById(id);
  const network = () => ({credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20_000)});
  const report = (id, message) => { el(id).textContent = message; };

  async function pairing(code) {
    const [secret, expiration] = code.split('.');
    const keyBytes = PaperShare.fromBase64(secret);
    const expires = Number(expiration);
    if (!/^[\w-]{43}\.\d{13}$/.test(code) || keyBytes.length !== 32 || expires <= Date.now() || expires > Date.now()+duration+60_000) {
      throw new Error('Pairing expired. Open a new QR code on the computer.');
    }
    const topic = 'paperlift-phone-' + PaperShare.base64(new Uint8Array(await crypto.subtle.digest('SHA-256',keyBytes)));
    const key = await crypto.subtle.importKey('raw',keyBytes,'AES-GCM',false,['encrypt','decrypt']);
    return {topic,key,expires};
  }

  function makeQr(address) {
    const qr = qrcode(0,'M');
    qr.addData(address);
    qr.make();
    const canvas = el('phone-qr'), ctx = canvas.getContext('2d');
    const modules = qr.getModuleCount();
    const block = 6;
    canvas.width = canvas.height = (modules+8)*block;
    ctx.fillStyle = 'white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle = '#142d24';
    for (let row=0; row<modules; row++) for (let col=0; col<modules; col++) {
      if (qr.isDark(row,col)) ctx.fillRect((col+4)*block,(row+4)*block,block,block);
    }
  }

  function mount({loadImage, receive, openCamera}) {
    const dialog = el('phone-dialog');
    let timer, attempt = 0;
    async function openReceiver() {
      const generation = ++attempt;
      dialog.showModal();
      try {
        if (!crypto.subtle || location.protocol === 'file:') throw new Error('Open the hosted Paperlift site to pair a phone.');
        const code = PaperShare.base64(crypto.getRandomValues(new Uint8Array(32)))+'.'+(Date.now()+duration);
        const session = await pairing(code);
        const address = new URL(location.pathname,location.origin);
        address.hash = 'phone='+code;
        makeQr(address.href);
        el('phone-address').value = address.href;
        el('phone-qr').hidden = el('phone-address').hidden = false;
        report('phone-wait','Waiting for photos. Pairing stays open for 15 minutes.');
        const seen = new Set();
        let received = 0;
        async function poll() {
          if (generation !== attempt || !dialog.open) return;
          if (Date.now() >= session.expires) { report('phone-wait','Pairing expired. Close and reopen to start again.'); return; }
          try {
            const response = await fetch(relay+'/'+session.topic+'/json?poll=1&since=all',{...network(),cache:'no-store'});
            if (!response.ok) throw new Error('Temporary relay unavailable');
            for (const line of (await response.text()).split('\n').filter(Boolean)) {
              const event = JSON.parse(line);
              if (event.event !== 'message' || seen.has(event.id) || !event.message?.startsWith('pl1.')) continue;
              const body = PaperShare.fromBase64(event.message.slice(4));
              let fragment;
              try {
                const plain = await crypto.subtle.decrypt({name:'AES-GCM',iv:body.slice(0,12)},session.key,body.slice(12));
                fragment = new TextDecoder().decode(plain);
              } catch { seen.add(event.id); continue; }
              if (!fragment.startsWith('#edit=')) { seen.add(event.id); continue; }
              const document = await PaperShare.readLink(fragment);
              if (generation !== attempt || !dialog.open) return;
              await receive(document.pages);
              seen.add(event.id);
              received += document.pages.length;
            }
            report('phone-wait', received ? received+' '+(received===1?'page':'pages')+' received. Send more photos or close this window.' : 'Waiting for photos. Pairing stays open for 15 minutes.');
          } catch { report('phone-wait','Checking the connection. Keep this window open and retry sending if needed.'); }
          if (generation === attempt) timer = setTimeout(poll,3500);
        }
        poll();
      } catch (error) { report('phone-wait',error.message); }
    }
    const onMobile = navigator.userAgentData?.mobile ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    for (const id of ['phone-camera','more-phone']) {
      const button = el(id);
      button.hidden = onMobile;
      if (!onMobile) button.addEventListener('click',openReceiver);
    }
    el('phone-close').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('close',()=>{
      attempt++;
      clearTimeout(timer);
      el('phone-address').value='';
      el('phone-qr').hidden=el('phone-address').hidden=true;
    });
    el('phone-address').addEventListener('focus',event=>event.target.select());

    const match = /^#phone=(.+)$/.exec(location.hash);
    if (!match) return;
    el('phone-sender').hidden=false;
    document.body.append(el('camera-dialog'));
    el('studio').hidden=true;
    el('open-project').hidden=true;
    const added = [];
    let busy = false;
    function queueImage(image) {
      if (added.length >= 16) return false;
      const thumb = Scan.canvas(110,Math.max(1,Math.round(110*image.height/image.width)));
      thumb.getContext('2d').drawImage(image,0,0,thumb.width,thumb.height);
      added.push({thumb,image});
      return true;
    }
    function update() {
      el('phone-take').disabled = el('phone-photos').disabled = busy;
      el('phone-send').disabled=busy || !added.length;
      el('phone-queue').replaceChildren(...added.map(({thumb},index)=>{
        const item=document.createElement('li'), remove=document.createElement('button');
        remove.textContent='Remove';
        remove.disabled=busy;
        remove.setAttribute('aria-label','Remove photo '+(index+1));
        remove.onclick=()=>{added.splice(index,1);update();};
        item.append(thumb,remove);
        return item;
      }));
    }
    async function add(files) {
      if (busy || !files.length) return;
      busy=true;
      update();
      let failed=0;
      for (const file of files) {
        try {
          if (added.length===16) { failed++; continue; }
          queueImage(await loadImage(file));
        } catch { failed++; }
      }
      busy=false;
      update();
      report('phone-send-status',added.length+' ready to send.'+(failed?' Some photos could not be added. Up to 16 photos per batch.':''));
    }
    pairing(match[1]).then(session=>{
      el('phone-take').onclick=()=>openCamera(image=>{
        const queued=queueImage(image);
        update();
        report('phone-send-status',queued ? added.length+' ready to send.' : 'Up to 16 photos per batch.');
      });
      el('phone-photos').onclick=()=>el('phone-files').click();
      for (const input of ['phone-native','phone-files']) {
        el(input).onchange=()=>{
          const files=Array.from(el(input).files);
          el(input).value='';
          add(files);
        };
      }
      el('phone-send').onclick=async()=>{
        if (busy || !added.length) return;
        busy=true;
        update();
        try {
          if (Date.now() >= session.expires) throw new Error('Pairing expired. Scan a new QR code on the computer.');
          report('phone-send-status','Preparing your photos…');
          const pages=added.map(({image},index)=>({image,name:'Phone photo '+(index+1),annotations:[]}));
          let packet;
          for (const [longestSide,quality] of [[Infinity,.96],[3000,.88],[2300,.84],[1800,.79]]) {
            packet=await PaperShare.create(pages,{name:'Phone captures',longestSide,quality,embedded:false});
            if (packet.parts.length) break;
          }
          if (!packet.parts.length) throw new Error('This batch is too large. Remove some photos and try again.');
          const delivery=await PaperShare.shortLink(packet.parts,(i,count)=>report('phone-send-status','Sending encrypted photos ('+i+' of '+count+')…'));
          const iv=crypto.getRandomValues(new Uint8Array(12));
          const fragment=new URL(delivery.url).hash;
          const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},session.key,utf8.encode(fragment));
          const payload=new Uint8Array(iv.length+encrypted.byteLength);
          payload.set(iv);
          payload.set(new Uint8Array(encrypted),iv.length);
          const result=await fetch(relay+'/'+session.topic,{...network(),method:'POST',body:'pl1.'+PaperShare.base64(payload)});
          if (!result.ok) throw new Error('The relay could not deliver this batch. Try again.');
          const count=added.length;
          added.length=0;
          report('phone-send-status',count+' '+(count===1?'photo':'photos')+' sent. Check the computer, or capture another batch.');
        } catch (error) { report('phone-send-status',error.message); }
        finally { busy=false; update(); }
      };
      update();
    }).catch(error=>report('phone-send-status',error.message));
  }

  return {mount};
})();
