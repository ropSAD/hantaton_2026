import {useEffect,useState} from 'react';
import type {Vehicle} from '../shared/types';
import {api} from '../shared/useApi';
export type LiveState={vehicles:Vehicle[];updated:number|null;error:string|null;mode:'stream'|'polling'|'connecting'};
// Stream reconnects can replay an older GPS fix than the last HTTP response.
function preserveLatestFixes(vehicles:Vehicle[],previous:Vehicle[]){
  const byId=new Map(previous.map(v=>[v.id,v]));
  return vehicles.map(v=>{
    const last=byId.get(v.id);
    if(!last)return v;
    const stamp=Date.parse(v.nav_time),previousStamp=Date.parse(last.nav_time);
    if(stamp<previousStamp)return last;
    if(stamp===previousStamp){
      return {...v,lon:last.lon,lat:last.lat,heading:last.heading,stale:v.stale||last.stale};
    }
    return v;
  });
}

export function useLiveVehicles(pollSeconds:number){
  const [state,setState]=useState<LiveState>({vehicles:[],updated:null,error:null,mode:'connecting'});
  useEffect(()=>{
    const pollMs=pollSeconds*1000;
    const streamTimeoutMs=pollMs*2;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined,lastStream=-Infinity,streamVersion=0,polling=false;
    const apply=(vehicles:Vehicle[],mode:LiveState['mode'])=>{
      const updated=Date.now();
      setState(previous=>({vehicles:preserveLatestFixes(vehicles,previous.vehicles),updated,error:null,mode}));
    };
    async function poll(){
      if(polling||controller.signal.aborted)return;
      clearTimeout(timer);
      if(performance.now()-lastStream>=streamTimeoutMs){
        const version=streamVersion;
        polling=true;
        try{
          const vehicles=await api<Vehicle[]>('live/vehicles',{signal:controller.signal,cache:'no-store'});
          if(!controller.signal.aborted&&version===streamVersion)apply(vehicles,'polling');
        }catch(e){
          if(!controller.signal.aborted&&version===streamVersion)setState(s=>({...s,error:e instanceof Error?e.message:'Нет связи',mode:'polling'}));
        }finally{
          polling=false;
        }
      }
      if(!controller.signal.aborted)timer=setTimeout(poll,pollMs);
    }
    const fallback=()=>{lastStream=-Infinity;void poll();};
    const source='EventSource' in window?new EventSource('/api/live/stream'):null;
    source?.addEventListener('vehicles',e=>{
      try{
        const vehicles:Vehicle[]=JSON.parse((e as MessageEvent).data);
        if(!Array.isArray(vehicles))throw new TypeError('Expected a vehicle snapshot');
        lastStream=performance.now();streamVersion++;
        apply(vehicles,'stream');
      }catch{
        fallback();
      }
    });
    source?.addEventListener('problem',fallback);
    if(source)source.onerror=fallback;
    void poll();
    return ()=>{controller.abort();source?.close();clearTimeout(timer);};
  },[pollSeconds]);
  return state;
}
