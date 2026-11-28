import type {ReactNode} from 'react';
import {clock,fmt,type Settings} from './types';
import {classify,delayColors,minutes} from './delay';
import {DelayPill} from './DelayPill';
import {useApi} from './useApi';

const num=(n:number|null|undefined,suffix='',d=1)=>n==null?'—':fmt(n,d)+suffix;
const hourLabel=(iso:string)=>iso.slice(11,13)+':00';
function Scroll({children}:{children:ReactNode}){return <div className="dash-scroll">{children}</div>;}

type Live={active_vehicles:number;active_routes:number;routes_planned_now:number;catalog_routes:number;known_delay:number;unknown_delay:number;delayed:number;early:number;
  avg_delay:number|null;max_delay:number|null;on_time_pct:number|null;delayed_pct:number|null;passings_today:number;
  worst_routes:{route:string;avg_delay:number;buses:number}[];data:{polls_ok:number;polls_expected:number;last_ok:string|null;completeness_pct:number|null}};
export function LiveStrip(){
  const r=useApi<Live>('analytics/live',30000),d=r.data;
  if(r.error&&!d)return <p className="dash-error" role="alert">Оперативные показатели недоступны: {r.error}</p>;
  if(!d)return <p role="status">Загрузка оперативных показателей…</p>;
  const age=d.data.last_ok?Math.round((Date.now()-new Date(d.data.last_ok).getTime())/1000):null;
  return <section className="live-strip" aria-label="Сейчас на линии">
    <div className="live-kpis">
      <div><span>Автобусов на линии</span><strong>{d.active_vehicles}</strong><small>маршрутов: {d.active_routes} из {d.catalog_routes}</small></div>
      <div><span>По расписанию</span><strong>{num(d.on_time_pct,'%',0)}</strong><small>из {d.known_delay} с известной задержкой</small></div>
      <div><span>С задержкой</span><strong>{d.delayed}</strong><small>{num(d.delayed_pct,'%',0)} · опережают: {d.early}</small></div>
      <div><span>Ср. / макс. задержка</span><strong>{minutes(d.avg_delay)}</strong><small>макс. {minutes(d.max_delay)}</small></div>
      <div><span>Прохождений сегодня</span><strong>{d.passings_today.toLocaleString('ru')}</strong><small>зарегистрировано по GPS</small></div>
      <div className={d.data.completeness_pct!=null&&d.data.completeness_pct<80?'warn':''}><span>Полнота данных</span><strong>{num(d.data.completeness_pct,'%',0)}</strong>
        <small>{age!=null?'обновлено '+age+' с назад':'данных ещё нет'}</small></div>
    </div>
    <p className="method">Без сопоставленного рейса задержка неизвестна у {d.unknown_delay} авт.: они не входят ни в «по расписанию», ни в «с задержкой».
      {d.worst_routes.length>0&&<> Больше всего опаздывают сейчас: {d.worst_routes.map(w=>'№'+w.route+' ('+minutes(w.avg_delay)+')').join(', ')}.</>}</p>
  </section>;
}

type Hour={hour:string;planned:number;observed:number;avg_delay:number|null;vehicles:number;polls_ok:number;polls_failed:number;state:'ok'|'no_service'|'no_vehicles'|'api_error'};
const stateNames={ok:'Данные есть',no_service:'Нет рейсов по расписанию',no_vehicles:'Рейсы в плане, автобусов нет',api_error:'Сбой источника данных'};
export function Timeline({query,settings}:{query:string;settings:Settings|null}){
  const r=useApi<{hours:Hour[]}>('analytics/timeline?'+query);
  if(r.error)return <p className="dash-error" role="alert">{r.error} <button onClick={r.retry}>Повторить</button></p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const hours=r.data.hours;
  if(!hours.length)return <p>В выбранном периоде нет рейсов по расписанию и наблюдений.</p>;
  const max=Math.max(60,...hours.map(h=>Math.abs(h.avg_delay??0))),maxV=Math.max(1,...hours.map(h=>h.vehicles));
  return <>
    <p>Показаны только часы работы маршрутов по расписанию выбранного периода. Пустые часы не считаются нулевой задержкой.</p>
    <div className="timeline" role="table" aria-label="Задержка и активные автобусы по часам">
      {hours.map(h=>{const c=classify(h.avg_delay,settings);return <div key={h.hour} role="row" className={'tl '+h.state} title={stateNames[h.state]}>
        <span role="cell" className="tl-bar"><i style={{height:(h.avg_delay==null?0:Math.max(4,Math.abs(h.avg_delay)*100/max))+'%',background:h.avg_delay==null?undefined:delayColors[c]}}/></span>
        <span role="cell" className="tl-val">{h.state==='ok'?minutes(h.avg_delay):h.state==='no_service'?'—':h.state==='api_error'?'сбой':'нет авт.'}</span>
        <span role="cell" className="tl-veh"><i style={{width:h.vehicles*100/maxV+'%'}}/><small>{h.vehicles}</small></span>
        <b role="cell">{hourLabel(h.hour)}</b></div>;})}
    </div>
    <ul className="tl-legend"><li><i className="ok"/>средняя задержка (цвет — класс)</li><li><i className="veh"/>активных автобусов</li><li><i className="no_vehicles"/>рейсы в плане, автобусов нет</li><li><i className="api_error"/>сбой источника</li><li><i className="no_service"/>перерыв в расписании</li></ul>
  </>;
}

export function Distribution({query}:{query:string}){
  const r=useApi<{bins:{label:string;count:number}[];total:number}>('analytics/distribution?'+query);
  if(r.error)return <p className="dash-error">{r.error}</p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const max=Math.max(1,...r.data.bins.map(b=>b.count));
  return r.data.total?<div className="histogram" aria-label="Распределение задержек, минуты">{r.data.bins.map(b=><div key={b.label}><i style={{height:b.count*100/max+'%'}}/><small>{b.count}</small><span>{b.label}</span></div>)}</div>
    :<p>Нет измеренных прибытий.</p>;
}

type StopData={summary:{arrivals:number;planned:number;avg_delay:number|null;median_delay:number|null;max_delay:number|null;on_time_pct:number|null};
  by_route:{route_id:string;route_name:string;planned:number;arrivals:number;avg_delay:number|null;max_delay:number|null;on_time_pct:number|null}[];
  by_hour:{hour:number;planned:number;arrivals:number;avg_delay:number|null}[];
  history:{route_name:string;trip:string;vehicle:string|null;gos_num:string|null;planned_at:string;actual_at:string|null;forecast_at:string|null;delta:number|null;status:string}[]};
export function StopAnalytics({stop,name,query,settings,onVehicle}:{stop:string;name:string;query:string;settings:Settings|null;onVehicle:(id:string)=>void}){
  const r=useApi<StopData>('analytics/stop/'+encodeURIComponent(stop)+'?'+query);
  if(r.error)return <p className="dash-error">{r.error}</p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const s=r.data.summary,maxH=Math.max(60,...r.data.by_hour.map(h=>Math.abs(h.avg_delay??0)));
  return <section className="card dash-panel stop-analytics"><h2>Остановка «{name}»</h2>
    <div className="mini-kpis"><div><span>Средняя</span><b>{minutes(s.avg_delay)}</b></div><div><span>Медианная</span><b>{minutes(s.median_delay)}</b></div>
      <div><span>Максимальная</span><b>{minutes(s.max_delay)}</b></div><div><span>Прохождений</span><b>{s.arrivals} из {s.planned}</b></div>
      <div><span>По расписанию</span><b>{num(s.on_time_pct,'%',0)}</b></div></div>
    <h3>По маршрутам</h3><Scroll><table><thead><tr><th>Маршрут</th><th>План</th><th>Факт</th><th>Средняя</th><th>Макс.</th><th>По расписанию</th></tr></thead><tbody>
      {r.data.by_route.map(x=><tr key={x.route_id}><td>{x.route_name}</td><td>{x.planned}</td><td>{x.arrivals}</td><td>{minutes(x.avg_delay)}</td><td>{minutes(x.max_delay)}</td><td>{num(x.on_time_pct,'%',0)}</td></tr>)}</tbody></table></Scroll>
    <h3>По часам</h3><div className="bars-h">{r.data.by_hour.map(h=><div key={h.hour}><b>{String(h.hour).padStart(2,'0')}</b><i><i style={{width:(h.avg_delay==null?0:Math.abs(h.avg_delay)*100/maxH)+'%',background:delayColors[classify(h.avg_delay,settings)]}}/></i><span>{h.avg_delay==null?'нет данных':minutes(h.avg_delay)} · {h.arrivals}/{h.planned}</span></div>)}</div>
    <h3>История прибытий</h3><p>Фактическая задержка по GPS. Прогноз источника показан отдельно, если он сохранён.</p>
    <Scroll><table><thead><tr><th>Маршрут</th><th>Автобус</th><th>По расписанию</th><th>Фактическое прибытие</th><th>Задержка</th></tr></thead><tbody>
      {r.data.history.map((h,i)=><tr key={i}><td>{h.route_name}</td><td>{h.vehicle?<button className="text-button" onClick={()=>onVehicle(h.vehicle!)}>{h.gos_num??h.vehicle}</button>:'—'}</td>
        <td>{clock(h.planned_at)}<small> {h.planned_at.slice(5,10)}</small></td><td>{h.actual_at?clock(h.actual_at):h.status==='cancelled'?'отменён':'нет отметки'}</td>
        <td><DelayPill seconds={h.delta} settings={settings}/></td></tr>)}</tbody></table></Scroll>
  </section>;
}

export function VehicleAnalytics({device,query,settings}:{device:string;query:string;settings:Settings|null}){
  const r=useApi<{gos_num:string|null;calls:{service_date:string;route_name:string;trip:string;seq:number;stop_name:string;planned_at:string;actual_at:string;delta:number}[]}>('analytics/vehicle/'+encodeURIComponent(device)+'?'+query);
  if(r.error)return <p className="dash-error">{r.error}</p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  return <section className="card dash-panel"><h2>Автобус {r.data.gos_num??device}: задержка на каждой остановке</h2>
    {r.data.calls.length?<Scroll><table><thead><tr><th>Дата</th><th>Маршрут</th><th>Остановка</th><th>План</th><th>Факт</th><th>Задержка</th></tr></thead><tbody>
      {r.data.calls.map((c,i)=><tr key={i}><td>{c.service_date}</td><td>{c.route_name}</td><td>{c.stop_name}</td><td>{clock(c.planned_at)}</td><td>{clock(c.actual_at)}</td><td><DelayPill seconds={c.delta} settings={settings}/></td></tr>)}</tbody></table></Scroll>
      :<p>Нет зарегистрированных прохождений за период.</p>}</section>;
}

type LossRow={route_id:string;route_number:string;direction:number;seq:number;from_name:string;to_name:string;observations:number;vehicles:number;
  median_loss:number|null;avg_loss:number|null;planned_run:number|null;actual_run:number|null;level:'free'|'slow'|'busy'|'jam'|'standstill'|'none'};
// Worst segments by median extra time loss (deviation at B minus deviation at A), with a link to the map.
export function LossRanking({query,onMap}:{query:string;onMap:(q:string)=>void}){
  const p=new URLSearchParams(query),q=new URLSearchParams({top_n:'15'});
  for(const k of ['start','end','route_id','direction'])if(p.get(k))q.set(k,p.get(k)!);
  if(!p.get('start')&&!p.get('end'))q.set('period','7d');
  const r=useApi<{segments:LossRow[];min_observations:number;start:string;end:string}>('analytics/losses?'+q);
  if(r.error)return <p className="dash-error">{r.error}</p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  return <>
    <p>Дополнительная потеря на участке = отклонение на следующей остановке − отклонение на предыдущей, для одного рейса. Учитываются участки с выборкой от {r.data.min_observations} наблюдений{!p.get('start')&&!p.get('end')?', последние 7 дней':''}. Включает стоянку и не является доказанной пробкой.</p>
    {r.data.segments.length?<Scroll><table><thead><tr><th>Маршрут</th><th>Участок</th><th>Медиана потери</th><th>План / факт проезда</th><th>Набл.</th><th/></tr></thead><tbody>
      {r.data.segments.map(s=><tr key={s.route_id+s.direction+s.seq}><td>№{s.route_number}</td><td>{s.from_name} → {s.to_name}</td><td>{minutes(s.median_loss)}</td>
        <td>{s.planned_run!=null?fmt(s.planned_run/60):'—'} / {s.actual_run!=null?fmt(s.actual_run/60):'—'} мин</td><td>{s.observations}</td>
        <td><button className="text-button" onClick={()=>onMap(new URLSearchParams({routes:s.route_id,segment:s.route_id+'|'+s.direction+'|'+s.seq}).toString())}>на карте</button></td></tr>)}
    </tbody></table></Scroll>:<p>Пока нет участков с достаточной выборкой.</p>}
  </>;
}
