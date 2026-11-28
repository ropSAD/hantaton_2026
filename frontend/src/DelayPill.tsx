import type {Settings} from './types';
import {classify,delayColors,delayNames,minutes,textOn} from './delay';
// Delay shown like a traffic jam badge: traffic colour plus minutes; the class name is in the tooltip.
export function DelayPill({seconds,settings,forecast}:{seconds:number|null|undefined;settings:Settings|null;forecast?:boolean}){
  if(seconds==null)return <span className="delay-pill none" title="Нет данных">—</span>;
  const c=classify(seconds,settings),bg=delayColors[c];
  return <span className={'delay-pill'+(forecast?' forecast':'')} style={{background:bg,color:textOn(bg)}} title={(forecast?'Прогноз: ':'')+delayNames[c]}>{minutes(seconds)}</span>;
}
