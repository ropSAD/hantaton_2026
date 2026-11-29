import type {DelayClass,Settings} from './types';
// Deviation of a bus from the timetable (thresholds come from the backend config):
// blue < −1 min, green −1…+3, yellow >3…<5, orange 5…<10, red ≥10, grey unknown.
export const delayColors:Record<DelayClass,string>={early:'#2f6fd6',on_time:'#3bb34a',small:'#ffcc00',significant:'#ff8a1f',critical:'#e53935',unknown:'#b8bec6'};
export const liveRouteColor='#7c3aed';
export const delayNames:Record<DelayClass,string>={early:'Опережение',on_time:'По графику',small:'Небольшое опоздание',significant:'Опоздание',critical:'Сильное опоздание',unknown:'Нет данных'};
export const delayGlyph:Record<DelayClass,string>={early:'«',on_time:'✓',small:'!',significant:'!!',critical:'!!!',unknown:'?'};
// Time loss on a segment, coloured like road traffic: green <1, yellow 1…<3, orange 3…<5, red 5…<10, dark red ≥10 min.
export type LossLevel='free'|'slow'|'busy'|'jam'|'standstill'|'none';
export const lossColors:Record<LossLevel,string>={free:'#3bb34a',slow:'#ffcc00',busy:'#ff8a1f',jam:'#e53935',standstill:'#8b1414',none:'#b8bec6'};
export const lossNames:Record<LossLevel,string>={free:'< 1 мин',slow:'1–3 мин',busy:'3–5 мин',jam:'5–10 мин',standstill:'≥ 10 мин',none:'мало данных'};
const dark=new Set(['#ffcc00','#b8bec6','#ff8a1f']);
export const textOn=(bg:string)=>dark.has(bg)?'#1d2229':'#fff';
export const shortMinutes=(s:number)=>{const m=Math.round(s/60);return m>0?'+'+m:m<0?'−'+Math.abs(m):'0';};
export function classify(seconds:number|null|undefined,s:Settings|null):DelayClass{
  if(seconds==null||!s)return 'unknown';
  if(seconds< -s.early_seconds)return 'early';
  if(seconds<=s.on_time_seconds)return 'on_time';
  if(seconds<s.small_seconds)return 'small';
  if(seconds<s.significant_seconds)return 'significant';
  return 'critical';
}
export function minutes(seconds:number|null|undefined){
  if(seconds==null)return '—';
  const m=Math.round(seconds/60);
  return (m>0?'+':m<0?'−':'')+Math.abs(m)+' мин';
}
// Text next to a bus: "+5 мин", "−2 мин", "по графику" or "нет данных".
export function deviationText(seconds:number|null|undefined,cls:DelayClass){
  if(cls==='unknown'||seconds==null)return 'нет данных';
  return cls==='on_time'?'по графику':minutes(seconds);
}
