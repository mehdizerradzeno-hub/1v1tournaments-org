import { useId } from 'react';

const paths = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  back: 'M20 12H4m6-6-6 6 6 6',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21c0-8 16-8 16 0',
  calendar: 'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16',
  players: 'M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2 20c0-8 15-8 15 0M16 5a3 3 0 0 1 0 6m2 3q4 1 4 6',
  bracket: 'M3 4h5v5H3M3 15h5v5H3M8 6.5h6v11H8m6-5.5h7',
  check: 'M4 12l5 5L20 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  share: 'M12 15V3m-4 4 4-4 4 4M6 10H4v11h16V10h-2',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  cup: 'M7 3h10v6a5 5 0 1 1-10 0zM7 5H3q0 7 5 7m9-7h4q0 7-5 7m-4 2v6m-4 1h8',
  pin: 'M12 22S4 14 4 10a8 8 0 1 1 16 0c0 4-8 12-8 12ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  close: 'M6 6l12 12M6 18 18 6',
  chevron: 'M6 9l6 6 6-6',
};

export function Icon({ name, size = 19 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

const spade = 'M0-50C-11-30-47-12-47 11C-47 37-16 42-5 22Q-8 42-22 48H22Q8 42 5 22C16 42 47 37 47 11C47-12 11-30 0-50Z';
const heart = 'M0 45C-4 34-46 11-46-15C-46-43-13-47 0-25C13-47 46-43 46-15C46 11 4 34 0 45Z';

export function Suit({ red = false, size = 24 }) {
  return <svg width={size} height={size} viewBox="-51 -51 102 102" aria-hidden="true"><path fill="currentColor" d={red ? heart : spade} /></svg>;
}

// An original two-way court card. Draw the top half once and rotate it for the lower portrait.
function Jack() {
  return <g stroke="#20282b" strokeWidth="2" strokeLinejoin="round" fill="#e6b555">
    <path fill="#b6332b" d="M-62 0v-44l33-24 32 17 28-7 31 29V0Z" />
    <path d="M-60-47v-64l6-8 6 8v62z" fill="#ffedc4"/>
    <path d="M-54-109v48M-66-55h24v6h-24zM-58-48v27h8v-27z"/>
    <path d="M-26-54v-32l13-15h24l17 22v29L0-27Z" fill="#243f42"/>
    <path d="M-19-85v27l8 8 22-6v-11l8-3-9-12v-9z" fill="#f6d7a3"/>
    <path fill="#242632" d="M-10-80l16 1-10 3zm1 14 9 1 10-3-4 5-13 1z"/>
    <path d="M-3-75h5m-9 12 7 6" />
    <path fill="#142f37" d="M-25-91q-18 21 0 37l17 3-7-21 7-14zM12-88q22 13 8 31l13 2q9-24-8-42z"/>
    <path d="M-25-86l-9-21 17 6 6-15 15 11 15-13 1 14 14-5-8 20z"/>
    <path d="M-26-91l51-3m-38-11 7 7 6-7-7-6z" fill="#ba3d2c"/>
    <path d="M-40-45l21-14 25 13 22-11 9 6-25 28z"/>
    <path d="M-32-45L31-1H4l-49-36z" fill="#183845"/>
    <path d="M-39-40L17 0m-65-27 38 27m-32-33 44 33" fill="none" stroke="#e6b555" strokeWidth="4"/>
    <path d="M-1 0l44-48 12 10L17 0M39 0l23-23v23" fill="#e6b555"/>
    <path d="M9-3l36-39M48-1l14-14" fill="none" stroke="#173937" strokeWidth="4"/>
    <path d="M-63-30l9-6 11 4v15l-11 4-9-7z" fill="#f5d9a8"/>
    <path d="M-60-28l11 3m-11 2 11 3" />
    <path transform="translate(49,-90) scale(.23)" d={heart} fill="#aa282a" stroke="none" />
  </g>;
}

function Face({ red, paper }) {
  return <g>
    <rect x="-100" y="-144" width="200" height="288" rx="13" fill="#b4a176" />
    <rect x="-100" y="-146" width="200" height="287" rx="13" fill={paper} stroke="#eed7a0" strokeWidth="1.6" />
    <rect x="-92" y="-138" width="184" height="271" rx="8" fill="none" stroke="#ba9553" strokeWidth=".9" />
    {[0, 180].map(turn => <g key={turn} transform={'rotate(' + turn + ')'} fill={red ? '#b6282a' : '#102825'}>
      <text x="-78" y="-106" textAnchor="middle" fontFamily="Georgia,serif" fontSize="32" fontWeight="bold">{red ? 'J' : 'A'}</text>
      <path d={red ? heart : spade} transform="translate(-78,-90) scale(.209)" />
    </g>)}
    {red ? <>
      <rect x="-63" y="-122" width="126" height="244" fill="#f9ecd1" stroke="#152a28" strokeWidth="2" />
      <Jack /><g transform="rotate(180)"><Jack /></g>
    </> : <>
      {[0, 180].map(turn => <g key={turn} transform={'rotate(' + turn + ')'} fill="#ab8042">
        <path d="M0-114l5 10-5 9-5-9zM-57-88q49-5 52-13-10 12-52 13M57-88q-49-5-52-13 10 12 52 13" />
        {Array.from({length: 19}, (_, i) => <path key={i} d={'M0-58V-' + (64 + (i % 3 === 0 ? 15 : 6))} transform={'rotate(' + (i-9)*9 + ')'} stroke="#b49553" strokeWidth="1.2" />)}
      </g>)}
      <path d={spade} fill="#0d2826" transform="scale(1.14)" />
      <path d={spade} fill="none" stroke="#e7b962" strokeWidth="1.6" transform="scale(.98)" />
      <path fill="#e7b962" d="M-22-8l11 7L0-15 11-1 22-8 15 10h-30zm8 22h28v3h-28zM0-27l4 5-4 5-4-5z" />
    </>}
  </g>;
}

export function TableArt() {
  const id = useId().replace(/[^a-z0-9]/gi, '');
  const paint = key => 'url(#' + id + key + ')';
  return <svg className="table-art" viewBox="0 0 560 345" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id={id+'paper'} x2=".87" y2="1">
        <stop stopColor="#fffdf0"/><stop offset=".55" stopColor="#fbf1da"/><stop offset="1" stopColor="#d7c8a6"/>
      </linearGradient>
      <pattern id={id+'weave'} width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M0 0l12 12L0 24m24 0L12 12 24 0M8 0l4 4 4-4M8 24l4-4 4 4" stroke="#d8b26c" strokeWidth="1.25" fill="none" />
        <path d="M12 8l3 4-3 4-3-4z" fill="#d8b26c"/>
      </pattern>
    </defs>
    <g fill="none" stroke="#caa765">
      {Array.from({length: 13}, (_, i) => <ellipse key={i} cx="278" cy="253" rx={225+i*9} ry={207+i*6} transform="rotate(-31 278 253)" opacity={i%6 ? '.11' : '.38'}/>)}
    </g>
    <g className="table-cards">
      <g transform="translate(175,241) rotate(-24)">
        <rect x="-99" y="-145" width="198" height="290" rx="12" fill="#0c3831" stroke="#ebcf91" strokeWidth="4"/>
        <rect x="-90" y="-136" width="180" height="272" rx="6" fill={paint('weave')} stroke="#deb36a" strokeWidth="2"/>
      </g>
      <g transform="translate(366,211) rotate(23)"><Face red paper={paint('paper')} /></g>
      <g transform="translate(242,187) rotate(-9)"><Face paper={paint('paper')} /></g>
    </g>
    {[[77,81,1],[465,52,.75],[495,268,1.1],[100,310,.6],[117,58,.4],[502,85,.4]].map(([x,y,s]) =>
      <path key={x} transform={'translate('+x+' '+y+') scale('+s+')'} fill="#f7d186" d="M0-17Q1-1 13 0 1 1 0 17-1 1-13 0-1-1 0-17Z" />)}
  </svg>;
}
