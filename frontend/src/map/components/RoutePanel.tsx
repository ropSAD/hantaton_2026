import {useMemo,useState} from 'react';
import type {CatalogRoute} from '../../shared/types';
import {LowFloorIcon} from './LowFloorIcon';
// Route chooser in the spirit of the city portal: short grid of numbers or detailed list,
// grouped by transport type, with a "low-floor only" switch.
const typeNames:Record<number,{name:string;color:string}>={1:{name:'Автобус',color:'#e5484d'},3:{name:'Маршрутное такси',color:'#f5b800'}};
const norm=(s:string)=>s.toLocaleLowerCase('ru').replace(/ё/g,'е');
export type Filters={lowFloor:boolean;late:boolean;critical:boolean;stops:boolean;lines:boolean;losses:boolean};
export type RouteSelection={routes:string[];lines:string[]};
export function RoutePanel({routes,selection,setSelection,filters,setFilters,counts,onFocus}:{routes:CatalogRoute[];selection:RouteSelection;setSelection:(v:RouteSelection)=>void;
  filters:Filters;setFilters:(f:Filters)=>void;counts:Map<string,number>;onFocus:(id:string)=>void}){
  const {routes:selected,lines}=selection;
  const set=(patch:Partial<Filters>)=>setFilters({...filters,...patch});
  const any=selected.length||filters.lowFloor||filters.late||filters.critical;
  const [mode,setMode]=useState<'short'|'full'>('short'),[q,setQ]=useState('');
  const groups=useMemo(()=>{
    const n=norm(q.trim());
    const list=routes.filter(r=>!n||norm(r.number).includes(n)||norm(r.name).includes(n)||norm(r.from_station??'').includes(n)||norm(r.to_station??'').includes(n));
    const by=new Map<number,CatalogRoute[]>();
    for(const r of list){const t=r.route_type??1;by.set(t,[...(by.get(t)??[]),r]);}
    return [...by.entries()].sort((a,b)=>a[0]-b[0]);
  },[routes,q]);
  const toggle=(id:string)=>setSelection(selected.includes(id)
    ?{routes:selected.filter(x=>x!==id),lines:lines.filter(x=>x!==id)}
    :{routes:[...selected,id],lines:[...lines,id]});
  const toggleGroup=(list:CatalogRoute[],all:boolean)=>{
    const ids=new Set(list.map(r=>r.id));
    setSelection({
      routes:all?selected.filter(id=>!ids.has(id)):[...new Set([...selected,...ids])],
      lines:lines.filter(id=>!ids.has(id)),
    });
  };
  return <div className="route-panel">
    <div className="seg" role="group" aria-label="Вид списка"><button aria-pressed={mode==='short'} onClick={()=>setMode('short')}>Коротко</button><button aria-pressed={mode==='full'} onClick={()=>setMode('full')}>Подробно</button></div>
    <input type="search" className="route-search" placeholder="Номер или остановка" value={q} onChange={e=>setQ(e.target.value)} aria-label="Поиск маршрута"/>
    <div className="route-filters" role="group" aria-label="Фильтры автобусов">
      <label><input type="checkbox" checked={filters.lowFloor} onChange={e=>set({lowFloor:e.target.checked})}/>
        <span className="low-floor-label"><LowFloorIcon/>Только низкопольные</span>
      </label>
      <label><input type="checkbox" checked={filters.late} onChange={e=>set({late:e.target.checked,critical:false})}/>Только опаздывающие</label>
      <label><input type="checkbox" checked={filters.critical} onChange={e=>set({critical:e.target.checked,late:false})}/>Опоздание от 10 минут</label>
    </div>
    <p className="muted">{selected.length?`Выбрано маршрутов: ${selected.length}`:'Ничего не выбрано — на карте все автобусы'} {any?<button className="link" onClick={()=>{setSelection({routes:[],lines:[]});set({lowFloor:false,late:false,critical:false});}}>сбросить фильтры</button>:null}</p>
    {groups.map(([type,list])=>{const t=typeNames[type]??{name:'Транспорт',color:'#8a94a3'};const all=list.every(r=>selected.includes(r.id));
      return <section key={type} className="route-group" style={{borderColor:t.color}}>
        <h3 style={{color:t.color}}><label><input type="checkbox" checked={all} onChange={()=>toggleGroup(list,all)}/>{t.name}</label></h3>
        {mode==='short'?<div className="route-grid">{list.map(r=><label key={r.id} title={r.name+' · на линии '+(counts.get(r.id)??0)}><input type="checkbox" checked={selected.includes(r.id)} onChange={()=>toggle(r.id)}/>{r.number}<small className="count">{counts.get(r.id)??0}</small></label>)}</div>
          :<ul className="route-rows">{list.map(r=><li key={r.id}><label><input type="checkbox" checked={selected.includes(r.id)} onChange={()=>toggle(r.id)}/><b>{r.number}</b></label>
            <button className="link" onClick={()=>onFocus(r.id)}>{[r.from_station,r.to_station].filter(Boolean).join(' — ')||r.name}</button><small>{counts.get(r.id)??0} авт.</small></li>)}</ul>}
      </section>;})}
    {!groups.length&&<p className="muted">{routes.length?'Ничего не найдено':'Справочник маршрутов ещё не загружен сборщиком'}</p>}
  </div>;
}
