import {useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {TransitMap} from './TransitMap';
import {makeZones} from './zones';
import {colors,fmt,type Analytics,type Route,type Vehicle} from './types';
import {useApi} from './useApi';
import {Dashboard} from './Dashboard';
import {OfficialPlan} from './OfficialPlan';
import './style.css';

const sourceLabels={demo:'Модельные данные',archive:'Архив оператора',live:'Данные оператора'};
const legend=['< 2 мин','2–4 мин','4–6 мин','≥ 6 мин','Мало данных'];
function Failure({message,retry}:{message:string;retry:()=>void}){
  return <p role="alert">{message} <button onClick={retry}>Повторить</button></p>;
}
function MapWorkspace(){
  const routes=useApi<Route[]>('routes');
  const [routeID,setRouteID]=useState(''),[direction,setDirection]=useState(0),[date,setDate]=useState(''),[hour,setHour]=useState(9),[selection,choose]=useState('');
  const route=routes.data?.find(r=>r.id===routeID)??routes.data?.find(r=>r.id.startsWith("BT-"))??routes.data?.[0];
  const dir=route?.directions.includes(direction)?direction:route?.directions[0];
  const day=route?.dates.includes(date)?date:route?.dates[0];
  const params=route&&dir!=null?new URLSearchParams({route_id:route.id,direction:String(dir)}):null;
  const analytics=useApi<Analytics>(params?'analytics?'+params+'&hour='+hour+'&service_date='+encodeURIComponent(day??new Date().toISOString().slice(0,10)):null);
  const vehicles=useApi<Vehicle[]>(params&&route?.source==='live'?'vehicles?'+params:null,15000);
  const data=analytics.data;
  const zones=useMemo(()=>data?makeZones(data):[],[data]);
  const zone=zones.find(z=>z.key===selection)??[...zones].sort((a,b)=>(b.avg??-1)-(a.avg??-1))[0];
  const delayedCount=zone?.segments.reduce((sum,s)=>sum+s.passes.filter(p=>p.actual-p.planned>=2).length,0)??0;
  const name=(id:string)=>data?.stops.find(s=>s.id===id)?.name??id;
  const chart=data?.hourly.filter(h=>h.count>0)??[];
  const maxAvg=Math.max(1,...chart.map(h=>h.avg??0));
  const mapStops=useMemo(()=>data?.stops??[],[data]);
  const mapVehicles=useMemo(()=>vehicles.data??[],[vehicles.data]);
  return <>
    <main><div className="heading"><div><small>Сургут</small><h1>Потери времени на маршруте</h1></div>{route&&<span className="source">{route.id.startsWith('BT-')?'Маршрут из каталога Bustime':sourceLabels[route.source]}</span>}</div>
    {routes.error?<Failure message={routes.error} retry={routes.retry}/>:!routes.data?<p role="status">Загрузка маршрутов…</p>:!route?<p role="status">Маршруты ещё не загружены. Импортируйте данные оператора или демонстрационный набор.</p>:<>
    <div className="filters">
      <label>Маршрут<select value={route.id} onChange={e=>{setRouteID(e.target.value);choose('');}}>{routes.data.map(r=><option value={r.id} key={r.id}>{r.name}</option>)}</select></label>
      <label>Направление<select value={dir??''} onChange={e=>{setDirection(+e.target.value);choose('');}}>{route.directions.map(d=><option key={d} value={d}>{d===0?'Прямое':'Обратное'}</option>)}</select></label>
      <label>Дата<select value={day??''} onChange={e=>setDate(e.target.value)}>{route.dates.length?route.dates.map(d=><option key={d}>{d}</option>):<option>Нет наблюдений</option>}</select></label>
      <label>Час · местное время<select value={hour} onChange={e=>setHour(+e.target.value)}>{Array.from({length:24},(_,h)=><option key={h} value={h}>{String(h).padStart(2,'0')}:00–{String(h).padStart(2,'0')}:59</option>)}</select></label>
    </div>
    {route.id.startsWith('BT-')&&<p>Порядок остановок и координаты взяты из <a href={'https://ru.busti.me/surgut/bus-'+route.id.slice(3)+'/'}>каталога Bustime</a>. Линия соединяет остановки по порядку. Для расчёта потерь нужны плановые и фактические прибытия.</p>}
    {route.id==="BT-10"&&<OfficialPlan/>}
    {analytics.error&&<Failure message={analytics.error} retry={analytics.retry}/>}
    {day&&!data&&!analytics.error&&<p role="status">Загрузка наблюдений…</p>}
    <div className="grid"><section className="card"><div className="section"><h2>Карта участков</h2><p>Зона показывает потерю времени на пути к остановке внутри неё.</p></div>
    <TransitMap stops={mapStops} zones={zones} selected={zone?.key??''} choose={choose} vehicles={mapVehicles}/>
    <div className="legend">{legend.map((l,i)=><span key={l}><i style={{background:colors[i]}}/>{l}</span>)}</div>
    {route.source==='live'&&<div className="signals">{vehicles.error?<Failure message={vehicles.error} retry={vehicles.retry}/>:vehicles.data?'Текущих позиций автобусов: '+vehicles.data.length:'Запрашиваем позиции…'}</div>}</section>
    <section className="card detail"><div className="section"><h2>Детали зоны</h2>
      {zone&&<label>Остановки<select value={zone.key} onChange={e=>choose(e.target.value)}>{zones.map(z=><option key={z.key} value={z.key}>{z.ends.map(s=>s.name).join(' · ')}</option>)}</select></label>}
      <div className="metric">{zone?.avg!=null?fmt(zone.avg)+' мин':'—'}</div><p>Средняя потеря за проезд · наблюдений {zone?.count??0}</p>{!!zone?.count&&<p>Потеря от 2 минут: {delayedCount} из {zone.count} ({fmt(100*delayedCount/zone.count)}%)</p>}
    </div><div className="table-scroll"><table><caption>Проезды за выбранный час</caption><thead><tr><th>Участок / рейс</th><th>План</th><th>Факт</th><th>Потеря</th></tr></thead><tbody>
    {zone?.segments.flatMap(s=>s.passes.map((pass,i)=><tr key={[s.from_id,s.to_id,pass.trip,i].join('-')}><td>{name(s.from_id)} → {name(s.to_id)}<br/><small>{pass.trip}</small></td><td>{fmt(pass.planned)}</td><td>{fmt(pass.actual)}</td><td>{fmt(Math.max(0,pass.actual-pass.planned))}</td></tr>))}
    </tbody></table></div><p className="note">{zone?.count?'Длительность в минутах.':'В выбранной зоне за этот час проездов нет.'}</p></section></div>
    <section className="card chart"><h2>Потери по часам</h2><p>Среднее по всему направлению за выбранную дату. Нажмите на час, чтобы увидеть его на карте.</p><div className="bars">{chart.map(h=><button key={h.hour} onClick={()=>setHour(h.hour)} aria-pressed={hour===h.hour}><b>{h.hour}:00</b><i><i style={{width:Math.max(1,(h.avg??0)*100/maxAvg)+'%'}}/></i><span>{fmt(h.avg??0)} мин · {h.count} проездов</span></button>)}</div>{!chart.length&&<p>За выбранную дату наблюдений нет.</p>}</section>
    </>}</main></>;
}
function App(){
  const [page,setPage]=useState(location.hash==='#live'?'live':location.hash==='#map'?'map':'dashboard');
  function change(value:string){history.replaceState(null,'','#'+value);setPage(value);}
  const portal='https://bus.admsurgut.ru/#/transport_realtime';
  return <><header><div className="brand"><b>Р</b> Рейс</div><nav aria-label="Разделы">
    <button aria-pressed={page==='dashboard'} onClick={()=>change('dashboard')}>Соблюдение расписания</button>
    <button aria-pressed={page==='map'} onClick={()=>change('map')}>Карта участков</button>
    <button aria-pressed={page==='live'} onClick={()=>change('live')}>Автобусы онлайн</button>
  </nav></header>
    {page==='live'?<main>
      <div className="heading"><h1>Автобусы онлайн</h1><a href={portal} target="_blank" rel="noreferrer">Открыть на городском портале ↗</a></div>
      <p>Выберите маршрут в списке на карте, чтобы увидеть его автобусы.</p>
      <iframe className="live-map" title="Движение автобусов Сургута · ЕТП" src={portal}/>
    </main>:page==='map'?<MapWorkspace/>:<Dashboard/>}
  </>;
}
createRoot(document.getElementById('root')!).render(<App/>);




