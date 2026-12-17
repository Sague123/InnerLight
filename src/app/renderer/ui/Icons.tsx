import type { ReactNode } from 'react';

const shapes: Record<string, ReactNode> = {
  select: <path d="M4 3v13l3.5-3.5 3 5 2-1.2-3-5H15z" />,
  blade: <><path d="M3 4l14 14M17 4L3 18"/><circle cx="5" cy="16" r="2"/><circle cx="15" cy="16" r="2"/></>,
  marker: <><path d="M5 18V2.5"/><path d="M5 3.5h10.5l-2.8 3.3 2.8 3.3H5z" fill="currentColor" fillOpacity=".4"/></>,
  magnet: <><path d="M4 4v7a6 6 0 0012 0V4h-4v7a2 2 0 01-4 0V4zM4 7h4m4 0h4"/></>,
  start: <><path d="M4 4v12M15 4L6 10l9 6z"/></>,
  back: <path d="M12 4l-6 6 6 6"/>, next: <path d="M8 4l6 6-6 6"/>,
  beatback: <><path d="M10 4l-6 6 6 6M16 4l-6 6 6 6"/></>,
  beatnext: <><path d="M4 4l6 6-6 6M10 4l6 6-6 6"/></>,
  play: <path d="M6 3l10 7-10 7z"/>, pause: <><path d="M6 4v12M14 4v12"/></>,
  settings: <><circle cx="10" cy="10" r="3"/><path d="M10 2v2m0 12v2M2 10h2m12 0h2M4.4 4.4l1.5 1.5m8.2 8.2 1.5 1.5m0-11.2-1.5 1.5m-8.2 8.2-1.5 1.5"/></>,
  down: <path d="M4 7l6 6 6-6"/>, right: <path d="M7 4l6 6-6 6"/>,
  curve: <path d="M2 14C6 14 5 5 10 5s4 10 8 4"/>,
  graph: <><path d="M4 16h12M4 16V4M6 13l3-4 3 2 4-6"/></>,
  eye: <><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><circle cx="10" cy="10" r="2.2"/></>,
  eyeoff: <><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"/><path d="M3 17L17 3"/></>,
  lock: <><rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 016 0V9"/></>,
  unlock: <><rect x="4.5" y="9" width="11" height="8" rx="1.5"/><path d="M7 9V6.5a3 3 0 015.6-1.5"/></>,
  solo: <><circle cx="10" cy="10" r="3"/><path d="M3 10a7 7 0 0014 0 7 7 0 00-14 0"/></>,
  viewspan: <><rect x="2" y="4.5" width="16" height="11" rx="2"/><path d="M6 10h8M8.2 7.8L6 10l2.2 2.2M11.8 7.8L14 10l-2.2 2.2"/></>,
  prerange: <><path d="M6.5 3.5h-3v13h3M13.5 3.5h3v13h-3"/><path d="M8 10h4" /></>,
  fit: <><path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4"/></>,
  fitall: <><path d="M2.5 10h15M5.5 7l-3 3 3 3M14.5 7l3 3-3 3"/></>,
  more: <><circle cx="4.5" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="15.5" cy="10" r="1"/></>,
};
export function Icon({name}: {name: keyof typeof shapes}) {
 return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{shapes[name]}</svg>;
}
