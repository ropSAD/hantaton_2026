import type {CatalogRoute,CatalogStop} from '../types';
import {along,metres,type LngLat} from './geo';
export type SegmentDelay={route_id:string;direction:number;seq:number;delay:number;arrivals:number;level:'free'|'slow'|'jam'|'standstill'};
export type Segment={route_id:string;direction:number;seq:number;path:LngLat[]};
// Cut a direction's real geometry into stop-to-stop pieces: the piece ending at stop k carries
// the delay measured at stop k, like a road segment on a traffic map.
export function segments(route:CatalogRoute,stops:Map<string,CatalogStop>):Segment[]{
  const out:Segment[]=[];
  for(const d of route.directions){
    const line=d.geometry as LngLat[];if(line.length<2)continue;
    let prev=-1;const cut:number[]=[];
    for(const id of d.stops){
      const s=stops.get(id);if(!s){cut.push(prev);continue;}
      let best=Math.max(prev,0),dist=Infinity;
      for(let i=Math.max(prev,0);i<line.length;i++){const m=metres(line[i],[s.lon,s.lat]);if(m<dist){dist=m;best=i;}if(dist<5)break;}
      cut.push(best);prev=best;
    }
    for(let k=1;k<d.stops.length;k++){
      const a=cut[k-1],b=cut[k];if(a<0||b<=a)continue;
      out.push({route_id:route.id,direction:d.direction,seq:k,path:line.slice(a,b+1)});
    }
  }
  return out;
}
export function midpoint(path:LngLat[]):LngLat{return along(path,0.5);}
