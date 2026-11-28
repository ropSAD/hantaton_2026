import {useState} from 'react';
import type {Settings} from '../types';
import {clock} from '../types';
import {DelayPill} from '../DelayPill';
import {useApi} from '../useApi';
type Detail={stop:{id:string;name:string;description:string|null};service_date:string;forecast_error:string|null;
  routes:{id:string;number:string;name:string;direction:number;direction_name:string|null}[];
  forecasts:{route_number:string|null;where:string|null;device:string|null;forecast_at:string;at_terminal:boolean;planned_at:string|null;forecast_delay:number|null}[]};
type Schedule={day:string;day_kind:string;holiday:string|null;source:'collected'|'api'|'municipal'|'mixed';
  municipal_url?:string;schedule_error?:string|null;routes:{id:string;number:string}[];
  rows:{route_id:string;number:string;planned_at:string;actual_at:string|null;status:string;delay:number|null;source?:'municipal'}[]};
const timetableSources={collected:'план и факт по данным сборщика',api:'план из ЕТП',municipal:'отправления по расписанию администрации',mixed:'сводное расписание'};
const today=()=>new Intl.DateTimeFormat('sv',{timeZone:'Asia/Yekaterinburg'}).format(new Date());
export function StopCard({id,settings,onAnalytics,onVehicle}:{id:string;settings:Settings|null;onAnalytics:(q:string)=>void;onVehicle:(id:string)=>void}){
  const [tab,setTab]=useState<'next'|'schedule'>('next');
  const r=useApi<Detail>('live/stop/'+encodeURIComponent(id),30000);
  if(r.error&&!r.data)return <p className="bad" role="alert">{r.error} <button onClick={r.retry}>Повторить</button></p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const d=r.data,now=Date.now();
  return <div className="card-grid">
    <p className="stop-name"><b>{d.stop.name}</b>{d.stop.description&&<small>{d.stop.description}</small>}</p>
    <div className="route-list">{d.routes.map(x=><span key={x.id+x.direction} className="chip" title={x.direction_name??''}>№{x.number}{x.direction_name?' · '+x.direction_name:''}</span>)}</div>
    <div className="seg tabs" role="tablist"><button role="tab" aria-selected={tab==='next'} aria-pressed={tab==='next'} onClick={()=>setTab('next')}>Ближайшие автобусы</button>
      <button role="tab" aria-selected={tab==='schedule'} aria-pressed={tab==='schedule'} onClick={()=>setTab('schedule')}>Расписание</button></div>
    {tab==='next'?<>
      {d.forecast_error&&<p className="muted" role="status">Прогноз прибытий сейчас недоступен. Маршруты и расписание можно посмотреть в карточке.</p>}
      {d.forecasts.length?<div className="table-wrap"><table><thead><tr><th>Маршрут</th><th>Через</th><th>План</th><th>Прогноз</th><th>Откл.</th></tr></thead><tbody>
        {d.forecasts.slice(0,12).map((f,i)=>{const m=Math.max(0,Math.round((new Date(f.forecast_at).getTime()-now)/60000));
          return <tr key={i}><td>{f.device?<button className="link" onClick={()=>onVehicle(String(f.device))}>№{f.route_number}</button>:'№'+f.route_number}<small>{f.where}{f.at_terminal?' · на конечной':''}</small></td>
          <td>{m<1?'прибывает':m+' мин'}</td><td>{clock(f.planned_at)}</td><td>{clock(f.forecast_at)}</td><td><DelayPill seconds={f.forecast_delay} settings={settings} forecast/></td></tr>;})}
      </tbody></table></div>:!d.forecast_error&&<p className="muted">Источник не прогнозирует прибытий на ближайшее время. Плановые рейсы — во вкладке «Расписание».</p>}
    </>:<ScheduleTab id={id} settings={settings}/>}
    <button className="primary" onClick={()=>onAnalytics(new URLSearchParams({stop:id}).toString())}>Аналитика остановки →</button>
  </div>;
}
function ScheduleTab({id,settings}:{id:string;settings:Settings|null}){
  const [day,setDay]=useState(today()),[route,setRoute]=useState('');
  const r=useApi<Schedule>('live/stop/'+encodeURIComponent(id)+'/schedule?day='+day+(route?'&route_id='+encodeURIComponent(route):''));
  const now=Date.now();
  return <>
    <div className="row"><label>Дата<input type="date" value={day} onChange={e=>setDay(e.target.value||today())}/></label>
      <label>Маршрут<select value={route} onChange={e=>setRoute(e.target.value)}><option value="">Все</option>{r.data?.routes.map(x=><option key={x.id} value={x.id}>№{x.number}</option>)}</select></label></div>
    {r.error&&<p className="bad">{r.error}</p>}
    {r.data&&<p className="muted">{r.data.day} · {r.data.holiday?'праздник: '+r.data.holiday:r.data.day_kind}
      {r.data.rows.length>0&&' · '+timetableSources[r.data.source]}</p>}
    {r.data?.schedule_error&&<p className="muted" role="status">{r.data.schedule_error}</p>}
    {r.data?.municipal_url&&(r.data.rows.some(s=>s.source==='municipal')||!r.data.rows.length)&&
      <p><a href={r.data.municipal_url} target="_blank" rel="noreferrer">Расписания маршрутов на сайте администрации ↗</a></p>}
    {r.data?(r.data.rows.length?<div className="table-wrap"><table><thead><tr><th>Маршрут</th><th>План</th><th>Факт</th><th>Откл.</th></tr></thead><tbody>
      {r.data.rows.map((s,i)=><tr key={i} className={new Date(s.planned_at).getTime()<now&&!s.actual_at?'past':''}><td>№{s.number}</td>
        <td>{clock(s.planned_at)}{s.source==='municipal'&&r.data?.source==='mixed'&&<small>Администрация</small>}</td>
        <td>{s.actual_at?clock(s.actual_at):s.source==='municipal'?'—':s.status==='cancelled'?'отменён':new Date(s.planned_at).getTime()<now?'нет отметки':'—'}</td><td><DelayPill seconds={s.delay} settings={settings}/></td></tr>)}
    </tbody></table></div>:<p className="muted">На эту дату нет опубликованного времени для этой остановки.</p>):!r.error&&<p role="status">Загрузка расписания…</p>}
  </>;
}
