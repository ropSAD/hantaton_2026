import type { Analytics, Segment, Stop } from './types';

export type Zone = { key:string; q:number; r:number; ends:Stop[]; segments:Segment[]; count:number; avg:number|null };
const origin=[73.4,61.25], latScale=111320, lonScale=latScale*Math.cos(origin[1]*Math.PI/180);
const radius=250; // metres from centre to a vertex, same for every cell
export function zoneFor(stop:Stop) {
  const x=(stop.lon-origin[0])*lonScale, y=(stop.lat-origin[1])*latScale;
  const q=(Math.sqrt(3)*x/3-y/3)/radius, r=2*y/(3*radius), s=-q-r;
  let a=Math.round(q), b=Math.round(r);
  const c=Math.round(s), da=Math.abs(a-q), db=Math.abs(b-r), dc=Math.abs(c-s);
  if(da>db && da>dc) a=-b-c;
  else if(db>dc) b=-a-c;
  return {q:a,r:b,key:a+','+b};
}
export function ring(zone:Zone) {
  const x=radius*Math.sqrt(3)*(zone.q+zone.r/2), y=1.5*radius*zone.r;
  const coordinates=Array.from({length:6},(_,i)=>{
    const angle=(60*i+30)*Math.PI/180;
    return [origin[0]+(x+radius*Math.cos(angle))/lonScale,origin[1]+(y+radius*Math.sin(angle))/latScale];
  });
  return [...coordinates,coordinates[0]];
}
export function makeZones(data:Analytics) {
  const zones=new Map<string,Zone>();
  for(const end of data.stops){
    const hex=zoneFor(end);
    let zone=zones.get(hex.key);
    if(!zone){zone={...hex,ends:[],segments:[],count:0,avg:null};zones.set(hex.key,zone);}
    if(zone.ends.some(s=>s.id===end.id))continue;
    zone.ends.push(end);
    const passes=data.segments.filter(s=>s.to_id===end.id);
    zone.segments.push(...passes);
  }
  for(const zone of zones.values()){
    zone.count=zone.segments.reduce((sum,s)=>sum+s.count,0);
    if(zone.count) zone.avg=zone.segments.reduce((sum,s)=>sum+(s.avg??0)*s.count,0)/zone.count;
  }
  return [...zones.values()];
}

