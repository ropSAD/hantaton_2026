import {Fragment,useState} from 'react';
import {fmt,type Settings} from '../shared/types';
// Design 1: plain-language numbers with one-line explanations, readable charts with legends.
type Summary={trip_within_pct:number|null;trips_within:number;trips:number;planned_trips:number;median_delay:number|null;avg_late:number|null;
  possible_dropped:number;dropped_trips:number;count:number;scheduled:number};
export type WorstLoss={route_number:string;from_name:string;to_name:string;median_loss:number|null}|undefined;
const num=(v:number|null|undefined,d=1)=>v==null?'—':fmt(v,d);
function trend(now:number|null|undefined,before:number|null|undefined,unit:string,higherIsBetter:boolean){
  if(now==null||before==null)return null;
  const diff=now-before;if(Math.abs(diff)<0.05)return null;
  const good=(diff>0)===higherIsBetter;
  return <span className={'d1-tr '+(good?'good':'bad')}>{diff>0?'+':'−'}{fmt(Math.abs(diff),1)}{unit} к пред. периоду</span>;
}
export function Kpis({s,prev,settings,worst,defaultLossPeriod}:{s:Summary;prev?:Summary;settings:Settings|null;worst:WorstLoss;defaultLossPeriod:boolean}){
  const tol=(settings?.on_time_seconds??180)/60;
  return <>
    <article className="d1-kpi"><h2>Рейсы вовремя</h2>
      <div className="v">{s.trip_within_pct==null?'—':fmt(s.trip_within_pct,0)+'%'}</div>
      <p>{s.trips?fmt(s.trips_within,0)+' из '+fmt(s.trips,0)+' на конечной · допуск '+fmt(tol)+' мин':'Нет замеров на конечных'}</p>
      {trend(s.trip_within_pct,prev?.trip_within_pct,' п. п.',true)}
    </article>
    <article className="d1-kpi"><h2>Медиана отклонения</h2>
      <div className="v">{num(s.median_delay)}{s.median_delay!=null&&<small>мин</small>}</div>
      {s.avg_late!=null&&<p>Среднее опоздание: {fmt(s.avg_late)} мин</p>}
      {trend(s.median_delay,prev?.median_delay,' мин',false)}
    </article>
    <article className="d1-kpi"><h2>Рейсы без наблюдений</h2>
      <div className="v">{s.planned_trips?fmt(s.possible_dropped,0):'—'}</div>
      <p>{s.planned_trips?'Возможен пропуск рейса или сигнала GPS':'Нет рейсов в расписании'}</p>
      {s.dropped_trips>0&&<p>Отменено по расписанию: {fmt(s.dropped_trips,0)}</p>}
    </article>
    <article className="d1-kpi"><h2>Наибольшая потеря времени</h2>
      {worst?.median_loss!=null?<><div className="v">{num(worst.median_loss/60)}<small>мин</small></div>
        <p>№{worst.route_number} · {worst.from_name} → {worst.to_name}</p></>:<><div className="v">—</div><p>Нет участков с достаточной выборкой</p></>}
      {defaultLossPeriod&&<p>Последние 7 дней</p>}
    </article>
  </>;
}
type Day={service_date:string;avg_signed:number|null;median_delay:number|null;count:number};
const dayName=new Intl.DateTimeFormat('ru',{weekday:'short',day:'numeric',timeZone:'UTC'});
export function DayChart({rows,settings}:{rows?:Day[];settings:Settings|null}){
  const [help,setHelp]=useState(false);
  const data=(rows??[]).filter(r=>r.count>0).slice(-14),w=660,h=225,norm=(settings?.on_time_seconds??180)/60;
  const vals=data.flatMap(d=>[d.avg_signed??0,d.median_delay??0]);
  const min=Math.min(0,...vals),max=Math.max(4,norm,...vals),stepV=Math.max(1,Math.ceil((max-min)/5));
  const bottom=Math.floor(min/stepV)*stepV,top=Math.ceil(max/stepV)*stepV;
  const X=(i:number)=>52+i*(w-84)/Math.max(1,data.length-1),Y=(v:number)=>h-30-(v-bottom)*(h-56)/(top-bottom);
  const path=(k:'avg_signed'|'median_delay')=>data.map((d,i)=>(i?'L':'M')+X(i)+' '+Y(d[k]??0)).join(' ');
  const ticks=Array.from({length:(top-bottom)/stepV+1},(_,k)=>bottom+k*stepV);
  return <>
    <div className="d1-head"><h2>Отклонения по дням</h2>
      <button className="d1-help" aria-expanded={help} aria-controls="day-method" onClick={()=>setHelp(!help)}>Методика</button></div>
    <p className="d1-note" id="day-method" hidden={!help}>Фактическое время прибытия минус плановое. Минус означает раннее прибытие. График показывает до 14 последних дней с замерами.</p>
    {data.length<2?<p className="sub">{rows?'Для графика нужны замеры хотя бы за два дня.':'График по дням недоступен.'}</p>:<>
    <div className="d1-chart-wrap"><svg viewBox={`0 0 ${w} ${h}`} className="d1-chart" role="img" aria-label="Среднее и медиана отклонений по дням, минуты">
      <rect x={52} y={Y(norm)} width={w-84} height={Y(0)-Y(norm)} fill="#e3f5ea" opacity=".6"/>
      {ticks.map(k=><g key={k}><line x1={52} x2={w-32} y1={Y(k)} y2={Y(k)} stroke="#ece9e2"/><text x={42} y={Y(k)+4} fill="#5b6675" fontSize="12" textAnchor="end">{k}</text></g>)}
      <text x={8} y={14} fill="#5b6675" fontSize="12">мин</text>
      {data.map((d,i)=>i%Math.ceil(data.length/7)===0&&<text key={d.service_date} x={X(i)} y={h-4} fill="#5b6675" fontSize="12" textAnchor="middle">{dayName.format(new Date(d.service_date+'T00:00:00Z'))}</text>)}
      <path d={path('median_delay')} stroke="#9d998f" strokeWidth="2" strokeDasharray="5 4" fill="none"/>
      <path d={path('avg_signed')} stroke="var(--acc)" strokeWidth="3" fill="none"/>
      {data.map((d,i)=><circle key={i} cx={X(i)} cy={Y(d.avg_signed??0)} r="4" fill="var(--acc)"><title>{d.service_date}: {num(d.avg_signed)} мин, замеров {d.count}</title></circle>)}
    </svg></div>
    <div className="d1-legend"><span><i className="ln"/>Среднее</span><span><i className="dash"/>Медиана</span><span><i style={{background:'#e3f5ea'}}/>От 0 до +{norm} мин</span></div></>}
  </>;
}
// Traffic-light scale everyone reads the same way.
export const scale:[number,string,string,string][]=[[1,'#d9f2e1','#17803f','до +1'],[3,'#eaf6c9','#4d6b00','+1…3'],[5,'#fff1b8','#7a5a00','+3…5'],[10,'#ffd5b0','#9a4300','+5…10'],[Infinity,'#ffb3ab','#9c1f15','+10 и больше']];
const step=(m:number)=>scale.find(s=>m<s[0])??scale[4];
// One heat palette for every matrix on the page: same colours, cell shape and legend.
export const early=['#dde8ff','#1f4fa8'] as const;
export function heatColors(minutes:number|null,earlyMinutes?:number):{background:string;color:string}|null{
  if(minutes==null)return null;
  if(earlyMinutes!=null&&minutes<-earlyMinutes)return {background:early[0],color:early[1]};
  const s=step(Math.max(0,minutes));return {background:s[1],color:s[2]};
}
export function HeatLegend({title='Опоздание, мин:',withEarly=false,labels}:{title?:string;withEarly?:boolean;labels?:string[]}){
  const items=labels?labels.map((l,i)=>[l,scale[[0,2,3,4][i]??4]] as const):scale.map(s=>[s[3],s] as const);
  return <div className="d1-legend"><span>{title}</span>
    {withEarly&&<span><i style={{background:early[0],outline:'1px solid '+early[1]+'33'}}/>раньше графика</span>}
    {items.map(([l,s])=><span key={l}><i style={{background:s[1],outline:'1px solid '+s[2]+'33'}}/>{l}</span>)}
    <span><i className="hatch"/>нет замеров</span></div>;
}
type Cell={route_id?:string;name:string;hour?:number;avg_signed:number|null;count:number};
export function HourHeat({groups,onCell}:{groups:Cell[];onCell:(id:string,hour:number)=>void}){
  const hours=[...new Set(groups.filter(g=>g.hour!=null&&g.count>0).map(g=>g.hour!))].sort((a,b)=>a-b);
  const byRoute=new Map<string,{name:string;cells:Map<number,Cell>;sum:number;n:number}>();
  for(const g of groups){if(!g.route_id||g.hour==null)continue;const e=byRoute.get(g.route_id)??{name:g.name,cells:new Map(),sum:0,n:0};
    e.cells.set(g.hour,g);if(g.avg_signed!=null){e.sum+=g.avg_signed*g.count;e.n+=g.count;}byRoute.set(g.route_id,e);}
  const rows=[...byRoute.entries()].filter(([,route])=>route.n>0).sort((a,b)=>(b[1].n?b[1].sum/b[1].n:-99)-(a[1].n?a[1].sum/a[1].n:-99)).slice(0,8);
  return <>
    <h2>Отклонения по часам</h2><p className="sub">До 8 маршрутов по среднему опозданию. Нажмите на значение, чтобы применить фильтр.</p>
    {!rows.length?<p className="sub">Нет наблюдений за выбранный период.</p>:<div className="d1-heat-wrap"><div className="d1-heat" style={{gridTemplateColumns:`86px repeat(${hours.length},minmax(43px,1fr))`}}>
      <span/>{hours.map(h=><span key={h} className="h">{String(h).padStart(2,'0')}:00</span>)}
      {rows.map(([id,e])=><Fragment key={id}><span className="r" title={e.name}>{e.name.replace(/^Маршрут\s*/,'')}</span>{hours.map(h=>{const c=e.cells.get(h);
        if(!c||c.count===0)return <span key={id+h} className="c none" title={'нет рейсов или замеров в '+h+':00'}/>;
        const m=c.avg_signed??0,colors=heatColors(m,0)!,rounded=Math.round(m);
        return <button key={id+h} className="c" style={colors} title={`${e.name}, ${h}:00 — ${fmt(m,1)} мин, замеров ${c.count}`} onClick={()=>onCell(id,h)}>{rounded>0?'+'+rounded:rounded}</button>;})}</Fragment>)}
    </div></div>}
    {rows.length>0&&<HeatLegend title="Среднее, мин" withEarly/>}
  </>;
}

