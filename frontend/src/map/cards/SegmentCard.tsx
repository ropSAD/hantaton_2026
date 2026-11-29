import {clock,fmt} from '../../shared/types';
import {lossColors,lossNames,minutes,textOn,type LossLevel} from '../../shared/delay';
export type Loss={route_id:string;route_number:string;direction:number;seq:number;from_id:string;from_name:string;to_id:string;to_name:string;
  observations:number;excluded:number;vehicles:number;avg_loss:number|null;median_loss:number|null;planned_run:number|null;actual_run:number|null;
  last_seen:string|null;level:LossLevel;low_sample:boolean};
const mins=(s:number|null)=>s==null?'—':fmt(s/60)+' мин';
export function SegmentCard({id,loss,period,minObservations,onAnalytics}:{id:string;loss?:Loss;period:string;minObservations:number;onAnalytics:(q:string)=>void}){
  const [route,direction]=id.split('|');
  if(!loss)return <div className="card-grid"><p className="muted">За период «{period}» на этом участке нет сопоставленных наблюдений: соседние остановки одного рейса не были зафиксированы подряд.</p></div>;
  const color=lossColors[loss.level];
  return <div className="card-grid">
    <p className="segment-title"><b>№{loss.route_number}</b> {loss.from_name} → {loss.to_name}</p>
    <p><span className="delay-pill" style={{background:color,color:textOn(color)}}>{loss.median_loss!=null?minutes(loss.median_loss):'—'}</span> {lossNames[loss.level]} · медиана дополнительной потери за «{period}»</p>
    <dl className="facts">
      <dt>Плановое время проезда</dt><dd>{mins(loss.planned_run)}</dd>
      <dt>Фактическое время проезда</dt><dd>{mins(loss.actual_run)}</dd>
      <dt>Потеря: медиана / среднее</dt><dd>{minutes(loss.median_loss)} / {minutes(loss.avg_loss)}</dd>
      <dt>Наблюдений / автобусов</dt><dd>{loss.observations} / {loss.vehicles}{loss.excluded?` · исключено ${loss.excluded}`:''}</dd>
      <dt>Последнее наблюдение</dt><dd>{clock(loss.last_seen)}</dd>
      <dt>Достоверность</dt><dd>{loss.low_sample?`мало данных (нужно от ${minObservations})`:'достаточная выборка'}</dd>
    </dl>
    <p className="muted small">Потеря = отклонение на {loss.to_name} − отклонение на {loss.from_name} для одного рейса. Включает стоянку на первой остановке. Это не доказанная пробка: время уходит и на посадку, и на светофоры.</p>
    <button className="primary" onClick={()=>onAnalytics(new URLSearchParams({route_id:route,direction}).toString())}>Аналитика маршрута →</button>
  </div>;
}
