import {useEffect,useState} from 'react';
async function read<T>(path:string,signal:AbortSignal):Promise<T>{
  const res=await fetch('/api/'+path,{signal});
  if(!res.ok)throw Error('Ошибка API ('+res.status+')');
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
        const data=await read<T>(path!,controller.signal);
        if(!controller.signal.aborted)setState({key:path!,data});
      }catch(e){if(!controller.signal.aborted)setState({key:path!,error:e instanceof Error?e.message:'Ошибка сети'});}
      if(interval&&!controller.signal.aborted)timer=setTimeout(load,interval);
    }
    load();return ()=>{controller.abort();clearTimeout(timer);};
  },[path,interval,attempt]);
  return {...(state.key===path?state:{}),retry:()=>retry(n=>n+1)};
}

