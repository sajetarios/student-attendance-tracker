'use strict';
// Synthetic, non-confidential Grade 8 mathematics sample. No classroom data.
// Built without downloads, external fonts, screenshots, or PDF/image storage.
const zlib=require('node:zlib');
const W=420,H=420,CELL=36,OX=180,OY=260;
const digits={
 '0':['111','101','101','101','111'],
 '1':['010','110','010','010','111'],
 '2':['111','001','111','100','111'],
 '3':['111','001','111','001','111'],
 '4':['101','101','111','001','001'],
 '5':['111','100','111','001','111'],
 '6':['111','100','111','101','111'],
 '7':['111','001','001','001','001'],
 '8':['111','101','111','101','111'],
 '9':['111','101','111','001','111'],
 '-':['000','000','111','000','000'],
 'P':['110','101','110','100','100'],
 'Q':['111','101','101','111','001'],
 'x':['000','101','010','101','000'],
 'y':['000','101','111','001','110']
};
function crc32(data){
 let crc=0xffffffff;
 for(const byte of data){crc^=byte;for(let bit=0;bit<8;bit++)crc=crc&1?(crc>>>1)^0xedb88320:crc>>>1;}
 return (crc^0xffffffff)>>>0;
}
function chunk(tag,data){
 const type=Buffer.from(tag,'ascii'),size=Buffer.alloc(4),hash=Buffer.alloc(4);
 size.writeUInt32BE(data.length);hash.writeUInt32BE(crc32(Buffer.concat([type,data])));
 return Buffer.concat([size,type,data,hash]);
}
function mathGraphPng(){
 const image=Buffer.alloc(W*H*4,255);
 function dot(x,y,rgb){
  x=Math.round(x);y=Math.round(y);if(x<0||y<0||x>=W||y>=H)return;
  const i=(y*W+x)*4;image[i]=rgb[0];image[i+1]=rgb[1];image[i+2]=rgb[2];image[i+3]=255;
 }
 function rect(x,y,w,h,rgb){for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++)dot(x+dx,y+dy,rgb);}
 function line(ax,ay,bx,by,rgb,width=1){
  const steps=Math.max(Math.abs(bx-ax),Math.abs(by-ay))*2;
  for(let i=0;i<=steps;i++){
   const x=ax+(bx-ax)*i/steps,y=ay+(by-ay)*i/steps;
   rect(Math.round(x-width/2),Math.round(y-width/2),width,width,rgb);
  }
 }
 function text(x,y,word,scale=2){
  for(const ch of word){
   const pixels=digits[ch]||digits['-'];
   pixels.forEach((row,dy)=>{[...row].forEach((p,dx)=>{if(p==='1')rect(x+dx*scale,y+dy*scale,scale,scale,[40,49,63]);});});
   x+=scale*4;
  }
 }
 const grid=[225,233,240],black=[32,45,61],blue=[23,91,174],red=[204,48,60];
 for(let x=-4;x<=5;x++){
  const px=OX+x*CELL;line(px,44,px,404,grid);if(x!==0)text(px-5,OY+8,String(x),2);
 }
 for(let y=-4;y<=6;y++){
  const py=OY-y*CELL;line(36,py,360,py,grid);if(y!==0)text(OX-25,py-5,String(y),2);
 }
 line(OX,44,OX,404,black,3);line(36,OY,360,OY,black,3);
 text(366,OY-9,'x',3);text(OX+8,25,'y',3);
 line(OX-2.5*CELL,OY-(-4)*CELL,OX+2.5*CELL,OY-6*CELL,blue,4);
 const points=[{x:0,y:1,label:'P'},{x:2,y:5,label:'Q'}];
 for(const p of points){
  const px=OX+p.x*CELL,py=OY-p.y*CELL;
  for(let dy=-5;dy<=5;dy++)for(let dx=-5;dx<=5;dx++)if(dx*dx+dy*dy<=25)dot(px+dx,py+dy,red);
  text(px+10,py-17,p.label,3);
 }
 const raw=Buffer.alloc(H*(1+W*4));
 for(let y=0;y<H;y++){const offset=y*(W*4+1);raw[offset]=0;image.copy(raw,offset+1,y*W*4,(y+1)*W*4);}
 const ihdr=Buffer.alloc(13);
 ihdr.writeUInt32BE(W,0);ihdr.writeUInt32BE(H,4);ihdr[8]=8;ihdr[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),
  chunk('IDAT',zlib.deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
function mathLessonPdf(pageCount=1){
 const draw=[];
 draw.push('0.85 0.9 0.94 RG 0.45 w');
 const gx=270,gy=420,unit=40;
 for(let x=-4;x<=5;x++){let px=gx+x*unit;draw.push(px+' 260 m '+px+' 660 l S');}
 for(let y=-4;y<=6;y++){let py=gy+y*unit;draw.push('110 '+py+' m 470 '+py+' l S');}
 draw.push('0.12 0.18 0.25 RG 2 w 270 260 m 270 660 l S 110 420 m 470 420 l S');
 draw.push('0.12 0.35 0.7 RG 3 w 170 260 m 370 660 l S');
 for(const point of [{x:270,y:460,label:'P'},{x:350,y:620,label:'Q'}]){
  draw.push('0.85 0.22 0.23 rg '+(point.x-5)+' '+(point.y-5)+' 10 10 re f');
  draw.push('0.1 0.2 0.25 rg BT /F1 13 Tf '+(point.x+8)+' '+(point.y+8)+' Td ('+point.label+') Tj ET');
 }
 draw.push('0 0 0 rg');
 draw.push('BT /F1 20 Tf 50 755 Td (Synthetic Grade 8 Math Lesson: Linear Graphs) Tj ET');
 draw.push('BT /F1 12 Tf 50 725 Td (The blue line crosses P at \\(0,1\\) and Q at \\(2,5\\).) Tj ET');
 draw.push('BT /F1 12 Tf 50 707 Td (Slope is rise divided by run. The y-intercept occurs where x is zero.) Tj ET');
 draw.push('BT /F1 12 Tf 50 689 Td (Find the slope and y-intercept; check the coordinate graph.) Tj ET');
 for(let x=-4;x<=5;x++){
  const px=gx+x*unit;
  draw.push('BT /F1 9 Tf '+(px-6)+' 408 Td ('+x+') Tj ET');
 }
 for(let y=-4;y<=6;y++){
  if(y===0)continue;const py=gy+y*unit;
  draw.push('BT /F1 9 Tf 250 '+(py-3)+' Td ('+y+') Tj ET');
 }
 const stream=draw.join('\n')+'\n';
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Length '+Buffer.byteLength(stream,'latin1')+' >>\nstream\n'+stream+'endstream'
 ];
 for(let i=1;i<pageCount;i++)objects.push(objects[2]);
 const kids=[3,...Array.from({length:pageCount-1},(_,i)=>6+i)].map(n=>n+' 0 R').join(' ');
 objects[1]='<< /Type /Pages /Kids ['+kids+'] /Count '+pageCount+' >>';
 let doc='%PDF-1.4\n',offsets=[0];
 for(let i=0;i<objects.length;i++){
  offsets.push(Buffer.byteLength(doc,'latin1'));
  doc+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n';
 }
 const start=Buffer.byteLength(doc,'latin1');
 doc+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
 for(let i=1;i<offsets.length;i++)doc+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';
 doc+='trailer\n<< /Root 1 0 R /Size '+(objects.length+1)+' >>\nstartxref\n'+start+'\n%%EOF\n';
 return Buffer.from(doc,'latin1');
}
module.exports={mathGraphPng,mathLessonPdf};
