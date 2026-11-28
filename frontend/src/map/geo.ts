import type {CatalogStop} from '../types';

export type LngLat=[number,number];
export function metres([a,b]:LngLat,[c,d]:LngLat){
  const k=Math.PI/180,x=(c-a)*k*Math.cos((b+d)/2*k),y=(d-b)*k;
  return Math.sqrt(x*x+y*y)*6371000;
}
const AT_STOP_RADIUS_METRES=50;
export function nearestStop(point:LngLat,accuracy:number,stops:CatalogStop[]){
  let nearest:{stop:CatalogStop;distance:number}|null=null;
  for(const stop of stops){
    if(!stop.routes.length||!Number.isFinite(stop.lon)||!Number.isFinite(stop.lat))continue;
    const distance=metres(point,[stop.lon,stop.lat]);
    if(!nearest||distance<nearest.distance)nearest={stop,distance};
  }
  return nearest&&{...nearest,atStop:nearest.distance<=AT_STOP_RADIUS_METRES&&accuracy<=AT_STOP_RADIUS_METRES};
}
export function motionPath(from:LngLat,previousFix:LngLat,to:LngLat,points:LngLat[]|null):LngLat[]|null{
  if(!points||points.length<3)return null;
  const direct=metres(previousFix,to);
  const first=points[0],last=points[points.length-1];
  // SmartTransport can repeat or omit fixes. Only use the curve for this pair of fixes.
  if(metres(first,previousFix)>40||metres(last,to)>40||metres(from,previousFix)>40)return null;
  const path=[from,...points.slice(1,-1),to];
  const length=path.slice(1).reduce((total,point,i)=>total+metres(path[i],point),0);
  return Number.isFinite(length)&&length<=Math.max(80,direct*2.5)?path:null;
}
// Position along a polyline at fraction t (0..1), by length.
export function along(path:LngLat[],t:number):LngLat{
  if(path.length<2)return path[0];
  const lengths=path.slice(1).map((p,i)=>metres(path[i],p)),total=lengths.reduce((a,b)=>a+b,0);
  if(!total)return path[path.length-1];
  let left=Math.max(0,Math.min(1,t))*total;
  for(let i=0;i<lengths.length;i++){
    if(left<=lengths[i]){const f=lengths[i]?left/lengths[i]:0;return [path[i][0]+(path[i+1][0]-path[i][0])*f,path[i][1]+(path[i+1][1]-path[i][1])*f];}
    left-=lengths[i];
  }
  return path[path.length-1];
}
export function bounds(points:LngLat[]):[LngLat,LngLat]|null{
  if(!points.length)return null;
  let [w,s]=points[0],[e,n]=points[0];
  for(const [x,y] of points){w=Math.min(w,x);e=Math.max(e,x);s=Math.min(s,y);n=Math.max(n,y);}
  return [[w,s],[e,n]];
}
