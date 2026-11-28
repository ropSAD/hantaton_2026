import {useState} from 'react';
import type {Settings} from '../types';
import {clock} from '../types';
import {DelayPill} from '../DelayPill';
import {useApi} from '../useApi';
type Detail={stop:{id:string;name:string;description:string|null};service_date:string;forecast_error:string|null;
  routes:{id:string;number:string;name:string;direction:number;direction_name:string|null}[];
  forecasts:{route_id:string|null;route_number:string|null;where:string|null;device:string|null;forecast_at:string;at_terminal:boolean;planned_at:string|null;forecast_delay:number|null;source?:'gps'|'provider'}[]};
type Schedule={day:string;day_kind:string;holiday:string|null;source:'collected'|'api'|'municipal'|'mixed';
  municipal_url?:string;schedule_error?:string|null;routes:{id:string;number:string}[];
  rows:{route_id:string;number:string;planned_at:string;actual_at:string|null;status:string;delay:number|null;source?:'municipal';destination?:string|null}[]};
const timetableSources={collected:'план по данным сборщика',api:'план из ЕТП',municipal:'отправления по расписанию администрации',mixed:'сводное расписание'};
const today=()=>new Intl.DateTimeFormat('sv',{timeZone:'Asia/Yekaterinburg'}).format(new Date());
export function StopCard({id,settings,onAnalytics,onVehicle}:{id:string;settings:Settings|null;onAnalytics:(q:string)=>void;onVehicle:(id:string)=>void}){
  const [tab,setTab]=useState<'next'|'schedule'>('next');
  const [routeId,setRouteId]=useState('');
  const r=useApi<Detail>('live/stop/'+encodeURIComponent(id),15000);
  if(r.error&&!r.data)return <p className="bad" role="alert">{r.error} <button onClick={r.retry}>Повторить</button></p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const d=r.data;
  const routes=[...new Map(d.routes.map(route=>[route.id,route])).values()];
  const chosen=routes.find(route=>route.id===routeId);
  const matchNumber=chosen&&routes.filter(route=>route.number===chosen.number).length===1;
  const arrivals=chosen?d.forecasts.filter(row=>row.route_id===chosen.id
    ||(matchNumber&&!row.route_id&&String(row.route_number)===chosen.number)):d.forecasts;
  return <div className="card-grid">
    <p className="stop-name"><b>{d.stop.name}</b>{d.stop.description&&<small>{d.stop.description}</small>}</p>
    {routes.length>0&&<div className="route-list" role="group" aria-label="Маршруты на остановке">
      <button className="chip" aria-pressed={!chosen} onClick={()=>setRouteId('')}>Все маршруты</button>
      {routes.map(route=><button key={route.id} className="chip" aria-pressed={chosen?.id===route.id}
        title={route.name} onClick={()=>setRouteId(route.id)}>№{route.number}</button>)}
    </div>}
    <div className="seg tabs" role="tablist"><button role="tab" aria-selected={tab==='next'} aria-pressed={tab==='next'} onClick={()=>setTab('next')}>Ближайшие автобусы</button>
      <button role="tab" aria-selected={tab==='schedule'} aria-pressed={tab==='schedule'} onClick={()=>setTab('schedule')}>Расписание</button></div>
    {tab==='next'?arrivals.length?
      <Arrivals rows={arrivals} settings={settings} onVehicle={onVehicle}/>:
      <><p className="muted" role="status">{d.forecast_error?'Сервис прогноза сейчас недоступен.'
        :chosen?'Сейчас нет прогнозов для маршрута №'+chosen.number+'.':'Сейчас нет прогнозов для этой остановки.'}{' '}
        <button className="link" onClick={()=>setTab('schedule')}>Смотреть расписание</button></p>
        <NextDepartures id={id} day={d.service_date} routeId={chosen?.id}/></>:
      <ScheduleTab id={id} serviceDay={d.service_date} routeId={chosen?.id} arrivals={arrivals}
        settings={settings} onVehicle={onVehicle}/>}
    <button className="primary" onClick={()=>onAnalytics(new URLSearchParams({stop:id}).toString())}>Аналитика остановки →</button>
  </div>;
}
function schedulePath(id:string,day:string,routeId?:string){
  const query=new URLSearchParams({day});
  if(routeId)query.set('route_id',routeId);
  return 'live/stop/'+encodeURIComponent(id)+'/schedule?'+query;
}
function NextDepartures({id,day,routeId}:{id:string;day:string;routeId?:string}){
  const r=useApi<Schedule>(schedulePath(id,day,routeId));
  const now=Date.now();
  const rows=r.data?.rows.filter(row=>row.status!=='cancelled'&&new Date(row.planned_at).getTime()>=now).slice(0,4);
  if(!rows?.length)return null;
  return <><h3>Ближайшие по расписанию</h3>
    <div className="table-wrap"><table className="stop-times"><thead><tr><th>Маршрут</th><th>По расписанию</th></tr></thead><tbody>
      {rows.map((row,i)=><tr key={i}><td>№{row.number}{row.destination&&<small>{row.destination}</small>}</td>
        <td><time dateTime={row.planned_at} className={i===0?'next-time':undefined}>{clock(row.planned_at)}</time></td></tr>)}
    </tbody></table></div>
  </>;
}
function Arrivals({rows,settings,onVehicle}:{rows:Detail['forecasts'];settings:Settings|null;onVehicle:(id:string)=>void}){
  const now=Date.now(),hasDelay=rows.some(row=>row.forecast_delay!=null);
  return <>
    {rows.some(row=>row.source==='gps')&&<p className="muted">Ориентировочное время по последним координатам автобуса.</p>}
    <div className="table-wrap"><table className="stop-times"><thead><tr><th>Маршрут</th><th>Прибытие</th><th>Через</th>{hasDelay&&<th>Откл.</th>}</tr></thead><tbody>
      {rows.slice(0,12).map((row,i)=>{const minutes=Math.max(0,Math.round((new Date(row.forecast_at).getTime()-now)/60000));
        return <tr key={i}><td>{row.device?<button className="link" onClick={()=>onVehicle(String(row.device))}>№{row.route_number??'—'}</button>:'№'+(row.route_number??'—')}
          <small>{row.where}{row.at_terminal?' · на конечной':''}</small></td>
          <td><time dateTime={row.forecast_at} className={i===0?'next-time':undefined}>{row.source==='gps'?'≈ ':''}{clock(row.forecast_at)}</time></td>
          <td>{minutes<1?'приближается':minutes+' мин'}</td>{hasDelay&&<td><DelayPill seconds={row.forecast_delay} settings={settings} forecast/></td>}</tr>;})}
    </tbody></table></div>
  </>;
}
function ScheduleTab({id,serviceDay,routeId,arrivals,settings,onVehicle}:{id:string;serviceDay:string;routeId?:string;
  arrivals:Detail['forecasts'];settings:Settings|null;onVehicle:(id:string)=>void}){
  const [day,setDay]=useState(serviceDay);
  const r=useApi<Schedule>(schedulePath(id,day,routeId));
  const now=Date.now();
  const currentDay=day===today()||day===serviceDay;
  const next=currentDay?r.data?.rows.findIndex(row=>row.status!=='cancelled'&&new Date(row.planned_at).getTime()>=now)??-1:-1;
  return <>
    <div className="row"><label>Дата<input type="date" value={day} onChange={e=>setDay(e.target.value||serviceDay)}/></label></div>
    {r.error&&<p className="bad" role="alert">{r.error} <button className="link" onClick={r.retry}>Повторить</button></p>}
    {r.data&&<p className="muted">{r.data.day} · {r.data.holiday?'праздник: '+r.data.holiday:r.data.day_kind}
      {r.data.rows.length>0&&' · '+timetableSources[r.data.source]}</p>}
    {r.data?.schedule_error&&<p className="muted" role="status">{r.data.schedule_error}</p>}
    {r.data?.municipal_url&&(r.data.rows.some(s=>s.source==='municipal')||!r.data.rows.length)&&
      <p><a href={r.data.municipal_url} target="_blank" rel="noreferrer">Расписания маршрутов на сайте администрации ↗</a></p>}
    {next>=0&&r.data&&<p className="stop-next">Ближайший по расписанию · №{r.data.rows[next].number} в <strong>{clock(r.data.rows[next].planned_at)}</strong></p>}
    {r.data?(r.data.rows.length?<div className="table-wrap"><table className="stop-times"><thead><tr><th>Маршрут</th><th>По расписанию</th></tr></thead><tbody>
      {r.data.rows.map((s,i)=><tr key={i} className={new Date(s.planned_at).getTime()<now&&!s.actual_at?'past':''}><td>№{s.number}{s.destination&&<small>{s.destination}</small>}</td>
        <td><time dateTime={s.planned_at} className={i===next?'next-time':undefined}>{clock(s.planned_at)}</time>
          {s.status==='cancelled'&&<small>Отменён</small>}
          {s.source==='municipal'&&r.data?.source==='mixed'&&<small>Администрация</small>}</td></tr>)}
    </tbody></table></div>:<>
      <p className="muted">На эту дату нет опубликованного времени для этой остановки.</p>
      {currentDay&&arrivals.length>0&&<><h3>Ближайшие автобусы</h3><Arrivals rows={arrivals} settings={settings} onVehicle={onVehicle}/></>}
    </>):!r.error&&<p role="status">Загрузка расписания…</p>}
  </>;
}
