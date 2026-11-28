export type Route = {id:string;name:string;source:'archive'|'demo'|'live';dates:string[];directions:number[]};
export type Stop = {id:string;name:string;lat:number;lon:number};
export type Vehicle = {id:string;lat:number;lon:number;observed_at:string;stale:boolean};
export type Pass = {trip:string;planned:number;actual:number};
export type Segment = {from_id:string;to_id:string;avg:number|null;count:number;passes:Pass[]};
export type Analytics = {stops:Stop[];segments:Segment[];hourly:{hour:number;avg:number|null;count:number}[]};
export const colors = ['#22824f','#e0bc38','#ed882e','#c74643','#929b97'];
export function zoneColor(count:number,avg:number|null) {
  return colors[count<3 || avg==null?4:avg<2?0:avg<4?1:avg<6?2:3];
}
export const fmt = (value:number) => value.toLocaleString('ru',{maximumFractionDigits:1});
