import {useMemo,useState} from 'react';
import type {Catalog} from '../../shared/types';
const norm=(s:string)=>s.toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[«»"№]/g,'').trim();
export function Search({catalog,onRoute,onStop}:{catalog?:Catalog;onRoute:(id:string)=>void;onStop:(id:string)=>void}){
  const [q,setQ]=useState(''),[open,setOpen]=useState(false),[cursor,setCursor]=useState(0);
  const results=useMemo(()=>{
    const n=norm(q);if(!n||!catalog)return [];
    const routes=catalog.routes.filter(r=>norm(r.number)===n||norm(r.number).startsWith(n)||norm(r.name).includes(n))
      .sort((a,b)=>Number(norm(b.number)===n)-Number(norm(a.number)===n)).slice(0,6)
      .map(r=>({kind:'route' as const,id:r.id,title:'№'+r.number,hint:[r.from_station,r.to_station].filter(Boolean).join(' — ')||r.name}));
    const stops=catalog.stops.filter(s=>norm(s.name).includes(n)).slice(0,10)
      .map(s=>({kind:'stop' as const,id:s.id,title:s.name,hint:s.description||(s.routes.length+' маршр.')}));
    return [...routes,...stops];
  },[q,catalog]);
  function choose(i:number){const r=results[i];if(!r)return;(r.kind==='route'?onRoute:onStop)(r.id);setQ('');setOpen(false);}
  return <div className="search" role="combobox" aria-expanded={open&&results.length>0} aria-haspopup="listbox">
    <input type="search" value={q} placeholder="Остановка или номер маршрута" aria-label="Поиск остановки или маршрута" aria-autocomplete="list"
      onChange={e=>{setQ(e.target.value);setOpen(true);setCursor(0);}} onFocus={()=>setOpen(true)} onBlur={()=>setTimeout(()=>setOpen(false),150)}
      onKeyDown={e=>{if(e.key==='ArrowDown'){e.preventDefault();setCursor(c=>Math.min(results.length-1,c+1));}else if(e.key==='ArrowUp'){e.preventDefault();setCursor(c=>Math.max(0,c-1));}else if(e.key==='Enter')choose(cursor);else if(e.key==='Escape')setOpen(false);}}/>
    {open&&q&&<ul role="listbox" className="search-results">{results.length?results.map((r,i)=><li key={r.kind+r.id} role="option" aria-selected={i===cursor}>
      <button onMouseDown={e=>e.preventDefault()} onClick={()=>choose(i)}><span className={'kind '+r.kind}>{r.kind==='route'?'Маршрут':'Остановка'}</span><b>{r.title}</b><small>{r.hint}</small></button></li>)
      :<li className="none">{catalog?'Ничего не найдено':'Справочник загружается…'}</li>}</ul>}
  </div>;
}
