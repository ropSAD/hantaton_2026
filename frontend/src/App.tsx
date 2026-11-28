import {lazy,Suspense,useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import type {MapLink} from './map/MapView';
import {clockSec} from './types';
import {useApi} from './useApi';
import '@fontsource/golos-text/cyrillic-400.css';
import '@fontsource/golos-text/cyrillic-500.css';
import '@fontsource/golos-text/cyrillic-600.css';
import '@fontsource/golos-text/cyrillic-700.css';
import '@fontsource/golos-text/latin-400.css';
import '@fontsource/golos-text/latin-600.css';
import './style.css';
import './transit.css';
import './map/map.css';
import './dashboard.css';
// Each page is its own chunk: the dashboard does not download the map library.
const MapView=lazy(()=>import('./map/MapView').then(m=>({default:m.MapView})));
const Dashboard=lazy(()=>import('./Dashboard').then(m=>({default:m.Dashboard})));

type Page={name:'map'|'dashboard';query:string};
function current():Page{
  if(location.hash.startsWith('#dashboard')||location.hash.startsWith('#map')){ // links from older builds
    const [name,query='']=location.hash.slice(1).split('?');history.replaceState(null,'','/'+name+(query?'?'+query:''));
  }
  const name=location.pathname.startsWith('/dashboard')?'dashboard':'map';
  if(location.pathname==='/'||location.pathname==='')history.replaceState(null,'','/map'+location.search);
  return {name,query:location.search.slice(1)};
}
function mapLink(query:string):MapLink{
  const q=new URLSearchParams(query);
  return {routes:q.get('routes')?.split(',').filter(Boolean),routeLines:q.get('routeLines')?.split(',').filter(Boolean),
    stop:q.get('stop')??undefined,vehicle:q.get('vehicle')??undefined,segment:q.get('segment')??undefined};
}
function Status(){
  const s=useApi<{last_ok:Record<string,string>;tasks:{task:string;ok:boolean;error:string|null}[]}>('live/status',15000);
  const last=s.data?.last_ok?.vehicles,age=last?(Date.now()-new Date(last).getTime())/1000:null;
  const failing=s.data?.tasks.find(t=>t.task==='vehicles'&&!t.ok);
  const state=s.error?'off':age==null?'off':age<60&&!failing?'ok':'stale';
  const text=s.error?'нет связи с сервером':last?(state==='ok'?'онлайн':'данные устарели')+' · '+clockSec(last):'сборщик ещё не получал данных';
  return <span className={'conn '+state} role="status" title={failing?.error??''}><i aria-hidden="true"/>{text}</span>;
}
function App(){
  const [page,setPage]=useState<Page>(current);
  useEffect(()=>{const f=()=>setPage(current());addEventListener('popstate',f);return ()=>removeEventListener('popstate',f);},[]);
  const go=(path:string)=>{history.pushState(null,'',path);setPage(current());};
  const nav=<nav aria-label="Разделы">
    <button aria-pressed={page.name==='map'} onClick={()=>go('/map')}><span aria-hidden="true">◎</span>Карта</button>
    <button aria-pressed={page.name==='dashboard'} onClick={()=>go('/dashboard')}><span aria-hidden="true">▤</span>Дашборд</button></nav>;
  return <div className={'app '+page.name}>
    <a className="skip-content" href="#content">К содержимому</a>
    <header><div className="masthead"><div className="brand"><i aria-hidden="true" className="brand-mark"/>Рейс<small>Сургут</small></div>{nav}<Status/></div></header>
    <div id="content" tabIndex={-1}><Suspense fallback={<p className="loading" role="status">Загрузка…</p>}>
      {page.name==='map'
        ?<MapView key={page.query} link={mapLink(page.query)} onAnalytics={q=>go('/dashboard?'+q)}
            onLink={l=>{const q=new URLSearchParams();if(l.routes?.length)q.set('routes',l.routes.join(','));
              if(l.routeLines&&l.routeLines.length!==l.routes?.length)q.set('routeLines',l.routeLines.join(','));
              for(const k of ['stop','vehicle','segment'] as const){const v=l[k];if(v)q.set(k,v);}
              const url='/map'+(q.size?'?'+q:'');if(url!==location.pathname+location.search)history.replaceState(null,'',url);}}/>
        :<Dashboard key={page.query} query={page.query} onMap={q=>go('/map?'+q)}/>}
    </Suspense></div>
    <footer className="bottom-nav">{nav}</footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
// Installable PWA: app shell works offline, live data always comes from the network.
if('serviceWorker' in navigator&&import.meta.env.PROD)addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
