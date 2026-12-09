function studioSample() {
  const paper = Scan.canvas(1060, 1160);
  const ctx = paper.getContext('2d');
  ctx.fillStyle = '#fffcf2';
  ctx.fillRect(0, 0, paper.width, paper.height);
  const write = (value, x, y, font, color = '#203c32') => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  };
  const rule = (y, weight = 2) => {
    ctx.fillStyle = '#a4afa0';
    ctx.fillRect(76, y, 908, weight);
  };
  write('Northline Press', 72, 136, 'bold 82px Georgia');
  write('PRINT & BINDERY', 78, 188, '24px monospace');
  rule(228, 5);
  write('Delivery note', 75, 343, '66px Georgia');
  write('NOTE  /  NP-0218', 78, 410, '25px monospace');
  write('ITEM', 78, 532, 'bold 24px sans-serif');
  write('QTY', 866, 532, 'bold 24px sans-serif');
  rule(553);
  write('Bound field journals', 78, 620, '36px Georgia');
  write('12', 875, 620, '32px monospace');
  rule(654);
  write('Letterpress cards', 78, 722, '36px Georgia');
  write('48', 875, 722, '32px monospace');
  rule(760);
  write('RECEIVED BY', 78, 861, '22px monospace');
  rule(917);
  write('SIGNATURE', 78, 995, '22px monospace');
  rule(1060);
  const photo = Scan.canvas(1560, 1480);
  const desk = photo.getContext('2d');
  const grain = desk.createLinearGradient(0, 0, 1560, 1480);
  grain.addColorStop(0, '#698477');
  grain.addColorStop(1, '#29483f');
  desk.fillStyle = grain;
  desk.fillRect(0, 0, 1560, 1480);
  for (let x = 0; x < 1560; x += 7) {
    desk.fillStyle = x % 3 ? '#142f2110' : '#e4f2db0e';
    desk.fillRect(x, 0, 1, 1480);
  }
  desk.setTransform(1, -.14, .14, 1, 140, 229);
  desk.shadowColor = '#10241d80';
  desk.shadowBlur = 24;
  desk.shadowOffsetY = 17;
  desk.drawImage(paper, 0, 0);
  desk.shadowColor = 'transparent';
  const shadow = desk.createLinearGradient(0, 0, paper.width, paper.height);
  shadow.addColorStop(0, '#514b3010');
  shadow.addColorStop(1, '#514b305e');
  desk.fillStyle = shadow;
  desk.fillRect(0, 0, paper.width, paper.height);
  return photo;
}
