// Šablony podle oboru: na co se má AI u zakázky ptát a vzorové položky ceníku (bez cen, ty doplní řemeslník).
// Položky doplněné 21. 12. 2026 podle průzkumu běžných českých ceníků (výjezd, hodinová práce, demontáž, velkoformát…).
const P = (category, name, unit, kind = 'prace') => ({ category, name, unit, kind });

// Doporučená sada: jen výchozí návrh, řemeslník si ji upraví a uloží sám. match = slova, podle kterých se položka hledá
// v jeho ceníku (víc možností odděluje „|“), name/unit = jak se položka jmenuje v šabloně oboru, pak množství na jednotku sady,
// navíc jednou za použití a zaokrouhlení nahoru na celé.
const R = (match, name, unit, per_unit, fixed = 0, round_up = 0) => ({ match: match.split('|'), name, unit, per_unit, fixed, round_up });

export const TRADES = {
  ploty: {
    name: 'Ploty a brány',
    hint: 'U plotu hlídej délku a výšku, typ výplně (3D panel, pletivo, dřevo, plaňky), počet branek a bran, rohy a konce (vzpěry), podhrabové desky, betonování sloupků a svažitý terén.',
    items: [
      P('Materiál', 'Plotový panel 3D', 'ks', 'material'), P('Materiál', 'Sloupek plotový', 'ks', 'material'), P('Materiál', 'Podhrabová deska', 'ks', 'material'),
      P('Materiál', 'Držák podhrabové desky', 'ks', 'material'), P('Materiál', 'Branka jednokřídlá', 'ks', 'material'), P('Beton', 'Beton do patek', 'pytel', 'beton'),
      P('Práce', 'Montáž plotu', 'm'), P('Práce', 'Výkop a betonáž patky', 'ks'), P('Práce', 'Montáž branky', 'ks'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'plot1', name: 'Panelový plot', unit: 'bm', explain: 'Panel má 2,5 m, proto 0,4 panelu a sloupku na metr, jeden sloupek navíc na konec a 2 pytle betonu na sloupek.', rows: [
        R('plotový panel|panel 3d', 'Plotový panel 3D', 'ks', 0.4, 0, 1), R('sloupek', 'Sloupek plotový', 'ks', 0.4, 1, 1), R('beton', 'Beton do patek', 'pytel', 0.8, 2, 1),
        R('výkop|jamky|betonáž patky', 'Výkop a betonáž patky', 'ks', 0.4, 1, 1), R('montáž plotu|montáž panelového', 'Montáž plotu', 'm', 1)] },
      { code: 'pletivo1', name: 'Pletivový plot', unit: 'bm', explain: 'Role pletiva má 25 m, sloupky jsou po 3 metrech, napínací drát ve 3 řadách z role 52 m, 2 vzpěry na konce a 2 pytle betonu na sloupek. Za každý roh přidejte 2 vzpěry.', rows: [
        R('pletivo', 'Pletivo, role 25 m', 'role', 0.04, 0, 1), R('sloupek pletivo|sloupek', 'Sloupek plotový', 'ks', 0.3333, 1, 1), R('napínací drát', 'Napínací drát, role 52 m', 'role', 0.0577, 0, 1),
        R('vzpěra', 'Vzpěra', 'ks', 0, 2, 1), R('beton', 'Beton do patek', 'pytel', 0.6666, 2, 1), R('montáž pletiva|montáž plotu', 'Montáž plotu', 'm', 1)] },
      { code: 'branka1', name: 'Branka', unit: 'ks', explain: 'Jedna branka, 2 sloupky a 2 pytle betonu na sloupek.', rows: [
        R('branka', 'Branka jednokřídlá', 'ks', 1), R('sloupek', 'Sloupek plotový', 'ks', 2), R('beton', 'Beton do patek', 'pytel', 4), R('montáž branky|osazení branky', 'Montáž branky', 'ks', 1)] },
    ],
  },
  elektro: {
    name: 'Elektroinstalace',
    hint: 'U elektra hlídej počet zásuvek, vypínačů a světelných vývodů, délky tras kabelů, rozvaděč a jističe, sekání a zednické zapravení drážek a revizi. U drobných oprav se ptej, jestli se účtuje výjezd a hodinová práce.',
    items: [
      P('Materiál', 'Kabel CYKY 3×2,5', 'm', 'material'), P('Materiál', 'Kabel CYKY 3×1,5', 'm', 'material'), P('Materiál', 'Zásuvka', 'ks', 'material'),
      P('Materiál', 'Vypínač', 'ks', 'material'), P('Materiál', 'Krabice pod omítku', 'ks', 'material'), P('Materiál', 'Jistič', 'ks', 'material'),
      P('Práce', 'Montáž zásuvky nebo vypínače', 'ks'), P('Práce', 'Výměna zásuvky nebo vypínače', 'ks'), P('Práce', 'Světelný vývod', 'ks'),
      P('Práce', 'Tažení kabelu', 'm'), P('Práce', 'Sekání drážky', 'm'), P('Práce', 'Zapravení drážky', 'm'), P('Práce', 'Montáž rozvaděče', 'ks'),
      P('Práce', 'Revize elektroinstalace', 'ks'), P('Práce', 'Hodinová práce', 'h'), P('Doprava', 'Výjezd', 'ks', 'doprava'),
    ],
    kits: [
      { code: 'zasuvka1', name: 'Nová zásuvka', unit: 'ks', explain: 'Odhad na jednu zásuvku: 5 m kabelu a 2 m drážky. Délky upravte podle toho, jak vám to obvykle vychází.', rows: [
        R('zásuvka', 'Zásuvka', 'ks', 1), R('krabice', 'Krabice pod omítku', 'ks', 1), R('kabel 2,5|cyky 2,5', 'Kabel CYKY 3×2,5', 'm', 5), R('montáž zásuvky', 'Montáž zásuvky nebo vypínače', 'ks', 1),
        R('tažení kabelu', 'Tažení kabelu', 'm', 5), R('sekání|drážkování', 'Sekání drážky', 'm', 2), R('zapravení drážky', 'Zapravení drážky', 'm', 2)] },
      { code: 'svetlo1', name: 'Světlo s vypínačem', unit: 'ks', explain: 'Odhad na jeden světelný vývod s vypínačem: 8 m kabelu a 2 m drážky. Délky upravte podle svých zakázek.', rows: [
        R('světelný vývod|světla', 'Světelný vývod', 'ks', 1), R('vypínač', 'Vypínač', 'ks', 1), R('krabice', 'Krabice pod omítku', 'ks', 1), R('kabel 1,5|cyky 1,5', 'Kabel CYKY 3×1,5', 'm', 8),
        R('montáž vypínače', 'Montáž zásuvky nebo vypínače', 'ks', 1), R('tažení kabelu', 'Tažení kabelu', 'm', 8), R('sekání|drážkování', 'Sekání drážky', 'm', 2), R('zapravení drážky', 'Zapravení drážky', 'm', 2)] },
    ],
  },
  voda: {
    name: 'Voda, topení, plyn',
    hint: 'U instalatérských prací hlídej počet zařizovacích předmětů, délky rozvodů vody a odpadu, materiál potrubí, topná tělesa, zdroj tepla, tlakovou zkoušku a revizi plynu. U drobných oprav se ptej na výjezd a hodinovou práci.',
    items: [
      P('Materiál', 'Potrubí PPR 20', 'm', 'material'), P('Materiál', 'Odpadní potrubí HT 50', 'm', 'material'), P('Materiál', 'Kulový ventil', 'ks', 'material'),
      P('Materiál', 'Radiátor', 'ks', 'material'), P('Práce', 'Montáž rozvodu vody', 'm'), P('Práce', 'Montáž odpadu', 'm'),
      P('Práce', 'Montáž zařizovacího předmětu', 'ks'), P('Práce', 'Montáž WC', 'ks'), P('Práce', 'Montáž závěsného WC s předstěnou', 'ks'),
      P('Práce', 'Výměna baterie', 'ks'), P('Práce', 'Montáž bojleru', 'ks'), P('Práce', 'Montáž radiátoru', 'ks'), P('Práce', 'Tlaková zkouška', 'ks'),
      P('Práce', 'Hodinová práce', 'h'), P('Doprava', 'Výjezd', 'ks', 'doprava'),
    ],
    kits: [
      { code: 'wc1', name: 'Výměna WC', unit: 'ks', explain: 'Montáž jednoho WC s novým uzavíracím ventilem a jeden výjezd na zakázku.', rows: [
        R('montáž wc|výměna wc', 'Montáž WC', 'ks', 1), R('kulový ventil|rohový ventil', 'Kulový ventil', 'ks', 1), R('výjezd', 'Výjezd', 'ks', 0, 1)] },
      { code: 'bojler1', name: 'Výměna bojleru', unit: 'ks', explain: 'Montáž jednoho bojleru, 2 ventily (studená a teplá voda) a jeden výjezd na zakázku.', rows: [
        R('montáž bojleru|výměna bojleru', 'Montáž bojleru', 'ks', 1), R('kulový ventil', 'Kulový ventil', 'ks', 2), R('výjezd', 'Výjezd', 'ks', 0, 1)] },
    ],
  },
  malir: {
    name: 'Malování a nátěry',
    hint: 'U malování hlídej plochu stěn a stropů (rozměry místností a výška), počet vrstev, penetraci, opravy a tmelení, zakrývání a vystěhování nábytku a barvu nebo odstín (bílá, nebo barevný odstín za příplatek). Plocha k malování je plocha stěn a stropů, ne podlahy.',
    items: [
      P('Materiál', 'Barva interiérová', 'l', 'material'), P('Materiál', 'Penetrace', 'l', 'material'), P('Materiál', 'Zakrývací fólie a páska', 'ks', 'material'),
      P('Práce', 'Malba stěn a stropů', 'm2'), P('Práce', 'Malba barevným odstínem', 'm2'), P('Práce', 'Penetrace podkladu', 'm2'),
      P('Práce', 'Škrábání staré malby', 'm2'), P('Práce', 'Tmelení a opravy', 'm2'), P('Práce', 'Stěrkování', 'm2'), P('Práce', 'Nátěr radiátoru', 'ks'),
      P('Práce', 'Lakování dveří', 'ks'), P('Práce', 'Zakrytí a úklid', 'místnost'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'malba1', name: 'Bílá malba', unit: 'm²', explain: 'Dvě vrstvy: litr barvy vystačí zhruba na 8 m² jedné vrstvy, tedy 0,25 l na metr. Počítá se plocha stěn a stropů, ne podlahy.', rows: [
        R('malba bílá|malba stěn', 'Malba stěn a stropů', 'm2', 1), R('penetrace', 'Penetrace podkladu', 'm2', 1), R('barva interiérová', 'Barva interiérová', 'l', 0.25, 0, 1)] },
      { code: 'barva1', name: 'Barevná malba', unit: 'm²', explain: 'Dvě vrstvy barevného odstínu s penetrací, 0,25 l barvy na metr. Sytý odstín může potřebovat třetí vrstvu.', rows: [
        R('malba barevná|barevným odstínem', 'Malba barevným odstínem', 'm2', 1), R('penetrace', 'Penetrace podkladu', 'm2', 1), R('barva interiérová', 'Barva interiérová', 'l', 0.25, 0, 1)] },
    ],
  },
  obklady: {
    name: 'Obklady a dlažby',
    hint: 'U obkladů hlídej plochu obkladu a dlažby zvlášť, formát dlaždic, prořez (obvykle 10 %), hydroizolaci v mokrých zónách, lišty a rohy, spárování a vyrovnání podkladu. Velkoformát (nad 60×60) a mozaika mají vyšší cenu za m2, kamenické rohy a sokly se počítají v metrech.',
    items: [
      P('Materiál', 'Lepidlo flexibilní', 'pytel', 'material'), P('Materiál', 'Spárovací hmota', 'kg', 'material'), P('Materiál', 'Hydroizolace', 'm2', 'material'),
      P('Materiál', 'Ukončovací lišta', 'ks', 'material'), P('Práce', 'Pokládka obkladu', 'm2'), P('Práce', 'Pokládka dlažby', 'm2'),
      P('Práce', 'Pokládka velkoformátu', 'm2'), P('Práce', 'Pokládka mozaiky', 'm2'), P('Práce', 'Hydroizolace', 'm2'), P('Práce', 'Vyrovnání podkladu', 'm2'),
      P('Práce', 'Spárování', 'm2'), P('Práce', 'Kamenický roh (řez 45°)', 'm'), P('Práce', 'Sokl', 'm'), P('Práce', 'Silikonování', 'm'),
      P('Práce', 'Otvor do obkladu', 'ks'), P('Práce', 'Odstranění starého obkladu', 'm2'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'obklad1', name: 'Obklad stěn', unit: 'm²', explain: 'Lepidla zhruba 4,5 kg na metr (pytel 25 kg), spárovací hmoty zhruba 0,4 kg na metr. U většího formátu lepidla přidejte.', rows: [
        R('pokládka obkladu|obklad stěn', 'Pokládka obkladu', 'm2', 1), R('penetrace', 'Penetrace podkladu', 'm2', 1), R('lepidlo', 'Lepidlo flexibilní', 'pytel', 0.18, 0, 1), R('spárovací hmota', 'Spárovací hmota', 'kg', 0.4, 0, 1)] },
      { code: 'dlazba1', name: 'Dlažba na podlahu', unit: 'm²', explain: 'Lepidla zhruba 6 kg na metr (pytel 25 kg), spárovací hmoty zhruba 0,4 kg na metr.', rows: [
        R('pokládka dlažby|dlažba', 'Pokládka dlažby', 'm2', 1), R('penetrace', 'Penetrace podkladu', 'm2', 1), R('lepidlo', 'Lepidlo flexibilní', 'pytel', 0.24, 0, 1), R('spárovací hmota', 'Spárovací hmota', 'kg', 0.4, 0, 1)] },
    ],
  },
  zednik: {
    name: 'Zednické práce',
    hint: 'U zednických prací hlídej rozměry zdí a otvorů, druh zdiva, omítky (vrstvy), bourání a odvoz suti, lešení a překlady, průrazy a osazení zárubní.',
    items: [
      P('Materiál', 'Tvárnice', 'ks', 'material'), P('Materiál', 'Malta nebo lepidlo na zdivo', 'pytel', 'material'), P('Materiál', 'Omítka', 'pytel', 'material'),
      P('Práce', 'Zdění příčky', 'm2'), P('Práce', 'Jádrová omítka', 'm2'), P('Práce', 'Štuková omítka', 'm2'), P('Práce', 'Stěrka s perlinkou', 'm2'),
      P('Práce', 'Bourání', 'm2'), P('Práce', 'Průraz nebo nový otvor', 'ks'), P('Práce', 'Zazdění otvoru', 'm2'), P('Práce', 'Osazení zárubně', 'ks'),
      P('Práce', 'Odvoz suti', 'kontejner'), P('Práce', 'Hodinová práce', 'h'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'pricka1', name: 'Příčka z tvárnic', unit: 'm²', explain: 'Tvárnice 500×250 mm, tedy 8 kusů na metr, a zhruba 1,75 kg lepidla na metr u příčky 10 cm (pytel 25 kg).', rows: [
        R('zdění příčky', 'Zdění příčky', 'm2', 1), R('tvárnice', 'Tvárnice', 'ks', 8, 0, 1), R('lepidlo zdivo|malta', 'Malta nebo lepidlo na zdivo', 'pytel', 0.07, 0, 1)] },
      { code: 'omitka1', name: 'Omítka jádrová a štuková', unit: 'm²', explain: 'Jádrová omítka 1 cm spotřebuje zhruba 16 kg na metr, tedy 0,64 pytle po 25 kg. Štuk počítá jen práci, materiál si přidejte.', rows: [
        R('jádrová omítka', 'Jádrová omítka', 'm2', 1), R('štuková omítka', 'Štuková omítka', 'm2', 1), R('omítka', 'Omítka', 'pytel', 0.64, 0, 1)] },
    ],
  },
  podlahy: {
    name: 'Podlahy',
    hint: 'U podlah hlídej plochu místností, druh krytiny (vinyl, laminát, dřevo), podložku, vyrovnání a stěrku, demontáž staré podlahy, lišty a přechody. Plovoucí a lepená podlaha se počítají zvlášť, stejně tak zkrácení dveří.',
    items: [
      P('Materiál', 'Podlahová krytina', 'm2', 'material'), P('Materiál', 'Podložka', 'm2', 'material'), P('Materiál', 'Soklová lišta', 'm', 'material'),
      P('Materiál', 'Přechodová lišta', 'ks', 'material'),
      P('Práce', 'Pokládka plovoucí podlahy', 'm2'), P('Práce', 'Pokládka lepeného vinylu', 'm2'), P('Práce', 'Penetrace a broušení podkladu', 'm2'),
      P('Práce', 'Samonivelační stěrka', 'm2'), P('Práce', 'Montáž lišt', 'm'), P('Práce', 'Zkrácení dveří', 'ks'), P('Práce', 'Demontáž a likvidace staré podlahy', 'm2'),
      P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'podlaha1', name: 'Plovoucí podlaha', unit: 'm²', explain: 'Krytina s prořezem 10 %, podložka 5 % navíc a zhruba 1 m lišty na metr podlahy. U malých místností bývá lišt víc.', rows: [
        R('podlahová krytina|laminát', 'Podlahová krytina', 'm2', 1.1), R('podložka', 'Podložka', 'm2', 1.05), R('pokládka plovoucí', 'Pokládka plovoucí podlahy', 'm2', 1), R('soklová lišta', 'Soklová lišta', 'm', 1), R('montáž lišt', 'Montáž lišt', 'm', 1)] },
      { code: 'vinyl1', name: 'Lepený vinyl', unit: 'm²', explain: 'Krytina s prořezem 10 % a příprava podkladu na celé ploše: broušení, penetrace a samonivelační stěrka.', rows: [
        R('podlahová krytina|vinyl', 'Podlahová krytina', 'm2', 1.1), R('penetrace', 'Penetrace a broušení podkladu', 'm2', 1), R('samonivelační', 'Samonivelační stěrka', 'm2', 1), R('lepeného vinylu', 'Pokládka lepeného vinylu', 'm2', 1)] },
    ],
  },
  strechy: {
    name: 'Střechy a klempířství',
    hint: 'U střech hlídej plochu a sklon střechy, druh krytiny, latě a kontralatě, fólii, okapy a svody (délky), oplechování a lešení nebo plošinu, demontáž a odvoz staré krytiny, komíny a střešní okna.',
    items: [
      P('Materiál', 'Střešní krytina', 'm2', 'material'), P('Materiál', 'Difuzní fólie', 'm2', 'material'), P('Materiál', 'Latě', 'm', 'material'),
      P('Materiál', 'Okapový žlab', 'm', 'material'), P('Materiál', 'Svod', 'm', 'material'), P('Práce', 'Demontáž a odvoz staré krytiny', 'm2'),
      P('Práce', 'Montáž latí a kontralatí', 'm2'), P('Práce', 'Pokládka fólie', 'm2'), P('Práce', 'Pokládka krytiny', 'm2'), P('Práce', 'Montáž okapů a svodů', 'm'),
      P('Práce', 'Oplechování komína', 'ks'), P('Práce', 'Montáž střešního okna', 'ks'), P('Práce', 'Lešení', 'm2'), P('Práce', 'Hodinová práce', 'h'),
      P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'strecha1', name: 'Nová krytina', unit: 'm²', explain: 'Krytina s rezervou 10 %, fólie 15 % na přesahy a zhruba 4 m latí a kontralatí na metr střechy (latě po 35 cm). Rozteč latí se liší podle krytiny.', rows: [
        R('střešní krytina', 'Střešní krytina', 'm2', 1.1), R('difuzní fólie|fólie', 'Difuzní fólie', 'm2', 1.15), R('latě', 'Latě', 'm', 4), R('pokládka fólie', 'Pokládka fólie', 'm2', 1),
        R('montáž latí', 'Montáž latí a kontralatí', 'm2', 1), R('pokládka krytiny', 'Pokládka krytiny', 'm2', 1)] },
      { code: 'okap1', name: 'Okap se svodem', unit: 'bm', explain: 'Žlab a montáž na délku okapu a jeden svod dlouhý 3 m. Délku svodu upravte podle výšky domu.', rows: [
        R('okapový žlab|žlab', 'Okapový žlab', 'm', 1), R('svod', 'Svod', 'm', 0, 3), R('montáž okapů', 'Montáž okapů a svodů', 'm', 1, 3)] },
    ],
  },
  zahrada: {
    name: 'Zahrady a terénní úpravy',
    hint: 'U zahrad hlídej plochu trávníku nebo záhonů, zemní práce a odvoz zeminy, dlažbu a obrubníky, závlahu a výsadbu (počty rostlin). Trávník výsevem nebo kobercem, u velkých ploch bývá cena za m2 nižší.',
    items: [
      P('Materiál', 'Travní osivo', 'kg', 'material'), P('Materiál', 'Zahradní substrát', 'm3', 'material'), P('Materiál', 'Obrubník', 'ks', 'material'),
      P('Materiál', 'Kobercový trávník', 'm2', 'material'), P('Materiál', 'Mulčovací kůra', 'm3', 'material'),
      P('Práce', 'Založení trávníku výsevem', 'm2'), P('Práce', 'Pokládka travního koberce', 'm2'), P('Práce', 'Zemní práce', 'm3'),
      P('Práce', 'Pokládka zámkové dlažby', 'm2'), P('Práce', 'Osazení obrubníku', 'm'), P('Práce', 'Výsadba', 'ks'), P('Práce', 'Mulčování', 'm2'),
      P('Práce', 'Sečení trávníku', 'm2'), P('Práce', 'Hodinová práce', 'h'), P('Doprava', 'Doprava', 'km', 'doprava'),
    ],
    kits: [
      { code: 'travnik1', name: 'Trávník výsevem', unit: 'm²', explain: 'Osiva zhruba 30 g na metr a vrstva substrátu 5 cm.', rows: [
        R('založení trávníku', 'Založení trávníku výsevem', 'm2', 1), R('osivo', 'Travní osivo', 'kg', 0.03), R('substrát', 'Zahradní substrát', 'm3', 0.05)] },
      { code: 'koberec1', name: 'Travní koberec', unit: 'm²', explain: 'Koberec s rezervou 5 % na ořez a vrstva substrátu 3 cm.', rows: [
        R('pokládka travního koberce', 'Pokládka travního koberce', 'm2', 1), R('kobercový trávník|travní koberec', 'Kobercový trávník', 'm2', 1.05), R('substrát', 'Zahradní substrát', 'm3', 0.03)] },
    ],
  },
};

export const tradeKey = (k) => (Object.prototype.hasOwnProperty.call(TRADES, k) ? k : '');
export const tradeList = () => Object.entries(TRADES).map(([id, t]) => ({ id, name: t.name, items: t.items.length }));
