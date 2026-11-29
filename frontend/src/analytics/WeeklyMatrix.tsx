import {useMemo, useState} from 'react';
import {fmt, type Settings} from '../shared/types';
import {HeatLegend, heatColors} from './OverviewCharts';
import {useApi} from '../shared/useApi';
import './weekly-matrix.css';

type Cell = {id:string; name:string; day:string; observations:number; seconds:number|null};
const dayLabel = new Intl.DateTimeFormat('ru', {day:'2-digit', month:'2-digit', timeZone:'UTC'});
const weekday = new Intl.DateTimeFormat('ru', {weekday:'short', timeZone:'UTC'});
function shift(day:string, offset:number) {
  const date = new Date(day+'T00:00:00Z');
  date.setUTCDate(date.getUTCDate()+offset);
  return date.toISOString().slice(0,10);
}
function value(seconds:number|null) {
  if (seconds===null) return '—';
  return (seconds>0?'+':seconds<0?'−':'')+fmt(Math.abs(seconds)/60,2);
}

export function WeeklyMatrix({query,today,settings,open,toggle}:{
  query:string; today:string; settings:Settings|null; open:boolean; toggle:()=>void;
}) {
  const [entity,setEntity]=useState<'route'|'stop'>('route');
  const [offset,setOffset]=useState(0);
  const [selected,setSelected]=useState<{id:string;day:string}|null>(null);
  const params=new URLSearchParams(query);
  const since=params.get('start');
  const until=params.get('end')??(since && since>today?shift(since,6):today);
  const end=shift(until,-7*offset);
  const days=Array.from({length:7},(_,i)=>shift(end,i-6)).filter(day=>!since || day>=since);
  params.set('start',days[0]??end);
  params.set('end',end);
  params.set('entity',entity);
  const request=useApi<Cell[]>(days.length?'analytics/weekly-matrix?'+params:null);
  const rows=useMemo(()=>{
    const rows=new Map<string,{id:string;name:string;days:Map<string,Cell>}>();
    for (const cell of request.data??[]) {
      const row=rows.get(cell.id)??{id:cell.id,name:cell.name,days:new Map<string,Cell>()};
      row.days.set(cell.day,cell);
      rows.set(cell.id,row);
    }
    return [...rows.values()];
  },[request.data]);
  const active=rows.find(r=>r.id===selected?.id);
  const chosenDay=selected && days.includes(selected.day)?selected.day:null;
  const chosen=chosenDay?active?.days.get(chosenDay):undefined;
  const group=entity==='route'?'Маршрут':'Остановка';
  const earlyMin=settings?settings.early_seconds/60:1;
  return <section className="report-fold week-matrix">
    <h2><button aria-expanded={open} aria-controls="week-grid" onClick={toggle}>
      <span>Матрица по дням</span>
      <i aria-hidden="true">{open?'−':'+'}</i></button></h2>
    <div hidden={!open} id="week-grid" className="week-inner">
      <div className="week-tools">
        <div role="group" aria-label="Строки матрицы">{(['route','stop'] as const).map(k=><button key={k}
          aria-pressed={k===entity} onClick={()=>{setEntity(k);setSelected(null);}}>{k==='route'?'Маршруты':'Остановки'}</button>)}</div>
        <div className="week-period"><button aria-label="Предыдущая неделя" disabled={!days.length || (!!since && days[0]<=since)} onClick={()=>setOffset(offset+1)}>←</button>
          <span>{days.length>0&&dayLabel.format(new Date(days[0]))+' – '+dayLabel.format(new Date(end))}</span>
          <button aria-label="Следующая неделя" disabled={!offset} onClick={()=>setOffset(offset-1)}>→</button></div></div>
      {request.error?<p role="alert">{request.error} <button onClick={request.retry}>Повторить</button></p>
        :!days.length?<p>Нет дней в выбранном периоде.</p>
        :!request.data?<p role="status">Загрузка матрицы…</p>:<>
          <div className="hm-scroll"><table className="hm" aria-label="Медианное отклонение по суткам, минуты"><thead><tr><th>{group}</th>
            {days.map(day=><th scope="col" key={day}>{weekday.format(new Date(day))}<br/>{dayLabel.format(new Date(day))}</th>)}</tr></thead>
            <tbody>{rows.map(row=><tr key={row.id}><th scope="row" title={row.name}>{row.name.replace(/^Маршрут\s*/,'')}</th>{days.map(day=>{
              const seconds=row.days.get(day)?.seconds??null,c=heatColors(seconds==null?null:seconds/60,earlyMin);
              return <td key={day}><button className={'c'+(c?'':' none')} style={c??undefined} aria-pressed={active===row && chosenDay===day}
                aria-label={row.name+', '+day+', '+(seconds===null?'нет наблюдений':value(seconds)+' мин')}
                onClick={()=>setSelected({id:row.id,day})}>{seconds===null?'':value(seconds)}</button></td>;
            })}</tr>)}</tbody></table></div>
          {!rows.length && <p>За эти даты по выбранным фильтрам нет прибытий.</p>}
          {active && chosenDay && <p aria-live="polite">{active.name} · {dayLabel.format(new Date(chosenDay))} · {chosen?.seconds!=null
            ?value(chosen.seconds)+' мин · замеров: '+chosen.observations:'Нет наблюдений'}</p>}
        </>}
      {rows.length>0&&<HeatLegend title="Медиана, мин" withEarly/>}
    </div>
  </section>;
}

