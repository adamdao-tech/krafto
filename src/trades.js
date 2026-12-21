// Šablony podle oboru: na co se má AI u zakázky ptát a vzorové položky ceníku (bez cen, ty doplní řemeslník).
const P = (category, name, unit, kind = 'prace') => ({ category, name, unit, kind });

export const TRADES = {
  ploty: {
    name: 'Ploty a brány',
    hint: 'U plotu hlídej délku a výšku, typ výplně (3D panel, pletivo, dřevo, plaňky), počet branek a bran, rohy a konce (vzpěry), podhrabové desky, betonování sloupků a svažitý terén.',
    items: [
      P('Materiál', 'Plotový panel 3D', 'ks', 'material'), P('Materiál', 'Sloupek plotový', 'ks', 'material'), P('Materiál', 'Podhrabová deska', 'ks', 'material'),
      P('Materiál', 'Držák podhrabové desky', 'ks', 'material'), P('Materiál', 'Branka jednokřídlá', 'ks', 'material'), P('Beton', 'Beton do patek', 'pytel', 'beton'),
      P('Práce', 'Montáž plotu', 'm'), P('Práce', 'Výkop a betonáž patky', 'ks'), P('Práce', 'Montáž branky', 'ks'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
  },
  elektro: {
    name: 'Elektroinstalace',
    hint: 'U elektra hlídej počet zásuvek, vypínačů a světelných vývodů, délky tras kabelů, rozvaděč a jističe, sekání a zednické zapravení drážek a revizi.',
    items: [
      P('Materiál', 'Kabel CYKY 3×2,5', 'm', 'material'), P('Materiál', 'Kabel CYKY 3×1,5', 'm', 'material'), P('Materiál', 'Zásuvka', 'ks', 'material'),
      P('Materiál', 'Vypínač', 'ks', 'material'), P('Materiál', 'Krabice pod omítku', 'ks', 'material'), P('Materiál', 'Jistič', 'ks', 'material'),
      P('Práce', 'Montáž zásuvky nebo vypínače', 'ks'), P('Práce', 'Tažení kabelu', 'm'), P('Práce', 'Sekání drážky', 'm'), P('Práce', 'Revize elektroinstalace', 'ks'),
    ],
  },
  voda: {
    name: 'Voda, topení, plyn',
    hint: 'U instalatérských prací hlídej počet zařizovacích předmětů, délky rozvodů vody a odpadu, materiál potrubí, topná tělesa, zdroj tepla, tlakovou zkoušku a revizi plynu.',
    items: [
      P('Materiál', 'Potrubí PPR 20', 'm', 'material'), P('Materiál', 'Odpadní potrubí HT 50', 'm', 'material'), P('Materiál', 'Kulový ventil', 'ks', 'material'),
      P('Materiál', 'Radiátor', 'ks', 'material'), P('Práce', 'Montáž rozvodu vody', 'm'), P('Práce', 'Montáž odpadu', 'm'),
      P('Práce', 'Montáž zařizovacího předmětu', 'ks'), P('Práce', 'Montáž radiátoru', 'ks'), P('Práce', 'Tlaková zkouška', 'ks'),
    ],
  },
  malir: {
    name: 'Malování a nátěry',
    hint: 'U malování hlídej plochu stěn a stropů (rozměry místností a výška), počet vrstev, penetraci, opravy a tmelení, zakrývání a vystěhování nábytku a barvu nebo odstín.',
    items: [
      P('Materiál', 'Barva interiérová', 'l', 'material'), P('Materiál', 'Penetrace', 'l', 'material'), P('Materiál', 'Zakrývací fólie a páska', 'ks', 'material'),
      P('Práce', 'Malba stěn a stropů', 'm2'), P('Práce', 'Penetrace podkladu', 'm2'), P('Práce', 'Tmelení a opravy', 'm2'), P('Práce', 'Zakrytí a úklid', 'místnost'),
    ],
  },
  obklady: {
    name: 'Obklady a dlažby',
    hint: 'U obkladů hlídej plochu obkladu a dlažby zvlášť, formát dlaždic, prořez (obvykle 10 %), hydroizolaci v mokrých zónách, lišty a rohy, spárování a vyrovnání podkladu.',
    items: [
      P('Materiál', 'Lepidlo flexibilní', 'pytel', 'material'), P('Materiál', 'Spárovací hmota', 'kg', 'material'), P('Materiál', 'Hydroizolace', 'm2', 'material'),
      P('Materiál', 'Ukončovací lišta', 'ks', 'material'), P('Práce', 'Pokládka obkladu', 'm2'), P('Práce', 'Pokládka dlažby', 'm2'),
      P('Práce', 'Hydroizolace', 'm2'), P('Práce', 'Vyrovnání podkladu', 'm2'), P('Práce', 'Spárování', 'm2'),
    ],
  },
  zednik: {
    name: 'Zednické práce',
    hint: 'U zednických prací hlídej rozměry zdí a otvorů, druh zdiva, omítky (vrstvy), bourání a odvoz suti, lešení a překlady.',
    items: [
      P('Materiál', 'Tvárnice', 'ks', 'material'), P('Materiál', 'Malta nebo lepidlo na zdivo', 'pytel', 'material'), P('Materiál', 'Omítka', 'pytel', 'material'),
      P('Práce', 'Zdění příčky', 'm2'), P('Práce', 'Omítka', 'm2'), P('Práce', 'Bourání', 'm2'), P('Práce', 'Odvoz suti', 'kontejner'),
    ],
  },
  podlahy: {
    name: 'Podlahy',
    hint: 'U podlah hlídej plochu místností, druh krytiny (vinyl, laminát, dřevo), podložku, vyrovnání a stěrku, demontáž staré podlahy, lišty a přechody.',
    items: [
      P('Materiál', 'Podlahová krytina', 'm2', 'material'), P('Materiál', 'Podložka', 'm2', 'material'), P('Materiál', 'Soklová lišta', 'm', 'material'),
      P('Práce', 'Pokládka podlahy', 'm2'), P('Práce', 'Samonivelační stěrka', 'm2'), P('Práce', 'Montáž lišt', 'm'), P('Práce', 'Demontáž staré podlahy', 'm2'),
    ],
  },
  strechy: {
    name: 'Střechy a klempířství',
    hint: 'U střech hlídej plochu a sklon střechy, druh krytiny, latě a kontralatě, fólii, okapy a svody (délky), oplechování a lešení nebo plošinu.',
    items: [
      P('Materiál', 'Střešní krytina', 'm2', 'material'), P('Materiál', 'Difuzní fólie', 'm2', 'material'), P('Materiál', 'Latě', 'm', 'material'),
      P('Materiál', 'Okapový žlab', 'm', 'material'), P('Materiál', 'Svod', 'm', 'material'), P('Práce', 'Pokládka krytiny', 'm2'),
      P('Práce', 'Montáž okapů a svodů', 'm'), P('Práce', 'Lešení', 'm2'),
    ],
  },
  zahrada: {
    name: 'Zahrady a terénní úpravy',
    hint: 'U zahrad hlídej plochu trávníku nebo záhonů, zemní práce a odvoz zeminy, dlažbu a obrubníky, závlahu a výsadbu (počty rostlin).',
    items: [
      P('Materiál', 'Travní osivo', 'kg', 'material'), P('Materiál', 'Zahradní substrát', 'm3', 'material'), P('Materiál', 'Obrubník', 'ks', 'material'),
      P('Práce', 'Založení trávníku', 'm2'), P('Práce', 'Zemní práce', 'm3'), P('Práce', 'Pokládka zámkové dlažby', 'm2'), P('Práce', 'Výsadba', 'ks'),
    ],
  },
};

export const tradeKey = (k) => (Object.prototype.hasOwnProperty.call(TRADES, k) ? k : '');
export const tradeList = () => Object.entries(TRADES).map(([id, t]) => ({ id, name: t.name, items: t.items.length }));
