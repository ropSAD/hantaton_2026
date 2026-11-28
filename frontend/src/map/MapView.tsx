import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import maplibregl,{type GeoJSONSource,type StyleSpecification} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {Catalog,Settings,Vehicle} from '../types';
import {fmt} from '../types';
import {delayColors,delayGlyph,deviationText,liveRouteColor as routeColor,lossColors,shortMinutes,textOn,type LossLevel} from '../delay';
import {useLiveVehicles} from '../live';
import {useApi} from '../useApi';
import {along,bounds,metres,motionPath,nearestStop,type LngLat} from './geo';
import {midpoint,segments} from './traffic';
import {Search} from './Search';
import {Sheet} from './Sheet';
import {VehicleCard} from './VehicleCard';
import {StopCard} from './StopCard';
import {SegmentCard,type Loss} from './SegmentCard';
import {RoutePanel,type Filters,type RouteSelection} from './RoutePanel';
import {Legend} from './Legend';
import {useGeolocation} from './useGeolocation';

// Base map of the city transport portal: the same Smart Transport tile server (512 px retina tiles,
// open CORS). VITE_MAP_TILES switches to another raster source, e.g. https://tile.openstreetmap.org/{z}/{x}/{y}.png
const tiles=import.meta.env.VITE_MAP_TILES||'https://maps.bus62.ru/getTile.php?z={z}&x={x}&y={y}&e=@2x.png';
const style:StyleSpecification={version:8,
  sources:{base:{type:'raster',tiles:[tiles],tileSize:256,maxzoom:19,attribution:import.meta.env.VITE_MAP_ATTRIBUTION||'Карта © «Умный транспорт», данные © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}},
  layers:[{id:'base',type:'raster',source:'base'}]};
const SURGUT:LngLat=[73.396,61.254];
const empty:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[]};
export type Card={kind:'vehicle'|'stop'|'segment';id:string}|{kind:'routes'}|null;
export type MapLink={routes?:string[];routeLines?:string[];stop?:string;vehicle?:string;segment?:string};
type Motion={from:LngLat;to:LngLat;path:LngLat[]|null;start:number;dur:number};
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
const wide=()=>innerWidth>=760;
const periods:[string,string][]=[['15m','15 мин'],['1h','Час'],['today','Сегодня'],['7d','7 дней']];

// Images are drawn locally (no glyph server): a drop pointing along the heading, the route number with
// a low-floor tag like on the city portal, and pills for deviation and segment loss.
const canvas=(w:number,h:number)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return [c,c.getContext('2d')!] as const;};
const image=(c:HTMLCanvasElement,g:CanvasRenderingContext2D,r:number)=>({width:c.width,height:c.height,data:new Uint8Array(g.getImageData(0,0,c.width,c.height).data.buffer),pixelRatio:r});
function drop(id:string){
  const [,color,stale,tip,ring]=id.split('|');const r=2,size=40*r,[c,g]=canvas(size,size);
  g.globalAlpha=stale==='1'?0.55:1;g.fillStyle=color;g.strokeStyle=ring==='1'?'#1d2229':'#fff';g.lineWidth=(ring==='1'?3:2)*r;g.beginPath();
  if(tip==='1'){g.moveTo(size/2,2*r);g.arc(size/2,size/2,13*r,-Math.PI/2+0.75,-Math.PI/2-0.75+2*Math.PI);g.closePath();}else g.arc(size/2,size/2,13*r,0,7);
  g.fill();g.stroke();return image(c,g,r);
}
function label(id:string){
  const [,text,glyph,low,fg]=id.split('|');const r=2,tag=low==='1'?22:0,w=(40+2*tag)*r,h=40*r,[c,g]=canvas(w,h),cx=w/2,cy=h/2;
  g.fillStyle=fg||'#fff';g.font=`700 ${(text.length>3?10:12)*r}px "Golos Text",system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText(text,cx,cy+r);
  if(tag){g.fillStyle='#fff';g.strokeStyle='#1b2430';g.lineWidth=1.2*r;g.beginPath();g.roundRect(cx+15*r,cy-8*r,18*r,16*r,3*r);g.fill();g.stroke();
    g.fillStyle='#1b2430';g.font=`700 ${11*r}px system-ui,sans-serif`;g.fillText('♿',cx+24*r,cy+r);}
  if(glyph&&glyph!=='✓'){g.fillStyle='#1b2430';g.beginPath();g.arc(cx+11*r,cy-11*r,6*r,0,7);g.fill();g.fillStyle='#fff';g.font=`700 ${7*r}px system-ui,sans-serif`;g.fillText(glyph.slice(0,2),cx+11*r,cy-10.5*r);}
  return image(c,g,r);
}
function pill(id:string){
  const [,text,color]=id.split('|');const r=2,w=(14+text.length*6.4)*r,h=17*r,[c,g]=canvas(w,h);
  g.fillStyle=color;g.strokeStyle='#fff';g.lineWidth=1.5*r;g.beginPath();g.roundRect(r,r,w-2*r,h-2*r,7.5*r);g.fill();g.stroke();
  g.fillStyle=textOn(color);g.font=`700 ${10.5*r}px "Golos Text",system-ui,sans-serif`;g.textAlign='center';g.textBaseline='middle';g.fillText(text,w/2,h/2+r);
  return image(c,g,r);
}

export function MapView({link,onLink,onAnalytics}:{link:MapLink;onLink:(l:MapLink)=>void;onAnalytics:(query:string)=>void}){
  const catalog=useApi<Catalog>('catalog');
  const settings=useApi<Settings>('config').data??null;
  const pollSeconds=settings?.poll_seconds??5;
  const live=useLiveVehicles(pollSeconds);
  const host=useRef<HTMLDivElement>(null),mapRef=useRef<maplibregl.Map|null>(null);
  const [ready,setReady]=useState(false),[mapError,setMapError]=useState('');
  const [selection,setSelection]=useState<RouteSelection>(()=>({
    routes:link.routes??[],
    lines:link.routeLines?.filter(id=>link.routes?.includes(id))??link.routes??[],
  }));
  const {routes:selected,lines:routeLines}=selection;
  const [filters,setFilters]=useState<Filters>({lowFloor:false,late:false,critical:false,stops:true,lines:true,losses:true});
  const [period,setPeriod]=useState('1h');
  const [panel,setPanel]=useState(wide());
  const [card,setCard]=useState<Card>(link.vehicle?{kind:'vehicle',id:link.vehicle}:link.segment?{kind:'segment',id:link.segment}:link.stop?{kind:'stop',id:link.stop}:null);
  const [follow,setFollow]=useState<string|null>(null);
  const [autoLocate]=useState(()=>matchMedia('(max-width: 760px), (pointer: coarse) and (hover: none)').matches
    &&!link.stop&&!link.vehicle&&!link.segment&&!link.routes?.length);
  const {location,locate}=useGeolocation(autoLocate);
  const [showNearby,setShowNearby]=useState(true);
  const fix=location.status==='located'?location:null;
  const nearby=useMemo(()=>fix&&catalog.data?nearestStop(fix.point,fix.accuracy,catalog.data.stops):null,[fix,catalog.data]);
  const losses=useApi<{segments:Loss[];min_observations:number}>(filters.losses?'analytics/losses?period='+period:null,period==='15m'||period==='1h'?60000:300000);
  const motion=useRef(new Map<string,Motion>()),vehiclesRef=useRef<Vehicle[]>([]);
  const routeById=useMemo(()=>new Map(catalog.data?.routes.map(r=>[r.id,r])??[]),[catalog.data]);
  const allSegments=useMemo(()=>{const stops=new Map(catalog.data?.stops.map(s=>[s.id,s])??[]);return catalog.data?.routes.flatMap(r=>segments(r,stops))??[];},[catalog.data]);
  const lossByKey=useMemo(()=>new Map((losses.data?.segments??[]).map(s=>[s.route_id+'|'+s.direction+'|'+s.seq,s])),[losses.data]);

  // Keep the URL in sync: selected routes, open stop / bus / segment (direct links, back/forward).
  useEffect(()=>{onLink({routes:selected,routeLines,stop:card?.kind==='stop'?card.id:undefined,vehicle:card?.kind==='vehicle'?card.id:undefined,segment:card?.kind==='segment'?card.id:undefined});},[selection,card]);

  useEffect(()=>{
    if(!host.current)return;
    let map:maplibregl.Map;
    try{map=new maplibregl.Map({container:host.current,style,center:SURGUT,zoom:wide()?14:13.5,attributionControl:{compact:true},dragRotate:false,pitchWithRotate:false});}
    catch{setMapError('Карта не поддерживается этим браузером (нужен WebGL).');return;}
    mapRef.current=map;
    map.touchZoomRotate.disableRotation();
    // Zoom on the right edge, vertically centred, like on the city portal.
    map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
    map.on('error',e=>{if(String(e.error?.message??'').toLowerCase().includes('tile'))setMapError('Не удалось загрузить часть подложки карты');});
    map.on('dragstart',()=>setFollow(null));
    // style.load does not wait for base tiles: a slow tile server must not delay buses and routes.
    map.once('style.load',()=>{
      map.on('styleimagemissing',e=>{if(map.hasImage(e.id))return;const kind=e.id.split('|')[0];
        const img=kind==='drop'?drop(e.id):kind==='lbl'?label(e.id):kind==='pill'?pill(e.id):null;
        if(img)map.addImage(e.id,{width:img.width,height:img.height,data:img.data},{pixelRatio:img.pixelRatio});});
      for(const id of ['routes','losses','loss-labels','stops','vehicles'])map.addSource(id,{type:'geojson',data:empty});
      const routeLayout={'line-cap':'round','line-join':'round'} as const;
      map.addLayer({id:'routes-casing',type:'line',source:'routes',layout:routeLayout,
        paint:{'line-color':'#fff','line-width':['interpolate',['linear'],['zoom'],10,5,16,10]}});
      map.addLayer({id:'routes',type:'line',source:'routes',layout:routeLayout,
        paint:{'line-color':['get','color'],'line-width':['interpolate',['linear'],['zoom'],10,3,16,7]}});
      // Each direction is shifted to its own side of the road; bigger losses are drawn on top.
      const offset:maplibregl.ExpressionSpecification=['interpolate',['linear'],['zoom'],10,1,16,4];
      map.addLayer({id:'losses-casing',type:'line',source:'losses',layout:{'line-cap':'round','line-join':'round','line-sort-key':['get','rank']},paint:{'line-color':'#fff','line-width':['interpolate',['linear'],['zoom'],10,3,16,9],'line-offset':offset}});
      map.addLayer({id:'losses',type:'line',source:'losses',layout:{'line-cap':'round','line-join':'round','line-sort-key':['get','rank']},paint:{'line-color':['get','color'],'line-width':['interpolate',['linear'],['zoom'],10,1.8,16,6],'line-offset':offset}});
      map.addLayer({id:'loss-labels',type:'symbol',source:'loss-labels',minzoom:12,layout:{'icon-image':['get','icon'],'icon-allow-overlap':false,'icon-padding':3,'symbol-sort-key':['get','rank']}});
      map.addLayer({id:'stops',type:'circle',source:'stops',filter:['any',['==',['get','sel'],1],['>=',['zoom'],12]],
        layout:{'circle-sort-key':['get','sel']},
        paint:{
          'circle-radius':['interpolate',['linear'],['zoom'],12,['case',['==',['get','sel'],1],4,2.5],14,['case',['==',['get','sel'],1],6,5],17,8],
          'circle-color':['case',['==',['get','sel'],1],'#2046aa','#536783'],
          'circle-stroke-color':'#fff','circle-stroke-width':1.5,
        }});
      const size:maplibregl.ExpressionSpecification=['interpolate',['linear'],['zoom'],10,0.7,15,1];
      map.addLayer({id:'veh-drop',type:'symbol',source:'vehicles',layout:{'icon-image':['get','drop'],'icon-rotate':['get','heading'],'icon-rotation-alignment':'map','icon-allow-overlap':true,'icon-ignore-placement':true,'icon-size':size,'symbol-sort-key':['get','rank']}});
      map.addLayer({id:'veh-label',type:'symbol',source:'vehicles',layout:{'icon-image':['get','label'],'icon-allow-overlap':true,'icon-ignore-placement':true,'icon-size':size,'symbol-sort-key':['get','rank']}});
      // Deviation pills under the buses; at low zoom they hide on collision, the selected bus wins.
      map.addLayer({id:'veh-dev',type:'symbol',source:'vehicles',minzoom:12.5,layout:{'icon-image':['get','dev'],'icon-anchor':'top','icon-offset':[0,15],'icon-allow-overlap':false,'icon-padding':1,'symbol-sort-key':['get','rank']}});
      map.addLayer({id:'veh-equipment',type:'symbol',source:'vehicles',minzoom:15,
        filter:['!=',['get','equipment'],''],layout:{'icon-image':['get','equipment'],'icon-anchor':'bottom',
          'icon-offset':[0,-18],'icon-allow-overlap':false,'icon-padding':2,'symbol-sort-key':['get','rank']}});
      const hit=(layer:string,kind:'vehicle'|'stop'|'segment')=>{
        map.on('click',layer,e=>{if(e.defaultPrevented)return;const id=e.features?.[0]?.properties?.id;if(id){e.preventDefault();setShowNearby(false);setCard({kind,id:String(id)});if(kind!=='vehicle')setFollow(null);}});
        map.on('mouseenter',layer,()=>{map.getCanvas().style.cursor='pointer';});map.on('mouseleave',layer,()=>{map.getCanvas().style.cursor='';});
      };
      hit('veh-drop','vehicle');hit('veh-label','vehicle');hit('veh-equipment','vehicle');hit('stops','stop');hit('losses','segment');
      setReady(true);
    });
    return ()=>{map.remove();mapRef.current=null;};
  },[]);
  const source=(id:string)=>mapRef.current?.getSource(id) as GeoJSONSource|undefined;

  // Route lines: selected routes; for a selected bus its route with the current direction emphasised.
  const cardVehicle=card?.kind==='vehicle'?live.vehicles.find(v=>v.id===card.id):undefined;
  const busRoute=cardVehicle?.route_id,busDirection=cardVehicle?.direction;
  const busColor=cardVehicle&&!cardVehicle.stale?(cardVehicle.delay_class==='unknown'?routeColor:delayColors[cardVehicle.delay_class]):routeColor;
  useEffect(()=>{
    if(!ready)return;
    const features:GeoJSON.Feature[]=[];
    const shown=new Set(routeLines);if(busRoute)shown.add(busRoute);
    const onRoute=new Set<string>();
    for(const id of shown){
      const directions=routeById.get(id)?.directions??[];
      const followed=id===busRoute?directions.find(d=>d.direction===busDirection):undefined;
      for(const d of followed?[followed]:directions){
        d.stops.forEach(stop=>onRoute.add(stop));
        if(d.geometry.length<2)continue;
        features.push({type:'Feature',properties:{color:followed?busColor:routeColor},
          geometry:{type:'LineString',coordinates:d.geometry}});
      }
    }
    source('routes')?.setData({type:'FeatureCollection',features:filters.lines?features:[]});
    source('stops')?.setData({type:'FeatureCollection',features:filters.stops?(catalog.data?.stops??[]).map(s=>({type:'Feature',properties:{id:s.id,sel:onRoute.has(s.id)?1:0},geometry:{type:'Point',coordinates:[s.lon,s.lat]}})):[]});
  },[ready,routeLines,busRoute,busDirection,busColor,routeById,catalog.data,filters.lines,filters.stops]);

  // Time-loss layer on real route geometry, one piece per stop-to-stop segment and direction.
  useEffect(()=>{
    if(!ready)return;
    const chosen=selected.length?new Set(routeLines):null,lines:GeoJSON.Feature[]=[],labels:GeoJSON.Feature[]=[];
    if(filters.losses)for(const seg of allSegments){
      const key=seg.route_id+'|'+seg.direction+'|'+seg.seq,l=lossByKey.get(key);
      if(chosen&&!chosen.has(seg.route_id))continue;
      if(filters.lines&&seg.route_id===busRoute&&seg.direction===busDirection)continue;
      if(!l||l.level==='none'||l.low_sample)continue;
      const level:LossLevel=l.level,color=lossColors[level],rank={free:1,slow:2,busy:3,jam:4,standstill:5}[level];
      lines.push({type:'Feature',properties:{id:key,color,rank},geometry:{type:'LineString',coordinates:seg.path}});
      if(l.median_loss!=null&&Math.abs(l.median_loss)>=60)
        labels.push({type:'Feature',properties:{icon:'pill|'+shortMinutes(l.median_loss)+'|'+color,rank:-Math.abs(l.median_loss)},geometry:{type:'Point',coordinates:midpoint(seg.path)}});
    }
    source('losses')?.setData({type:'FeatureCollection',features:lines});
    source('loss-labels')?.setData({type:'FeatureCollection',features:labels});
  },[ready,lossByKey,allSegments,selected,routeLines,filters.losses,filters.lines,busRoute,busDirection]);

  // Vehicles: motion from the drawn position to the new fix (animPoints when given); jumps snap.
  useEffect(()=>{
    vehiclesRef.current=live.vehicles;
    const now=performance.now(),dur=Math.min(12000,pollSeconds*1000),next=new Map<string,Motion>();
    for(const v of live.vehicles){
      const to:LngLat=[v.lon,v.lat],old=motion.current.get(v.id);
      if(old&&old.to[0]===to[0]&&old.to[1]===to[1]){next.set(v.id,old);continue;}
      const from=old?position(old,now):to;
      const snap=reduceMotion||!old||v.big_jump||v.stale||metres(from,to)>1500;
      const path=old&&!snap?motionPath(from,old.to,to,v.anim):null;
      next.set(v.id,{from:snap?to:from,to,path,start:now,dur});
    }
    motion.current=next;
  },[live.vehicles,pollSeconds]);
  const chosenId=card?.kind==='vehicle'?card.id:null;
  useEffect(()=>{
    if(!ready)return;
    let frame=0,last=0,lastFollow=0;
    const draw=(t:number)=>{
      frame=requestAnimationFrame(draw);
      if(t-last<66)return;last=t;
      const filter=selected.length?new Set(selected):null,features:GeoJSON.Feature[]=[];
      for(const v of vehiclesRef.current){
        const m=motion.current.get(v.id);if(!m)continue;
        const cls=v.stale?'unknown':v.delay_class,isChosen=v.id===chosenId;
        const color=!v.stale&&cls==='unknown'?routeColor:delayColors[cls];
        if(!isChosen&&((filter&&!filter.has(v.route_id))||(filters.lowFloor&&!v.low_floor)||(filters.late&&!['small','significant','critical'].includes(cls))||(filters.critical&&cls!=='critical')))continue;
        const pos=position(m,t);
        const equipment=[v.air_conditioning?'Кондиционер':'',v.wifi?'Wi-Fi':''].filter(Boolean).join(' · ');
        if(isChosen&&follow===v.id&&t-lastFollow>1500){lastFollow=t;mapRef.current?.easeTo({center:pos,duration:1000});}
        features.push({type:'Feature',properties:{id:v.id,heading:v.heading??0,rank:isChosen?0:1,
          drop:['drop',color,v.stale?1:0,v.heading!=null?1:0,isChosen?1:0].join('|'),
          label:['lbl',v.route_number??'?',delayGlyph[cls],v.low_floor?1:0,cls==='small'?'#1d2229':'#fff'].join('|'),
          equipment:equipment?'pill|'+equipment+'|#233749':'',
          dev:['pill',(v.stale?'устарело':deviationText(v.delay,cls)),delayColors[cls]].join('|')},geometry:{type:'Point',coordinates:pos}});
      }
      source('vehicles')?.setData({type:'FeatureCollection',features});
    };
    frame=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(frame);
  },[ready,selected,filters.lowFloor,filters.late,filters.critical,chosenId,follow]);

  function fit(points:LngLat[]){const b=bounds(points);if(b&&mapRef.current)mapRef.current.fitBounds(b,{padding:{top:80,bottom:wide()?60:Math.round(innerHeight*0.45),left:wide()&&panel?420:40,right:wide()?420:40},maxZoom:16,duration:reduceMotion?0:600});}
  function focusRoute(id:string){
    setShowNearby(false);
    setSelection(s=>({routes:s.routes.includes(id)?s.routes:[...s.routes,id],lines:s.lines.includes(id)?s.lines:[...s.lines,id]}));
    const r=routeById.get(id);if(r)fit(r.directions.flatMap(d=>d.geometry));
  }
  const openStop=useCallback((id:string)=>{
    const s=catalog.data?.stops.find(x=>x.id===id);
    if(s&&mapRef.current)mapRef.current.easeTo({center:[s.lon,s.lat],zoom:Math.max(mapRef.current.getZoom(),16),duration:reduceMotion?0:600,
      padding:wide()?{top:0,left:panel?400:0,bottom:0,right:420}:{top:0,left:0,right:0,bottom:Math.round(innerHeight*0.45)}});
    setShowNearby(false);setFollow(null);setCard({kind:'stop',id});
  },[catalog.data,panel]);

  const opened=useRef(false);
  useEffect(()=>{
    if(link.stop&&card?.kind==='stop'&&card.id===link.stop&&ready&&catalog.data&&!opened.current){
      opened.current=true;openStop(link.stop);
    }
  },[link.stop,card,ready,catalog.data,openStop]);

  useEffect(()=>{
    const map=mapRef.current;
    if(!map||!ready||!fix)return;
    const dot=document.createElement('div');
    dot.className='user-location-dot';
    dot.setAttribute('aria-label','Ваша геопозиция');
    const marker=new maplibregl.Marker({element:dot}).setLngLat(fix.point).addTo(map);
    return ()=>{marker.remove();};
  },[fix,ready]);

  useEffect(()=>{
    if(!showNearby||!fix)return;
    if(nearby?.atStop)openStop(nearby.stop.id);
    else if(ready&&fix.manual){
      setFollow(null);
      mapRef.current?.easeTo({center:fix.point,duration:reduceMotion?0:600});
    }
  },[fix,nearby,showNearby,ready,openStop]);
  // A segment opened from the dashboard: zoom to it once the catalogue and the layer are ready.
  useEffect(()=>{if(card?.kind!=='segment'||!ready)return;const seg=allSegments.find(s=>s.route_id+'|'+s.direction+'|'+s.seq===card.id);if(seg)fit(seg.path);},[card?.kind==='segment'?card.id:'',ready,allSegments.length]);

  const counts=useMemo(()=>{const m=new Map<string,number>();for(const v of live.vehicles)if(!v.stale)m.set(v.route_id,(m.get(v.route_id)??0)+1);return m;},[live.vehicles]);
  const routesPanel=<RoutePanel routes={catalog.data?.routes??[]} selection={selection} setSelection={setSelection} filters={filters} setFilters={setFilters} counts={counts} onFocus={focusRoute}/>;
  const title=!card?'':card.kind==='vehicle'?'Автобус':card.kind==='stop'?'Остановка':card.kind==='segment'?'Участок маршрута':'Выбор маршрутов';
  const locationMessage=location.status==='pending'?'Определяем геопозицию…'
    :location.status==='error'?location.message
    :fix&&!catalog.data?(catalog.error?'Не удалось загрузить остановки.':'Загружаем остановки…')
    :fix&&!nearby?'В справочнике пока нет остановок с маршрутами.':'';
  return <div className="map-page">
    <div ref={host} className="live-map-canvas" aria-label="Карта движения автобусов"/>
    {wide()&&<aside className={'left-panel'+(panel?' open':'')} aria-label="Выбор маршрутов">
      <button className="left-toggle" aria-expanded={panel} onClick={()=>setPanel(!panel)}><span aria-hidden="true">☰</span> Выбор маршрутов <i aria-hidden="true">{panel?'⌃':'⌄'}</i></button>
      {panel&&<div className="left-body">{routesPanel}</div>}
    </aside>}
    <div className={'map-top'+(wide()&&panel?' shifted':'')}>
      <div onFocusCapture={()=>setShowNearby(false)}><Search catalog={catalog.data} onRoute={focusRoute} onStop={openStop}/></div>
      <div className="map-location">
        <button className="fab" disabled={location.status==='pending'} onClick={()=>{setShowNearby(true);locate(true);}}>
          <span aria-hidden="true">◎</span> Остановки рядом
        </button>
        {showNearby&&locationMessage&&<div className="location-message" role="status">{locationMessage}
          {fix&&catalog.error&&<button className="link" onClick={catalog.retry}>Повторить</button>}
        </div>}
        {showNearby&&nearby&&!nearby.atStop&&<button className="location-offer" onClick={()=>openStop(nearby.stop.id)}>
          <span>Ближайшая остановка · {nearby.distance<1000?fmt(Math.round(nearby.distance),0)+' м':fmt(nearby.distance/1000)+' км'}</span>
          <strong>{nearby.stop.name}</strong>
          {nearby.stop.description&&<span>{nearby.stop.description}</span>}
        </button>}
      </div>
    </div>
    <div className="map-status" role="status">
      {catalog.error?<span className="bad">Справочник: {catalog.error}</span>:!catalog.data?<span>Загрузка справочника…</span>:catalog.data.routes.length===0?<span className="bad">Справочник пуст: сборщик ещё не загрузил маршруты</span>:null}
      {live.error&&<span className="bad">{live.error}</span>}
      {filters.losses&&<span className="loss-status">Потери времени: {periods.find(p=>p[0]===period)?.[1]}{losses.error?<b className="bad"> · {losses.error}</b>:losses.data&&!losses.data.segments.length?' · наблюдений пока нет':''}</span>}
      {mapError&&<span className="bad">{mapError}</span>}
    </div>
    <div className="map-fabs">
      <details className="fab-menu"><summary className="fab" title="Слои и легенда">◫<span>Слои</span></summary>
        <div className="layer-box">
          <label><input type="checkbox" checked={filters.losses} onChange={e=>setFilters({...filters,losses:e.target.checked})}/>Потери времени</label>
          {filters.losses&&<div className="seg" role="radiogroup" aria-label="Период потерь">{periods.map(([k,n])=><button key={k} role="radio" aria-checked={period===k} onClick={()=>setPeriod(k)}>{n}</button>)}</div>}
          <label><input type="checkbox" checked={filters.lines} onChange={e=>setFilters({...filters,lines:e.target.checked})}/>Линии маршрутов</label>
          <label><input type="checkbox" checked={filters.stops} onChange={e=>setFilters({...filters,stops:e.target.checked})}/>Остановки</label>
          <Legend showLoss={filters.losses}/>
        </div>
      </details>
    </div>
    {!wide()&&!card&&<button className="routes-pill" onClick={()=>{setShowNearby(false);setCard({kind:'routes'});}}><span aria-hidden="true">☰</span> Выбор маршрутов{selected.length?' · '+selected.length:''}</button>}
    {card&&<Sheet key={card.kind+('id' in card?card.id:'')} title={title} onClose={()=>{setCard(null);setFollow(null);}}>
      {card.kind==='vehicle'&&<VehicleCard id={card.id} settings={settings} onStop={openStop} following={follow===card.id}
        onFollow={on=>setFollow(on?card.id:null)} onAnalytics={onAnalytics}/>}
      {card.kind==='stop'&&<StopCard id={card.id} settings={settings} onAnalytics={onAnalytics} onVehicle={id=>setCard({kind:'vehicle',id})}/>}
      {card.kind==='segment'&&<SegmentCard id={card.id} loss={lossByKey.get(card.id)} period={periods.find(p=>p[0]===period)?.[1]??period} minObservations={losses.data?.min_observations??3} onAnalytics={onAnalytics}/>}
      {card.kind==='routes'&&routesPanel}
    </Sheet>}
  </div>;
}

function position(m:Motion,now:number):LngLat{
  const t=Math.min(1,(now-m.start)/m.dur);
  if(m.path)return along(m.path,t);
  return [m.from[0]+(m.to[0]-m.from[0])*t,m.from[1]+(m.to[1]-m.from[1])*t];
}
