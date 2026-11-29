import type {Settings,Vehicle} from '../../shared/types';
import {clock,clockSec,fmt} from '../../shared/types';
import {delayColors,delayNames,liveRouteColor,textOn} from '../../shared/delay';
import {DelayPill} from '../../shared/DelayPill';
import {useApi} from '../../shared/useApi';
import {LowFloorIcon} from '../components/LowFloorIcon';
type StopRow={seq:number;stop_id:string;name:string;status:'passed'|'next'|'future';planned_at:string|null;actual_at:string|null;delay:number|null;forecast_at:string|null;forecast_delay:number|null};
type Detail={vehicle:Vehicle;company:string|null;route_from:string|null;route_to:string|null;direction_name:string|null;last_stop:string|null;next_stop:string|null;
  delay_note:string|null;forecast_error:string|null;stops:StopRow[];forecasts:{stop_id:string;name:string|null;forecast_at:string;planned_at:string|null;forecast_delay:number|null}[]};
const compass=(deg:number)=>['север','северо-восток','восток','юго-восток','юг','юго-запад','запад','северо-запад'][Math.round(deg/45)%8];
const statusNames={passed:'пройдена',next:'следующая',future:'впереди'};
const availability=(value:boolean|null|undefined)=>value==null?'нет данных':value?'есть':'нет';
export function VehicleCard({id,settings,onStop,following,onFollow,onAnalytics}:{id:string;settings:Settings|null;onStop:(id:string)=>void;following:boolean;onFollow:(on:boolean)=>void;onAnalytics:(q:string)=>void}){
  const r=useApi<Detail>('live/vehicle/'+encodeURIComponent(id),15000);
  if(r.error&&!r.data)return <p className="bad" role="alert">{r.error} <button onClick={r.retry}>Повторить</button></p>;
  if(!r.data)return <p role="status">Загрузка…</p>;
  const d=r.data,v=d.vehicle,cls=v.stale?'unknown':v.delay_class,next=d.forecasts[0],color=cls==='unknown'?liveRouteColor:delayColors[cls];
  return <div className="card-grid">
    <div className="vehicle-head"><span className="route-badge" style={{background:color,color:textOn(color)}}>{v.route_number??'?'}</span>
      <div><b>{[d.route_from,d.route_to].filter(Boolean).join(' — ')||v.route_name}</b><small>{d.direction_name?'Направление: '+d.direction_name:''}{d.company?' · '+d.company:''}</small></div></div>
    <div className="row"><button aria-pressed={following} onClick={()=>onFollow(!following)}>{following?'Не следить':'Следить за автобусом'}</button>
      <button onClick={()=>onAnalytics(new URLSearchParams({route_id:v.route_id,direction:String(v.direction)}).toString())}>Аналитика маршрута →</button></div>
    <dl className="facts">
      <dt>Отклонение</dt><dd>{v.stale?'—':<><DelayPill seconds={v.delay} settings={settings}/> <small>{delayNames[cls]}{v.delay!=null?' · последняя подтверждённая остановка':''}</small></>}</dd>
      <dt>Госномер</dt><dd>{v.gos_num??'нет данных'}</dd>
      <dt>Доступность</dt><dd>{v.low_floor==null?'нет данных':v.low_floor
        ?<span className="low-floor-label"><LowFloorIcon/>Низкопольный</span>
        :'не низкопольный'}</dd>
      <dt>Оснащение</dt><dd>Кондиционер: {availability(v.air_conditioning)} · Wi-Fi: {availability(v.wifi)}</dd>
      <dt>Скорость</dt><dd>{v.speed!=null?fmt(v.speed,0)+' км/ч':'нет данных'}</dd>
      <dt>Курс</dt><dd>{v.heading!=null?compass(v.heading)+' ('+v.heading+'°)':'нет данных'}</dd>
      <dt>Последняя / следующая</dt><dd>{d.last_stop??'не определена'} / {next?<>{next.name??'—'} в {clock(next.forecast_at)}</>:'нет прогноза'}</dd>
      <dt>Последний сигнал GPS</dt><dd>{clockSec(v.nav_time)}{v.big_jump&&' · резкий скачок GPS'}</dd>
    </dl>
    {d.delay_note&&<p className="muted">{d.delay_note}</p>}
    {d.forecast_error&&<p className="bad">Прогноз недоступен: {d.forecast_error}</p>}
    <h3>Остановки рейса</h3>
    <ol className="trip-stops">{d.stops.map(s=><li key={s.seq} className={s.status}>
      <button className="link" onClick={()=>onStop(s.stop_id)}>{s.name}</button><small className="st">{statusNames[s.status]}</small>
      <span className="times">{s.planned_at&&<span>план {clock(s.planned_at)}</span>}
        {s.actual_at?<span>факт {clock(s.actual_at)} <DelayPill seconds={s.delay} settings={settings}/></span>
          :s.forecast_at?<span>прогноз {clock(s.forecast_at)} <DelayPill seconds={s.forecast_delay} settings={settings} forecast/></span>:null}</span></li>)}</ol>
    {!d.stops.length&&<p className="muted">Порядок остановок для этого направления не загружен.</p>}
  </div>;
}
