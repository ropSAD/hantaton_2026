export const lowFloorIconPath='M12 4.5a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0ZM10.9 8l1 6h5.3l2.3 4.5 2-1M11.4 11h5.2M8 11.4a5.1 5.1 0 1 0 7.1 6.5';
export const lowFloorIconColor='#475569';
export const lowFloorIconStroke=2;

export function LowFloorIcon(){
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={lowFloorIconColor}
    strokeWidth={lowFloorIconStroke} strokeLinecap="round" strokeLinejoin="round">
    <path d={lowFloorIconPath}/>
  </svg>;
}
