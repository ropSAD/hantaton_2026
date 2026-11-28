import {useMemo,useState, type ReactNode} from 'react';
import {fmt} from './types';
import {useApi} from './useApi';
import './dashboard.css';

type Item={id:string;name:string};
type Options={routes:(Item&{source:string})[];stops:Item[];months:string[]};
type Metric={count:number;scheduled:number;within:number;within_pct:number|null;avg_delay:number|null;median_delay:number|null;avg_abs_delta:number|null;trips:number;trips_within:number;trip_within_pct:number|null;dropped_trips:number};
type Group=Metric&{name:string;route_id?:string;stop_id?:string;hour?:number};
type Call={route_id:string;route_name:string;stop_id:string;stop_name:string;trip:string;direction:number;service_date:string;planned_at:string;actual_at:string|null;forecast_at:string|null;status:string;delta_minutes:number|null};
type Report={summary:Metric;monthly:(Metric&{month:string})[];top_stops:Group[];top_routes:Group[];stop_hour:Group[];route_hour:Group[];rows:Call[];total_rows:number};
const hours=Array.from({length:24},(_,n)=>n);
const numeric=(n:number|null|undefined,suffix='')=>n==null?'—':fmt(n)+suffix;
const periodName=(month:string)=>new Intl.DateTimeFormat('ru',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
const clock=(iso:string|null)=>iso?new Intl.DateTimeFormat('ru',{timeZone:'Asia/Yekaterinburg',hour:'2-digit',minute:'2-digit'}).format(new Date(iso)):'—';
const dayNames={all:'Все дни',workday:'Будни',weekend:'Выходные'};
const timeLabel=(hour:number)=>String(hour).padStart(2,'0')+':00';
function monthEnd(month:string){
  const [year,number]=month.split('-').map(Number);
  return new Date(Date.UTC(year,number,0)).toISOString().slice(0,10);
}
function TableShell({children}:{children:ReactNode}){return <div className="dash-scroll">{children}</div>;}
function ErrorBox({label,retry}:{label:string;retry:()=>void}){return <p className="dash-error" role="alert">{label} <button onClick={retry}>Повторить запрос</button></p>;}
function Kpi({label,value,detail}:{label:string;value:string;detail:string}){
  return <div className="kpi"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;
}
function Ranking({title,groups,onChoose}:{title:string;groups:Group[];onChoose:(id:string)=>void}){
  return <section className="card dash-panel"><h2>{title}</h2><TableShell><table><thead><tr><th scope="col">Название</th><th scope="col">|Δ|, мин</th><th scope="col">В допуске</th><th scope="col">Замеры</th></tr></thead><tbody>{groups.map(g=>{
    const id=g.stop_id??g.route_id??'';
    return <tr key={id}><td><button className="text-button" onClick={()=>onChoose(id)}>{g.name}</button></td><td>{numeric(g.avg_abs_delta)}</td><td>{numeric(g.within_pct,'%')}</td><td>{g.count}</td></tr>;
  })}</tbody></table></TableShell>{!groups.length&&<p>Нет наблюдений за выбранный период.</p>}</section>;
}
function Matrix({label,groups,from,to,by}:{label:string;groups:Group[];from:number;to:number;by:'stop_id'|'route_id'}){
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
  const times=Array.from({length:(to-from+24)%24+1},(_,i)=>(from+i)%24);
  return <section className="card dash-panel matrix"><h2>{label}</h2><p>Доля наблюдаемых прибытий в допуске, %. Строки отсортированы по среднему абсолютному отклонению.</p>
    <TableShell><table><thead><tr><th scope="col">{by==='stop_id'?'Остановка':'Маршрут'} / час</th>{times.map(h=><th scope="col" key={h}>{String(h).padStart(2,'0')}</th>)}</tr></thead><tbody>
    {entities.map(entity=><tr key={entity.id}><th scope="row">{entity.name}</th>{times.map(h=>{
      const cell=entity.cells.get(h),pct=cell?.within_pct??null;
      const css=pct==null?'none':pct>=90?'high':pct>=70?'mid':pct>=50?'low':'poor';
      return <td key={h} className={'heat '+css} title={timeLabel(h)+' · '+numeric(pct,'%')+' в допуске · замеров '+(cell?.count??0)}>{pct==null?'—':Math.round(pct)}</td>;
    })}</tr>)}</tbody></table></TableShell>{!entities.length&&<p>Нет данных для матрицы.</p>}</section>;
}
const statusNames:Record<string,string>={early:'Раньше',late:'Опоздание',on_time:'В допуске',within:'В допуске',missing:'Нет наблюдения',dropped:'Выпал',cancelled:'Отменён',duplicate:'Дубликат',observed:'Зафиксировано',scheduled:'По плану',unobserved:'Нет наблюдения'};
function CallsTable({report,page,pages,sort,toggle,change}:{report:Report;page:number;pages:number;sort:string;toggle:()=>void;change:(p:number)=>void}){
  return <section className="card dash-panel calls"><h2>План и факт прибытий</h2>
    <p>Местное время Сургута. Положительная дельта означает опоздание.</p><TableShell><table><thead><tr><th>Дата</th><th>Маршрут / рейс</th><th>Остановка</th><th>План</th><th>Прогноз</th><th>Факт</th><th aria-sort={sort==='abs_desc'?'descending':'ascending'}><button className="text-button" onClick={toggle}>|Δ| {sort==='abs_desc'?'↓':'↑'}</button></th><th>Статус</th></tr></thead><tbody>
    {report.rows.map((r,i)=><tr key={i}><td>{r.service_date}</td><td>{r.route_name}<br/><small>{r.trip}</small></td><td>{r.stop_name}</td><td>{clock(r.planned_at)}</td><td>{clock(r.forecast_at)}</td><td>{clock(r.actual_at)}</td><td>{r.delta_minutes!=null&&r.delta_minutes>0?'+':''}{numeric(r.delta_minutes)}</td><td>{statusNames[r.status]??r.status}</td></tr>)}
    </tbody></table></TableShell><div className="paging"><span>{report.total_rows?'Страница '+(page+1)+' из '+pages+' · записей '+report.total_rows:'Записей нет'}</span><button disabled={!page} onClick={()=>change(page-1)}>Назад</button><button disabled={page+1>=pages} onClick={()=>change(page+1)}>Далее</button></div></section>;
}
export function Dashboard(){
  const [month,setMonth]=useState(''),[dayType,setDayType]=useState<keyof typeof dayNames>('all'),[route,setRoute]=useState(''),[stop,setStop]=useState('');
  const [from,setFrom]=useState(0),[to,setTo]=useState(23),[top,setTop]=useState(10),[page,setPage]=useState(0),[sort,setSort]=useState('abs_desc');
  const all=useApi<Options>('punctuality/options'),options=useApi<Options>(route?'punctuality/options?route_id='+encodeURIComponent(route):null);
  const meta=route?options:all;
  const params=new URLSearchParams({day_type:dayType,hour_from:String(from),hour_to:String(to),top_n:String(top),sort});
  if(month){params.set('start',month+'-01');params.set('end',monthEnd(month));}
  if(route)params.set('route_id',route);
  if(stop)params.set('stop_id',stop);
  const pageSize=50;
  const report=useApi<Report>(all.data?'punctuality?'+params+'&offset='+page*pageSize+'&limit='+pageSize:null);
  const r=report.data,s=r?.summary;
  function chooseRoute(value:string){setRoute(value);setStop('');setPage(0);}
  function chooseStop(value:string){setStop(value);setPage(0);}
  const activeSources=new Set(all.data?.routes.filter(x=>!route||x.id===route).map(x=>x.source));
  const sources=activeSources.has('demo')?(activeSources.size>1?'Выборка включает модельные данные':'Модельные данные'):'Данные из базы';
  const filterSummary=[month?periodName(month):'Все месяцы',dayNames[dayType],all.data?.routes.find(x=>x.id===route)?.name??'Все маршруты',meta.data?.stops.find(x=>x.id===stop)?.name??'Все остановки',timeLabel(from)+'–'+String(to).padStart(2,'0')+':59'].join(' · ');
  return <main className="dashboard"><div className="heading"><div><small>Сургут</small><h1>Соблюдение расписания</h1></div>{all.data&&<span className="source">{sources}</span>}</div>
  <div className="filters dash-filters">
    <label>Месяц<select value={month} onChange={e=>{setMonth(e.target.value);setPage(0);}}><option value="">Все месяцы</option>{all.data?.months.map(m=><option key={m} value={m}>{periodName(m)}</option>)}</select></label>
    <label>Дни<select value={dayType} onChange={e=>{setDayType(e.target.value as keyof typeof dayNames);setPage(0);}}>{Object.entries(dayNames).map(([key,name])=><option value={key} key={key}>{name}</option>)}</select></label>
    <label>Маршрут<select value={route} onChange={e=>chooseRoute(e.target.value)}><option value="">Все маршруты</option>{all.data?.routes.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></label>
    <label>Остановка<select value={stop} onChange={e=>chooseStop(e.target.value)}><option value="">Все остановки</option>{meta.data?.stops.map(v=><option value={v.id} key={v.id}>{v.name}</option>)}</select></label>
    <label>С часа<select value={from} onChange={e=>{setFrom(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{timeLabel(h)}</option>)}</select></label>
    <label>До часа включительно<select value={to} onChange={e=>{setTo(+e.target.value);setPage(0);}}>{hours.map(h=><option key={h} value={h}>{String(h).padStart(2,'0')}:59</option>)}</select></label>
  </div>
  {all.error&&<ErrorBox label={all.error} retry={all.retry}/>}
  {route&&options.error&&<ErrorBox label={options.error} retry={options.retry}/>}
  {report.error&&<ErrorBox label={report.error} retry={report.retry}/>}
  {!r&&!report.error&&!all.error&&<p role="status">Загрузка отчёта…</p>}
  {r&&s&&<>
    <div className="report-tools"><p>{filterSummary}</p><div><a href={'/api/punctuality/export?'+params+'&format=csv'} download>CSV</a><a href={'/api/punctuality/export?'+params+'&format=xlsx'} download>XLSX</a><button onClick={()=>window.print()}>Печать отчёта</button></div></div>
    <div className="kpi-grid"><Kpi label="Рейсы в допуске" value={numeric(s.trip_within_pct,'%')} detail={s.trips_within+' из '+s.trips+' рейсов'}/><Kpi label="Средняя задержка" value={numeric(s.avg_delay,' мин')} detail="По наблюдаемым прибытиям"/><Kpi label="Медианная задержка" value={numeric(s.median_delay,' мин')} detail="По наблюдаемым прибытиям"/><Kpi label="Выпавшие рейсы" value={numeric(s.dropped_trips)} detail="Подтверждённые отмены"/></div>
    <p className="coverage">Прибытий по плану: {s.scheduled}. Наблюдений: {s.count}. В допуске: {numeric(s.within_pct,'%')}. Допуск: от −1 до +5 минут включительно.</p>
    <section className="card dash-panel"><h2>Динамика по месяцам</h2><p>Доля рейсов в допуске за выбранный период</p><div className="trend">{r.monthly.map(m=><div key={m.month}><b>{periodName(m.month)}</b><i><i style={{width:(m.trip_within_pct??0)+'%'}}/></i><strong>{numeric(m.trip_within_pct,'%')}</strong><small>{m.trips} рейсов</small></div>)}</div>{!r.monthly.length&&<p>Нет данных за выбранный период.</p>}</section>
    <div className="rank-top"><h2>Рейтинг отклонений</h2><label>Показать строк<select value={top} onChange={e=>{setTop(+e.target.value);setPage(0);}}>{[5,10,20,50].map(n=><option key={n}>{n}</option>)}</select></label></div>
    <div className="rank-grid"><Ranking title="Худшие остановки" groups={r.top_stops} onChoose={chooseStop}/><Ranking title="Худшие маршруты" groups={r.top_routes} onChoose={chooseRoute}/></div>
    <Matrix label="Часы суток × остановки" groups={r.stop_hour} from={from} to={to} by="stop_id"/><Matrix label="Часы суток × маршруты" groups={r.route_hour} from={from} to={to} by="route_id"/>
    <CallsTable report={r} page={page} pages={Math.ceil(r.total_rows/pageSize)} sort={sort} toggle={()=>{setSort(sort==='abs_desc'?'abs_asc':'abs_desc');setPage(0);}} change={setPage}/>
  </>}</main>;
}


