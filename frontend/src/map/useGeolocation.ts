import {useCallback,useEffect,useRef,useState} from 'react';
import type {LngLat} from './geo';

type LocationState =
  | {status:'idle'|'pending'}
  | {status:'error';message:string}
  | {status:'located';point:LngLat;accuracy:number;manual:boolean};

export function useGeolocation(auto:boolean){
  const [location,setLocation]=useState<LocationState>({status:'idle'});
  const request=useRef(0);
  const locate=useCallback((manual:boolean)=>{
    const id=++request.current;
    if(!window.isSecureContext||!navigator.geolocation){
      setLocation({status:'error',message:!window.isSecureContext
        ?'Для геопозиции откройте сайт по HTTPS.'
        :'Браузер не поддерживает геопозицию.'});
      return;
    }
    setLocation({status:'pending'});
    navigator.geolocation.getCurrentPosition(({coords})=>{
      if(request.current===id)setLocation({status:'located',point:[coords.longitude,coords.latitude],accuracy:coords.accuracy,manual});
    },error=>{
      if(request.current!==id)return;
      setLocation({status:'error',message:error.code===1
        ?'Разрешите доступ к геопозиции в настройках браузера или найдите остановку через поиск.'
        :'Не удалось определить геопозицию. Попробуйте ещё раз или воспользуйтесь поиском.'});
    },{enableHighAccuracy:true,timeout:12000,maximumAge:0});
  },[]);

  useEffect(()=>{
    if(auto)locate(false);
    return ()=>{request.current++;};
  },[auto,locate]);

  return {location,locate};
}
