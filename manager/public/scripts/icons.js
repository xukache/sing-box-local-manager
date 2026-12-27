/* Lucide icon node subset. ISC license, Copyright (c) Lucide Contributors.
 * Icon definitions from lucide (https://lucide.dev), rendered locally.
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES.
 */
window.lucideNodes = {
  languages: [['path',{d:'m5 8 6 6M4 14l6-6 2-4M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6'}]],
  layers: [['path',{d:'m12 3 10 5-10 5L2 8l10-5Z'}],['path',{d:'m2 12 10 5 10-5M2 16l10 5 10-5'}]],
  plus: [['path',{d:'M12 5v14M5 12h14'}]],
  close: [['path',{d:'m18 6-12 12M6 6l12 12'}]],
  more: [['circle',{cx:4,cy:12,r:1}],['circle',{cx:12,cy:12,r:1}],['circle',{cx:20,cy:12,r:1}]],
  edit: [['path',{d:'m16 3 5 5-12 12-6 1 1-6L16 3Z'}],['path',{d:'m14 5 5 5'}]],
  trash: [['path',{d:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7'}]],
  power: [['path',{d:'M12 2v10'}],['path',{d:'M18.4 5.6a9 9 0 1 1-12.77.04'}]],
  grid: [['rect',{x:3,y:3,width:7,height:7,rx:1}],['rect',{x:14,y:3,width:7,height:7,rx:1}],['rect',{x:3,y:14,width:7,height:7,rx:1}],['rect',{x:14,y:14,width:7,height:7,rx:1}]],
  globe: [['circle',{cx:12,cy:12,r:10}],['path',{d:'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20'}],['path',{d:'M2 12h20'}]],
  list: [['path',{d:'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'}]],
  sliders: [['path',{d:'M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4'}]],
  refresh: [['path',{d:'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'}],['path',{d:'M21 3v5h-5'}],['path',{d:'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'}],['path',{d:'M8 16H3v5'}]],
  search: [['circle',{cx:11,cy:11,r:8}],['path',{d:'m21 21-4.3-4.3'}]],
  check: [['path',{d:'m20 6-11 11-5-5'}]],
  chevron: [['path',{d:'m9 18 6-6-6-6'}]],
  arrow: [['path',{d:'M7 7h10v10M7 17 17 7'}]],
  activity: [['path',{d:'M22 12h-4l-3 9L9 3l-3 9H2'}]],
  shield: [['path',{d:'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11'}]],
  copy: [['rect',{x:9,y:9,width:13,height:13,rx:2}],['path',{d:'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'}]],
  pause: [['rect',{x:6,y:4,width:4,height:16}],['rect',{x:14,y:4,width:4,height:16}]],
  bolt: [['path',{d:'m13 2-3 8H3l8 12 3-8h7L13 2z'}]],
  route: [['circle',{cx:'6',cy:'19',r:'3'}],['path',{d:'M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15'}],['circle',{cx:'18',cy:'5',r:'3'}]],
  bell: [['path',{d:'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9'}],['path',{d:'M10.3 21a1.94 1.94 0 0 0 3.4 0'}]],
  gauge: [['path',{d:'m12 14 4-4'}],['path',{d:'M3.34 19a10 10 0 1 1 17.32 0'}]],
  arrowUp: [['path',{d:'m18 15-6-6-6 6'}]],
  arrowDown: [['path',{d:'m6 9 6 6 6-6'}]],
  clock: [['circle',{cx:'12',cy:'12',r:'10'}],['path',{d:'M12 6v6l4 2'}]],
  palette: [['path',{d:'M12 22a10 10 0 1 1 0-20c5.5 0 9 3.6 9 8 0 2.8-2.2 5-5 5h-2.3c-.9 0-1.7.8-1.7 1.7 0 .4.2.8.4 1.1.3.4.6.8.6 1.4 0 1.6-1.3 2.8-2.9 2.8Z'}],['circle',{cx:'13.5',cy:'6.5',r:'.6',fill:'currentColor'}],['circle',{cx:'17.5',cy:'10.5',r:'.6',fill:'currentColor'}],['circle',{cx:'8.5',cy:'7.5',r:'.6',fill:'currentColor'}],['circle',{cx:'6.5',cy:'12.5',r:'.6',fill:'currentColor'}]]
};
window.renderIcons = () => {
  document.querySelectorAll('[data-icon]').forEach(el => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    for (const [key,value] of Object.entries({viewBox:'0 0 24 24',width:'20',height:'20',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
    for (const [tag,attrs] of window.lucideNodes[el.dataset.icon] || []) {
      const node = document.createElementNS(svg.namespaceURI,tag);
      for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
      svg.append(node);
    }
    el.replaceChildren(svg);
  });
};
