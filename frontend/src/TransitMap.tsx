import {useEffect,useRef,useState} from 'react';
import maplibregl, {type StyleSpecification} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {zoneColor,type Stop,type Vehicle} from './types';
import {ring,type Zone} from './zones';

const defaultStyle:StyleSpecification={
  version:8,sources:{osm:{type:'raster',tiles:['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],tileSize:256,maxzoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}},
  layers:[{id:'ground',type:'background',paint:{'background-color':'#e4eae0'}},{id:'streets',type:'raster',source:'osm',paint:{'raster-saturation':-0.6,'raster-opacity':0.74}}]
};
export function TransitMap({zones,stops,selected,choose,vehicles}:{zones:Zone[];stops:Stop[];selected:string;choose:(key:string)=>void;vehicles:Vehicle[]}){
  const host=useRef<HTMLDivElement>(null),current=useRef<maplibregl.Map|null>(null);
  const chooseRef=useRef(choose);
  chooseRef.current=choose;
  const [ready,setReady]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{
    if(!host.current)return;
    let map:maplibregl.Map;
    try {
      map=new maplibregl.Map({container:host.current,style:import.meta.env.VITE_MAP_STYLE_URL||defaultStyle,center:[73.4,61.25],zoom:12});
    }catch{setNotice('Карта недоступна в этом браузере. Выберите зону в списке ниже.');return;}
    current.current=map;
    map.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
    map.on('error',()=>setNotice('Не удалось загрузить часть карты. Данные доступны в таблице.'));
    map.on('style.load',()=>setReady(true));
    return ()=>{map.remove();current.current=null;};
  },[]);
  const boundsKey=stops.map(s=>s.lon+','+s.lat).join('|');
  useEffect(()=>{
    const map=current.current;if(!ready||!map||!stops.length)return;
    const bounds=new maplibregl.LngLatBounds();
    for(const stop of stops)bounds.extend([stop.lon,stop.lat]);
    map.fitBounds(bounds,{padding:52,maxZoom:14,duration:0});
  },[ready,boundsKey]);
  useEffect(()=>{
    const map=current.current;if(!map||!ready)return;
    const features:GeoJSON.FeatureCollection={type:'FeatureCollection',features:zones.map(z=>({type:'Feature',geometry:{type:'Polygon',coordinates:[ring(z)]},properties:{key:z.key,selected:z.key===selected,color:zoneColor(z.count,z.avg)}}))};
    const route:GeoJSON.FeatureCollection={type:'FeatureCollection',features:stops.length<2?[]:[{type:'Feature',geometry:{type:'LineString',coordinates:stops.map(s=>[s.lon,s.lat])},properties:{}}]};
    function update(id:string,data:GeoJSON.FeatureCollection){
      const source=map!.getSource(id) as maplibregl.GeoJSONSource|undefined;
      if(source)source.setData(data);else map!.addSource(id,{type:'geojson',data});
    }
    update('reis-zones',features);update('reis-route',route);
    if(!map.getLayer('reis-zone-fill')){
      map.addLayer({id:'reis-zone-fill',type:'fill',source:'reis-zones',paint:{'fill-color':['get','color'],'fill-opacity':0.55}});
      map.addLayer({id:'reis-zone-edge',type:'line',source:'reis-zones',paint:{'line-color':['case',['get','selected'],'#173e32',['get','color']],'line-width':['case',['get','selected'],3,1.2]}});
      map.addLayer({id:'reis-route',type:'line',source:'reis-route',paint:{'line-color':'#324d49','line-width':2.5,'line-dasharray':[2,2]}});
      map.on('click','reis-zone-fill',e=>{const key=e.features?.[0]?.properties.key;if(key)chooseRef.current(key);});
      map.on('mouseenter','reis-zone-fill',()=>{map.getCanvas().style.cursor='pointer';});
      map.on('mouseleave','reis-zone-fill',()=>{map.getCanvas().style.cursor='';});
    }
  },[ready,zones,selected,stops]);
  useEffect(()=>{
    if(!ready||!current.current)return;
    const markers=vehicles.map(v=>{
      const el=document.createElement('button');el.className='vehicle';el.textContent='▰';
      el.setAttribute('aria-label','Автобус '+v.id);el.dataset.stale=String(v.stale);
      const when=new Date(v.observed_at).toLocaleTimeString('ru',{timeZone:'Asia/Yekaterinburg'});
      return new maplibregl.Marker({element:el}).setLngLat([v.lon,v.lat]).setPopup(new maplibregl.Popup().setText('Автобус '+v.id+' · сигнал '+when+(v.stale?' · устарел':''))).addTo(current.current!);
    });return ()=>markers.forEach(m=>m.remove());
  },[ready,vehicles]);
  return <div className="map-wrap"><div ref={host} className="map"/>{notice&&<span className="map-notice" role="status">{notice}</span>}</div>;
}
