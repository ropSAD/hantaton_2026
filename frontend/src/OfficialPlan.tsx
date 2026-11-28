import {useEffect,useState} from 'react';
type Plan={url:string;route:string;stop:string;periods:{label:string;valid_from:string;valid_to:string;times:string[]}[]};
export function OfficialPlan(){
  const [plan,setPlan]=useState<Plan|null>(null),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/official-plan.json',{signal:controller.signal}).then(async response=>{
      if(!response.ok)throw Error();
      const result:Plan=await response.json();
      if(!Array.isArray(result.periods))throw Error();
      if(!controller.signal.aborted)setPlan(result);
    }).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[]);
  return <details className="official"><summary>Официальный план отправлений с конечной</summary>
    {plan?<><p>{plan.route} · {plan.stop}</p>{plan.periods.map((p,i)=><div key={i}><b>{p.label}</b> · {p.valid_from} — {p.valid_to}<p>{p.times.join(' · ')}</p></div>)}<a href={plan.url}>Расписание администрации Сургута</a></>:<p>{failed?'Файл расписания недоступен.':'Загрузка расписания…'}</p>}
  </details>;
}
