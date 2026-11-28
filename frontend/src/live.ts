import {useEffect,useState} from 'react';
import type {Vehicle} from './types';
import {api} from './useApi';
export type LiveState={vehicles:Vehicle[];updated:number|null;error:string|null;mode:'stream'|'polling'|'connecting'};
export function useLiveVehicles(pollSeconds:number){
  const [state,setState]=useState<LiveState>({vehicles:[],updated:null,error:null,mode:'connecting'});
  useEffect(()=>{
    const pollMs=pollSeconds*1000;
    const streamTimeoutMs=pollMs*2;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined,lastStream=0,streamVersion=0;
    const apply=(vehicles:Vehicle[],mode:LiveState['mode'])=>setState({vehicles,updated:Date.now(),error:null,mode});
    async function poll(){
      if(Date.now()-lastStream>=streamTimeoutMs){
        const version=streamVersion;
        try{
          const vehicles=await api<Vehicle[]>('live/vehicles',{signal:controller.signal,cache:'no-store'});
          if(!controller.signal.aborted&&version===streamVersion)apply(vehicles,'polling');
        }catch(e){
          if(!controller.signal.aborted&&version===streamVersion)setState(s=>({...s,error:e instanceof Error?e.message:'Нет связи',mode:'polling'}));
        }
      }
      if(!controller.signal.aborted)timer=setTimeout(poll,pollMs);
    }
    const source='EventSource' in window?new EventSource('/api/live/stream'):null;
    source?.addEventListener('vehicles',e=>{
      const vehicles=JSON.parse((e as MessageEvent).data) as Vehicle[];
      lastStream=Date.now();streamVersion++;
      apply(vehicles,'stream');
    });
    source?.addEventListener('problem',()=>{lastStream=0;});
    if(source)source.onerror=()=>{lastStream=0;};
    void poll();
    return ()=>{controller.abort();source?.close();clearTimeout(timer);};
  },[pollSeconds]);
  return state;
}
