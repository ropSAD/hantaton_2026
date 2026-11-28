import {delayColors,delayGlyph,delayNames,liveRouteColor,lossColors,lossNames,type LossLevel} from '../delay';
import type {DelayClass} from '../types';
const order:DelayClass[]=['early','on_time','small','significant','critical','unknown'];
const losses:LossLevel[]=['free','slow','busy','jam','standstill'];
export function Legend({showLoss}:{showLoss:boolean}){
  return <div className="legend-wrap">
    <p className="legend-title">Отклонение автобуса от расписания</p>
    <ul className="legend" aria-label="Отклонение автобуса">{order.map(k=><li key={k}><i style={{background:k==='unknown'?liveRouteColor:delayColors[k]}}>{delayGlyph[k]}</i>{delayNames[k]}</li>)}</ul>
    {showLoss&&<><p className="legend-title">Потери времени на участке</p>
      <ul className="legend loss" aria-label="Потери времени">{losses.map(k=><li key={k}><i style={{background:lossColors[k]}}/>{lossNames[k]}</li>)}</ul>
      <p className="muted small">Не доказанные пробки: время теряется и на посадке, светофорах, из-за расписания.</p></>}
  </div>;
}
