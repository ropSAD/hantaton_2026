import {textOn} from '../shared/delay';
import {lowFloorIconColor,lowFloorIconPath,lowFloorIconStroke} from './components/LowFloorIcon';

// Images are drawn locally (no glyph server): a drop pointing along the heading, the route number with
// a low-floor tag like on the city portal, and pills for deviation and segment loss.
const canvas=(w:number,h:number)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return [c,c.getContext('2d')!] as const;};
const image=(c:HTMLCanvasElement,g:CanvasRenderingContext2D,r:number)=>({width:c.width,height:c.height,data:new Uint8Array(g.getImageData(0,0,c.width,c.height).data.buffer),pixelRatio:r});
export function drop(id:string){
  const [,color,stale,tip,ring]=id.split('|');const r=2,size=40*r,[c,g]=canvas(size,size);
  g.globalAlpha=stale==='1'?0.7:1;g.fillStyle=color;g.strokeStyle=ring==='1'?'#1d2229':'#fff';g.lineWidth=(ring==='1'?3:2)*r;g.beginPath();
  if(tip==='1'){g.moveTo(size/2,2*r);g.arc(size/2,size/2,13*r,-Math.PI/2+0.75,-Math.PI/2-0.75+2*Math.PI);g.closePath();}else g.arc(size/2,size/2,13*r,0,7);
  g.fill();g.stroke();return image(c,g,r);
}
export function label(id:string){
  const [,text,glyph,low,fg]=id.split('|');const r=2,tag=low==='1'?22:0,w=(40+2*tag)*r,h=40*r,[c,g]=canvas(w,h),cx=w/2,cy=h/2;
  g.fillStyle=fg||'#fff';g.font=`700 ${(text.length>3?10:12)*r}px "Segoe UI",system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText(text,cx,cy+r);
  if(tag){
    g.fillStyle='#f8fafc';g.strokeStyle='#64748b';g.lineWidth=r;g.beginPath();
    g.roundRect(cx+15*r,cy-8*r,18*r,16*r,3*r);g.fill();g.stroke();
    g.save();
    g.translate(cx+17*r,cy-7*r);g.scale(14*r/24,14*r/24);
    g.strokeStyle=lowFloorIconColor;g.lineWidth=lowFloorIconStroke;g.lineCap='round';g.lineJoin='round';
    g.stroke(new Path2D(lowFloorIconPath));
    g.restore();
  }
  if(glyph&&glyph!=='✓'){g.fillStyle='#1b2430';g.beginPath();g.arc(cx+11*r,cy-11*r,6*r,0,7);g.fill();g.fillStyle='#fff';g.font=`700 ${7*r}px system-ui,sans-serif`;g.fillText(glyph.slice(0,2),cx+11*r,cy-10.5*r);}
  return image(c,g,r);
}
export function pill(id:string){
  const [,text,color]=id.split('|');const r=2,w=(14+text.length*6.4)*r,h=17*r,[c,g]=canvas(w,h);
  g.fillStyle=color;g.strokeStyle='#fff';g.lineWidth=1.5*r;g.beginPath();g.roundRect(r,r,w-2*r,h-2*r,7.5*r);g.fill();g.stroke();
  g.fillStyle=textOn(color);g.font=`700 ${10.5*r}px "Segoe UI",system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText(text,w/2,h/2+r);
  return image(c,g,r);
}
