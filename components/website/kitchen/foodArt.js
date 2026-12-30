/* eslint-disable */
/**
 * Le composeur dessiné à plat : ce que voit un appareil sans 3D, et ce qui
 * s'affiche si la 3D tarde. Rend du SVG en texte ; les noms venus de la carte
 * passent par `esc`.
 */
export const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const rng=s=>()=>(s=s*16807%2147483647)/2147483647;
const mix=(a,b,t)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('');
const L=(n,c,k,h)=>({n,c,k,h});
/** Mêmes positions que les dessins de la scène 3D (station.js). */
const MEATS=[['#E2A93F','chunk'],['#B0602F','chunk'],['#D9A863','cordon'],['#CE9350','chunk'],['#EBBE63','ball'],['#8A4A33','crumb']];
const EXTRAS=[['#F3C44F','slice'],['#fdf6df','egg'],['#E5B24C','tri'],['#E9CA7C','slice'],['#EDB944','stick'],['#F1D88E','sauce'],['#F7F2E4','sauce'],['#A8442F','bacon'],['#8A4A33','crumb'],['#8FA85B','sauce']];
const INSIDE={tacos:[[L('Frites','#EDB944','stick',15)],[L('Sauce fromagère','#F7B23B','sauce',10)]],
 burrito:[[L('Riz','#F2EDE0','rice',10),L('Maïs et haricots','#F2C744','bean',9)],[L('Sauce fromagère','#F7B23B','sauce',8),L('Salade fraîche','#7FA65C','leaf',9)]]};
const layer=(kind,it)=>kind==='s'?L(it.label,it.color,'sauce',6):L(it.label,...(kind==='m'?MEATS:EXTRAS)[it.art],kind==='m'?15:9);
const blob=(cx,cy,rx,ry,r,n=9)=>{const p=[...Array(n)].map((_,i)=>{const a=i/n*6.283,k=.84+r()*.3;return[cx+Math.cos(a)*rx*k,cy+Math.sin(a)*ry*k]});const m=(a,b)=>`${((a[0]+b[0])/2).toFixed(1)} ${((a[1]+b[1])/2).toFixed(1)}`;return'M'+m(p[n-1],p[0])+p.map((q,i)=>`Q${q[0].toFixed(1)} ${q[1].toFixed(1)} ${m(q,p[(i+1)%n])}`).join('')+'z'};
const lump=(cx,cy,rx,ry,c,r)=>`<path d="${blob(cx,cy+3,rx,ry,r)}" fill="${mix(c,'#2a0e00',.5)}"/><path d="${blob(cx,cy,rx,ry,r)}" fill="${c}"/><path d="${blob(cx-rx*.2,cy-ry*.3,rx*.55,ry*.42,r)}" fill="${mix(c,'#ffffff',.33)}"/>`;
const wave=(x,y,w,h,r,a=5,drip=0)=>{let d=`M${x} ${y}`,n=6,s=w/n;for(let i=0;i<n;i++)d+=`q${s/2} ${(i%2?a:-a)*(.7+r()*.6)} ${s} 0`;d+=`V${y+h}`;for(let i=n;i>0;i--){const k=drip?r()*drip:a;d+=`c${-s*.2} ${k*1.5} ${-s*.7} ${k*1.5} ${-s} 0`}return d+'z'};
function draw(l,x,y,w,h,r){
 const {k,c}=l,dk=mix(c,'#3a1500',.42),lt=mix(c,'#ffffff',.4);let o='';
 const field=(sx,sy,f)=>{const rows=Math.max(1,Math.round(h/sy));for(let j=0;j<rows;j++)for(let q=x+(j%2?sx*.5:sx*.1);q<x+w+sx*.4;q+=sx)o+=f(q+(r()-.5)*sx*.3,y+h*(j+.5)/rows+(r()-.5)*4)};
 if(k!=='sauce')o+=`<path d="${wave(x,y+2,w,h+12,r,4)}" fill="${dk}"/>`;
 if(k==='chunk')field(40,30,(a,b)=>lump(a,b,24,Math.min(18,h*.62),c,r)+`<circle cx="${a+7}" cy="${b+3}" r="1.8" fill="${dk}"/><circle cx="${a-3}" cy="${b+7}" r="1.4" fill="${dk}"/>`);
 else if(k==='ball')field(42,34,(a,b)=>lump(a,b,20,Math.min(19,h*.6),c,r));
 else if(k==='crumb')field(21,15,(a,b)=>lump(a,b,12,9,mix(c,'#d08a5a',r()*.3),r));
 else if(k==='cordon')field(74,40,(a,b)=>{const m=Math.min(19,h*.58);return lump(a,b,39,m,c,r)+`<rect x="${a-25}" y="${b-m*.36}" width="50" height="${m*.8}" rx="6" fill="#f0a89a"/><rect x="${a-22}" y="${b-m*.12}" width="44" height="${m*.4}" rx="4" fill="#ffe08a"/>`});
 else if(k==='stick')field(44,15,(a,b)=>{const g=(r()-.5)*46;return`<g transform="rotate(${g} ${a} ${b})"><rect x="${a-34}" y="${b-5}" width="68" height="14" rx="4" fill="${dk}"/><rect x="${a-34}" y="${b-7}" width="68" height="13" rx="4" fill="${c}"/><rect x="${a-30}" y="${b-5}" width="58" height="4" rx="2" fill="${lt}"/></g>`});
 else if(k==='rice')field(13,8,(a,b)=>`<ellipse cx="${a}" cy="${b}" rx="8" ry="3.8" fill="${r()>.5?c:'#fffaf0'}" stroke="#c9b48c" stroke-width=".8" transform="rotate(${r()*180} ${a} ${b})"/>`);
 else if(k==='bean')field(17,13,(a,b)=>r()>.42?`<path d="${blob(a,b,8,7,r)}" fill="${c}" stroke="#bd8a13"/>`:`<ellipse cx="${a}" cy="${b}" rx="10" ry="7" fill="#33201c"/><ellipse cx="${a-2}" cy="${b-2.500}" rx="4" ry="1.8" fill="#84625a"/>`);
 else if(k==='leaf')field(30,17,(a,b)=>`<path d="${blob(a,b,23,12,r,13)}" fill="${r()>.5?c:mix(c,'#d9efa0',.4)}" stroke="#4f7a31" stroke-width="1.4"/>`);
 else if(k==='tri')field(34,22,(a,b)=>`<path d="M${a-20} ${b+9}L${a+(r()-.5)*16} ${b-14}L${a+20} ${b+9}z" fill="${c}" stroke="${dk}" stroke-width="2" stroke-linejoin="round" transform="rotate(${(r()-.5)*50} ${a} ${b})"/>`);
 else if(k==='egg')field(88,50,(a,b)=>`<path d="${blob(a,b,46,Math.min(15,h*.7),r)}" fill="${c}"/><ellipse cx="${a}" cy="${b}" rx="15" ry="${Math.min(9,h*.4)}" fill="#f6a50c"/><ellipse cx="${a-4}" cy="${b-2}" rx="5" ry="2" fill="#ffd36b"/>`);
 else if(k==='bacon')for(let i=0;i<2;i++){const yy=y+h*(i+.35)/2;o+=`<path d="${wave(x,yy,w,h*.42,r,6)}" fill="${c}"/><path d="${wave(x,yy+h*.12,w,h*.12,r,6)}" fill="#f2c3a4"/>`}
 else if(k==='slice')o+=`<path d="${wave(x,y,w,h*.8,r,3)}" fill="${c}"/><path d="M${x+w*.2} ${y+h*.6}l24 26 26-26zM${x+w*.62} ${y+h*.6}l19 21 21-21z" fill="${c}"/><path d="M${x} ${y+3}h${w}" stroke="${lt}" stroke-width="3"/>`;
 else o+=`<path d="${wave(x,y,w,h+3,r,5,16)}" fill="${c}"/><path d="M${x+14} ${y+h*.4}q30-7 58 0M${x+w*.55} ${y+h*.45}q26-6 62 0" stroke="${lt}" stroke-width="4" stroke-linecap="round" fill="none"/>`;
 return o}
export function iconSvg(kind,it,s){const l=layer(kind,it);return `<defs><clipPath id="ic${s}"><circle cx="30" cy="30" r="29"/></clipPath></defs><g clip-path="url(#ic${s})"><rect width="60" height="60" fill="${mix(l.c,'#3a1500',.42)}"/>${draw(l,-2,6,64,48,rng(s*77+3))}</g>`}
export function foodSvg(base,size,meats,sauces,extras){
 const [low,mid]=INSIDE[base],ls=[...low.map((l,i)=>({...l,key:base+'l'+i})),...meats.map(m=>layer('m',m)),...mid.map((l,i)=>({...l,key:base+'d'+i})),...sauces.map(s=>layer('s',s)),...extras.map(([it,q])=>({...layer('e',it),h:9+q*2,q}))];
 const top=[150,90,34][size],x=30,w=278,fl=468,y0=top+30,H=fl-y0,sum=ls.reduce((t,l)=>t+l.h,0);let y=fl,body='',tags=[];
 ls.forEach((l,i)=>{const h=H*l.h/sum;y-=h;body+=`<g>${draw(l,x+16,y,w-32,h,rng(1000+i*131+l.n.length*17))}</g>`;tags.push({t:(l.q>1?l.q+'× ':'')+l.n,y:y+h/2,at:y+h/2})});
 tags.reverse();tags.forEach((t,i)=>{t.y=Math.max(t.y,i?tags[i-1].y+27:24)});const over=tags.length?tags[tags.length-1].y-585:0;if(over>0)tags.forEach((t,i)=>t.y=Math.max(20+i*24,t.y-over));
 const shell=`M${x} ${fl+30}V${top+74}Q${x} ${top} ${x+82} ${top}H${x+w-82}Q${x+w} ${top} ${x+w} ${top+74}V${fl+30}z`;
 const inn=`M${x+15} ${fl+30}V${top+80}Q${x+15} ${top+15} ${x+88} ${top+15}H${x+w-88}Q${x+w-15} ${top+15} ${x+w-15} ${top+80}V${fl+30}z`;
 let zig=`M${x-14} 470`;for(let i=0;i<17;i++)zig+=`l9 ${i%2?-11:11}l9 ${i%2?11:-11}`;
 return `<defs><linearGradient id="tor" x1="0" x2="1"><stop stop-color="#f7e6c2"/><stop offset="1" stop-color="#d3a566"/></linearGradient><linearGradient id="pap" x1="0" x2="1"><stop stop-color="#ff8f12"/><stop offset="1" stop-color="#e45c00"/></linearGradient><clipPath id="inn"><path d="${inn}"/></clipPath></defs>
 <ellipse cx="172" cy="588" rx="150" ry="10" fill="#000"/>
 <path d="${shell}" fill="url(#tor)"/>
 <g fill="#a65f22" opacity=".75">${[0,1,2,3,4,5].map(i=>`<ellipse cx="${x+50+i*36}" cy="${top+7}" rx="${9+i%3*4}" ry="3.500"/>`).join('')}${[0,1,2,3,4].map(i=>`<ellipse cx="${x+7}" cy="${top+100+i*52}" rx="3.500" ry="${9+i%2*7}"/><ellipse cx="${x+w-7}" cy="${top+84+i*56}" rx="3.500" ry="${8+i%3*5}"/>`).join('')}</g>
 <path d="${inn}" fill="#7a3f14"/><g clip-path="url(#inn)">${body}</g><path d="${inn}" fill="none" stroke="#fff3d6" stroke-width="3" opacity=".8"/>
 <path d="${zig}V480L${x+w-8} 572Q${x+w-12} 588 ${x+w-28} 588H${x+28}Q${x+12} 588 ${x+8} 572z" fill="url(#pap)"/>
 <path d="M${x+w-52} 484l-9 104h34q14 0 16-14l12-92z" fill="#b84500" opacity=".45"/>
 <text x="${x+w/2}" y="545" text-anchor="middle" style="font-size:36px;fill:#15110e" transform="rotate(-4 ${x+w/2} 540)">Mr. Burritos</text>
 ${tags.map(t=>`<path d="M${x+w-24} ${t.at.toFixed(1)}L${x+w+18} ${t.y.toFixed(1)}h10" stroke="#15110e" stroke-width="2" fill="none"/><circle cx="${x+w-24}" cy="${t.at.toFixed(1)}" r="4" fill="#fff"/><text x="${x+w+35}" y="${(t.y+7).toFixed(1)}">${esc(t.t)}</text>`).join('')}`;}
