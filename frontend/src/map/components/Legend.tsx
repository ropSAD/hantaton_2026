import {delayColors,delayGlyph,delayNames,liveRouteColor,lossColors,lossNames,type LossLevel} from '../../shared/delay';
import type {DelayClass} from '../../shared/types';
const order:DelayClass[]=['early','on_time','small','significant','critical','unknown'];
const losses:LossLevel[]=['free','slow','busy','jam','standstill'];
export function Legend({showLoss}:{showLoss:boolean}){
  return <div className="legend-wrap">
    <p className="legend-title">Отклонение автобуса от расписания</p>
    <ul className="legend" aria-label="Отклонение автобуса">{order.map(k=><li key={k}><i style={{background:k==='unknown'?liveRouteColor:delayColors[k]}}>{delayGlyph[k]}</i>{k==='unknown'?'Задержка неизвестна':delayNames[k]}</li>)}</ul>
    {showLoss&&<><p className="legend-title">Потери времени на участке</p>
      <ul className="legend loss" aria-label="Потери времени">{losses.map(k=><li key={k}><i style={{background:lossColors[k]}}/>{lossNames[k]}</li>)}</ul>
      <p className="muted small">Включает время стоянок и ожидания.</p></>}
  </div>;
}
