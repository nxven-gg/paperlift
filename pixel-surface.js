// Worker-only buffer for engines without OffscreenCanvas. Scan uses whole
// frames throughout. Implement just the full-frame operations it needs so
// detection, mesh resampling and ink enhancement can still leave the UI thread.
class PixelSurface {
  constructor(width,height,bytes) {
    this.width = width;
    this.height = height;
    this.bytes = bytes;
    this.angle = 0;
    this.factor = 1;
  }
  getContext() { return this; }
  createImageData(w,h) { return {data:new Uint8ClampedArray(w*h*4)}; }
  putImageData({data}) { this.bytes = data; }
  getImageData() { return {data:this.bytes}; }
  fillRect() { /* All incoming frames are opaque. Rotation fills exposed edges. */ }
  translate() { /* Scan only rotates around the image center. */ }
  rotate(angle) { this.angle = angle; }
  scale(factor) { this.factor = factor; }
  drawImage(source) {
    const {width:w,height:h} = this, {width:sw,height:sh,bytes:input} = source;
    if (!this.angle && sw === w && sh === h) {
      this.bytes = input.slice();
      return;
    }
    const out = this.bytes = new Uint8ClampedArray(w*h*4);
    const dx = sw/w, dy = sh/h;
    if (!this.angle && dx >= 1 && dy >= 1) {
      // Area averaging keeps fine printed lines visible in the analysis copy.
      for (let y=0,p=0;y<h;y++) {
        const top = Math.round(y*dy), bottom = Math.round((y+1)*dy);
        for (let x=0;x<w;x++,p+=4) {
          const start = Math.round(x*dx), end = Math.round((x+1)*dx);
          let r=0,g=0,b=0;
          for (let j=top;j<bottom;j++) {
            for (let k=(j*sw+start)*4,last=(j*sw+end)*4;k<last;k+=4) {
              r+=input[k]; g+=input[k+1]; b+=input[k+2];
            }
          }
          const count = (end-start)*(bottom-top);
          out[p]=r/count; out[p+1]=g/count; out[p+2]=b/count; out[p+3]=255;
        }
      }
      return;
    }
    const cos = Math.cos(this.angle)/this.factor, sin = Math.sin(this.angle)/this.factor;
    out.fill(255);
    for (let y=0,p=0;y<h;y++) {
      const v = y-(h-1)*.5;
      for (let x=0;x<w;x++,p+=4) {
        const u = x-(w-1)*.5;
        const sx=u*cos+v*sin+(sw-1)*.5, sy=v*cos-u*sin+(sh-1)*.5;
        if (sx<-.5 || sy<-.5 || sx>=sw-.5 || sy>=sh-.5) continue;
        const col=Math.max(0,Math.floor(sx)), row=Math.max(0,Math.floor(sy));
        const l=(row*sw+col)*4, r=l+(col+1<sw ? 4 : 0), step=row+1<sh ? sw*4 : 0;
        const fx=Math.max(0,sx-col), fy=Math.max(0,sy-row);
        for (let channel=0;channel<3;channel++) {
          const a=l+channel, b=r+channel;
          out[p+channel]=(1-fy)*(input[a]*(1-fx)+input[b]*fx)+fy*(input[a+step]*(1-fx)+input[b+step]*fx);
        }
      }
    }
  }
}
