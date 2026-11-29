import {useEffect,useMemo,useRef,useState} from 'react';
import maplibregl,{type GeoJSONSource,type StyleSpecification} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {Catalog,Settings,Vehicle} from '../shared/types';
import {delayColors,delayGlyph,deviationText,liveRouteColor as routeColor,lossColors,shortMinutes,textOn,type LossLevel} from '../shared/delay';
import {useLiveVehicles} from './useLiveVehicles';
import {useApi} from '../shared/useApi';
import {bounds,metres,type LngLat} from './geo';
import {createMotion,isPositionJitter,sampleMotion,type Motion} from './motion';
import {drop,label,pill} from './markers';
import {midpoint,segments} from './traffic';
import {Search} from './components/Search';
import {Sheet} from './components/Sheet';
import {VehicleCard} from './cards/VehicleCard';
import {StopCard} from './cards/StopCard';
import {SegmentCard,type Loss} from './cards/SegmentCard';
import {RoutePanel,type Filters,type RouteSelection} from './components/RoutePanel';
import {Legend} from './components/Legend';

// Base map of the city transport portal: the same Smart Transport tile server (512 px retina tiles,
// open CORS). VITE_MAP_TILES switches to another raster source, e.g. https://tile.openstreetmap.org/{z}/{x}/{y}.png
const tiles=import.meta.env.VITE_MAP_TILES||'https://maps.bus62.ru/getTile.php?z={z}&x={x}&y={y}&e=@2x.png';
const style:StyleSpecification={version:8,
  sources:{base:{type:'raster',tiles:[tiles],tileSize:256,maxzoom:19,attribution:import.meta.env.VITE_MAP_ATTRIBUTION||'Карта © «Умный транспорт», данные © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}},
  layers:[{id:'base',type:'raster',source:'base'}]};
const SURGUT:LngLat=[73.396,61.254];
const NEARBY_STOP_RADIUS=800;
const NEARBY_STOP_LIMIT=5;
const FALLBACK_STOP_RADIUS=2000;
const MAX_LOCATION_ERROR_METRES=200;
const LOCATION_TIMEOUT_MS=15000;
const empty:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[]};
export type Card={kind:'vehicle'|'stop'|'segment';id:string}|{kind:'routes'}|null;
export type MapLink={routes?:string[];routeLines?:string[];stop?:string;vehicle?:string;segment?:string};
const reduceMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
const wide=()=>innerWidth>=760;
const periods:[string,string][]=[['15m','15 мин'],['1h','Час'],['today','Сегодня'],['7d','7 дней']];

export function MapView({link,onLink,onAnalytics}:{link:MapLink;onLink:(l:MapLink)=>void;onAnalytics:(query:string)=>void}){
  const catalog=useApi<Catalog>('catalog');
  const settings=useApi<Settings>('config').data??null;
  const pollSeconds=settings?.poll_seconds??5;
  const live=useLiveVehicles(pollSeconds);
  const host=useRef<HTMLDivElement>(null),mapRef=useRef<maplibregl.Map|null>(null);
  const [ready,setReady]=useState(false),[mapError,setMapError]=useState('');
  const [location,setLocation]=useState<LngLat|null>(null);
  const [locationError,setLocationError]=useState('');
  const [locating,setLocating]=useState(false);
  const [choosingLocation,setChoosingLocation]=useState(false);
  const choosingLocationRef=useRef(false);
  const [selection,setSelection]=useState<RouteSelection>(()=>({
    routes:link.routes??[],
    lines:link.routeLines?.filter(id=>link.routes?.includes(id))??link.routes??[],
  }));
  const {routes:selected,lines:routeLines}=selection;
  const [filters,setFilters]=useState<Filters>({lowFloor:false,late:false,critical:false,stops:true,lines:true,losses:true});
  const layersRef=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    const close=(e:PointerEvent)=>{
      const details=layersRef.current;
      if(details?.open&&!details.contains(e.target as Node))details.open=false;
    };
    addEventListener('pointerdown',close);
    return ()=>removeEventListener('pointerdown',close);
  },[]);
  const [period,setPeriod]=useState('1h');
  const [panel,setPanel]=useState(wide());
  const [card,setCard]=useState<Card>(link.vehicle?{kind:'vehicle',id:link.vehicle}:link.segment?{kind:'segment',id:link.segment}:null);
  const [follow,setFollow]=useState<string|null>(null);
  const losses=useApi<{segments:Loss[];min_observations:number}>(filters.losses?'analytics/losses?period='+period:null,period==='15m'||period==='1h'?60000:300000);
  const motion=useRef(new Map<string,Motion>()),vehiclesRef=useRef<Vehicle[]>([]);
  const routeById=useMemo(()=>new Map(catalog.data?.routes.map(r=>[r.id,r])??[]),[catalog.data]);
  const nearbyStops=useMemo(()=>{
    if(!location||!catalog.data)return [];
    const candidates=catalog.data.stops
      .map(stop=>({stop,distance:metres(location,[stop.lon,stop.lat])}))
      .filter(s=>s.distance<=FALLBACK_STOP_RADIUS)
      .sort((a,b)=>a.distance-b.distance);
    const nearby=candidates.filter(s=>s.distance<=NEARBY_STOP_RADIUS).slice(0,NEARBY_STOP_LIMIT);
    return nearby.length?nearby:candidates.slice(0,1);
  },[location,catalog.data]);
  const nearbyStopIds=useMemo(()=>new Set(nearbyStops.map(({stop})=>stop.id)),[nearbyStops]);
  const allSegments=useMemo(()=>{const stops=new Map(catalog.data?.stops.map(s=>[s.id,s])??[]);return catalog.data?.routes.flatMap(r=>segments(r,stops))??[];},[catalog.data]);
  const lossByKey=useMemo(()=>new Map((losses.data?.segments??[]).map(s=>[s.route_id+'|'+s.direction+'|'+s.seq,s])),[losses.data]);

  // Keep the URL in sync: selected routes, open stop / bus / segment (direct links, back/forward).
  useEffect(()=>{onLink({routes:selected,routeLines,stop:card?.kind==='stop'?card.id:undefined,vehicle:card?.kind==='vehicle'?card.id:undefined,segment:card?.kind==='segment'?card.id:undefined});},[selection,card]);

  function chooseLocation(active:boolean){
    choosingLocationRef.current=active;
    setChoosingLocation(active);
    const canvas=mapRef.current?.getCanvas();
    if(canvas)canvas.style.cursor=active?'crosshair':'';
    if(active)setFollow(null);
  }

  useEffect(()=>{
    if(!host.current)return;
    let map:maplibregl.Map;
    try{map=new maplibregl.Map({container:host.current,style,center:SURGUT,zoom:wide()?14:13.5,attributionControl:{compact:true},dragRotate:false,pitchWithRotate:false});}
    catch{setMapError('Карта не поддерживается этим браузером (нужен WebGL).');return;}
    mapRef.current=map;
    map.touchZoomRotate.disableRotation();
    // Zoom and geolocation on the right edge, vertically centred, like on the city portal.
    map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
    const locationControl=document.createElement('div');
    locationControl.className='maplibregl-ctrl maplibregl-ctrl-group';
    const locateButton=document.createElement('button');
    locateButton.type='button';
    locateButton.className='maplibregl-ctrl-geolocate';
    locateButton.title='Моё местоположение';
    locateButton.setAttribute('aria-label',locateButton.title);
    const locateIcon=document.createElement('span');
    locateIcon.className='maplibregl-ctrl-icon';
    locateIcon.setAttribute('aria-hidden','true');
    locateButton.append(locateIcon);
    locationControl.append(locateButton);
    const locationDot=document.createElement('div');
    locationDot.className='maplibregl-user-location-dot';
    const locationMarker=new maplibregl.Marker({element:locationDot});
    function showLocation(point:LngLat){
      setFollow(null);
      setCard(null);
      setLocationError('');
      setLocation(point);
      setFilters(current=>current.stops?current:{...current,stops:true});
      locationMarker.setLngLat(point).addTo(map);
    }
    let stopLocating:(()=>void)|undefined;
    locateButton.onclick=()=>{
      chooseLocation(false);
      if(!window.isSecureContext){setLocationError('Геопозиция доступна через HTTPS или на localhost.');return;}
      const geolocation=navigator.geolocation;
      if(!geolocation){setLocationError('Браузер не поддерживает определение геопозиции.');return;}
      locateButton.disabled=true;
      setLocationError('');
      setLocating(true);
      let finished=false,bestAccuracy=Infinity;
      const finish=(message='')=>{
        stopLocating?.();
        locateButton.disabled=false;
        setLocating(false);
        setLocationError(message);
      };
      const timer=setTimeout(()=>finish(Number.isFinite(bestAccuracy)
        ?`Не удалось уточнить геопозицию (погрешность ±${Math.round(bestAccuracy)} м).`
        :'Не удалось определить местоположение.'),LOCATION_TIMEOUT_MS);
      const watch=geolocation.watchPosition(({coords:{longitude,latitude,accuracy}})=>{
        if(finished)return;
        if(!Number.isFinite(accuracy)||accuracy<0||!Number.isFinite(longitude)||!Number.isFinite(latitude))return;
        bestAccuracy=Math.min(bestAccuracy,accuracy);
        if(accuracy>MAX_LOCATION_ERROR_METRES)return;
        finish();
        showLocation([longitude,latitude]);
      },error=>{
        if(!finished&&error.code===1)finish('Разрешите доступ к геопозиции в браузере и в настройках устройства.');
      },{enableHighAccuracy:true,maximumAge:0,timeout:LOCATION_TIMEOUT_MS});
      stopLocating=()=>{
        finished=true;
        clearTimeout(timer);
        geolocation.clearWatch(watch);
        stopLocating=undefined;
      };
    };
    map.addControl({onAdd:()=>locationControl,onRemove:()=>locationControl.remove()},'top-right');
    map.on('click',e=>{
      if(!choosingLocationRef.current)return;
      e.preventDefault();
      chooseLocation(false);
      showLocation([e.lngLat.lng,e.lngLat.lat]);
    });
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
      const stopPriority:maplibregl.ExpressionSpecification=['get','priority'];
      map.addLayer({id:'stops',type:'circle',source:'stops',filter:['any',['>',stopPriority,0],['>=',['zoom'],12]],
        layout:{'circle-sort-key':stopPriority},
        paint:{
          'circle-radius':['interpolate',['linear'],['zoom'],12,['case',['==',stopPriority,1],4,2.5],14,['case',['==',stopPriority,1],6,5],17,8],
          'circle-color':['case',['==',stopPriority,1],'#2046aa','#536783'],
          'circle-stroke-color':'#fff','circle-stroke-width':1.5,
        }});
      const size:maplibregl.ExpressionSpecification=['interpolate',['linear'],['zoom'],10,0.7,15,1];
      map.addLayer({id:'veh-drop',type:'symbol',source:'vehicles',layout:{'icon-image':['get','drop'],'icon-rotate':['get','heading'],'icon-rotation-alignment':'map','icon-allow-overlap':true,'icon-ignore-placement':true,'icon-size':size,'symbol-sort-key':['get','drawRank']}});
      map.addLayer({id:'veh-label',type:'symbol',source:'vehicles',layout:{'icon-image':['get','label'],'icon-allow-overlap':true,'icon-ignore-placement':true,'icon-size':size,'symbol-sort-key':['get','drawRank']}});
      // Deviation pills under the buses; at low zoom they hide on collision, the selected bus wins.
      map.addLayer({id:'veh-dev',type:'symbol',source:'vehicles',minzoom:12.5,
        filter:['!=',['get','dev'],''],layout:{'icon-image':['get','dev'],'icon-anchor':'top','icon-offset':[0,15],'icon-allow-overlap':false,'icon-padding':1,'symbol-sort-key':['get','rank']}});
      map.addLayer({id:'veh-equipment',type:'symbol',source:'vehicles',minzoom:15,
        filter:['!=',['get','equipment'],''],layout:{'icon-image':['get','equipment'],'icon-anchor':'bottom',
          'icon-offset':[0,-18],'icon-allow-overlap':false,'icon-padding':2,'symbol-sort-key':['get','rank']}});
      map.addLayer({id:'nearby-stops',type:'circle',source:'stops',filter:['==',['get','nearby'],true],
        paint:{'circle-radius':9,'circle-color':'#ffcb45','circle-stroke-color':'#583a00','circle-stroke-width':2.5}});
      const hit=(layer:string,kind:'vehicle'|'stop'|'segment')=>{
        map.on('click',layer,e=>{if(e.defaultPrevented)return;const id=e.features?.[0]?.properties?.id;if(id){e.preventDefault();setCard({kind,id:String(id)});if(kind!=='vehicle')setFollow(null);}});
        map.on('mouseenter',layer,()=>{if(!choosingLocationRef.current)map.getCanvas().style.cursor='pointer';});
        map.on('mouseleave',layer,()=>{if(!choosingLocationRef.current)map.getCanvas().style.cursor='';});
      };
      hit('nearby-stops','stop');hit('veh-drop','vehicle');hit('veh-label','vehicle');hit('veh-equipment','vehicle');hit('stops','stop');hit('losses','segment');
      setReady(true);
    });
    return ()=>{stopLocating?.();locationMarker.remove();map.remove();mapRef.current=null;};
  },[]);
  const source=(id:string)=>mapRef.current?.getSource(id) as GeoJSONSource|undefined;

  useEffect(()=>{
    const map=mapRef.current;
    if(!map||!ready||!location)return;
    const points:LngLat[]=[location,...nearbyStops.map(({stop}):LngLat=>[stop.lon,stop.lat])];
    const area=bounds(points);
    if(!area)return;
    const container=map.getContainer();
    const panelWidth=container.parentElement?.querySelector('.left-panel.open')?.clientWidth??0;
    const vertical=Math.min(72,container.clientHeight/4);
    map.fitBounds(area,{padding:{top:vertical,right:65,bottom:vertical,left:panelWidth?panelWidth+32:25},
      maxZoom:16,duration:reduceMotion?0:500});
  },[ready,location,nearbyStops]);

  const opened=useRef(false);
  useEffect(()=>{if(link.stop&&ready&&catalog.data&&!opened.current){opened.current=true;openStop(link.stop);}},[link.stop,ready,catalog.data]);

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
    source('stops')?.setData({type:'FeatureCollection',features:filters.stops?(catalog.data?.stops??[]).map(s=>({
      type:'Feature',properties:{id:s.id,priority:onRoute.has(s.id)?1:0,nearby:nearbyStopIds.has(s.id)},geometry:{type:'Point',coordinates:[s.lon,s.lat]},
    })):[]});
  },[ready,routeLines,busRoute,busDirection,busColor,routeById,catalog.data,filters.lines,filters.stops,nearbyStopIds]);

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

  // Continue from the rendered position. A fix after a GPS outage starts a new track.
  useEffect(()=>{
    const previous=new Map(vehiclesRef.current.map(v=>[v.id,v]));
    vehiclesRef.current=live.vehicles;
    const now=performance.now(),next=new Map<string,Motion>();
    for(const v of live.vehicles){
      const to:LngLat=[v.lon,v.lat],old=motion.current.get(v.id),last=previous.get(v.id);
      const sameRoute=last?.route_id===v.route_id&&last.direction===v.direction;
      if(old&&last&&sameRoute&&last.stale===v.stale){
        const sameFix=last.nav_time===v.nav_time;
        if(sameFix||(!v.big_jump&&isPositionJitter(old.to,to,last.speed,v.speed))){
          next.set(v.id,old);
          continue;
        }
      }
      const elapsed=last?Date.parse(v.nav_time)-Date.parse(last.nav_time):0;
      const snap=reduceMotion||!old||v.big_jump||v.stale||last?.stale||!sameRoute||
        elapsed>(settings?.stale_seconds??120)*1000||metres(old.to,to)>1500;
      const route=routeById.get(v.route_id)?.directions.find(d=>d.direction===v.direction)?.geometry;
      next.set(v.id,createMotion(old,to,v.heading,now,elapsed>0?elapsed:pollSeconds*1000,v.anim,route,snap));
    }
    motion.current=next;
  },[live.vehicles,pollSeconds,routeById,settings?.stale_seconds]);
  const chosenId=card?.kind==='vehicle'?card.id:null;
  useEffect(()=>{
    if(!ready)return;
    let frame=0,last=0,lastFollow=0,wasMoving=false;
    let lastVehicles:Vehicle[]|undefined;
    let followedPosition:LngLat|undefined;
    const selectedRoutes=selected.length?new Set(selected):null;
    const draw=(t:number)=>{
      frame=requestAnimationFrame(draw);
      if(t-last<33)return;last=t;
      const features:GeoJSON.Feature[]=[];
      const newSnapshot=lastVehicles!==vehiclesRef.current;
      if(!newSnapshot&&!wasMoving&&!follow)return;
      lastVehicles=vehiclesRef.current;
      let moving=false;
      for(const v of vehiclesRef.current){
        const m=motion.current.get(v.id);if(!m)continue;
        const cls=v.stale?'unknown':v.delay_class,isChosen=v.id===chosenId;
        const color=cls==='unknown'?routeColor:delayColors[cls];
        if(!isChosen&&((selectedRoutes&&!selectedRoutes.has(v.route_id))||(filters.lowFloor&&!v.low_floor)||(filters.late&&!['small','significant','critical'].includes(cls))||(filters.critical&&cls!=='critical')))continue;
        const sample=sampleMotion(m,t),pos=sample.point,heading=v.stale?null:sample.heading;
        if(t<m.start+m.duration)moving=true;
        const equipment=[v.air_conditioning?'Кондиционер':'',v.wifi?'Wi-Fi':''].filter(Boolean).join(' · ');
        if(isChosen&&follow===v.id&&t-lastFollow>1500&&(!followedPosition||metres(followedPosition,pos)>2)){
          followedPosition=pos;lastFollow=t;mapRef.current?.easeTo({center:pos,duration:reduceMotion?0:1000});
        }
        features.push({type:'Feature',properties:{id:v.id,heading:heading??0,rank:isChosen?0:1,drawRank:isChosen?2:v.stale?0:1,
          drop:['drop',color,v.stale?1:0,heading!=null?1:0,isChosen?1:0].join('|'),
          label:['lbl',v.route_number??'?',v.stale?'':delayGlyph[cls],v.low_floor?1:0,textOn(color)].join('|'),
          equipment:equipment&&!v.stale?'pill|'+equipment+'|#233749':'',
          dev:v.stale?'':['pill',deviationText(v.delay,cls),color].join('|')},geometry:{type:'Point',coordinates:pos}});
      }
      if(newSnapshot||wasMoving||moving)source('vehicles')?.setData({type:'FeatureCollection',features});
      wasMoving=moving;
    };
    frame=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(frame);
  },[ready,selected,filters.lowFloor,filters.late,filters.critical,chosenId,follow]);

  function fit(points:LngLat[]){const b=bounds(points);if(b&&mapRef.current)mapRef.current.fitBounds(b,{padding:{top:80,bottom:wide()?60:Math.round(innerHeight*0.45),left:wide()&&panel?420:40,right:wide()?420:40},maxZoom:16,duration:reduceMotion?0:600});}
  function focusRoute(id:string){
    setSelection(s=>({routes:s.routes.includes(id)?s.routes:[...s.routes,id],lines:s.lines.includes(id)?s.lines:[...s.lines,id]}));
    const r=routeById.get(id);if(r)fit(r.directions.flatMap(d=>d.geometry));
  }
  function openStop(id:string){
    const s=catalog.data?.stops.find(x=>x.id===id);
    if(s&&mapRef.current)mapRef.current.easeTo({center:[s.lon,s.lat],zoom:Math.max(mapRef.current.getZoom(),16),duration:reduceMotion?0:600,
      padding:wide()?{top:0,left:panel?400:0,bottom:0,right:420}:{top:0,left:0,right:0,bottom:Math.round(innerHeight*0.45)}});
    setFollow(null);setCard({kind:'stop',id});
  }
  // A segment opened from the dashboard: zoom to it once the catalogue and the layer are ready.
  useEffect(()=>{if(card?.kind!=='segment'||!ready)return;const seg=allSegments.find(s=>s.route_id+'|'+s.direction+'|'+s.seq===card.id);if(seg)fit(seg.path);},[card?.kind==='segment'?card.id:'',ready,allSegments.length]);

  const counts=useMemo(()=>{const m=new Map<string,number>();for(const v of live.vehicles)if(!v.stale)m.set(v.route_id,(m.get(v.route_id)??0)+1);return m;},[live.vehicles]);
  const routesPanel=<RoutePanel routes={catalog.data?.routes??[]} selection={selection} setSelection={setSelection} filters={filters} setFilters={setFilters} counts={counts} onFocus={focusRoute}/>;
  const title=!card?'':card.kind==='vehicle'?'Автобус':card.kind==='stop'?'Остановка':card.kind==='segment'?'Участок маршрута':'Выбор маршрутов';
  return <div className="map-page">
    <div ref={host} className="live-map-canvas" aria-label="Карта движения автобусов"/>
    {wide()&&<aside className={'left-panel'+(panel?' open':'')} aria-label="Выбор маршрутов">
      <button className="left-toggle" aria-expanded={panel} onClick={()=>setPanel(!panel)}><span aria-hidden="true">☰</span> Выбор маршрутов <i aria-hidden="true">{panel?'⌃':'⌄'}</i></button>
      {panel&&<div className="left-body">{routesPanel}</div>}
    </aside>}
    <div className={'map-top'+(wide()&&panel?' shifted':'')}><Search catalog={catalog.data} onRoute={focusRoute} onStop={openStop}/></div>
    <div className="map-status" role="status">
      {catalog.error?<span className="bad">Справочник: {catalog.error}</span>:!catalog.data?<span>Загрузка справочника…</span>:catalog.data.routes.length===0?<span className="bad">Справочник пуст: сборщик ещё не загрузил маршруты</span>:null}
      {live.error&&<span className="bad">{live.error}</span>}
      {mapError&&<span className="bad">{mapError}</span>}
      {locating&&<span>Определяем местоположение…</span>}
      {choosingLocation?<span>Нажмите на своё место на карте. <button type="button" className="link" onClick={()=>chooseLocation(false)}>Отмена</button></span>:
        !locating&&(locationError||location)&&<span>
          {locationError||(catalog.data&&filters.stops&&(nearbyStops.length
            ?`Ближайшая остановка: ${nearbyStops[0].stop.name}, ${Math.round(nearbyStops[0].distance)} м`
            :`В радиусе ${FALLBACK_STOP_RADIUS/1000} км остановок нет`))}
          {' '}<button type="button" className="link" onClick={()=>chooseLocation(true)}>Указать место на карте</button>
        </span>}
    </div>
    <div className="map-fabs">
      <details className="fab-menu" ref={layersRef}><summary className="fab" aria-label="Слои карты" title="Слои и легенда">◫<span>Слои</span></summary>
        <div className="layer-box">
          <label><input type="checkbox" checked={filters.losses} onChange={e=>setFilters({...filters,losses:e.target.checked})}/>Потери времени</label>
          {filters.losses&&<div className="seg" role="radiogroup" aria-label="Период потерь">{periods.map(([k,n])=><button key={k} role="radio" aria-checked={period===k} onClick={()=>setPeriod(k)}>{n}</button>)}</div>}
          <label><input type="checkbox" checked={filters.lines} onChange={e=>setFilters({...filters,lines:e.target.checked})}/>Линии маршрутов</label>
          <label><input type="checkbox" checked={filters.stops} onChange={e=>setFilters({...filters,stops:e.target.checked})}/>Остановки</label>
          {filters.losses&&losses.error&&<p className="muted small bad" role="alert">Не удалось загрузить потери времени. <button className="link" onClick={losses.retry}>Повторить</button></p>}
          <Legend showLoss={filters.losses}/>
        </div>
      </details>
    </div>
    {!wide()&&!card&&<button className="routes-pill" onClick={()=>setCard({kind:'routes'})}><span aria-hidden="true">☰</span> Выбор маршрутов{selected.length?' · '+selected.length:''}</button>}
    {card&&<Sheet key={card.kind+('id' in card?card.id:'')} title={title} onClose={()=>{setCard(null);setFollow(null);}}>
      {card.kind==='vehicle'&&<VehicleCard id={card.id} settings={settings} onStop={openStop} following={follow===card.id}
        onFollow={on=>setFollow(on?card.id:null)} onAnalytics={onAnalytics}/>}
      {card.kind==='stop'&&<StopCard id={card.id} settings={settings} onAnalytics={onAnalytics} onVehicle={id=>setCard({kind:'vehicle',id})}/>}
      {card.kind==='segment'&&<SegmentCard id={card.id} loss={lossByKey.get(card.id)} period={periods.find(p=>p[0]===period)?.[1]??period} minObservations={losses.data?.min_observations??3} onAnalytics={onAnalytics}/>}
      {card.kind==='routes'&&routesPanel}
    </Sheet>}
  </div>;
}
