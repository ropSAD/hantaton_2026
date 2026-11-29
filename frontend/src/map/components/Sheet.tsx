import {useRef,useState,type ReactNode} from 'react';
// Bottom sheet on phones (peek / full, swipe the handle), side panel on wide screens. The map stays visible.
export function Sheet({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}){
  const [full,setFull]=useState(false),startY=useRef<number|null>(null);
  return <aside className={'sheet'+(full?' full':'')} aria-label={title}>
    <div className="sheet-handle" onClick={()=>setFull(!full)}
      onTouchStart={e=>{startY.current=e.touches[0].clientY;}}
      onTouchEnd={e=>{const s=startY.current;if(s==null)return;const dy=e.changedTouches[0].clientY-s;if(dy<-30)setFull(true);else if(dy>60){if(full)setFull(false);else onClose();}startY.current=null;}}>
      <i aria-hidden="true"/><button className="sheet-toggle" aria-label={full?'Свернуть карточку':'Развернуть карточку'}>{full?'▾':'▴'}</button></div>
    <header><h2>{title}</h2><button className="close" onClick={onClose} aria-label="Закрыть">✕</button></header>
    <div className="sheet-body">{children}</div>
  </aside>;
}
