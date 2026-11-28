import {useEffect,useState} from 'react';
export async function api<T>(path:string,init?:RequestInit):Promise<T>{
  const res=await fetch('/api/'+path,init);
  if(!res.ok){
    let detail='';try{detail=(await res.json()).detail??'';}catch{/* not JSON */}
    throw Error(typeof detail==='string'&&detail?detail:'Ошибка API ('+res.status+')');
  }
  return res.json();
}
export function useApi<T>(path:string|null, interval=0){
  const [state,setState]=useState<{key:string,data?:T,error?:string}>({key:''});
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if(!path)return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const data=await api<T>(path!,{signal:controller.signal});
        if(!controller.signal.aborted)setState({key:path!,data});
      }catch(e){if(!controller.signal.aborted)setState(s=>({key:path!,data:s.key===path?s.data:undefined,error:e instanceof Error?e.message:'Ошибка сети'}));}
      if(interval&&!controller.signal.aborted)timer=setTimeout(load,interval);
    }
    load();return ()=>{controller.abort();clearTimeout(timer);};
  },[path,interval,attempt]);
  return {...(state.key===path?state:{}),retry:()=>retry(n=>n+1)};
}
