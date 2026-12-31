// Postup: jak s Kraftem pracovat krok za krokem. Texty i snímky jsou schválně tady a ne v public/,
// aby se k nim dostal jen přihlášený uživatel (GET /api/guide a /api/guide/img/:name).
import firma from './postup/firma.webp';
import cenik from './postup/cenik.webp';
import zadani from './postup/zadani.webp';
import otazky from './postup/otazky.webp';
import navrh from './postup/navrh.webp';
import polozky from './postup/polozky.webp';
import zakaznik from './postup/zakaznik.webp';
import nahled from './postup/nahled.webp';
import odeslani from './postup/odeslani.webp';
import vystaveni from './postup/vystaveni.webp';

const IMAGES = { firma, cenik, zadani, otazky, navrh, polozky, zakaznik, nahled, odeslani, vystaveni };

// need: oprávnění, bez kterého krok nedává smysl (kolega firmu nezakládá). link: kam krok v aplikaci vede.
export const STEPS = [
  { id: 'firma', title: 'Načtěte svou firmu', need: 'company', link: ['#/firmy', 'Otevřít Firmy'],
    text: ['Dejte Přidat firmu, zadejte IČO a potom Načíst z ARES. Název a adresa se doplní samy.', 'Přidejte telefon a e-mail, zákazník je uvidí na nabídce.', 'Číslo účtu stačí doplnit před první zálohou nebo fakturou. Nakonec dejte Uložit firmu.'],
    images: [['firma', 'Údaje firmy s telefonem, e-mailem a volbou plátce DPH']] },
  { id: 'cenik', title: 'Připravte si ceník', link: ['#/cenik/polozky', 'Otevřít Ceník'],
    text: ['Máte ceník od dodavatele? Nahrajte PDF, fotku nebo CSV. Krafto položky přečte, vy je zkontrolujete a uložíte.', 'Nemáte ho? Vložte vzorové položky pro svůj obor a doplňte k nim ceny.', 'Když jsou v ceníku nákupní ceny, nastavte si v Nastavení přirážku.'],
    images: [['cenik', 'Ceník rozdělený na práci, materiál a dopravu']] },
  { id: 'zakazka', title: 'Popište zakázku', link: ['#/nabidky', 'Otevřít Nabídky'],
    text: ['Založte novou nabídku. V Rychlém zadání zakázku napište, nadiktujte nebo přidejte fotky a dejte Navrhnout položky.', 'Když chybí něco důležitého, Krafto se zeptá. Odpovězte a dejte Dopočítat nabídku.', 'Co nechcete, odškrtněte. Pak dejte Přidat vybrané do nabídky.'],
    tip: 'Jde to i bez AI: položky vyhledáte v ceníku a přidáte ručně.',
    images: [['zadani', 'Popis koupelny v Rychlém zadání a tlačítko Navrhnout položky'], ['otazky', 'Doplňující otázky k zakázce'], ['navrh', 'Navržené položky s množstvím a cenou']] },
  { id: 'kontrola', title: 'Zkontrolujte položky a zákazníka',
    text: ['Upravte množství nebo cenu. Součet dole se hned přepočítá.', 'Vyplňte jméno a e-mail zákazníka.', 'Pokud chcete zálohu, nastavte ji procentem nebo pevnou částkou.'],
    images: [['polozky', 'Položky v nabídce a součet 31 940 Kč'], ['zakaznik', 'Údaje zákazníka a předmět nabídky']] },
  { id: 'odeslani', title: 'Pošlete nabídku',
    text: ['Dole přepněte na Cenová nabídka a prohlédněte si ji.', 'Dejte Odeslat e-mailem, nebo vytvořte odkaz a pošlete ho přes SMS či WhatsApp.'],
    tip: 'Aby e-maily z Krafta odcházely, potvrďte svou adresu odkazem, který jsme vám poslali při registraci.',
    images: [['nahled', 'Náhled nabídky s tlačítkem Odeslat e-mailem'], ['odeslani', 'Okno pro odeslání nabídky zákazníkovi']] },
  { id: 'potvrzeni', title: 'Počkejte na potvrzení',
    text: ['Zákazník nabídku otevře v telefonu a přijme ji jedním tlačítkem.', 'Vám přijde e-mail a nabídka dostane stav Přijatá.', 'Když se neozve, může mu Krafto nabídku samo připomenout. Zapíná se to v Nastavení.'],
    images: [['/img/web/zakazka-nabidka.webp', 'Nabídka otevřená v telefonu zákazníka'], ['/img/web/zakazka-prehled.webp', 'Přehled nabídek se stavem Přijatá']] },
  { id: 'faktura', title: 'Vystavte fakturu',
    text: ['V nabídce dole přepněte na Faktura. Položky i údaje zákazníka už jsou vyplněné.', 'Zkontrolujte datum a splatnost a zapište zálohu, pokud ji zákazník zaplatil.', 'Dejte Vystavit fakturu a pošlete ji.'],
    images: [['vystaveni', 'Datum, splatnost a zaplacená záloha před vystavením faktury'], ['/img/web/zakazka-faktura.webp', 'Hotová faktura']] },
  { id: 'platby', title: 'Hlídejte platby a výdaje', link: ['#/faktury', 'Otevřít Faktury'],
    text: ['Ve Fakturách vidíte, co je zaplacené a co ne. Platbu zapíšete po otevření faktury.', 'Do Výdajů můžete zapsat nákup a vyfotit účtenku. Je to nepovinné.', 'Podklady pro účetní stáhnete jako jeden soubor za měsíc, čtvrtletí nebo rok.'],
    images: [] },
];

export const guideImage = (name) => (Object.hasOwn(IMAGES, name) ? IMAGES[name] : null);
