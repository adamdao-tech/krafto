// Úvodní stránka: ukázka nabídky podle oboru. Běží celá v prohlížeči, nic neposílá a nevolá AI.
'use strict';
(() => {
const $ = (id) => document.getElementById(id);
const f = (n) => n.toLocaleString('cs-CZ', { maximumFractionDigits: 2 });
const C = Math.ceil;
// O: zvýraznění v kresbě (oranžová je na webu jen pro hlavní akci a součet), G a K: šedé.
const O = '#8FC1D6', G = '#87949b', K = '#3b464c';
// Pomůcky pro kresby: obdélník, čára, kruh, opakování.
const R=(x,y,w,h,c='none',s='#fff',q=2)=>`<rect x="${x}" y="${y}" width="${Math.max(0,w)}" height="${Math.max(0,h)}" fill="${c}" stroke="${s}" stroke-width="${q}"/>`;
const P=(d,s='#fff',q=3,c='none')=>`<path d="${d}" stroke="${s}" stroke-width="${q}" fill="${c}" stroke-linejoin="round" stroke-linecap="round"/>`;
const Q=(x,y,r,c='none',s='#fff',q=2)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}" stroke="${s}" stroke-width="${q}"/>`;
const J=(n,g)=>Array.from({length:n},(_,i)=>g(i)).join('');
// mřížka dlaždic; h(i,j) vrací barvu
const T=(x,y,w,h,a,b,c,o=0)=>J(b,j=>J(a,i=>R(x+i*w/a,y+j*h/b,w/a,h/b,c(i,j),'#dfe4e2',1.5)));
// obor: jméno, titulek, popisek posuvníku, jednotka, min, max, výchozí, krok, věta, otázka, položky, kresba(šířka, počet)
// Ceny a spotřeba jsou jen příklad pro ukázku, s aplikací nesouvisí.
const D=[
['Ploty','Plot z 3D panelů','Délka plotu','m',5,60,30,1,x=>`Rovný plot ${x} metrů, výška 153, bez branky, i s montáží.`,'Bude plot v rovině, nebo ve svahu?',
 x=>{const p=C(x/2.5);return[['Panel 2,5 m',p,'ks',820],['Sloupek',p+1,'ks',340],['Beton',2*(p+1),'pyt.',95],['Montáž',x,'m',420],['Doprava',1,'×',950]]},
 (l,w,x)=>{const n=C(x/2.5);return J(n*5,i=>P(`M${l+i*w/n/5} 104v118`,G,1.5))+[104,124,202,222].map(y=>P(`M${l} ${y}h${w}`,'#fff',2)).join('')+J(n+1,i=>P(`M${l+i*w/n} 92v150`,i==n?O:'#fff',6))+P(`M20 244h600`,G,2)}],
['Obklady','Obklad koupelny','Plocha obkladu','m²',5,60,24,1,x=>`Obložit koupelnu, ${x} metrů čtverečních, počítejte deset procent na prořez.`,'Jaký formát mají obkladačky?',
 x=>[['Obklad i s prořezem',C(x*1.1),'m²',550],['Lepidlo',C(x/5),'pyt.',320],['Spárovací hmota',C(x/15),'bal.',240],['Pokládka',x,'m²',750],['Doprava',1,'×',600]],
 (l,w)=>T(l,72,w,180,Math.round(w/60),4,(i,j)=>(j==1)?O:(i+j)%3?K:'#55636a')],
['Malování','Výmalba bytu','Plocha stěn','m²',20,300,120,5,x=>`Vymalovat ${x} metrů čtverečních na bílo, dva nátěry, nábytek zakrýt.`,'Je potřeba nejdřív opravit praskliny?',
 x=>[['Barva',C(x*.2),'l',150],['Penetrace',C(x/50),'l',180],['Malování, 2 nátěry',x,'m²',76],['Zakrytí',1,'×',900],['Doprava',1,'×',400]],
 (l,w)=>R(l,72,w,180,K)+R(l+2,74,w*.62,176,O,O)+R(l+w*.62-16,120,32,92,'#fff')+P(`M${l+w*.62} 212v14h34v36`,'#fff',5)],
['Elektro','Nové zásuvky','Počet zásuvek','ks',5,30,12,1,x=>`Přidat ${x} zásuvek, kabely do zdi, zapojit a udělat revizi.`,'Jsou zdi zděné, nebo ze sádrokartonu?',
 x=>[['Zásuvka s krabicí',x,'ks',215],['Kabel',x*7,'m',32],['Jistič',C(x/8),'ks',190],['Montáž a sekání',x,'ks',420],['Revize',1,'×',2800]],
 (l,w,x)=>{const c=Math.min(10,x),r=C(x/10);return P('M24 58h592',O,4)+J(x,i=>{const a=i%10,b=(i/10)|0,X=66+a*56+Math.max(0,10-x)*28,Y=112+b*62;return P(`M${X} ${b?Y-38:58}V${Y-22}`,O,3)+R(X-20,Y-22,40,40,K)+Q(X,Y-2,11)+Q(X-4,Y-1,1.5,'#fff')+Q(X+4,Y-1,1.5,'#fff')})}],
['Voda','Nové rozvody vody','Délka rozvodů','m',5,60,22,1,x=>`Vyměnit rozvody vody, ${x} metrů, teplá i studená, na konci tlaková zkouška.`,'Kolik vývodů bude v koupelně a kuchyni?',
 x=>[['Trubka PPR',C(x*1.1),'m',78],['Tvarovky',C(x*.8),'ks',65],['Izolace',x,'m',35],['Montáž',x,'m',290],['Tlaková zkouška',1,'×',900]],
 (l,w)=>{const n=Math.max(2,Math.round(w/105));return P(`M${l} 226h${w}`,'#fff',11)+P(`M${l} 252h${w}`,O,11)+J(n,i=>{const X=l+40+i*(w-70)/n;return P(`M${X} 226v-92h30v16`,'#fff',9)+P(`M${X+20} 252v-60`,O,9)+P(`M${X-9} 118h18`,'#fff',6)+P(`M${X} 134v-14`,'#fff',5)+P(`M${X+30} 164v12`,'#6fb7d6',5)})}],
['Topení','Výměna radiátorů','Počet radiátorů','ks',5,14,7,1,x=>`Vyměnit ${x} radiátorů i s ventily, napustit a odvzdušnit.`,'Zůstanou původní trubky, nebo budou nové?',
 x=>[['Radiátor',x,'ks',3200],['Ventil a hlavice',x,'ks',640],['Trubka',x*4,'m',95],['Montáž',x,'ks',1450],['Napuštění a zkouška',1,'×',1800]],
 (l,w,x)=>J(x,i=>{const X=26+(i%7)*85+Math.max(0,7-x)*42,Y=x>7?74+((i/7)|0)*98:112;return R(X,Y,68,58,K)+J(5,k=>P(`M${X+11+k*11.5} ${Y+9}v40`,'#fff',3))+Q(X+74,Y+8,6,O,O)+P(`M${X+8} ${Y+58}v14M${X+60} ${Y+58}v14`,O,4)})+P(x>7?'M20 146h600M20 244h600':'M20 184h600',O,4)],
['Podlahy','Vinylová podlaha','Plocha podlahy','m²',8,120,45,1,x=>`Položit vinyl na ${x} metrů čtverečních, i s podložkou a lištami.`,'Je podklad rovný, nebo ho budete nivelovat?',
 x=>[['Vinyl i s prořezem',C(x*1.07),'m²',590],['Podložka',x,'m²',85],['Lišty',C(x*.9),'m',120],['Pokládka',x,'m²',260],['Doprava',1,'×',700]],
 (l,w)=>`<g transform="translate(52 0) skewX(-14)">`+J(6,j=>J(4,i=>{const b=w/4,s=(j%2)*b/2,X=Math.max(l,l+i*b-s),E=Math.min(l+w,l+(i+1)*b-s);return R(X,80+j*28,E-X,28,(i*3+j*2)%7==1?O:(i+j)%2?K:'#55636a','#dfe4e2',1.5)}))+'</g>'],
['Sádrokarton','Příčka ze sádrokartonu','Plocha příčky','m²',4,50,16,1,x=>`Postavit příčku ${x} metrů čtverečních, oboustranně, s izolací, zatmelit.`,'Budou v příčce dveře?',
 x=>[['Deska 12,5 mm',C(x*2.2/2.5),'ks',210],['Profily',C(x*2.2),'m',48],['Izolace',x,'m²',110],['Montáž',x,'m²',520],['Tmelení',x*2,'m²',95]],
 (l,w)=>{const n=Math.round(w/52);return R(l,72,w,180)+J(n,i=>P(`M${l+i*w/n} 72v180`,G,5))+R(l,72,w/n*2,180,K)+R(l+w/n*2,72,w/n*2,180,O)+J(5,k=>Q(l+w/n*3,92+k*34,2.5,'#1C2226','#1C2226'))}],
['Střechy','Nová krytina','Plocha střechy','m²',30,250,110,5,x=>`Nová pálená krytina na ${x} metrů čtverečních, i s latěmi a fólií.`,'Jaký má střecha sklon?',
 x=>[['Taška',C(x*10.5),'ks',34],['Střešní latě',C(x*3.2),'m',22],['Fólie',C(x*1.15),'m²',38],['Pokládka',x,'m²',480],['Doprava a zvedák',1,'×',4500]],
 (l,w)=>{const m=l+w/2;return R(l+28,186,w-56,70,K)+R(m-14,206,28,50,'none')+P(`M${l} 188L${l+46} 78H${l+w-46}L${l+w} 188Z`,'#fff',4,'#B4644C')+J(4,j=>P(`M${l+46-(j+1)*9.2} ${100+j*22}H${l+w-46+(j+1)*9.2}`,'#1C2226',2))+J(Math.round(w/34),i=>P(`M${l+50+i*(w-100)/Math.round(w/34)} 80l0 106`,'#1C222688',1.5))}],
['Fasády','Zateplení domu','Plocha fasády','m²',20,300,140,5,x=>`Zateplit fasádu, ${x} metrů čtverečních, polystyren 15 cm a silikonová omítka.`,'Je lešení v ceně, nebo ho zajistí zákazník?',
 x=>[['Polystyren 15 cm',C(x*1.05),'m²',290],['Lepidlo',C(x*.32),'pyt.',230],['Perlinka',C(x*1.1),'m²',28],['Omítka',C(x*.1),'kb.',980],['Práce',x,'m²',690]],
 (l,w)=>T(l,72,w,180,Math.round(w/64),5,()=>K)+R(l+w*.45,72,w*.55,180,'#aeb7ba')+R(l+w*.7,72,w*.3,180,O)+[.12,.5,.8].map(a=>R(l+w*a,116,w*.1,62,'#1C2226')).join('')],
['Dlažba','Zámková dlažba','Plocha','m²',10,200,60,5,x=>`Zámková dlažba na vjezd, ${x} metrů čtverečních, i s výkopem a obrubníky.`,'Bude po ní jezdit auto?',
 x=>[['Dlažba',C(x*1.05),'m²',340],['Štěrk',C(x*.4),'t',520],['Obrubník',C(4*Math.sqrt(x)),'m',85],['Výkop',x,'m²',180],['Pokládka',x,'m²',450]],
 (l,w)=>{const n=Math.round(w/44);return J(6,j=>J(n,i=>{const a=w/n,s=j%2?a/2:0,X=l+i*a+s,W=Math.min(a,l+w-X);return R(X,78+j*28,W,28,(i*2+j)%5==0?O:K,'#dfe4e2',2)})+(j%2?R(l,78+j*28,w/n/2,28,K,'#dfe4e2',2):''))+R(l-10,68,w+20,188,'none','#fff',7)}],
['Okna','Výměna oken','Počet oken','ks',5,14,6,1,x=>`Vyměnit ${x} oken za plastová, i s parapety, a odvézt stará.`,'Mají být okna s trojsklem?',
 x=>[['Okno',x,'ks',7900],['Parapety',x,'ks',980],['Pěna a pásky',C(x/2),'ks',290],['Montáž',x,'ks',1800],['Odvoz starých oken',1,'×',1500]],
 (l,w,x)=>J(x,i=>{const X=28+(i%7)*85+Math.max(0,7-x)*42,Y=x>7?72+((i/7)|0)*98:112,h=76;return R(X,Y,64,h,'#3f6478')+P(`M${X+32} ${Y}v${h}`,'#fff',5)+R(X,Y,64,h,'none','#fff',5)+P(`M${X-6} ${Y+h+6}h76`,O,6)})],
['Truhláři','Kuchyňská linka','Délka linky','m',1.8,6,3.6,.6,x=>`Kuchyňská linka ${f(x)} metru, dvířka v dubu, i s montáží.`,'Kolik šuplíků a jaké spotřebiče budou uvnitř?',
 x=>{const n=Math.round(x/.6);return[['Skříňka',n,'ks',2400],['Dvířka',n,'ks',1650],['Pracovní deska',x,'m',1450],['Kování',n,'ks',290],['Montáž',x,'m',1900]]},
 (l,w,x)=>{const n=Math.round(x/.6),a=w/n;return J(n,i=>R(l+i*a,152,a,88,i%3==1?O:K,'#fff',3)+P(`M${l+i*a+a*.35} 164h${a*.3}`,i%3==1?'#1C2226':'#fff',4)+(i==1?'':R(l+i*a,66,a,46,K,'#fff',3)))+R(l-6,142,w+12,11,'#aeb7ba')+P(`M${l+a} 66l14 34h${a-28}l14 -34`,'#fff',3)+P(`M${l+a*1.2} 138h${a*.6}`,O,5)}],
['Zahrady','Nový trávník','Plocha trávníku','m²',20,400,150,10,x=>`Založit trávník z koberce, ${x} metrů čtverečních, i se zeminou.`,'Chcete k tomu i závlahu?',
 x=>[['Zemina',C(x*.05),'m³',690],['Travní koberec',C(x*1.05),'m²',95],['Příprava plochy',x,'m²',55],['Pokládka',x,'m²',85],['Doprava',1,'×',1800]],
 (l,w)=>{const n=8;return J(n,i=>R(l+i*w/n,84,w/n,160,i>5?'#6b5240':i%2?'#4f8a4c':'#5f9c59','#1C2226',2))+Q(l+w*.75,164,24,'#5f9c59',O,5)+P(`M${l+w*.75-10} 164a10 10 0 1 1 10 10a5 5 0 1 1 3 -9`,O,3)}]];
const root = $('ukazka');
if (!root) return;
const state = { trade: 0, size: {}, price: {} };
const key = (i) => `${state.trade}-${i}`;

function draw(full) {
  const [, title, label, unit, min, max, def, step, say, ask, items, plan] = D[state.trade];
  const x = state.size[state.trade] ?? def;
  const list = items(x);
  if (full) {
    const r = $('demoSize');
    r.min = min; r.max = max; r.step = step; r.value = x;
    $('demoLabel').textContent = label;
    $('demoTitle').textContent = title;
    $('demoAsk').textContent = ask;
    [...$('demoTrades').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === state.trade)));
    $('demoRows').innerHTML = list.map(([name, , , price], i) => `<div class="demo-row"><span>${name}</span><span></span><input data-i="${i}" inputmode="decimal" autocomplete="off" aria-label="Cena: ${name}" value="${f(state.price[key(i)] ?? price)}"><b></b></div>`).join('');
  }
  $('demoValue').textContent = `${f(x)} ${unit}`;
  $('demoSay').textContent = `„${say(x)}“`;
  let sum = 0;
  list.forEach(([, qty, u, price], i) => {
    const row = $('demoRows').children[i];
    const total = Math.round(qty * (state.price[key(i)] ?? price));
    sum += total;
    row.children[1].textContent = `${f(qty)} ${u}`;
    row.children[3].textContent = `${f(total)} Kč`;
  });
  $('demoSum').textContent = `${f(sum)} Kč`;
  const w = 230 + 320 * (x - min) / (max - min), l = (640 - w) / 2;
  $('demoPlan').innerHTML = (unit === 'ks' ? '' : P(`M${l} 20v16M${l} 28h${w / 2 - 52}M${l + w / 2 + 52} 28h${w / 2 - 52}M${l + w} 20v16`, O, 2))
    + `<text x="320" y="35" fill="#fff" text-anchor="middle" font-size="22" font-weight="750">${f(x)} ${unit}</text>` + plan(l, w, x);
}

$('demoTrades').innerHTML = D.map((d, i) => `<button type="button" data-i="${i}">${d[0]}</button>`).join('');
$('demoTrades').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) { state.trade = Number(b.dataset.i); draw(true); }
});
$('demoSize').addEventListener('input', (e) => { state.size[state.trade] = Number(e.target.value); draw(); });
$('demoRows').addEventListener('input', (e) => {
  const v = parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.'));
  state.price[key(e.target.dataset.i)] = v >= 0 ? v : 0;
  draw();
});
draw(true);
root.hidden = false;
})();
