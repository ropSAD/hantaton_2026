import {useEffect,useMemo,useRef,useState} from 'react';
import maplibregl,{type GeoJSONSource,type StyleSpecification} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type {Catalog} from '../shared/types';
import {fmt} from '../shared/types';
import {segments} from '../map/traffic';
import {bounds,type LngLat} from '../map/geo';
// Design 1 map panel: where buses lose time, coloured by the median loss per stop-to-stop segment.
type Loss={route_id:string;route_number:string;direction:number;seq:number;from_name:string;to_name:string;median_loss:number|null;observations:number;low_sample:boolean};
const colors:[number,string,string][]=[[60,'#4cbb6c','до 1 мин'],[180,'#e3c200','1–3'],[300,'#f08a24','3–5'],[Infinity,'#d63b2f','больше 5 мин']];
const colorOf=(s:number)=>(colors.find(c=>s<c[0])??colors[3])[1];
const tiles=import.meta.env.VITE_MAP_TILES||'https://maps.bus62.ru/getTile.php?z={z}&x={x}&y={y}&e=@2x.png';
const style:StyleSpecification={version:8,sources:{t:{type:'raster',tiles:[tiles],tileSize:256,attribution:'Карта © «Умный транспорт»'}},
  layers:[{id:'t',type:'raster',source:'t',paint:{'raster-saturation':-0.85,'raster-brightness-min':0.18}}]};
export default function LossMap({catalog,losses,loading,error,retry,defaultPeriod,onMap}:{
  catalog?:Catalog;losses?:Loss[];loading:boolean;error?:string;retry:()=>void;defaultPeriod:boolean;onMap:(q:string)=>void;
}){
  const host=useRef<HTMLDivElement>(null),map=useRef<maplibregl.Map|null>(null),ready=useRef(false);
  const [mapUnavailable,setMapUnavailable]=useState(false);
  const segs=useMemo(()=>{const stops=new Map(catalog?.stops.map(s=>[s.id,s])??[]);return catalog?.routes.flatMap(r=>segments(r,stops))??[];},[catalog]);
  const ok=(losses??[]).filter(l=>!l.low_sample&&l.median_loss!=null);
  const top=[...ok].sort((a,b)=>(b.median_loss??0)-(a.median_loss??0)).slice(0,3);
  const showMap=!!catalog&&ok.length>0&&!mapUnavailable;
  useEffect(()=>{
    if(!showMap||!host.current)return;
    let m:maplibregl.Map;
    try{m=new maplibregl.Map({container:host.current,style,center:[73.396,61.254],zoom:12.3,attributionControl:{compact:true},dragRotate:false});}
    catch{setMapUnavailable(true);return;}
    map.current=m;m.scrollZoom.disable();
    m.once('style.load',()=>{m.addSource('l',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
      m.addLayer({id:'cs',type:'line',source:'l',layout:{'line-cap':'round','line-join':'round'},paint:{'line-color':'#fff','line-width':7}});
      m.addLayer({id:'l',type:'line',source:'l',layout:{'line-cap':'round','line-join':'round','line-sort-key':['get','rank']},paint:{'line-color':['get','c'],'line-width':4}});
      ready.current=true;m.fire('data-ready');});
    return ()=>{m.remove();map.current=null;ready.current=false;};
  },[showMap]);
  useEffect(()=>{
    const m=map.current;if(!m)return;
    const draw=()=>{const by=new Map(ok.map(l=>[l.route_id+'|'+l.direction+'|'+l.seq,l]));const pts:LngLat[]=[];
      const features=segs.flatMap(s=>{const l=by.get(s.route_id+'|'+s.direction+'|'+s.seq);if(!l)return [];pts.push(...s.path);
        return [{type:'Feature' as const,properties:{c:colorOf(l.median_loss!),rank:l.median_loss},geometry:{type:'LineString' as const,coordinates:s.path}}];});
      (m.getSource('l') as GeoJSONSource|undefined)?.setData({type:'FeatureCollection',features});
      const b=bounds(pts);if(b)m.fitBounds(b,{padding:32,maxZoom:14,duration:0});};
    if(ready.current)draw();else m.once('data-ready' as 'load',draw);
    return ()=>{m.off('data-ready' as 'load',draw);};
  },[showMap,segs,losses]);
  return <div className="d1-map">
    <h2>Потери времени между остановками</h2>
    {defaultPeriod&&<p className="sub">Последние 7 дней</p>}
    {showMap&&<>
      <div ref={host} className="d1-map-canvas"/>
      <div className="d1-legend">{colors.map(c=><span key={c[2]}><i style={{background:c[1],height:5}}/>{c[2]}</span>)}</div>
    </>}
    {mapUnavailable&&<p className="sub">Карта недоступна в этом браузере.</p>}
    <div className="d1-map-bottom">
      {top.length?<table className="d1-loss"><thead><tr><th>Маршрут и перегон</th><th>Потеря времени</th></tr></thead><tbody>
        {top.map(l=><tr key={l.route_id+l.direction+l.seq}><td><span className="d1-rn">{l.route_number}</span>{l.from_name} → {l.to_name}</td>
          <td><button className="d1-chip" style={{background:colorOf(l.median_loss!)+'33',color:'#16161a'}} aria-label={'Открыть на карте: '+l.from_name+' → '+l.to_name+', +'+fmt(l.median_loss!/60,1)+' мин'} onClick={()=>onMap(new URLSearchParams({routes:l.route_id,segment:l.route_id+'|'+l.direction+'|'+l.seq}).toString())}>+{fmt(l.median_loss!/60,1)} мин</button></td></tr>)}
      </tbody></table>:error?<p className="sub" role="alert">Не удалось загрузить участки. <button className="link" onClick={retry}>Повторить</button></p>:
        loading?<p className="sub" role="status">Загрузка участков…</p>:<p className="sub">Нет участков с достаточной выборкой.</p>}
    </div>
  </div>;
}
