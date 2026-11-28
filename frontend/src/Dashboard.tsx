import {useEffect,useMemo,useState, type ReactNode} from 'react';
import {fmt,type Catalog,type Settings} from './types';
import {useApi} from './useApi';
import {WeeklyMatrix} from './WeeklyMatrix';
import {Distribution,LiveStrip,LossRanking,StopAnalytics,Timeline,VehicleAnalytics} from './Panels';


type Item={id:string;name:string};
type Options={routes:(Item&{source:string})[];stops:Item[];months:string[]};
type Metric={count:number;scheduled:number;within:number;within_pct:number|null;avg_delay:number|null;avg_signed:number|null;avg_late:number|null;late_count:number;early_count:number;median_delay:number|null;avg_abs_delta:number|null;planned_trips:number;trips:number;trips_within:number;late_trips:number;early_trips:number;trip_within_pct:number|null;dropped_trips:number;possible_dropped:number};
type Group=Metric&{name:string;route_id?:string;stop_id?:string;hour?:number};
type Call={route_id:string;route_name:string;stop_id:string;stop_name:string;trip:string;direction:number;service_date:string;planned_at:string;actual_at:string|null;forecast_at:string|null;status:string;delta_minutes:number|null};
type Quality={flags:{flag:string;events:number;trips:number}[];versions:{route_id:string;route_name:string;version:string;valid_from:string;valid_to:string}[]};
type Report={summary:Metric;monthly:(Metric&{month:string})[];top_stops:Group[];top_routes:Group[];stop_hour:Group[];route_hour:Group[];rows:Call[];total_rows:number};
const hours=Array.from({length:24},(_,n)=>n);
const numeric=(n:number|null|undefined,suffix='')=>n==null?'—':fmt(n)+suffix;
const periodName=(month:string)=>new Intl.DateTimeFormat('ru',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
const clock=(iso:string|null)=>iso?new Intl.DateTimeFormat('ru',{timeZone:'Asia/Yekaterinburg',hour:'2-digit',minute:'2-digit'}).format(new Date(iso)):'—';
const dayNames={all:'Все дни',workday:'Будни',weekend:'Выходные',holiday:'Праздники'};
const timeLabel=(hour:number)=>String(hour).padStart(2,'0')+':00';
function monthEnd(month:string){
  const [year,number]=month.split('-').map(Number);
  return new Date(Date.UTC(year,number,0)).toISOString().slice(0,10);
}
function TableShell({children}:{children:ReactNode}){return <div className="dash-scroll">{children}</div>;}
function ErrorBox({label,retry}:{label:string;retry:()=>void}){return <p className="dash-error" role="alert">{label} <button onClick={retry}>Повторить запрос</button></p>;}
function Overview({summary:s,settings}:{summary:Metric;settings:Settings|null}){
  const counts=[
    {label:'В допуске',value:s.within,kind:'on-time'},
    {label:'Вне допуска',value:s.count-s.within,kind:'outside'},
    {label:'Без замера',value:s.scheduled-s.count,kind:'unknown'},
  ];
  const share=s.trip_within_pct,win='от −'+(settings?settings.early_seconds/60:1)+' до +'+(settings?settings.on_time_seconds/60:3)+' мин';
  return <><div className="overview">
    <section className="trip-share"><h2>Пунктуальные рейсы</h2>
      <div className="share-value">{share==null?'—':fmt(share)}{share!=null&&<span>%</span>}</div>
      <p>{s.trips_within} из {s.trips} оценённых рейсов · по прибытию на конечную {win}</p>
      <div className="tick-track" aria-hidden="true"><i style={{width:(share??0)+'%'}}/></div>
    </section>
    <section className="arrival-share"><h2>Прибытия на остановки</h2><strong>{s.scheduled.toLocaleString('ru')}</strong>
      <div className="distribution" aria-hidden="true">{counts.map(c=><i className={c.kind} key={c.kind} style={{flexGrow:c.value}}/>)}</div>
      <ul>{counts.map(c=><li key={c.kind}><i className={c.kind}/><span>{c.label}</span><b>{c.value}</b></li>)}</ul>
      <p>Пунктуальность прибытий {numeric(s.within_pct,'%')} от измеренных ({s.count}). Знаменатели рейсов и прибытий разные.</p>
    </section>
  </div>
  <div className="trip-kpis">
    <div><span>Рейсов по плану</span><b>{s.planned_trips}</b></div>
    <div><span>Оценено (есть конечная)</span><b>{s.trips}</b></div>
    <div><span>Опоздали</span><b>{s.late_trips}</b></div>
    <div><span>С опережением</span><b>{s.early_trips}</b></div>
    <div><span>Отменены (подтверждено)</span><b>{s.dropped_trips}</b></div>
    <div title="В прошлом, ни одна остановка не отмечена. Отсутствие GPS не доказывает отмену."><span>Возможно не выполнены</span><b>{s.possible_dropped}</b></div>
  </div></>;
}
function Ranking({title,groups,onChoose,onMap}:{title:string;groups:Group[];onChoose:(id:string)=>void;onMap:(id:string)=>void}){
  return <section className="card dash-panel"><h2>{title}</h2><TableShell><table><thead><tr><th scope="col">Название</th><th scope="col">Средн.</th><th scope="col">Медиана</th><th scope="col">Пункт.</th><th scope="col">Опозд.</th><th scope="col">Замеры</th><th/></tr></thead><tbody>{groups.map(g=>{
    const id=g.stop_id??g.route_id??'';
    return <tr key={id}><td><button className="text-button" onClick={()=>onChoose(id)}>{g.name}</button></td><td>{numeric(g.avg_signed,' мин')}</td><td>{numeric(g.median_delay,' мин')}</td><td>{numeric(g.within_pct,'%')}</td><td>{g.late_count}</td><td>{g.count}</td>
      <td><button className="text-button" onClick={()=>onMap(id)} aria-label={'Показать на карте: '+g.name}>на карте</button></td></tr>;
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
  return <section className="card dash-panel matrix"><h2>{label}</h2><p>{metricName}. Показаны только часы, когда по расписанию есть рейсы или есть наблюдения. Нажмите ячейку, чтобы применить фильтр.</p>
    <ul className="heat-legend" aria-label="Легенда">{[['high','хорошо'],['mid','умеренно'],['low','плохо'],['poor','очень плохо'],['none','нет замеров']].map(([k,t])=><li key={k}><i className={'heat '+k}/>{t}</li>)}</ul>
    <TableShell><table><thead><tr><th scope="col">{by==='stop_id'?'Остановка':'Маршрут'} / час</th>{times.map(h=><th scope="col" key={h}>{String(h).padStart(2,'0')}</th>)}</tr></thead><tbody>
    {entities.map(entity=><tr key={entity.id}><th scope="row">{entity.name}</th>{times.map(h=>{
      const cell=entity.cells.get(h),raw=cell?(cell[metric] as number|null):null,v=cell&&cell.count===0&&metric!=='count'?null:raw;
      return <td key={h} className={'heat '+heatClass(metric,v)} title={timeLabel(h)+' · '+metricName+': '+numeric(v)+' · план '+(cell?.scheduled??0)+', замеров '+(cell?.count??0)}>
        <button className="cell" onClick={()=>onCell(entity.id,h)}>{v==null?'—':Math.round(v)}</button></td>;
    })}</tr>)}</tbody></table></TableShell>{!entities.length&&<p>Нет данных для матрицы.</p>}</section>;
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
    :<p>Нет загруженных версий. Смена сезонного расписания отслеживается по датам действия версий.</p>}</>;
}
const statusNames:Record<string,string>={early:'Раньше',late:'Опоздание',on_time:'В допуске',within:'В допуске',missing:'Нет наблюдения',dropped:'Выпал',cancelled:'Отменён',duplicate:'Дубликат',observed:'Зафиксировано',scheduled:'По плану',unobserved:'Нет наблюдения'};
function CallsTable({report,page,pages,sort,toggle,change}:{report:Report;page:number;pages:number;sort:string;toggle:()=>void;change:(p:number)=>void}){
  return <section className="card dash-panel calls"><h2>План и факт прибытий</h2>
    <p>Местное время Сургута. Положительная дельта означает опоздание.</p><TableShell><table><thead><tr><th>Дата</th><th>Маршрут / рейс</th><th>Остановка</th><th>План</th><th>Прогноз</th><th>Факт</th><th aria-sort={sort==='abs_desc'?'descending':'ascending'}><button className="text-button" onClick={toggle}>|Δ| {sort==='abs_desc'?'↓':'↑'}</button></th><th>Статус</th></tr></thead><tbody>
    {report.rows.map((r,i)=><tr key={i}><td>{r.service_date}</td><td>{r.route_name}<br/><small>{r.trip}</small></td><td>{r.stop_name}</td><td>{clock(r.planned_at)}</td><td>{clock(r.forecast_at)}</td><td>{clock(r.actual_at)}</td><td>{r.delta_minutes!=null&&r.delta_minutes>0?'+':''}{numeric(r.delta_minutes)}</td><td>{statusNames[r.status]??r.status}</td></tr>)}
    </tbody></table></TableShell><div className="paging"><span>{report.total_rows?'Страница '+(page+1)+' из '+pages+' · записей '+report.total_rows:'Записей нет'}</span><button disabled={!page} onClick={()=>change(page-1)}>Назад</button><button disabled={page+1>=pages} onClick={()=>change(page+1)}>Далее</button></div></section>;
}
const localDay=(offset=0)=>new Intl.DateTimeFormat('sv',{timeZone:'Asia/Yekaterinburg'}).format(new Date(Date.now()+offset*86400000));
const presets:[string,string,()=>[string,string]][]=[['today','Сегодня',()=>[localDay(),localDay()]],['yesterday','Вчера',()=>[localDay(-1),localDay(-1)]],
  ['week','Неделя',()=>[localDay(-6),localDay()]],['month','Месяц',()=>[localDay(-29),localDay()]]];
export function Dashboard({query,onMap}:{query:string;onMap:(q:string)=>void}){
  const q=new URLSearchParams(query);
  const [month,setMonth]=useState(''),[dayType,setDayType]=useState<keyof typeof dayNames>((q.get('day_type') as keyof typeof dayNames)||'all'),[route,setRoute]=useState(q.get('route_id')??''),[stop,setStop]=useState(q.get('stop')??q.get('stop_id')??'');
  const [start,setStart]=useState(q.get('start')??''),[end,setEnd]=useState(q.get('end')??''),[direction,setDirection]=useState(q.get('direction')??''),[vehicle,setVehicle]=useState(q.get('vehicle')??'');
  const [company,setCompany]=useState(q.get('company')??''),[metric,setMetric]=useState<MatrixMetric>('within_pct');
  const settings=useApi<Settings>('config').data??null,catalog=useApi<Catalog>('catalog').data;
  const [from,setFrom]=useState(0),[to,setTo]=useState(23),[top,setTop]=useState(10),[page,setPage]=useState(0),[sort,setSort]=useState('abs_desc');
  const all=useApi<Options>('punctuality/options'),options=useApi<Options>(route?'punctuality/options?route_id='+encodeURIComponent(route):null);
  const meta=route?options:all;
  const params=new URLSearchParams({day_type:dayType,hour_from:String(from),hour_to:String(to),top_n:String(top),sort});
  if(month){params.set('start',month+'-01');params.set('end',monthEnd(month));}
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
  function preset(make:()=>[string,string]){const [a,b]=make();setMonth('');setStart(a);setEnd(b);setPage(0);}
  const companies=[...new Set(catalog?.routes.map(r=>r.company).filter(Boolean) as string[])].sort();
  function chooseStop(value:string){setStop(value);setPage(0);}
  const [expanded,setExpanded]=useState('week');
  const directions=catalog?.routes.find(x=>x.id===route)?.directions??[];
  const filters=[
    month && periodName(month),
    (start||end) && ((start||'…')+' — '+(end||'…')),
    vehicle && 'автобус '+(vehicleOptions.data?.find(v=>v.id===vehicle)?.gos_num??vehicle),
    dayType!=='all' && dayNames[dayType],
    route && (all.data?.routes.find(x=>x.id===route)?.name??route),
    company && 'перевозчик '+company,
    stop && (meta.data?.stops.find(x=>x.id===stop)?.name??stop),
    (from!==0||to!==23) && (timeLabel(from)+'–'+String(to).padStart(2,'0')+':59'),
  ].filter(Boolean);
  const filterSummary=filters.length?filters.join(' · '):'Весь период';
  function resetFilters(){
    setMonth('');setDayType('all');chooseRoute('');setFrom(0);setTo(23);setStart('');setEnd('');setVehicle('');setCompany('');
  }
  function detail(id:string,title:string,preview:string,body:ReactNode){
    const open=expanded===id;
    return <section className="report-fold">
      <h2><button type="button" aria-expanded={open} aria-controls={'detail-'+id} onClick={()=>setExpanded(open?'':id)}>
        <span>{title}</span><small>{preview}</small><i aria-hidden="true">{open?'−':'+'}</i>
      </button></h2>
      <div id={'detail-'+id} hidden={!open} className="fold-body">{body}</div>
    </section>;
  }
  return <main className="dashboard"><div className="heading"><div><h1>Соблюдение расписания</h1></div><span className="source">Данные ЕТП Сургута, накапливаются с запуска сборщика</span></div>
  <LiveStrip/>
  <section className="query-panel" aria-label="Фильтры сводки">
    <div className="period-presets" role="group" aria-label="Период">{presets.map(([k,n,make])=>{const [a,b]=make();return <button key={k} aria-pressed={start===a&&end===b} onClick={()=>preset(make)}>{n}</button>;})}
      <button aria-pressed={!start&&!end&&!month} onClick={()=>{setStart('');setEnd('');setMonth('');}}>Всё время</button></div>
    <div className="query-main">
      <label>Период<select value={month} onChange={e=>{setMonth(e.target.value);setPage(0);}}><option value="">Весь период</option>{all.data?.months.map(m=><option key={m} value={m}>{periodName(m)}</option>)}</select></label>
      <label>Маршрут<select value={route} onChange={e=>chooseRoute(e.target.value)}><option value="">Все маршруты</option>{all.data?.routes.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></label>
      <div className="day-switch" role="group" aria-label="Тип дня">{Object.entries(dayNames).map(([key,name])=><button type="button" aria-pressed={dayType===key} key={key} onClick={()=>{setDayType(key as keyof typeof dayNames);setPage(0);}}>{name}</button>)}</div>
    </div>
    <div className="query-actions"><details className="query-more"><summary>Даты, направление, автобус, остановка, часы{(stop||from!==0||to!==23)&&<b> · {[stop && (meta.data?.stops.find(x=>x.id===stop)?.name??stop),(from!==0||to!==23)&& (timeLabel(from)+'–'+String(to).padStart(2,'0')+':59')].filter(Boolean).join(' · ')}</b>}</summary>
      <div className="query-extra wide">
        <label>Дата с<input type="date" value={start} onChange={e=>{setStart(e.target.value);setMonth('');setPage(0);}}/></label>
        <label>Дата по<input type="date" value={end} onChange={e=>{setEnd(e.target.value);setMonth('');setPage(0);}}/></label>
        <label>Направление<select value={direction} disabled={!route} onChange={e=>{setDirection(e.target.value);setPage(0);}}><option value="">{route?'Все':'Выберите маршрут'}</option>{directions.map(d=><option key={d.direction} value={d.direction}>{d.name??'Направление '+(d.direction+1)}</option>)}</select></label>
        <label>Перевозчик<select value={company} onChange={e=>{setCompany(e.target.value);setPage(0);}}><option value="">Все</option>{companies.map(c=><option key={c}>{c}</option>)}</select></label>
        <label>Автобус<select value={vehicle} onChange={e=>{setVehicle(e.target.value);setPage(0);}}><option value="">Все автобусы</option>{vehicleOptions.data?.map(v=><option key={v.id} value={v.id}>{v.gos_num??v.id} · {v.arrivals}</option>)}</select></label>
      </div>
      <div className="query-extra"><label>Остановка<select value={stop} onChange={e=>chooseStop(e.target.value)}><option value="">Все остановки</option>{meta.data?.stops.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></label> <label>С часа<select value={from} onChange={e=>{setFrom(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{timeLabel(h)}</option>)}</select></label> <label>До часа включительно<select value={to} onChange={e=>{setTo(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{String(h).padStart(2,'0')}:59</option>)}</select></label></div>
    </details>{filters.length>0&&<button className="query-reset" onClick={resetFilters}>Сбросить всё</button>}{r&&<div className="export-tools" aria-label="Экспорт отчёта"><a href={'/api/punctuality/export?'+params+'&format=csv'} download>CSV ↓</a><a href={'/api/punctuality/export?'+params+'&format=xlsx'} download>XLSX ↓</a><button onClick={()=>window.print()}>Печать</button></div>}</div>
    <p className="print-filter">{filterSummary}</p>
  </section>
  {all.error&&<ErrorBox label={all.error} retry={all.retry}/>}
  {route&&options.error&&<ErrorBox label={options.error} retry={options.retry}/>}
  {report.error&&<ErrorBox label={report.error} retry={report.retry}/>}
  {!r&&!report.error&&!all.error&&<p role="status">Загрузка отчёта…</p>}
  {r&&s&&<>
    <Overview summary={s} settings={settings}/>
    <div className="quick-metrics"><span title="Среднее знаковое: опережения уменьшают значение">Среднее отклонение <b>{numeric(s.avg_signed,' мин')}</b></span><span>Медианная задержка <b>{numeric(s.median_delay,' мин')}</b></span>
      <span title="Только прибытия позже допуска">Среднее опоздание среди опоздавших <b>{numeric(s.avg_late,' мин')}</b></span><span>Опозданий / опережений <b>{s.late_count} / {s.early_count}</b></span></div>
    {stop&&<StopAnalytics stop={stop} name={meta.data?.stops.find(x=>x.id===stop)?.name??catalog?.stops.find(x=>x.id===stop)?.name??stop} query={scope.toString()} settings={settings} onVehicle={setVehicle}/>}
    {vehicle&&<VehicleAnalytics device={vehicle} query={scope.toString()} settings={settings}/>}
    <div className="report-folds">
    {detail('timeline','Динамика по часам работы','Задержка, автобусы и пропуски данных',<Timeline query={params.toString()} settings={settings}/>)}
    {detail('distribution','Распределение задержек','Сколько прибытий в каждом интервале',<Distribution query={params.toString()}/>)}
    {detail('trend','Динамика по месяцам','Месяцев: '+r.monthly.length,<>
    <section className="card dash-panel"><p>Доля рейсов в допуске за выбранный период</p><div className="trend">{r.monthly.map(m=><div key={m.month}><b>{periodName(m.month)}</b><i><i style={{width:(m.trip_within_pct??0)+'%'}}/></i><strong>{numeric(m.trip_within_pct,'%')}</strong><small>{m.trips} рейсов</small></div>)}</div>{!r.monthly.length&&<p>Нет данных за выбранный период.</p>}</section>
    </>)}
    {detail('losses','Участки с потерей времени','Где автобусы теряют время между остановками',<LossRanking query={params.toString()} onMap={onMap}/>)}
    {detail('ranking','Где больше отклонений',r.top_stops.length?r.top_stops[0].name+' · '+numeric(r.top_stops[0].avg_abs_delta,' мин'):'Нет наблюдений',<>
    <div className="rank-top"><label>Показать строк<select value={top} onChange={e=>{setTop(+e.target.value);setPage(0);}}>{[5,10,20,50].map(n=><option key={n}>{n}</option>)}</select></label></div>
    <div className="rank-grid"><Ranking title="Худшие остановки" groups={r.top_stops} onChoose={chooseStop} onMap={id=>onMap('stop='+encodeURIComponent(id))}/><Ranking title="Худшие маршруты" groups={r.top_routes} onChoose={chooseRoute} onMap={id=>onMap('routes='+encodeURIComponent(id))}/></div>
    </>)}
    <WeeklyMatrix key={params.get('start')+' / '+params.get('end')} query={params.toString()} today={localDay()}
      settings={settings} open={expanded==='week'} toggle={()=>setExpanded(expanded==='week'?'':'week')}/>
    {detail('hours','Почасовые матрицы',timeLabel(from)+'–'+String(to).padStart(2,'0')+':59',<>
    <div className="seg" role="radiogroup" aria-label="Метрика матриц">{matrixMetrics.map(([k,n])=><button key={k} role="radio" aria-checked={metric===k} onClick={()=>setMetric(k)}>{n}</button>)}</div>
    <Matrix label="Часы суток × остановки" groups={r.stop_hour} from={from} to={to} by="stop_id" metric={metric} onCell={(id,h)=>{chooseStop(id);setFrom(h);setTo(h);}}/>
    <Matrix label="Часы суток × маршруты" groups={r.route_hour} from={from} to={to} by="route_id" metric={metric} onCell={(id,h)=>{chooseRoute(id);setFrom(h);setTo(h);}}/>
    </>)}
    {detail('quality','Качество данных',quality.data?'Событий: '+quality.data.flags.reduce((n,f)=>n+f.events,0):'…',<QualityPanel data={quality.data??null}/>)}
    {detail('calls','План и факт прибытий','Записей: '+r.total_rows,
    <CallsTable report={r} page={page} pages={Math.ceil(r.total_rows/pageSize)} sort={sort} toggle={()=>{setSort(sort==='abs_desc'?'abs_asc':'abs_desc');setPage(0);}} change={setPage}/>)}
    </div>
  </>}</main>;
}


