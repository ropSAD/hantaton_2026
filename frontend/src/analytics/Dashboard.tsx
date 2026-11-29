import {lazy,Suspense,useEffect,useMemo,useState, type ReactNode} from 'react';
import {fmt,type Catalog,type Settings} from '../shared/types';
import {useApi} from '../shared/useApi';
import {WeeklyMatrix} from './WeeklyMatrix';
import {DayChart,HeatLegend,HourHeat,Kpis,scale} from './OverviewCharts';
const LossMap=lazy(()=>import('./LossMap'));
import {Distribution,LiveStrip,LossRanking,StopAnalytics,Timeline,VehicleAnalytics} from './Panels';


type Item={id:string;name:string};
type Options={routes:(Item&{source:string})[];stops:Item[];months:string[]};
type Metric={count:number;scheduled:number;within:number;within_pct:number|null;avg_delay:number|null;avg_signed:number|null;avg_late:number|null;late_count:number;early_count:number;median_delay:number|null;avg_abs_delta:number|null;planned_trips:number;trips:number;trips_within:number;late_trips:number;early_trips:number;trip_within_pct:number|null;dropped_trips:number;possible_dropped:number};
type Group=Metric&{name:string;route_id?:string;stop_id?:string;hour?:number};
type Call={route_id:string;route_name:string;stop_id:string;stop_name:string;trip:string;direction:number;service_date:string;planned_at:string;actual_at:string|null;forecast_at:string|null;status:string;delta_minutes:number|null};
type Quality={flags:{flag:string;events:number;trips:number}[];versions:{route_id:string;route_name:string;version:string;valid_from:string;valid_to:string}[]};
type Report={daily?:{service_date:string;avg_signed:number|null;median_delay:number|null;count:number}[];summary:Metric;monthly:(Metric&{month:string})[];top_stops:Group[];top_routes:Group[];stop_hour:Group[];route_hour:Group[];rows:Call[];total_rows:number};
const hours=Array.from({length:24},(_,n)=>n);
const numeric=(n:number|null|undefined,suffix='')=>n==null?'—':fmt(n)+suffix;
const periodName=(month:string)=>new Intl.DateTimeFormat('ru',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
const clock=(iso:string|null)=>iso?new Intl.DateTimeFormat('ru',{timeZone:'Asia/Yekaterinburg',hour:'2-digit',minute:'2-digit'}).format(new Date(iso)):'—';
const dayNames={all:'Все дни',workday:'Будни',weekend:'Выходные',holiday:'Праздники'};
const timeLabel=(hour:number)=>String(hour).padStart(2,'0')+':00';
function queryHour(value:string|null, fallback:number){
  const hour=value===null?fallback:Number(value);
  return Number.isInteger(hour)&&hour>=0&&hour<24?hour:fallback;
}
function TableShell({children}:{children:ReactNode}){return <div className="dash-scroll">{children}</div>;}
function ErrorBox({label,retry}:{label:string;retry:()=>void}){return <p className="dash-error" role="alert">{label} <button onClick={retry}>Повторить запрос</button></p>;}
function Ranking({title,groups,onChoose,onMap}:{title:string;groups:Group[];onChoose:(id:string)=>void;onMap:(id:string)=>void}){
  return <section className="card dash-panel"><h2>{title}</h2><TableShell><table><thead><tr><th scope="col">Название</th><th scope="col">Среднее, мин</th><th scope="col">Медиана, мин</th><th scope="col">Вовремя</th><th scope="col">Опоздания</th><th scope="col">Замеры</th><th scope="col">Карта</th></tr></thead><tbody>{groups.map(g=>{
    const id=g.stop_id??g.route_id??'';
    return <tr key={id}><td><button className="text-button" onClick={()=>onChoose(id)}>{g.name}</button></td><td>{numeric(g.avg_signed)}</td><td>{numeric(g.median_delay)}</td><td>{numeric(g.within_pct,'%')}</td><td>{g.late_count}</td><td>{g.count}</td>
      <td><button className="text-button" onClick={()=>onMap(id)} aria-label={'Показать на карте: '+g.name}>Открыть</button></td></tr>;
  })}</tbody></table></TableShell>{!groups.length&&<p>Нет наблюдений за выбранный период.</p>}</section>;
}
type MatrixMetric='within_pct'|'avg_signed'|'median_delay'|'late_count'|'count';
const matrixMetrics:[MatrixMetric,string][]=[['within_pct','Пунктуальность, %'],['avg_signed','Средняя задержка'],['median_delay','Медианная задержка'],['late_count','Опоздания'],['count','Наблюдения']];
function heatClass(metric:MatrixMetric,v:number|null){
  if(v==null)return 'none';
  if(metric==='within_pct')return v>=90?'high':v>=70?'mid':v>=50?'low':'poor';
  if(metric==='avg_signed'||metric==='median_delay')return v<=3?'high':v<5?'mid':v<10?'low':'poor';
  if(metric==='late_count')return v===0?'high':v<3?'mid':v<10?'low':'poor';
  return 'count';
}
function Matrix({label,groups,from,to,by,metric,onCell}:{label:string;groups:Group[];from:number;to:number;by:'stop_id'|'route_id';metric:MatrixMetric;onCell:(id:string,hour:number)=>void}){
  const entities=useMemo(()=>{
    const keyed=new Map<string,{id:string;name:string;cells:Map<number,Group>;sum:number;count:number}>();
    for(const cell of groups){
      const id=cell[by];if(!id||cell.hour==null)continue;
      const entity=keyed.get(id)??{id,name:cell.name,cells:new Map<number,Group>(),sum:0,count:0};
      entity.cells.set(cell.hour,cell);entity.sum+=(cell.avg_abs_delta??0)*cell.count;entity.count+=cell.count;
      keyed.set(id,entity);
    }
    return [...keyed.values()].sort((a,b)=>(b.count?b.sum/b.count:-1)-(a.count?a.sum/a.count:-1)||a.name.localeCompare(b.name,'ru'));
  },[groups,by]);
  // Only hours with planned service or observations: night breaks are not shown as empty columns.
  const present=new Set(groups.map(g=>g.hour));
  const times=Array.from({length:(to-from+24)%24+1},(_,i)=>(from+i)%24).filter(h=>present.has(h));
  const metricName=matrixMetrics.find(m=>m[0]===metric)?.[1];
  return <section className="card dash-panel matrix"><h2>{label}</h2><p>{metricName} · Нажмите на значение, чтобы применить фильтр.</p>
    {metric!=='count'&&<HeatLegend title="" labels={metric==='within_pct'?['≥ 90%','70–89%','50–69%','< 50%']:
      metric==='late_count'?['0','1–2','3–9','≥ 10']:['≤ 3 мин','3–5 мин','5–10 мин','≥ 10 мин']}/>}
    <div className="hm-scroll"><table className="hm"><thead><tr><th scope="col">{by==='stop_id'?'Остановка':'Маршрут'} / час</th>{times.map(h=><th scope="col" key={h}>{timeLabel(h)}</th>)}</tr></thead><tbody>
    {entities.map(entity=><tr key={entity.id}><th scope="row" title={entity.name}>{entity.name.replace(/^Маршрут\s*/,'')}</th>{times.map(h=>{
      const cell=entity.cells.get(h),raw=cell?(cell[metric] as number|null):null,v=cell&&cell.count===0&&metric!=='count'?null:raw;
      const k=heatClass(metric,v),sc=k==='none'?null:k==='count'?['','#eef0f6','#3b4a6b']:scale[{high:0,mid:2,low:3,poor:4}[k as 'high']];
      return <td key={h} title={timeLabel(h)+' · '+metricName+': '+numeric(v)+' · план '+(cell?.scheduled??0)+', замеров '+(cell?.count??0)}>
        {sc&&v!=null?<button className="c" style={{background:sc[1],color:sc[2]}}
          aria-label={entity.name+', '+timeLabel(h)+', '+Math.round(v)} onClick={()=>onCell(entity.id,h)}>{Math.round(v)}</button>:<span className="c none">—</span>}</td>;
    })}</tr>)}</tbody></table></div>{!entities.length&&<p>Нет данных для матрицы.</p>}</section>;
}
const flagNames:Record<string,[string,string]>={
  gap:['Потеря GPS','Пауза сигнала больше 3 минут'],stuck:['«Залипание» точки','Координата не меняется 5+ минут'],
  off_route:['Вне линии','Дальше 250 м от маршрута'],duplicate_run:['Сдвоенные рейсы','Две машины на одном рейсе'],
};
function QualityPanel({data}:{data:Quality|null}){
  if(!data)return <p role="status">Загрузка…</p>;
  const by=new Map(data.flags.map(f=>[f.flag,f]));
  return <><div className="quality-grid">{Object.entries(flagNames).map(([key,[title,hint]])=>{const f=by.get(key);
    return <div key={key}><span>{title}</span><strong>{f?f.trips:0}</strong><small>рейсов · событий {f?f.events:0}</small><small>{hint}</small></div>;})}</div>
    <h3>Версии расписания в периоде</h3>{data.versions.length?<TableShell><table><thead><tr><th>Маршрут</th><th>Версия</th><th>Действует</th></tr></thead><tbody>
    {data.versions.map(v=><tr key={v.route_id+v.version}><td>{v.route_name}</td><td>{v.version}</td><td>{v.valid_from} — {v.valid_to}</td></tr>)}</tbody></table></TableShell>
    :<p>Нет загруженных версий расписания.</p>}</>;
}
const statusNames:Record<string,string>={early:'Раньше',late:'Опоздание',on_time:'В допуске',within:'В допуске',missing:'Нет наблюдения',dropped:'Выпал',cancelled:'Отменён',duplicate:'Дубликат',observed:'Зафиксировано',scheduled:'По плану',unobserved:'Нет наблюдения'};
function CallsTable({report,page,pages,sort,toggle,change}:{report:Report;page:number;pages:number;sort:string;toggle:()=>void;change:(p:number)=>void}){
  return <section className="card dash-panel calls"><p>Время Сургута. Плюс означает опоздание.</p><TableShell><table><thead><tr><th>Дата</th><th>Маршрут / рейс</th><th>Остановка</th><th>План</th><th>Прогноз</th><th>Факт</th><th aria-sort={sort==='abs_desc'?'descending':'ascending'}><button className="text-button" onClick={toggle}>Отклонение, мин {sort==='abs_desc'?'↓':'↑'}</button></th><th>Статус</th></tr></thead><tbody>
    {report.rows.map((r,i)=><tr key={i}><td>{r.service_date}</td><td>{r.route_name}<br/><small>{r.trip}</small></td><td>{r.stop_name}</td><td>{clock(r.planned_at)}</td><td>{clock(r.forecast_at)}</td><td>{clock(r.actual_at)}</td><td>{r.delta_minutes!=null&&r.delta_minutes>0?'+':''}{numeric(r.delta_minutes)}</td><td>{statusNames[r.status]??r.status}</td></tr>)}
    </tbody></table></TableShell><div className="paging"><span>{report.total_rows?'Страница '+(page+1)+' из '+pages+' · записей '+report.total_rows:'Записей нет'}</span><button disabled={!page} onClick={()=>change(page-1)}>Назад</button><button disabled={page+1>=pages} onClick={()=>change(page+1)}>Далее</button></div></section>;
}
function monthEnd(month:string){
  const [year,number]=month.split('-').map(Number);
  return new Date(Date.UTC(year,number,0)).toISOString().slice(0,10);
}

function Coverage({summary:s}:{summary:Metric}){
  const items=[
    ['Рейсов в расписании',s.planned_trips],
    ['Оценено по конечной',s.trips],
    ['Опоздали',s.late_trips],
    ['Прибыли раньше',s.early_trips],
    ['Отменены',s.dropped_trips],
    ['Без наблюдений',s.possible_dropped],
  ] as const;
  return <>
    <div className="trip-kpis">{items.map(([label,value])=><div key={label}><span>{label}</span><b>{numeric(value)}</b></div>)}</div>
    <p>Прибытия в пределах допуска: {numeric(s.within)} из {numeric(s.count)} замеров · {numeric(s.within_pct,'%')}</p>
    <p>Среднее отклонение: {numeric(s.avg_signed,' мин')} · Запланировано прибытий: {numeric(s.scheduled)} · Опозданий: {numeric(s.late_count)} · Опережений: {numeric(s.early_count)}</p>
  </>;
}

const localDay=(offset=0)=>new Intl.DateTimeFormat('sv',{timeZone:'Asia/Yekaterinburg'}).format(new Date(Date.now()+offset*86400000));
const presets:[string,string,()=>[string,string]][]=[['today','Сегодня',()=>[localDay(),localDay()]],['yesterday','Вчера',()=>[localDay(-1),localDay(-1)]],
  ['week','Последние 7 дней',()=>[localDay(-6),localDay()]],['month','Последние 30 дней',()=>[localDay(-29),localDay()]]];
export function Dashboard({query,onMap}:{query:string;onMap:(q:string)=>void}){
  const q=new URLSearchParams(query);
  const [dayType,setDayType]=useState<keyof typeof dayNames>((q.get('day_type') as keyof typeof dayNames)||'all'),[route,setRoute]=useState(q.get('route_id')??''),[stop,setStop]=useState(q.get('stop')??q.get('stop_id')??'');
  const [start,setStart]=useState(q.get('start')??''),[end,setEnd]=useState(q.get('end')??''),[direction,setDirection]=useState(q.get('direction')??''),[vehicle,setVehicle]=useState(q.get('vehicle')??'');
  const [company,setCompany]=useState(q.get('company')??''),[metric,setMetric]=useState<MatrixMetric>('within_pct');
  const settings=useApi<Settings>('config').data??null,catalog=useApi<Catalog>('catalog').data;
  const [from,setFrom]=useState(()=>queryHour(q.get('hour_from'),0)),[to,setTo]=useState(()=>queryHour(q.get('hour_to'),23)),[top,setTop]=useState(10),[page,setPage]=useState(0),[sort,setSort]=useState('abs_desc');
  const all=useApi<Options>('punctuality/options'),options=useApi<Options>(route?'punctuality/options?route_id='+encodeURIComponent(route):null);
  const meta=route?options:all;
  const params=new URLSearchParams({day_type:dayType,hour_from:String(from),hour_to:String(to),top_n:String(top),sort});
  if(start)params.set('start',start);
  if(end)params.set('end',end);
  if(route)params.set('route_id',route);
  if(route&&direction!=='')params.set('direction',direction);
  if(company)params.set('company',company);
  const scope=new URLSearchParams(params);  // stop/vehicle drill-downs use the same filters without themselves
  if(stop)params.set('stop_id',stop);
  if(vehicle)params.set('vehicle',vehicle);
  // Filters live in the URL: direct links, back/forward and links from the map keep the same selection.
  useEffect(()=>{const u=new URLSearchParams(params);for(const k of ['top_n','sort','hour_from','hour_to'])u.delete(k);if(dayType==='all')u.delete('day_type');
    if(from!==0||to!==23){u.set('hour_from',String(from));u.set('hour_to',String(to));}
    const url='/dashboard'+(u.size?'?'+u:'');if(url!==location.pathname+location.search)history.replaceState(null,'',url);},[params.toString()]);
  const vehicleOptions=useApi<{id:string;gos_num:string|null;arrivals:number}[]>('analytics/vehicles?'+scope);
  const pageSize=50;
  const report=useApi<Report>(all.data?'punctuality?'+params+'&offset='+page*pageSize+'&limit='+pageSize:null);
  const r=report.data,s=r?.summary;
  const quality=useApi<Quality>(all.data?'punctuality/quality?'+params:null);
  function chooseRoute(value:string){setRoute(value);setStop('');setDirection('');setPage(0);}
  function preset(make:()=>[string,string]){const [a,b]=make();setStart(a);setEnd(b);setPage(0);}
  const companies=[...new Set(catalog?.routes.map(r=>r.company).filter(Boolean) as string[])].sort();
  function chooseStop(value:string){setStop(value);setPage(0);}
  const [expanded,setExpanded]=useState('');
  const [showFilters,setShowFilters]=useState(false);
  const directions=catalog?.routes.find(x=>x.id===route)?.directions??[];
  const filters=[
    (start||end) && ((start||'…')+' — '+(end||'…')),
    vehicle && 'автобус '+(vehicleOptions.data?.find(v=>v.id===vehicle)?.gos_num??vehicle),
    dayType!=='all' && dayNames[dayType],
    route && (all.data?.routes.find(x=>x.id===route)?.name??route),
    direction!=='' && route && (directions.find(d=>String(d.direction)===direction)?.name??'Направление '+(Number(direction)+1)),
    company && 'перевозчик '+company,
    stop && (meta.data?.stops.find(x=>x.id===stop)?.name??stop),
    (from!==0||to!==23) && (timeLabel(from)+'–'+String(to).padStart(2,'0')+':59'),
  ].filter(Boolean);
  const hiddenFilters=[
    route&&direction!==''&&'Направление: '+(directions.find(d=>String(d.direction)===direction)?.name??(Number(direction)+1)),
    company&&'Перевозчик: '+company,
    vehicle&&'Автобус: '+(vehicleOptions.data?.find(v=>v.id===vehicle)?.gos_num??vehicle),
  ].filter(Boolean);
  const filterSummary=filters.length?filters.join(' · '):'Весь период';
  function resetFilters(){
    setDayType('all');chooseRoute('');setFrom(0);setTo(23);setStart('');setEnd('');setVehicle('');setCompany('');
  }
  function detail(id:string,title:string,body:ReactNode){
    const open=expanded===id;
    return <section className="report-fold">
      <h2><button type="button" aria-expanded={open} aria-controls={'detail-'+id} onClick={()=>setExpanded(open?'':id)}>
        <span>{title}</span><i aria-hidden="true">{open?'−':'+'}</i>
      </button></h2>
      <div id={'detail-'+id} hidden={!open} className="fold-body">{body}</div>
    </section>;
  }
  const periodKey=(()=>{for(const [k,,make] of presets){const [a,b]=make();if(start===a&&end===b)return k;}return !start&&!end?'all':'custom';})();
  const times:[string,string,number,number][]=[['all','Весь день',0,23],['am','Утренний пик 7–10',7,9],['pm','Вечерний пик 17–20',17,19],['eve','Вечер 20–24',20,23]];
  const timeKey=times.find(t=>t[2]===from&&t[3]===to)?.[0]??'custom';
  const loss=useApi<{segments:{route_id:string;route_number:string;direction:number;seq:number;from_name:string;to_name:string;median_loss:number|null;observations:number;low_sample:boolean}[]}>(
    'analytics/losses?'+(()=>{const q=new URLSearchParams();for(const k of ['start','end','route_id','direction'])if(params.get(k))q.set(k,params.get(k)!);if(!q.get('start')&&!q.get('end'))q.set('period','7d');return q;})());
  const worst=[...(loss.data?.segments??[])].filter(l=>!l.low_sample&&l.median_loss!=null).sort((a,b)=>b.median_loss!-a.median_loss!)[0];
  const prevQuery=(()=>{if(!start||!end||start>end)return null;const a=new Date(start+'T00:00:00Z'),b=new Date(end+'T00:00:00Z'),n=Math.round((+b-+a)/86400000)+1;
    const q=new URLSearchParams(params);q.set('start',new Date(+a-n*86400000).toISOString().slice(0,10));q.set('end',new Date(+a-86400000).toISOString().slice(0,10));q.set('limit','1');return q;})();
  const prev=useApi<Report>(prevQuery?'punctuality?'+prevQuery:null);
  return <main className="dashboard d1">
  <div className="d1-title">
    <h1>Аналитика</h1>
    {r&&<details className="d1-export">
      <summary className="d1-btn">Отчёт</summary>
      <div>
        <a href={'/api/punctuality/export?'+params+'&format=xlsx'} download>Excel (.xlsx)</a>
        <a href={'/api/punctuality/export?'+params+'&format=csv'} download>CSV (.csv)</a>
        <button type="button" onClick={()=>window.print()}>Печать</button>
      </div>
    </details>}
  </div>
  <section className="d1-filters" aria-label="Фильтры">
    <div className="d1-filter-grid">
      <div className="d1-sel"><label htmlFor="filter-period">Период</label><select id="filter-period" value={periodKey} onChange={e=>{const p=presets.find(x=>x[0]===e.target.value);if(p)preset(p[2]);else if(e.target.value==='all'){setStart('');setEnd('');setPage(0);}else{setShowFilters(true);requestAnimationFrame(()=>document.getElementById('date-start')?.focus());}}}>
        <option value="all">Всё время</option>{presets.map(([k,n])=><option key={k} value={k}>{n}</option>)}
        <option value="custom">{periodKey==='custom'?(start||'…')+' — '+(end||'…'):'Указать даты'}</option></select></div>
      <div className="d1-sel"><label htmlFor="filter-route">Маршрут</label><select id="filter-route" value={route} onChange={e=>chooseRoute(e.target.value)}><option value="">Все</option>{all.data?.routes.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></div>
      <div className="d1-sel"><label htmlFor="filter-days">Дни</label><select id="filter-days" value={dayType} onChange={e=>{setDayType(e.target.value as keyof typeof dayNames);setPage(0);}}>{Object.entries(dayNames).map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></div>
      <div className="d1-sel"><label htmlFor="filter-time">Время</label><select id="filter-time" value={timeKey} onChange={e=>{const t=times.find(x=>x[0]===e.target.value);if(t){setFrom(t[2]);setTo(t[3]);setPage(0);}}}>{times.map(t=><option key={t[0]} value={t[0]}>{t[1]}</option>)}{timeKey==='custom'&&<option value="custom">{timeLabel(from)+'–'+String(to).padStart(2,'0')+':59'}</option>}</select></div>
      <div className="d1-sel"><label htmlFor="filter-stop">Остановка</label><select id="filter-stop" value={stop} onChange={e=>chooseStop(e.target.value)}><option value="">Любая</option>{meta.data?.stops.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></div>
      <div className="d1-filter-actions">
        <button type="button" className="d1-btn" aria-expanded={showFilters} aria-controls="dashboard-extra-filters" onClick={()=>setShowFilters(!showFilters)}>Ещё фильтры <span aria-hidden="true">{showFilters?'−':'+'}</span></button>
        {filters.length>0&&<button type="button" className="link" onClick={resetFilters}>Сбросить</button>}
      </div>
    </div>
    <div className="d1-more" id="dashboard-extra-filters" hidden={!showFilters}>
      {all.data?.months.length?<div className="d1-sel"><label htmlFor="filter-month">Месяц</label><select id="filter-month"
        value={all.data.months.find(m=>start===m+'-01'&&end===monthEnd(m))??''}
        onChange={e=>{const month=e.target.value;preset(()=>month?[month+'-01',monthEnd(month)]:['','']);}}>
        <option value="">Любой</option>{all.data.months.map(m=><option key={m} value={m}>{periodName(m)}</option>)}
      </select></div>:null}
      <label>Дата с<input id="date-start" type="date" value={start} onChange={e=>{setStart(e.target.value);setPage(0);}}/></label>
      <label>Дата по<input type="date" value={end} onChange={e=>{setEnd(e.target.value);setPage(0);}}/></label>
      <label>Направление<select value={direction} disabled={!route} onChange={e=>{setDirection(e.target.value);setPage(0);}}><option value="">{route?'Все':'Сначала выберите маршрут'}</option>{directions.map(d=><option key={d.direction} value={d.direction}>{d.name??'Направление '+(d.direction+1)}</option>)}</select></label>
      <label>Перевозчик<select value={company} onChange={e=>{setCompany(e.target.value);setPage(0);}}><option value="">Все</option>{companies.map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Автобус<select value={vehicle} onChange={e=>{setVehicle(e.target.value);setPage(0);}}><option value="">Все</option>{vehicleOptions.data?.map(v=><option key={v.id} value={v.id}>{v.gos_num??v.id}</option>)}</select></label>
      <label>С часа<select value={from} onChange={e=>{setFrom(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{timeLabel(h)}</option>)}</select></label>
      <label>До часа<select value={to} onChange={e=>{setTo(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{String(h).padStart(2,'0')}:59</option>)}</select></label>
    </div>
    {!showFilters&&hiddenFilters.length>0&&<p className="d1-summary">{hiddenFilters.join(' · ')}</p>}
    <p className="print-filter">{filterSummary}</p>
  </section>
  {all.error&&<ErrorBox label={all.error} retry={all.retry}/>}
  {route&&options.error&&<ErrorBox label={options.error} retry={options.retry}/>}
  {report.error&&<ErrorBox label={report.error} retry={report.retry}/>}
  {!r&&!report.error&&!all.error&&<p role="status" className="d1-loading">Загрузка отчёта…</p>}
  {r&&s&&<>
    <section className="d1-kpis" aria-label="Показатели">
      <Kpis s={s} prev={prev.data?.summary} settings={settings} worst={worst} defaultLossPeriod={!params.has('start')&&!params.has('end')}/>
    </section>
    <div className="d1-grid">
      <section className="d1-panel d1-days"><DayChart rows={r.daily} settings={settings}/></section>
      <section className="d1-panel d1-mapcell"><Suspense fallback={<p className="sub">Загрузка карты…</p>}><LossMap catalog={catalog} losses={loss.data?.segments} loading={!loss.data&&!loss.error} error={loss.error} retry={loss.retry} defaultPeriod={!params.has('start')&&!params.has('end')} onMap={onMap}/></Suspense></section>
      <section className="d1-panel d1-hours"><HourHeat groups={r.route_hour} onCell={(id,h)=>{chooseRoute(id);setFrom(h);setTo(h);}}/></section>
    </div>
    <h2 className="d1-more-title">Детализация</h2>
    {stop&&<StopAnalytics stop={stop} name={meta.data?.stops.find(x=>x.id===stop)?.name??catalog?.stops.find(x=>x.id===stop)?.name??stop} query={scope.toString()} settings={settings} onVehicle={setVehicle}/>}
    {vehicle&&<VehicleAnalytics device={vehicle} query={scope.toString()} settings={settings}/>}
    <div className="report-folds">
    {detail('coverage','Рейсы и прибытия',<Coverage summary={s}/>)}
    {detail('live','Сейчас на линии',<LiveStrip/>)}
    {detail('timeline','Задержки и автобусы по часам',<Timeline query={params.toString()} settings={settings}/>)}
    {detail('distribution','Распределение задержек',<Distribution query={params.toString()}/>)}
    {detail('trend','Пунктуальность по месяцам',<>
    <section className="card dash-panel"><div className="trend">{r.monthly.map(m=><div key={m.month}><b>{periodName(m.month)}</b><i><i style={{width:(m.trip_within_pct??0)+'%'}}/></i><strong>{numeric(m.trip_within_pct,'%')}</strong><small>{m.trips} рейсов</small></div>)}</div>{!r.monthly.length&&<p>Нет данных за выбранный период.</p>}</section>
    </>)}
    {detail('losses','Потери времени по участкам',<LossRanking query={params.toString()} onMap={onMap}/>)}
    {detail('ranking','Маршруты и остановки с отклонениями',<>
    <div className="rank-top"><label>Показать строк<select value={top} onChange={e=>{setTop(+e.target.value);setPage(0);}}>{[5,10,20,50].map(n=><option key={n}>{n}</option>)}</select></label></div>
    <div className="rank-grid"><Ranking title="Остановки" groups={r.top_stops} onChoose={chooseStop} onMap={id=>onMap('stop='+encodeURIComponent(id))}/><Ranking title="Маршруты" groups={r.top_routes} onChoose={chooseRoute} onMap={id=>onMap('routes='+encodeURIComponent(id))}/></div>
    </>)}
    <WeeklyMatrix key={params.get('start')+' / '+params.get('end')} query={params.toString()} today={localDay()}
      settings={settings} open={expanded==='week'} toggle={()=>setExpanded(expanded==='week'?'':'week')}/>
    {detail('hours','Матрицы по часам',<>
    <div className="seg" role="radiogroup" aria-label="Метрика матриц">{matrixMetrics.map(([k,n])=><button key={k} role="radio" aria-checked={metric===k} onClick={()=>setMetric(k)}>{n}</button>)}</div>
    <Matrix label="По остановкам" groups={r.stop_hour} from={from} to={to} by="stop_id" metric={metric} onCell={(id,h)=>{chooseStop(id);setFrom(h);setTo(h);}}/>
    <Matrix label="По маршрутам" groups={r.route_hour} from={from} to={to} by="route_id" metric={metric} onCell={(id,h)=>{chooseRoute(id);setFrom(h);setTo(h);}}/>
    </>)}
    {detail('quality','Качество данных',quality.error?<ErrorBox label={quality.error} retry={quality.retry}/>:<QualityPanel data={quality.data??null}/>)}
    {detail('calls','План и факт прибытий',
    <CallsTable report={r} page={page} pages={Math.ceil(r.total_rows/pageSize)} sort={sort} toggle={()=>{setSort(sort==='abs_desc'?'abs_asc':'abs_desc');setPage(0);}} change={setPage}/>)}
    </div>
  </>}</main>;
}
