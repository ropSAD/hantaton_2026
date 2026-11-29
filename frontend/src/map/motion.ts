import {metres,type LngLat} from './geo';

type Leg={from:LngLat;to:LngLat;end:number;heading:number|null};
export type Motion={to:LngLat;start:number;duration:number;heading:number|null;legs:Leg[]};
type Projection={point:LngLat;segment:number;fraction:number;distance:number};
const routeTolerance=55;
const movementThreshold=3;
const maxPlaybackWindow=45_000;
const maxPlaybackSpeed=60/3.6; // metres per second

export function isPositionJitter(from:LngLat,to:LngLat,oldSpeed:number|null,newSpeed:number|null){
  const distance=metres(from,to);
  const slow=(oldSpeed??0)<=5&&(newSpeed??0)<=5;
  return distance<movementThreshold||(slow&&distance<=12);
}

function course(from:LngLat,to:LngLat){
  const lat=(from[1]+to[1])*Math.PI/360;
  return (Math.atan2((to[0]-from[0])*Math.cos(lat),to[1]-from[1])*180/Math.PI+360)%360;
}

function project(point:LngLat,line:LngLat[]){
  const closest:Projection[]=[];
  const scale=Math.cos(point[1]*Math.PI/180);
  for(let i=0;i<line.length-1;i++){
    const from=line[i],to=line[i+1],dx=(to[0]-from[0])*scale,dy=to[1]-from[1];
    const length=dx*dx+dy*dy;
    if(!length)continue;
    const fraction=Math.max(0,Math.min(1,((point[0]-from[0])*scale*dx+(point[1]-from[1])*dy)/length));
    const onLine:LngLat=[from[0]+(to[0]-from[0])*fraction,from[1]+dy*fraction];
    const distance=metres(point,onLine);
    if(distance<=routeTolerance)closest.push({point:onLine,segment:i,fraction,distance});
  }
  return closest.sort((a,b)=>a.distance-b.distance).slice(0,4);
}

function lengthOf(path:LngLat[]){
  return path.slice(1).reduce((sum,point,i)=>sum+metres(path[i],point),0);
}

function fitEndpoints(path:LngLat[],from:LngLat,to:LngLat,length:number):LngLat[]{
  if(length<movementThreshold)return [from,to];
  const start=path[0],end=path[path.length-1];
  let distance=0;
  return [from,...path.slice(1,-1).map((point,i):LngLat=>{
    distance+=metres(path[i],point);
    const progress=distance/length;
    return [
      point[0]+(from[0]-start[0])*(1-progress)+(to[0]-end[0])*progress,
      point[1]+(from[1]-start[1])*(1-progress)+(to[1]-end[1])*progress,
    ];
  }),to];
}

function betweenFixes(from:LngLat,to:LngLat,line:LngLat[]){
  const direct=metres(from,to);
  const starts=project(from,line),ends=project(to,line);
  let best:LngLat[]|null=null, bestScore=Infinity;
  for(const start of starts)for(const end of ends){
    if(start.segment>end.segment||(start.segment===end.segment&&start.fraction>end.fraction))continue;
    const path=[start.point,...line.slice(start.segment+1,end.segment+1),end.point];
    const length=lengthOf(path);
    if(length>direct*2.4+55)continue;
    const score=start.distance+end.distance+length*0.12;
    if(score<bestScore){best=fitEndpoints(path,from,to,length);bestScore=score;}
  }
  return best;
}

export function createMotion(old:Motion|undefined,to:LngLat,heading:number|null,now:number,gpsInterval:number,
  points:LngLat[]|null,route:LngLat[]|undefined,snap:boolean):Motion{
  if(snap||!old)return {to,start:now,duration:0,heading,legs:[]};
  const current=sampleMotion(old,now);
  const previousFix=old.to;
  const path=(points&&points.length>1?betweenFixes(previousFix,to,points):null)
    ??(route?betweenFixes(previousFix,to,route):null)??[previousFix,to];
  // Keep the unfinished part of the prior turn when the next fix arrives early.
  const destinations=[...old.legs.slice(current.leg).map(leg=>leg.to),...path.slice(1)];
  const legs:Leg[]=[];
  let from=current.point, distance=0;
  for(const point of destinations){
    const gap=metres(from,point);
    if(gap<movementThreshold)continue;
    distance+=gap;
    legs.push({from,to:point,end:distance,heading:course(from,point)});
    from=point;
  }
  if(!legs.length)return {to,start:now,duration:0,heading:heading??current.heading,legs};
  const last=legs[legs.length-1];
  last.to=to;
  // Keep the time left on the previous track. Reusing only the newest interval
  // compresses the queued distance when the feed delivers several fixes close together.
  const remaining=Math.max(0,old.start+old.duration-now);
  const duration=Math.max(Math.min(gpsInterval+remaining,maxPlaybackWindow),distance/maxPlaybackSpeed*1000);
  for(const leg of legs)leg.end=leg.end/distance*duration;
  return {to,start:now,duration,heading:current.heading,legs};
}

export function sampleMotion(motion:Motion,now:number):{point:LngLat;heading:number|null;leg:number}{
  const elapsed=Math.max(0,now-motion.start);
  const index=motion.legs.findIndex(leg=>elapsed<leg.end);
  if(index===-1){
    return {point:motion.to,heading:motion.legs.at(-1)?.heading??motion.heading,leg:motion.legs.length};
  }
  const leg=motion.legs[index],previous=motion.legs[index-1];
  const start=previous?.end??0,progress=(elapsed-start)/(leg.end-start);
  const point:LngLat=[leg.from[0]+(leg.to[0]-leg.from[0])*progress,leg.from[1]+(leg.to[1]-leg.from[1])*progress];
  const startHeading=previous?.heading??motion.heading,endHeading=leg.heading;
  if(startHeading==null||endHeading==null)return {point,heading:endHeading,leg:index};
  const turn=((endHeading-startHeading+540)%360)-180;
  const heading=(startHeading+turn*Math.min(1,(elapsed-start)/350)+360)%360;
  return {point,heading,leg:index};
}

