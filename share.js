/* Editable packages carry the corrected page images and separate annotation data. */
const PaperShare = (() => {
  'use strict';
  const magic = 'PLIFT001';
  const maxFile = 100 * 1024 * 1024;
  const maxInline = 1050 * 1024;
  const maxHosted = 2_000_000;
  const maxShareBytes = 12_000_000;
  const maxParts = 12;
  const service = 'https://ntfy.sh';
  const utf8 = new TextEncoder();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const mime = 'application/octet-stream';

  function base64(bytes) {
    let text = '';
    for (let start = 0; start < bytes.length; start += 16384) {
      text += String.fromCharCode(...bytes.subarray(start, start + 16384));
    }
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64(text) {
    if (!/^[\w-]+$/.test(text)) throw new Error('The editable link is incomplete. Ask the sender for a fresh copy.');
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  }

  function shareUrl(fragment) {
    const url = new URL(location.href);
    // Opening index.html directly is supported. Recipients need the hosted editor.
    if (url.protocol === 'file:') return `https://nxven-gg.github.io/paperlift/#${fragment}`;
    url.search = '';
    url.hash = fragment;
    return url.href;
  }

  const safeName = (name, fallback) => typeof name === 'string' && name.trim() ? name.trim().slice(0, 150) : fallback;
  const cleanAnnotations = items => PaperEditor.sanitize(Array.isArray(items) ? items : []);

  async function imageBlob(source, longestSide, quality) {
    let image = source;
    const scale = Math.min(1,longestSide / Math.max(source.width,source.height));
    if (scale < 1) {
      image = document.createElement('canvas');
      image.width = Math.max(1,Math.round(source.width * scale));
      image.height = Math.max(1,Math.round(source.height * scale));
      const ctx = image.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source,0,0,image.width,image.height);
    }
    const encode = (type, quality) => new Promise((resolve, reject) => {
      image.toBlob(blob => blob ? resolve(blob) : reject(new Error('This page could not be encoded.')), type, quality);
    });
    // Bilevel scans are both sharper and smaller with lossless compression.
    const probe = document.createElement('canvas');
    probe.width = probe.height = 48;
    const ctx = probe.getContext('2d', {willReadFrequently:true});
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, 48, 48);
    const {data} = ctx.getImageData(0, 0, 48, 48);
    let binaryPixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === data[i + 1] && data[i] === data[i + 2] && (data[i] === 0 || data[i] === 255)) binaryPixels++;
    }
    return binaryPixels > 48 * 48 * .985 ? encode('image/png') : encode('image/webp', quality);
  }

  function pack(name, metadata, blobs) {
    const header = utf8.encode(JSON.stringify({name,pages:metadata}));
    if (header.length > 5_000_000) throw new Error('This copy contains too many annotations. Share fewer pages at a time.');
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0,header.length,true);
    return new Blob([magic,size,header,...blobs],{type:mime});
  }

  // Each attachment is an independently editable set of whole pages. An oversized
  // individual page needs a smaller representation or the full-resolution project file.
  function groupPages(name, metadata, images, document) {
    if (document.size + 28 <= maxHosted) return [document];
    if (document.size > maxShareBytes) return [];
    const parts = [];
    let start = 0, group;
    for (let end = 1; end <= images.length; end++) {
      let next = pack(name,metadata.slice(start,end),images.slice(start,end));
      if (next.size + 28 > maxHosted) {
        if (!group) return [];
        parts.push(group);
        start = end - 1;
        next = pack(name,[metadata[start]],[images[start]]);
        if (next.size + 28 > maxHosted) return [];
      }
      group = next;
    }
    if (group) parts.push(group);
    return parts.length <= maxParts ? parts : [];
  }

  async function create(pages, {name = 'Paperlift scan', longestSide = Infinity, quality = .96, embedded = true} = {}) {
    if (!pages.length || pages.length > 128) throw new Error('Choose between 1 and 128 pages for an editable copy.');
    const documentName = safeName(name, 'Paperlift scan');
    const metadata = [], blobs = [];
    let bytes = 0, totalPixels = 0;
    for (const page of pages) {
      const source = page.render ? await page.render() : page.image;
      const pixels = source.width * source.height;
      totalPixels += pixels;
      if (pixels > 36_000_000 || totalPixels > 250_000_000) throw new Error('These pages exceed the editable copy size limit. Share fewer pages at a time.');
      const image = await imageBlob(source, longestSide, quality);
      bytes += image.size;
      if (bytes > maxFile) throw new Error('This copy exceeds 100 MB. Share fewer pages at a time.');
      metadata.push({name: safeName(page.name, 'Page'), type: image.type, bytes: image.size, annotations: cleanAnnotations(page.annotations)});
      blobs.push(image);
    }
    const blob = pack(documentName,metadata,blobs);
    if (blob.size > maxFile) throw new Error('This editable copy is too large. Share fewer pages at a time.');
    const url = embedded && blob.size <= maxInline ? shareUrl(`copy=${base64(new Uint8Array(await blob.arrayBuffer()))}`) : null;
    const filename = documentName.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').replace(/\.pdf$/i,'') + '.paperlift';
    return {url,blob,filename,parts:groupPages(documentName,metadata,blobs,blob)};
  }

  async function imageCanvas(blob, remainingPixels) {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      // Load dimensions before allocating the editable canvas.
      await new Promise((resolve,reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('A page in this copy could not be opened.'));
      });
      if (!image.width || !image.height || image.width * image.height > Math.min(36_000_000,remainingPixels)) throw new Error('These pages exceed the image size supported by the editor.');
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas;
    } finally { URL.revokeObjectURL(url); }
  }

  async function readFile(blob) {
    const invalid = () => new Error('This editable copy is incomplete or uses an unsupported format.');
    if (!blob || blob.size < 12 || blob.size > maxFile) throw invalid();
    const prefix = new Uint8Array(await blob.slice(0,12).arrayBuffer());
    if (decoder.decode(prefix.subarray(0,8)) !== magic) throw invalid();
    const length = new DataView(prefix.buffer).getUint32(8,true);
    if (!length || length > 5_000_000 || 12 + length >= blob.size) throw invalid();
    const manifest = JSON.parse(await blob.slice(12,12 + length).text());
    if (!Array.isArray(manifest.pages) || !manifest.pages.length || manifest.pages.length > 128) throw invalid();
    let offset = 12 + length;
    let remainingPixels = 250_000_000;
    const pages = [];
    for (const item of manifest.pages) {
      if (!item || !['image/jpeg','image/webp','image/png'].includes(item.type) || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || offset + item.bytes > blob.size) throw invalid();
      const image = await imageCanvas(blob.slice(offset,offset + item.bytes,item.type), remainingPixels);
      remainingPixels -= image.width * image.height;
      offset += item.bytes;
      pages.push({name:safeName(item.name,'Page'), image, annotations:cleanAnnotations(item.annotations)});
    }
    if (offset !== blob.size) throw invalid();
    return {name:safeName(manifest.name,'Paperlift scan'), pages};
  }

  function cipher(iv, index, count) {
    if (count === 1) return {name:'AES-GCM',iv};
    return {name:'AES-GCM',iv,additionalData:utf8.encode(`Paperlift pages ${index + 1}/${count}`)};
  }

  async function uploadPart(blob,topic,key,index,count) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(cipher(iv,index,count),key,await blob.arrayBuffer());
    let response;
    try {
      response = await fetch(`${service}/${topic}?filename=copy.bin`, {
        method:'POST',body:new Blob([iv,encrypted]), credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(45_000)
      });
    } catch { throw new Error('Could not reach the temporary link service. Use an embedded link or save the editable file.'); }
    if (!response.ok) throw new Error(`The temporary link service declined the upload (${response.status}). You can still save the editable file.`);
    const {id,attachment} = await response.json();
    if (!/^[a-zA-Z0-9_-]{5,64}$/.test(id) || !attachment?.url || !Number.isFinite(attachment.expires)) throw new Error('The link service returned an incomplete attachment.');
    const remote = new URL(attachment.url);
    if (remote.origin !== service || !/^\/file\/[\w.-]{1,100}$/.test(remote.pathname)) throw new Error('The link service returned an unsupported attachment address.');
    const file = remote.pathname.slice('/file/'.length);
    return {file,expires:attachment.expires};
  }

  async function shortLink(input,progress = () => {}) {
    if (!crypto.subtle) throw new Error('Open the HTTPS version of Paperlift to create a short link.');
    const parts = Array.isArray(input) ? input : [input];
    if (!parts.length || parts.length > maxParts || parts.some(part => part.size + 28 > maxHosted)) throw new Error('These pages exceed the short-link limit. Save an editable file instead.');
    const topic = `paperlift-${base64(crypto.getRandomValues(new Uint8Array(24)))}`;
    const rawKey = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey('raw',rawKey,'AES-GCM',false,['encrypt']);
    const uploaded = [];
    for (let index = 0; index < parts.length; index++) {
      progress(index + 1,parts.length);
      uploaded.push(await uploadPart(parts[index],topic,key,index,parts.length));
    }
    const files = uploaded.map(part => part.file).join('~');
    const expires = new Date(Math.min(...uploaded.map(part => part.expires)) * 1000);
    return {url:shareUrl(`edit=${files}.${base64(rawKey)}`),expires};
  }

  async function downloadPart(file,key,index,count) {
    const response = await fetch(`${service}/file/${file}`, {credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(45_000)});
    if (!response.ok) throw new Error(response.status === 404 || response.status === 410 ? 'This short link has expired. Ask the sender for a fresh link or an editable file.' : 'The temporary link could not be opened. Try again later.');
    if (Number(response.headers.get('Content-Length')) > maxHosted) throw new Error('This short link exceeds the supported file size.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 28 || bytes.length > maxHosted) throw new Error('The shared file is incomplete.');
    let decrypted;
    try { decrypted = await crypto.subtle.decrypt(cipher(bytes.subarray(0,12),index,count),key,bytes.subarray(12)); }
    catch { throw new Error('This file could not be unlocked. Ask the sender for the complete link.'); }
    return readFile(new Blob([decrypted]));
  }

  async function readLink(hash = location.hash) {
    if (hash.startsWith('#copy=')) {
      const text = hash.slice(6);
      if (text.length > Math.ceil(maxInline * 4 / 3) + 5) throw new Error('This link is too long. Ask the sender for an editable file.');
      return readFile(new Blob([fromBase64(text)]));
    }
    if (!hash.startsWith('#edit=')) return null;
    const match = /^#edit=([\w.~\-]{1,1400})\.([\w-]{43})$/.exec(hash);
    const files = match ? match[1].split('~') : [];
    if (!files.length || files.length > maxParts || files.some(file => !/^[\w-]{5,64}(?:\.[\w-]{1,16})?$/.test(file))) throw new Error('The editable link is incomplete. Ask the sender for a fresh link.');
    const key = await crypto.subtle.importKey('raw',fromBase64(match[2]),'AES-GCM',false,['decrypt']);
    let document;
    for (let i = 0; i < files.length; i++) {
      const part = await downloadPart(files[i],key,i,files.length);
      if (!document) document = part;
      else document.pages.push(...part.pages);
    }
    return document;
  }

  function mount({getProject, onOpen, status}) {
    const dialog = document.createElement('dialog');
    dialog.className = 'share-dialog';
    dialog.setAttribute('aria-labelledby','share-title');
    dialog.innerHTML = `<div class="panel-head"><h2 id="share-title">Share an editable copy</h2><button type="button" data-action="close">Close</button></div>
      <div class="share-body"><p>Recipients can fill fields, draw, sign, and download their own PDF.</p>
      <section><h3>Short link</h3><p>Upload an encrypted copy to ntfy.sh for about 3 hours. Anyone with the link can open it.</p><button type="button" class="primary" data-action="short">Upload &amp; create short link</button></section>
      <section><h3>Share without uploading</h3><p>An embedded link carries the document itself. For large scans or apps that shorten long messages, send the editable file.</p><div class="buttons"><button type="button" data-action="inline">Create embedded link</button><button type="button" data-action="save">Save editable file</button></div></section>
      <div class="share-result" hidden><label for="share-address">Editable link</label><input id="share-address" readonly spellcheck="false"><div class="buttons"><button type="button" data-action="copy">Copy link</button><button type="button" data-action="send">Share link</button></div></div>
      <p role="status" aria-live="polite" class="share-status"></p></div>`;
    document.body.append(dialog);
    const action = key => dialog.querySelector(`[data-action="${key}"]`);
    const note = dialog.querySelector('.share-status');
    const result = dialog.querySelector('.share-result');
    const address = dialog.querySelector('#share-address');
    action('send').hidden = typeof navigator.share !== 'function';
    let packet = null, project = null, session = 0;
    function present(url, message) {
      address.value = url;
      result.hidden = false;
      note.textContent = message;
      address.focus();
      address.select();
    }
    action('close').onclick = () => dialog.close();
    dialog.addEventListener('close',() => { session++; packet = project = null; address.value = ''; });
    document.getElementById('share').addEventListener('click',async () => {
      const turn = ++session;
      packet = null;
      result.hidden = true;
      for (const key of ['short','inline','save']) action(key).disabled = true;
      note.textContent = 'Preparing full-resolution pages…';
      dialog.showModal();
      await new Promise(resolve => setTimeout(resolve,15));
      try {
        project = getProject();
        const {pages,name} = project;
        const next = await create(pages,{name});
        if (turn !== session) return;
        packet = next;
        action('save').disabled = false;
        action('inline').disabled = !packet.url;
        const oversized = !packet.parts.length;
        action('short').disabled = !crypto.subtle;
        action('short').textContent = oversized ? 'Make smaller copy & upload' : 'Upload & create short link';
        note.textContent = oversized ? 'For a short link, Paperlift will reduce image size to fit 2 MB per page and 12 MB per document. The editable file keeps the full resolution.' : `Editable copy · ${Math.max(1,Math.round(packet.blob.size / 1024)).toLocaleString()} KB`;
      } catch (error) { if (turn === session) note.textContent = error.message; }
    });
    action('short').onclick = async () => {
      if (!packet) return;
      const turn = session;
      action('short').disabled = true;
      try {
        let parts = packet.parts;
        if (!parts.length) {
          note.textContent = 'Preparing a smaller copy for sharing…';
          const {pages,name} = project;
          for (const [longestSide,quality] of [[2400,.85],[1800,.78],[1400,.72]]) {
            parts = (await create(pages,{name,longestSide,quality,embedded:false})).parts;
            if (turn !== session) return;
            if (parts.length) break;
          }
          if (!parts.length) throw new Error('These pages exceed the short-link size limit. Send the full-resolution editable file.');
        }
        note.textContent = 'Encrypting and uploading this copy…';
        const link = await shortLink(parts,(index,count) => {
          if (turn !== session) throw new Error('Sharing closed.');
          if (count > 1) note.textContent = `Uploading encrypted page group ${index} of ${count}…`;
        });
        if (turn === session) present(link.url,`Link expires ${link.expires.toLocaleString()}.`);
      } catch (error) {
        if (turn === session) { note.textContent = error.message; action('short').disabled = false; }
      }
    };
    action('inline').onclick = () => { if (packet?.url) present(packet.url,'Send the complete link. Anyone with it can open this copy.'); };
    action('save').onclick = () => {
      if (!packet) return;
      const href = URL.createObjectURL(packet.blob), anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = packet.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(href), 30_000);
      note.textContent = 'Send the .paperlift file. The recipient can use Open project in Paperlift.';
    };
    action('copy').onclick = async () => {
      try { await navigator.clipboard.writeText(address.value); note.textContent = 'Link copied.'; }
      catch { address.focus(); address.select(); note.textContent = 'Select Copy to copy the full link.'; }
    };
    action('send').onclick = async () => {
      try { await navigator.share({title:'Editable Paperlift document',url:address.value}); }
      catch (error) { if (error.name !== 'AbortError') note.textContent = 'This app could not share the link. Use Copy link or send the editable file.'; }
    };
    const picker = document.createElement('input');
    picker.type = 'file'; picker.accept = '.paperlift'; picker.hidden = true;
    document.body.append(picker);
    document.getElementById('open-project').addEventListener('click',() => picker.click());
    picker.addEventListener('change',async () => {
      const file = picker.files[0];
      picker.value = '';
      if (!file) return;
      try { await onOpen(await readFile(file)); }
      catch (error) { status(error.message); }
    });
    async function openFragment() {
      if (!/^#(edit|copy)=/.test(location.hash)) return;
      const hash = location.hash;
      status('Opening shared document…');
      try {
        const project = await readLink(hash);
        if (location.hash !== hash) return;
        await onOpen(project);
      } catch (error) { status(error.message || 'Could not open this shared copy.'); }
    }
    window.addEventListener('hashchange',openFragment);
    openFragment();
  }
  return {create,readFile,readLink,shortLink,mount,base64,fromBase64};
})();
