// Krafto – API pro nabídky řemeslníků. Statické soubory (public/) obsluhuje ASSETS.
//
// IZOLACE ÚČTŮ: každý endpoint (kromě registrace/přihlášení) běží s ověřenou session
// a každý SQL dotaz nad daty filtruje `tenant_id = ?` z této session. Co smí člen týmu, určuje src/access.js. ID z URL nebo těla
// požadavku se nikdy nepoužije bez této podmínky. Soubory v R2 mají klíč t/<tenant_id>/…
// a vydávají se jen přes záznam v tabulce files se stejným tenant_id.

import { HttpError, json, uid, now, today, readJson, str, num, round2, bufToBase64 } from './util.js';
import {
  hashPassword, safeEqual, createSession, destroySession, clearCookie, requireSession, homeTenant,
  checkLoginThrottle, recordFailedLogin, isAdminEmail, hitLimit, clientIp, createAuthToken, consumeAuthToken, verifyByToken, newShareToken,
} from './auth.js';
import { cleanQuestions, AI_MODELS, AI_EFFORTS, extractPricelist, applyVat, planNeeds, proposeLines, transcribe, fileBlock } from './ai.js';
import { docPdf, splitPdf, kc, dateCz, platformInvoicePdf } from './pdf.js';
import { czIban, discountOf, dueOf, depositSet, legacyDeposit, DEPOSIT_TYPES } from './docs.js';
import { snapshotOf, fromVersion, latestVersion, getVersion, listVersions, assertSendable, ensureVersion, publishVersion, acceptVersion, restoreVersion, docState } from './versions.js';
import { sendMail, mailReady, layout, escHtml, emailOk, mailButton } from './mail.js';
import { addMonths, planAt, remaining, schedule, changeOptions } from './schedule.js';
import { PLANS, PRICES, PAID, PACKS, PACK_PLANS, publicPlans, isPack, productName, planKey, effectivePlan, TRIAL_DAYS, addDays, trialOver, MAIL_LIMITS, mailsSent, getUsage, aiLimitFor, withAi, useAi, refundAi, checkQuoteAllowed, checkCompanyAllowed, teamSeats } from './plans.js';
import { quotePage, notFoundPage, acceptState, PUBLIC_HEADERS } from './public.js';
import { TRADES, tradeKey, tradeList } from './trades.js';
import { STEPS, guideImage } from './guide.js';
import { previewPage, freshRequest, frameable } from './preview.js';
import { pickCatalog, matchByName, overview } from './catalog.js';
import { loadKits, saveKit, expandKit, previewKit, kitAmount } from './kits.js';
import { getSupplier, saveSupplier, supplierReady, issueInvoice, unbilled, parseInvoice, invoicesCsv, pragueDate } from './invoicing.js';
import { runBackup, backupList, dbSize, scheduledBackup, checkBackupAge } from './backup.js';
import { listAccounts, accountDetail, grant, outreach, aiToday } from './accounts.js';
import { exportZip, deleteAccount, purgeFiles, purgePending, unpaidInvoices } from './account.js';
import { listPayments, prepaidOf, readDeposit, addPayment, deletePayment, invoiceOverview, invoiceState, accountantZip, platformZip } from './income.js';
import { tenantScope, platformScope, storageUsed, listExpenses, saveExpense, deleteExpense, expenseFile } from './expenses.js';
import { ruleFor, authorize, isOwner, can, allowedCompanies, companiesJson, companyOk } from './access.js';
import { teamOverview, createInvite, renewInvite, revokeInvite, dropInvite, inspectInvite, acceptInvite, updateMember, removeMember } from './team.js';
import { newSecret, verifyTotp, otpUri, newRecoveryCodes, hashRecovery } from './totp.js';

// ---------- Nastavení účtu ----------

const DEFAULT_SETTINGS = {
  trade: '',            // obor, např. „ploty a brány“ – pomáhá AI
  tradeKey: '',         // šablona oboru (src/trades.js): na co se má AI ptát
  remind: 'off',        // připomínka neodpovězené nabídky: off | me (e-mail řemeslníkovi) | customer (zdvořilá připomínka zákazníkovi)
  remindDays: 3,
  settingsSaved: false, // řemeslník aspoň jednou uložil Nastavení (krok průvodce nastavením účtu)
  markupWork: 0,        // výchozí přirážka na práci v % (nové účty 0 %, starší mají 30 % uložené, viz migrace 0018)
  markupMaterial: 0,    // výchozí přirážka na materiál v %
  markupTransport: null, // přirážka na dopravu v %, null = stejná jako na práci
  markupConcrete: null,  // přirážka na beton v %, null = stejná jako na materiál
  vatRate: 21,
  quoteValidDays: 30,
  quoteNote: '',
  // Výchozí texty na nabídce; u každé nabídky jdou upravit před vytvořením dokumentu.
  quotePayment: 'Platba: 70 % předem na základě zálohové faktury, 30 % při předání díla.',
  depositType: 'percentage', // výchozí záloha u nové nabídky: none | percentage | fixed
  depositValue: 70,
  quoteExtra: 'Případné vícepráce nad rámec této nabídky budou po dohodě se zákazníkem doúčtovány zvlášť.',
  dueDays: 14,
  nextInvoiceNo: 1,
  nextQuoteNo: 1,
};

async function getSettings(env, tenantId) {
  const row = await env.DB.prepare('SELECT name, settings, status, ai_limit, ai_extra, quote_extra, plan, plan_until, plan_segments, trial_until FROM tenants WHERE id = ?1').bind(tenantId).first();
  if (!row) throw new HttpError(401, 'Účet neexistuje.');
  let s = {};
  try { s = JSON.parse(row.settings || '{}'); } catch { /* poškozené nastavení → výchozí */ }
  // Dřív byl text o víceprácích výchozí poznámkou; teď má vlastní pole.
  if (/^Případné vícepráce/.test(s.quoteNote || '')) s.quoteNote = '';
  // Účty z doby, kdy se záloha četla z textu: výchozí záloha odpovídá jejich textu.
  if (s.depositType === undefined && s.quotePayment !== undefined) { const d = legacyDeposit(s.quotePayment); s.depositType = d.type; s.depositValue = d.value; }
  const ep = effectivePlan(row);
  return {
    name: row.name, status: row.status, aiLimit: row.ai_limit, aiExtra: row.ai_extra || 0, quoteExtra: row.quote_extra || 0, plan: ep.plan, planInfo: ep, trialUntil: row.trial_until || null,
    settings: { ...DEFAULT_SETTINGS, ...s },
  };
}

// Výchozí přirážka podle druhu položky. Doprava a beton bez vlastní přirážky přebírají práci a materiál.
function kindMarkup(kind, s) {
  if (kind === 'material') return s.markupMaterial;
  if (kind === 'beton') return s.markupConcrete ?? s.markupMaterial;
  if (kind === 'doprava') return s.markupTransport ?? s.markupWork;
  return s.markupWork;
}

function finalPrice(item, settings) {
  const mk = item.markup != null ? item.markup : kindMarkup(item.kind, settings);
  return round2(num(item.price) * (1 + num(mk) / 100));
}

// ---------- Router ----------

const routes = [];
// auth: vyžaduje přihlášení; allowInactive: i neschválený/zablokovaný účet; admin: jen správce platformy.
function route(method, pattern, handler, { auth = true, allowInactive = false, admin = false } = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth, allowInactive, admin, rule: auth && !admin ? ruleFor(method, pattern) : null });
}

// ---------- Účet: registrace, přihlášení ----------


// Cloudflare Turnstile proti botům při registraci. Zapne se, až je nastavený TURNSTILE_SECRET (a pro
// zobrazení TURNSTILE_SITEKEY); bez nich registrace funguje jako dřív.
async function checkTurnstile(env, token, ip) {
  // Kontrola běží jen se zadaným tajným i veřejným klíčem; bez veřejného by se widget nezobrazil a registrace by nešla.
  if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITEKEY) return;
  const t = str(token, 2048);
  if (!t) throw new HttpError(400, 'Potvrďte prosím, že nejste robot (políčko nad tlačítkem).');
  const fd = new FormData();
  fd.append('secret', env.TURNSTILE_SECRET);
  fd.append('response', t);
  if (ip && ip !== 'local') fd.append('remoteip', ip);
  let r;
  try {
    r = await (await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: fd })).json();
  } catch {
    throw new HttpError(503, 'Ověření proti robotům teď nejde provést. Zkuste to prosím za chvíli.');
  }
  if (!r || !r.success) throw new HttpError(400, 'Ověření proti robotům se nepovedlo. Obnovte stránku a zkuste to znovu.');
}

// Veřejná nastavení pro prohlížeč (nic tajného).
route('GET', '/api/config', async ({ env }) => json({ turnstileSiteKey: env.TURNSTILE_SECRET ? str(env.TURNSTILE_SITEKEY, 100) : '' }), { auth: false });

// Veřejný ceník tarifů pro úvodní stránku (zdroj: src/plans.js). Bez přihlášení, nic z databáze.
route('GET', '/api/plans', async ({ env }) => json(publicPlans(env), 200, { 'cache-control': 'public, max-age=300' }), { auth: false });

// Verze obchodních podmínek (public/podminky.html). Při podstatné změně textu změň i datum tady.
const TERMS_VERSION = '2026-12-27';

route('POST', '/api/auth/register', async ({ env, request, secure, ctx }) => {
  const b = await readJson(request);
  const email = str(b.email, 200).toLowerCase();
  const password = String(b.password || '');
  const name = str(b.name, 120);
  const companyName = str(b.companyName, 200) || name || email;
  if (!emailOk(email)) throw new HttpError(400, 'Zadejte platný e-mail.');
  if (password.length < 10) throw new HttpError(400, 'Heslo musí mít aspoň 10 znaků.');
  if (password.length > 200) throw new HttpError(400, 'Heslo je příliš dlouhé.');
  if (b.terms !== true && b.terms !== 'on') throw new HttpError(400, 'Potvrďte prosím, že Krafto používáte k podnikání a souhlasíte s obchodními podmínkami.');
  // E-mail správce nejde zaregistrovat, dokud to výslovně nepovolíme (jinak by se adminem stal, kdo se
  // pod tou adresou zaregistruje dřív – e-maily zatím neověřujeme).
  if (isAdminEmail(env, email) && env.ALLOW_ADMIN_SIGNUP !== '1') throw new HttpError(403, 'Tento e-mail nejde zaregistrovat.');
  // Proti hromadnému zakládání účtů (každý má AI a e-maily zdarma): z jedné IP 5 účtů za hodinu a 20 za den.
  const ip = clientIp(request);
  await checkTurnstile(env, b['cf-turnstile-response'], ip);
  const perHour = Number(env.REGISTER_PER_HOUR) || 5;
  await hitLimit(env, `reg1h:${ip}`, perHour, 3600000, 'Z této sítě bylo založeno příliš mnoho účtů. Zkuste to za hodinu.');
  await hitLimit(env, `reg1d:${ip}`, perHour * 4, 86400000, 'Z této sítě bylo dnes založeno příliš mnoho účtů. Zkuste to zítra.');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?1').bind(email).first()) {
    throw new HttpError(409, 'Účet s tímto e-mailem už existuje. Přihlaste se.');
  }
  const { hash, salt } = await hashPassword(password);
  const userId = uid(), tenantId = uid(), t = now();
  // REGISTRATION_MODE = 'approval' → nové účty čekají na schválení adminem.
  const status = env.REGISTRATION_MODE === 'approval' && !isAdminEmail(env, email) ? 'pending' : 'active';
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, email, name, pass_hash, pass_salt, created, last_login, terms_version, terms_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?6)')
      .bind(userId, email, name, hash, salt, t, TERMS_VERSION),
    env.DB.prepare('INSERT INTO tenants (id, name, settings, status, created, trial_until) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(tenantId, companyName, JSON.stringify({ trade: str(b.trade, 120) || (tradeKey(b.tradeKey) ? TRADES[b.tradeKey].name : ''), tradeKey: tradeKey(b.tradeKey) }), status, t, addDays(today(), TRIAL_DAYS)),
    env.DB.prepare('INSERT INTO memberships (user_id, tenant_id, role, created) VALUES (?1, ?2, ?3, ?4)')
      .bind(userId, tenantId, 'owner', t),
  ]);
  const cookie = await createSession(env, userId, tenantId, secure);
  ctx.waitUntil(sendVerifyMail(env, userId, email).catch((e) => console.error('verify mail', e)));
  return json({ ok: true }, 201, { 'set-cookie': cookie });
}, { auth: false });

route('POST', '/api/auth/login', async ({ env, request, secure }) => {
  const b = await readJson(request);
  const email = str(b.email, 200).toLowerCase();
  const password = String(b.password || '').slice(0, 200);
  const ip = clientIp(request);
  await checkLoginThrottle(env, email, ip);
  const user = await env.DB.prepare('SELECT id, pass_hash, pass_salt, totp_secret, totp_recovery, totp_last FROM users WHERE email = ?1').bind(email).first();
  // I pro neexistující účet spočítáme hash, aby se z doby odpovědi nedalo poznat, které e-maily existují.
  const { hash } = await hashPassword(password, user ? user.pass_salt : 'AAAAAAAAAAAAAAAAAAAAAA==');
  if (!user || !safeEqual(hash, user.pass_hash)) {
    await recordFailedLogin(env, email, ip);
    throw new HttpError(401, 'Špatný e-mail nebo heslo.');
  }
  // Dvoufázové ověření: po správném hesle si řekneme o kód z aplikace (nebo záložní kód).
  if (user.totp_secret) {
    const code = str(b.code, 20);
    if (!code) return json({ twofa: true });
    if (!(await checkSecondFactor(env, user, code))) {
      await recordFailedLogin(env, email, ip);
      throw new HttpError(401, 'Kód nesedí. Zadejte aktuální kód z aplikace, nebo jeden ze záložních kódů.');
    }
  }
  const tenantId = await homeTenant(env, user.id);
  await env.DB.prepare('UPDATE users SET last_login = ?1 WHERE id = ?2').bind(now(), user.id).run();
  const cookie = await createSession(env, user.id, tenantId, secure);
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}, { auth: false });

// Přihlášení telefonu QR kódem: přihlášený uživatel si nechá vytvořit jednorázový kód (platí 5 minut),
// telefon ho načte a přihlásí se do stejného účtu. Kód je jen ve fragmentu adresy (#/qr/…), na server
// se dostane až v těle požadavku a po použití neplatí. Starší nepoužitý kód nový kód zneplatní.
const DEVICE_TTL = 5 * 60000;
route('POST', '/api/auth/device-link', async ({ env, session }) => {
  await hitLimit(env, `devlink:${session.userId}`, 20, 3600000, 'Kódů pro telefon bylo vytvořeno moc. Zkuste to za hodinu.');
  const token = await createAuthToken(env, session.userId, 'device', DEVICE_TTL);
  return json({ token, expiresIn: DEVICE_TTL / 1000 });
}, { allowInactive: true });

route('POST', '/api/auth/device', async ({ env, request, secure }) => {
  const b = await readJson(request);
  await hitLimit(env, `device:${clientIp(request)}`, 20, 3600000, 'Příliš mnoho pokusů. Zkuste to za hodinu.');
  const userId = await consumeAuthToken(env, str(b.token, 100), 'device');
  if (!userId) throw new HttpError(400, 'Kód už neplatí. Na počítači vytvořte nový a naskenujte ho do 5 minut.');
  const tenantId = await homeTenant(env, userId);
  // Telefon mohl být přihlášený do jiného účtu: to přihlášení ukončíme a nahradíme novým.
  await destroySession(env, request);
  await env.DB.prepare('UPDATE users SET last_login = ?1 WHERE id = ?2').bind(now(), userId).run();
  const cookie = await createSession(env, userId, tenantId, secure);
  return json({ ok: true }, 200, { 'set-cookie': cookie });
}, { auth: false });

// Ověří kód z aplikace (6 číslic) nebo záložní kód; použitý kód se znovu použít nedá.
async function checkSecondFactor(env, user, code) {
  const step = await verifyTotp(user.totp_secret, code, user.totp_last || 0);
  if (step) {
    const r = await env.DB.prepare('UPDATE users SET totp_last = ?2 WHERE id = ?1 AND totp_last < ?2').bind(user.id, step).run();
    return r.meta.changes > 0;
  }
  let list = [];
  try { list = JSON.parse(user.totp_recovery || '[]'); } catch { /* prázdný seznam */ }
  const h = await hashRecovery(code);
  if (!list.includes(h)) return false;
  const rest = list.filter((x) => x !== h);
  const r = await env.DB.prepare('UPDATE users SET totp_recovery = ?2 WHERE id = ?1 AND totp_recovery = ?3').bind(user.id, JSON.stringify(rest), user.totp_recovery).run();
  return r.meta.changes > 0;
}

route('GET', '/api/2fa', async ({ env, session }) => {
  const u = await env.DB.prepare('SELECT totp_secret, totp_recovery FROM users WHERE id = ?1').bind(session.userId).first();
  let left = 0;
  try { left = JSON.parse((u && u.totp_recovery) || '[]').length; } catch { /* nic */ }
  return json({ enabled: !!(u && u.totp_secret), recoveryLeft: left });
}, { allowInactive: true });

// Začátek nastavení: nové tajemství se uloží jako čekající, aktivní bude až po potvrzení kódem.
route('POST', '/api/2fa/setup', async ({ env, session }) => {
  const u = await env.DB.prepare('SELECT totp_secret FROM users WHERE id = ?1').bind(session.userId).first();
  if (u && u.totp_secret) throw new HttpError(409, 'Dvoufázové ověření už je zapnuté.');
  const secret = newSecret();
  await env.DB.prepare('UPDATE users SET totp_pending = ?2 WHERE id = ?1').bind(session.userId, secret).run();
  return json({ secret, uri: otpUri(secret, session.email) });
}, { allowInactive: true });

route('POST', '/api/2fa/enable', async ({ env, request, session }) => {
  const b = await readJson(request);
  await hitLimit(env, `2fa:${session.userId}`, 10, 900000, 'Příliš mnoho pokusů. Zkuste to za 15 minut.');
  const u = await env.DB.prepare('SELECT totp_pending, totp_secret FROM users WHERE id = ?1').bind(session.userId).first();
  if (!u || !u.totp_pending || u.totp_secret) throw new HttpError(409, 'Nastavení vypršelo, začněte prosím znovu.');
  const step = await verifyTotp(u.totp_pending, str(b.code, 20));
  if (!step) throw new HttpError(400, 'Kód nesedí. Zkontrolujte, že máte v telefonu správný čas, a zadejte aktuální kód.');
  const codes = newRecoveryCodes();
  const hashes = await Promise.all(codes.map(hashRecovery));
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last = ?2, totp_recovery = ?3 WHERE id = ?1')
      .bind(session.userId, step, JSON.stringify(hashes)),
    // Ostatní přihlášená zařízení se odhlásí, ať se znovu přihlásí už s kódem. Toto zařízení zůstane.
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND id != ?2').bind(session.userId, session.sessionId || ''),
  ]);
  return json({ ok: true, recovery: codes });
}, { allowInactive: true });

route('POST', '/api/2fa/disable', async ({ env, request, session }) => {
  const b = await readJson(request);
  await hitLimit(env, `2fa:${session.userId}`, 10, 900000, 'Příliš mnoho pokusů. Zkuste to za 15 minut.');
  const u = await env.DB.prepare('SELECT id, pass_hash, pass_salt, totp_secret, totp_recovery, totp_last FROM users WHERE id = ?1').bind(session.userId).first();
  if (!u || !u.totp_secret) throw new HttpError(409, 'Dvoufázové ověření není zapnuté.');
  const { hash } = await hashPassword(String(b.password || '').slice(0, 200), u.pass_salt);
  if (!safeEqual(hash, u.pass_hash)) throw new HttpError(400, 'Heslo nesedí.');
  if (!(await checkSecondFactor(env, u, str(b.code, 20)))) throw new HttpError(400, 'Kód nesedí.');
  await env.DB.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_recovery = NULL WHERE id = ?1').bind(u.id).run();
  return json({ ok: true });
}, { allowInactive: true });

// ---------- Ověření e-mailu a zapomenuté heslo ----------

const appUrl = (env) => String(env.APP_URL || 'https://krafto.cz').replace(/\/+$/, '');

async function sendVerifyMail(env, userId, email) {
  if (!mailReady(env)) return;
  const token = await createAuthToken(env, userId, 'verify', 7 * 86400000);
  const url = `${appUrl(env)}/app#/overit/${token}`;
  await sendMail(env, {
    to: [email], fromName: 'Krafto', replyTo: 'kontakt@krafto.cz', subject: 'Potvrďte e-mail pro Krafto',
    html: layout(`<p style="margin:0 0 14px;">Dobrý den,<br>potvrďte prosím, že tenhle e-mail patří vám. Pak budete moct posílat nabídky zákazníkům e-mailem.</p>
      ${mailButton(url, 'Potvrdit e-mail')}<p style="margin:0;color:#5B656B;font-size:13px;">Odkaz platí 7 dní. Pokud jste si účet v Krafto nezakládali, e-mail ignorujte.</p>`,
      'Krafto, cenové nabídky pro řemeslníky. Dotazy na kontakt@krafto.cz.'),
    text: `Potvrďte prosím svůj e-mail pro Krafto:\n${url}\n\nOdkaz platí 7 dní. Pokud jste si účet nezakládali, e-mail ignorujte.`,
  });
}

route('POST', '/api/auth/verify', async ({ env, request }) => {
  const b = await readJson(request);
  await hitLimit(env, `verify:${clientIp(request)}`, 30, 3600000, 'Příliš mnoho pokusů. Zkuste to za hodinu.');
  const res = await verifyByToken(env, str(b.token, 100));
  if (res === 'expired') throw new HttpError(400, 'Platnost odkazu skončila, platí 7 dní. Nechte si poslat nový.', 'expired');
  if (!res) throw new HttpError(400, 'Tenhle odkaz neznáme. Zkontrolujte, že je z e-mailu celý, nebo si nechte poslat nový.', 'unknown');
  return json({ ok: true, already: res === 'already' });
}, { auth: false });

route('POST', '/api/auth/resend-verify', async ({ env, session }) => {
  const u = await env.DB.prepare('SELECT email_verified FROM users WHERE id = ?1').bind(session.userId).first();
  if (u && u.email_verified) return json({ ok: true, verified: true });
  if (!mailReady(env)) throw new HttpError(503, 'Odesílání e-mailů zatím není zapnuté.');
  await hitLimit(env, `resend:${session.userId}`, 3, 3600000, 'Potvrzovací e-mail jsme poslali už třikrát. Zkontrolujte i spam, nebo to zkuste za hodinu.');
  await sendVerifyMail(env, session.userId, session.email);
  return json({ ok: true });
}, { allowInactive: true });

// Zapomenuté heslo: odpověď je vždy stejná, aby z ní nešlo poznat, jestli účet existuje.
route('POST', '/api/auth/forgot', async ({ env, request, ctx }) => {
  const b = await readJson(request);
  const email = str(b.email, 200).toLowerCase();
  if (!emailOk(email)) throw new HttpError(400, 'Zadejte platný e-mail.');
  const ip = clientIp(request);
  await hitLimit(env, `forgot-ip:${ip}`, 10, 3600000, 'Příliš mnoho žádostí. Zkuste to za hodinu.');
  await hitLimit(env, `forgot:${email}`, 3, 3600000, 'Odkaz pro nové heslo jsme poslali už třikrát. Zkontrolujte i spam, nebo to zkuste za hodinu.');
  const user = await env.DB.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first();
  if (user && mailReady(env)) {
    ctx.waitUntil((async () => {
      const token = await createAuthToken(env, user.id, 'reset', 3600000);
      const url = `${appUrl(env)}/app#/heslo/${token}`;
      await sendMail(env, {
        to: [email], fromName: 'Krafto', replyTo: 'kontakt@krafto.cz', subject: 'Nové heslo do Krafto',
        html: layout(`<p style="margin:0 0 14px;">Dobrý den,<br>někdo (nejspíš vy) požádal o nové heslo k účtu Krafto pro tento e-mail.</p>
          ${mailButton(url, 'Nastavit nové heslo')}<p style="margin:0;color:#5B656B;font-size:13px;">Odkaz platí hodinu a jde použít jen jednou. Pokud jste o nové heslo nežádali, e-mail ignorujte, heslo zůstane beze změny.</p>`,
          'Krafto, cenové nabídky pro řemeslníky. Dotazy na kontakt@krafto.cz.'),
        text: `Nové heslo do Krafto nastavíte tady:\n${url}\n\nOdkaz platí hodinu. Pokud jste o nové heslo nežádali, e-mail ignorujte.`,
      });
    })().catch((e) => console.error('forgot mail', e)));
  }
  return json({ ok: true });
}, { auth: false });

route('POST', '/api/auth/reset', async ({ env, request }) => {
  const b = await readJson(request);
  const password = String(b.password || '');
  if (password.length < 10) throw new HttpError(400, 'Heslo musí mít aspoň 10 znaků.');
  if (password.length > 200) throw new HttpError(400, 'Heslo je příliš dlouhé.');
  await hitLimit(env, `reset:${clientIp(request)}`, 20, 3600000, 'Příliš mnoho pokusů. Zkuste to za hodinu.');
  const userId = await consumeAuthToken(env, str(b.token, 100), 'reset');
  if (!userId) throw new HttpError(400, 'Odkaz už neplatí. Požádejte o nový na přihlašovací stránce.');
  const { hash, salt } = await hashPassword(password);
  // Nové heslo odhlásí všechna zařízení. Odkaz přišel na e-mail, takže ho zároveň bereme jako ověřený.
  // Dvoufázové ověření zůstává zapnuté, při přihlášení bude potřeba kód.
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass_hash = ?2, pass_salt = ?3, email_verified = 1 WHERE id = ?1').bind(userId, hash, salt),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(userId),
  ]);
  return json({ ok: true });
}, { auth: false });

route('POST', '/api/auth/logout', async ({ env, request, secure }) => {
  await destroySession(env, request);
  return json({ ok: true }, 200, { 'set-cookie': clearCookie(secure) });
}, { auth: false });

const planNext = (info) => info.next.map((s) => ({ ...s, name: PLANS[s.plan].name }));

route('GET', '/api/me', async ({ env, session }) => {
  const [{ name, settings, status, plan, planInfo, aiLimit, aiExtra, quoteExtra, trialUntil }, usage, tk, un, people] = await Promise.all([
    getSettings(env, session.tenantId),
    getUsage(env, session.tenantId),
    // Správce vidí v menu počet tiketů, které čekají na odpověď.
    session.isAdmin ? env.DB.prepare("SELECT COUNT(*) AS n FROM tickets WHERE status = 'nova'").first() : null,
    // Řemeslník vidí u podpory počet odpovědí, které ještě neotevřel. Kolega jen u svých požadavků.
    env.DB.prepare('SELECT COUNT(*) AS n FROM tickets WHERE tenant_id = ?1 AND unread = 1 AND (?2 IS NULL OR user_id = ?2)').bind(session.tenantId, isOwner(session) ? null : session.userId).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM memberships WHERE tenant_id = ?1').bind(session.tenantId).first(),
  ]);
  const p = PLANS[plan];
  const openTickets = tk ? tk.n : undefined;
  const ai = aiLimitFor(plan, aiLimit);
  const billing = can(session, 'billing');
  return json({
    user: { email: session.email, name: session.name, role: session.role, isAdmin: session.isAdmin, verified: session.verified, limited: !!allowedCompanies(session) },
    tenant: { name, settings: visibleSettings(session, settings), status },
    plan: {
      id: plan, name: p.name, quotes: p.quotes == null ? null : p.quotes + quoteExtra, companies: p.companies, aiLimit: ai.limit, aiPeriod: ai.period, usage, aiExtra,
      until: billing ? planInfo.until : null, next: billing ? planNext(planInfo) : [], expired: planInfo.expired, expiredPlan: planInfo.expired ? PLANS[planInfo.stored].name : null,
      mails: plan === 'free' ? { limit: MAIL_LIMITS.freeTotal, used: await mailsSent(env, session.tenantId) } : null,
      trialUntil: plan === 'free' ? trialUntil : null, trialOver: plan === 'free' ? trialOver(trialUntil) : false,
    },
    // Podle toho aplikace ukáže nebo skryje části obrazovek; server si každou cestu hlídá sám (src/access.js).
    can: Object.fromEntries(['company', 'settings', 'billing', 'team', 'account', 'pricesDelete', 'costs'].map((k) => [k, can(session, k)])),
    team: { seats: teamSeats(env, plan), members: people.n },
    mail: !!env.EMAIL,
    openTickets,
    unreadTickets: un.n,
  });
}, { allowInactive: true });

// Kdo právě pracuje: jméno k nabídce a do rozpisu spotřeby AI.
const author = (session) => ({ id: session.userId, name: session.name || session.email });

// Bez oprávnění costs se z odpovědi vynechají nákupní ceny a přirážky; prodejní cenu (final_price) počítá server.
function visibleSettings(session, settings) {
  if (can(session, 'costs')) return settings;
  const { markupWork, markupMaterial, markupTransport, markupConcrete, ...rest } = settings;
  return rest;
}

// Nastavení zálohy z formuláře. undefined (starší okno aplikace) = nechat, jak je.
function readDepositSet(type, value) {
  if (type === undefined) return null;
  if (!DEPOSIT_TYPES.includes(type)) throw new HttpError(400, 'Neznámý druh zálohy.');
  if (type === 'none') return { type, value: 0 };
  const raw = String(value ?? '').replace(/\s/g, '').replace(',', '.');
  const v = raw === '' ? 0 : Number(raw);
  if (!Number.isFinite(v)) throw new HttpError(400, 'Záloha musí být číslo.');
  if (v < 0) throw new HttpError(400, 'Záloha nemůže být záporná.');
  if (type === 'percentage' && v > 100) throw new HttpError(400, 'Záloha v procentech může být nejvýš 100 %.');
  return { type, value: round2(v) };
}

route('PUT', '/api/settings', async ({ env, request, session }) => {
  const b = await readJson(request);
  const { settings } = await getSettings(env, session.tenantId);
  const dep = readDepositSet(b.depositType, b.depositValue);
  const next = {
    ...settings,
    ...(dep ? { depositType: dep.type, depositValue: dep.value } : {}),
    trade: str(b.trade ?? settings.trade, 120),
    markupWork: Math.max(0, num(b.markupWork ?? settings.markupWork)),
    markupMaterial: Math.max(0, num(b.markupMaterial ?? settings.markupMaterial)),
    markupTransport: b.markupTransport === undefined ? settings.markupTransport ?? null : b.markupTransport === null || String(b.markupTransport).trim() === '' ? null : Math.max(0, num(b.markupTransport)),
    markupConcrete: b.markupConcrete === undefined ? settings.markupConcrete ?? null : b.markupConcrete === null || String(b.markupConcrete).trim() === '' ? null : Math.max(0, num(b.markupConcrete)),
    vatRate: Math.max(0, num(b.vatRate ?? settings.vatRate)),
    quoteValidDays: Math.max(1, Math.round(num(b.quoteValidDays ?? settings.quoteValidDays))),
    quoteNote: str(b.quoteNote ?? settings.quoteNote, 2000),
    quotePayment: str(b.quotePayment ?? settings.quotePayment, 1000),
    quoteExtra: str(b.quoteExtra ?? settings.quoteExtra, 1000),
    dueDays: Math.min(365, Math.max(0, Math.round(num(b.dueDays ?? settings.dueDays)))),
    tradeKey: b.tradeKey !== undefined ? tradeKey(b.tradeKey) : settings.tradeKey,
    remind: ['off', 'me', 'customer'].includes(b.remind) ? b.remind : settings.remind,
    remindDays: Math.min(30, Math.max(1, Math.round(num(b.remindDays ?? settings.remindDays)))),
    settingsSaved: true,
  };
  const name = str(b.tenantName, 200);
  await env.DB.prepare('UPDATE tenants SET settings = ?1, name = COALESCE(NULLIF(?2, \'\'), name) WHERE id = ?3')
    .bind(JSON.stringify(next), name, session.tenantId).run();
  return json({ settings: next });
});

// Průvodce nastavením účtu: co má řemeslník hotové (firma z ARES, nastavení, ceník, e-mail, první nabídka).
route('GET', '/api/setup', async ({ env, session }) => {
  const r = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM companies WHERE tenant_id = ?1) AS companies,
       (SELECT COUNT(*) FROM companies WHERE tenant_id = ?1 AND ico <> '') AS with_ico,
       (SELECT COUNT(*) FROM companies WHERE tenant_id = ?1 AND (bank_account <> '' OR iban <> '')) AS with_bank,
       (SELECT COUNT(*) FROM price_items WHERE tenant_id = ?1) AS items,
       (SELECT COUNT(*) FROM price_items WHERE tenant_id = ?1 AND price <= 0) AS items_no_price,
       (SELECT COUNT(*) FROM quotes WHERE tenant_id = ?1) AS quotes,
       (SELECT json_extract(settings, '$.settingsSaved') FROM tenants WHERE id = ?1) AS settings_saved,
       (SELECT id FROM companies WHERE tenant_id = ?1 ORDER BY is_default DESC, created LIMIT 1) AS company_id`
  ).bind(session.tenantId).first();
  return json({
    verified: !!session.verified,
    companies: r.companies, withIco: r.with_ico, withBank: r.with_bank,
    items: r.items, itemsNoPrice: r.items_no_price, quotes: r.quotes,
    settingsSaved: !!r.settings_saved, companyId: r.company_id || null,
  });
});

// ---------- Firmy (fakturační subjekty) ----------

const COMPANY_FIELDS = ['name', 'ico', 'dic', 'street', 'city', 'zip', 'bank_account', 'iban', 'email', 'phone'];

function companyFromBody(b) {
  const c = {};
  for (const f of COMPANY_FIELDS) c[f] = str(b[f], f === 'name' ? 200 : 120);
  c.ico = c.ico.replace(/\s/g, '');
  c.vat_payer = b.vat_payer ? 1 : 0;
  c.is_default = b.is_default ? 1 : 0;
  if (!c.name) throw new HttpError(400, 'Vyplňte název firmy.');
  if (c.ico && !icoValid(c.ico)) throw new HttpError(400, 'IČO není platné. Zkontrolujte, že má 8 číslic.');
  return c;
}

route('GET', '/api/companies', async ({ env, session }) => {
  const { results } = await env.DB.prepare('SELECT * FROM companies WHERE tenant_id = ?1 AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2))) ORDER BY is_default DESC, name')
    .bind(session.tenantId, companiesJson(session)).all();
  return json({ companies: results });
});

route('POST', '/api/companies', async ({ env, request, session }) => {
  const c = companyFromBody(await readJson(request));
  const id = uid(), t = now();
  const ten = await getSettings(env, session.tenantId);
  await checkCompanyAllowed(env, { id: session.tenantId, plan: ten.plan });
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM companies WHERE tenant_id = ?1').bind(session.tenantId).first();
  if (count.n === 0) c.is_default = 1;
  const stmts = [];
  if (c.is_default) stmts.push(env.DB.prepare('UPDATE companies SET is_default = 0 WHERE tenant_id = ?1').bind(session.tenantId));
  stmts.push(env.DB.prepare(
    `INSERT INTO companies (id, tenant_id, ${COMPANY_FIELDS.join(', ')}, vat_payer, is_default, created, updated)
     VALUES (?1, ?2, ${COMPANY_FIELDS.map((_, i) => `?${i + 3}`).join(', ')}, ?13, ?14, ?15, ?15)`
  ).bind(id, session.tenantId, ...COMPANY_FIELDS.map((f) => c[f]), c.vat_payer, c.is_default, t));
  await env.DB.batch(stmts);
  return json({ id }, 201);
});

route('PUT', '/api/companies/:id', async ({ env, request, session, params }) => {
  const c = companyFromBody(await readJson(request));
  const stmts = [];
  if (c.is_default) stmts.push(env.DB.prepare('UPDATE companies SET is_default = 0 WHERE tenant_id = ?1').bind(session.tenantId));
  stmts.push(env.DB.prepare(
    `UPDATE companies SET ${COMPANY_FIELDS.map((f, i) => `${f} = ?${i + 3}`).join(', ')}, vat_payer = ?13, is_default = ?14, updated = ?15
      WHERE id = ?1 AND tenant_id = ?2`
  ).bind(params.id, session.tenantId, ...COMPANY_FIELDS.map((f) => c[f]), c.vat_payer, c.is_default, now()));
  const res = await env.DB.batch(stmts);
  if (!res[res.length - 1].meta.changes) throw new HttpError(404, 'Firma nenalezena.');
  return json({ ok: true });
});

route('DELETE', '/api/companies/:id', async ({ env, session, params }) => {
  const res = await env.DB.prepare('DELETE FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Firma nenalezena.');
  return json({ ok: true });
});

// ARES: údaje o firmě podle IČO (veřejný registr ministerstva financí).
function icoValid(ico) {
  if (!/^\d{8}$/.test(ico)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(ico[i]) * (8 - i);
  return (11 - (sum % 11)) % 10 === Number(ico[7]);
}

route('GET', '/api/ares/:ico', async ({ params }) => {
  const ico = params.ico.replace(/\D/g, '');
  if (!icoValid(ico)) throw new HttpError(400, 'Neplatné IČO.');
  const res = await fetch(`https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/${ico}`, {
    headers: { accept: 'application/json' },
  });
  if (res.status === 404) throw new HttpError(404, 'Firma s tímto IČO v ARES není.');
  if (!res.ok) throw new HttpError(502, 'ARES teď neodpovídá. Vyplňte údaje ručně.');
  const d = await res.json();
  const s = d.sidlo || {};
  const cislo = [s.cisloDomovni, s.cisloOrientacni].filter(Boolean).join('/');
  const street = [s.nazevUlice || s.nazevCastiObce || '', cislo].filter(Boolean).join(' ');
  return json({
    name: d.obchodniJmeno || '',
    ico,
    dic: d.dic || '',
    street,
    city: s.nazevObce || '',
    zip: s.psc ? String(s.psc) : '',
  });
});

// ---------- Ceník ----------

const KINDS = ['prace', 'material', 'doprava', 'beton'];

function itemFromBody(b) {
  const name = str(b.name, 300);
  if (!name) throw new HttpError(400, 'Položka musí mít název.');
  return {
    category: str(b.category, 120),
    name,
    unit: str(b.unit, 20) || 'ks',
    price: Math.max(0, round2(num(b.price))),
    kind: KINDS.includes(b.kind) ? b.kind : 'prace',
    markup: b.markup === null || b.markup === '' || b.markup === undefined ? null : Math.max(0, num(b.markup)),
  };
}

// Verze ceníku: když ji prohlížeč už má, nestahuje celý ceník znovu (u 2 000 položek je to přes 400 kB).
route('GET', '/api/items', async ({ env, session, url }) => {
  const [{ settings }, ver] = await Promise.all([
    getSettings(env, session.tenantId),
    env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(updated), 0) AS u, COALESCE(SUM(rowid), 0) AS s FROM price_items WHERE tenant_id = ?1').bind(session.tenantId).first(),
  ]);
  const costs = can(session, 'costs');
  const v = [session.tenantId.slice(0, 8), costs ? 1 : 0, ver.n, ver.u, ver.s, ...KINDS.map((k) => kindMarkup(k, settings))].join('.');
  if (url.searchParams.get('v') === v) return json({ same: true });
  const [{ results }, src] = await env.DB.batch([
    env.DB.prepare('SELECT id, category, name, unit, price, kind, markup, source_id FROM price_items WHERE tenant_id = ?1 ORDER BY category, name').bind(session.tenantId),
    env.DB.prepare(
      `SELECT source_id AS id, MAX(source_name) AS name, COUNT(*) AS items, MIN(created) AS created
         FROM price_items WHERE tenant_id = ?1 AND source_id IS NOT NULL GROUP BY source_id ORDER BY created DESC`).bind(session.tenantId),
  ]);
  // Položky bez souboru (ručně přidané a importy z doby před evidencí souborů) jako jeden řádek, ať jdou smazat najednou.
  const loose = results.filter((i) => !i.source_id).length;
  const sources = loose ? [...src.results, { id: '_none', name: 'Bez souboru (ručně přidané a starší importy)', items: loose, created: null }] : src.results;
  return json({ v, items: results.map((i) => {
    const { price, markup, ...open } = i;
    return { ...(costs ? i : open), final_price: finalPrice(i, settings) };
  }), sources });
});

// Smazání celého ceníku nahraného z jednoho souboru (hotové nabídky zůstanou beze změny, mají vlastní kopii položek).
route('DELETE', '/api/items/source/:id', async ({ env, session, params }) => {
  const res = params.id === '_none'
    ? await env.DB.prepare('DELETE FROM price_items WHERE tenant_id = ?1 AND source_id IS NULL').bind(session.tenantId).run()
    : await env.DB.prepare('DELETE FROM price_items WHERE tenant_id = ?1 AND source_id = ?2').bind(session.tenantId, str(params.id, 60)).run();
  if (!res.meta.changes) throw new HttpError(404, 'Ceník nenalezen.');
  return json({ deleted: res.meta.changes });
});

route('POST', '/api/items', async ({ env, request, session }) => {
  const i = itemFromBody(await readJson(request));
  const id = uid(), t = now();
  await env.DB.prepare(
    'INSERT INTO price_items (id, tenant_id, category, name, unit, price, kind, markup, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)'
  ).bind(id, session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, t).run();
  return json({ id }, 201);
});

// Šablony oborů: seznam a vzorové položky ceníku (bez cen).
route('GET', '/api/trades', async () => json({ trades: tradeList() }), { auth: false });
// Postup je jen pro přihlášené, proto jde přes API a ne ze složky public/.
route('GET', '/api/guide', async () => json({ steps: STEPS }));
route('GET', '/api/guide/img/:name', async ({ params }) => {
  const img = guideImage(params.name);
  if (!img) throw new HttpError(404, 'Nenalezeno.');
  return new Response(img, { headers: { 'content-type': 'image/webp', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' } });
});
route('GET', '/api/trades/:key', async ({ params }) => {
  const k = tradeKey(params.key);
  if (!k) throw new HttpError(404, 'Obor nenalezen.');
  return json({ id: k, name: TRADES[k].name, items: TRADES[k].items });
});

route('POST', '/api/items/bulk', async ({ env, request, session }) => {
  const b = await readJson(request);
  const list = Array.isArray(b.items) ? b.items : [];
  if (!list.length) throw new HttpError(400, 'Žádné položky k uložení.');
  if (list.length > 3000) throw new HttpError(400, 'Najednou jde uložit max. 3000 položek.');
  // Import ze souboru: položky dostanou společné source_id. replace = source_id dřívějšího ceníku stejného
  // dodavatele, který se nahradí novou verzí (smaže se jen u tohoto účtu).
  const sourceName = str(b.source, 200);
  const replace = str(b.replace, 60);
  if (replace && !can(session, 'pricesDelete')) throw new HttpError(403, 'Nahradit celý ceník může jen majitel účtu. Nový ceník můžete přidat vedle stávajícího.', 'forbidden');
  const srcWhere = replace === '_none' ? 'source_id IS NULL' : 'source_id = ?2';
  const removed = replace
    ? (await env.DB.prepare(`SELECT COUNT(*) AS n FROM price_items WHERE tenant_id = ?1 AND ${srcWhere}`).bind(session.tenantId, ...(replace === '_none' ? [] : [replace])).first()).n
    : 0;
  const existing = await env.DB.prepare('SELECT COUNT(*) AS n FROM price_items WHERE tenant_id = ?1').bind(session.tenantId).first();
  if (existing.n - removed + list.length > 10000) throw new HttpError(400, 'Ceník může mít max. 10 000 položek.');
  const t = now();
  const sourceId = sourceName ? uid() : null;
  const stmts = list.map((raw) => {
    const i = itemFromBody(raw);
    return env.DB.prepare(
      'INSERT INTO price_items (id, tenant_id, category, name, unit, price, kind, markup, created, updated, source_id, source_name) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11)'
    ).bind(uid(), session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, t, sourceId, sourceId ? sourceName : null);
  });
  if (replace) stmts.unshift(env.DB.prepare(`DELETE FROM price_items WHERE tenant_id = ?1 AND ${srcWhere}`).bind(session.tenantId, ...(replace === '_none' ? [] : [replace])));
  // Náhrada musí proběhnout celá, nebo vůbec (jeden batch je transakce); větší importy po dávkách.
  if (stmts.length <= 1000) await env.DB.batch(stmts);
  else for (let k = 0; k < stmts.length; k += 500) await env.DB.batch(stmts.slice(k, k + 500));
  return json({ added: list.length, removed, source_id: sourceId }, 201);
});

route('PUT', '/api/items/:id', async ({ env, request, session, params }) => {
  const i = itemFromBody(await readJson(request));
  const res = await env.DB.prepare(
    'UPDATE price_items SET category = ?3, name = ?4, unit = ?5, price = ?6, kind = ?7, markup = ?8, updated = ?9 WHERE id = ?1 AND tenant_id = ?2'
  ).bind(params.id, session.tenantId, i.category, i.name, i.unit, i.price, i.kind, i.markup, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Položka nenalezena.');
  return json({ ok: true });
});

route('DELETE', '/api/items/:id', async ({ env, session, params }) => {
  const res = await env.DB.prepare('DELETE FROM price_items WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Položka nenalezena.');
  return json({ ok: true });
});

// ---------- Sady položek pod zkratkou ----------

route('GET', '/api/kits', async ({ env, session }) => {
  const [kits, { settings }] = await Promise.all([loadKits(env, session.tenantId), getSettings(env, session.tenantId)]);
  const have = new Set(kits.map((k) => k.code));
  const key = tradeKey(settings.tradeKey);
  return json({
    kits: kits.map((k) => ({
      ...k,
      rows: k.rows.map(({ item, ...r }) => ({
        ...r, item_id: item ? item.id : null, name: item ? item.name : r.item_name, unit: item ? item.unit : r.item_unit,
        final_price: item ? finalPrice(item, settings) : null, missing: !item,
      })),
    })),
    // Doporučené sady jsou jen návrh; uloží se, až když si je řemeslník upraví a uloží sám.
    trade: key ? TRADES[key].name : '',
    recommended: key ? TRADES[key].kits.filter((k) => !have.has(k.code)) : [],
  });
});

route('POST', '/api/kits', async ({ env, request, session }) => json({ id: await saveKit(env, session.tenantId, await readJson(request)) }, 201));

route('POST', '/api/kits/preview', async ({ env, request, session }) => {
  const [b, { settings }] = await Promise.all([readJson(request), getSettings(env, session.tenantId)]);
  return json(await previewKit(env, session.tenantId, b, (i) => finalPrice(i, settings)));
});

route('PUT', '/api/kits/:id', async ({ env, request, session, params }) => json({ id: await saveKit(env, session.tenantId, await readJson(request), params.id) }));

route('DELETE', '/api/kits/:id', async ({ env, session, params }) => {
  const [, res] = await env.DB.batch([
    env.DB.prepare('DELETE FROM kit_items WHERE tenant_id = ?1 AND kit_id = ?2').bind(session.tenantId, params.id),
    env.DB.prepare('DELETE FROM kits WHERE tenant_id = ?1 AND id = ?2').bind(session.tenantId, params.id),
  ]);
  if (!res.meta.changes) throw new HttpError(404, 'Sada nenalezena.');
  return json({ ok: true });
});

route('POST', '/api/kits/:id/expand', async ({ env, request, session, params }) => {
  const [b, [kit], { settings }] = await Promise.all([readJson(request), loadKits(env, session.tenantId, params.id), getSettings(env, session.tenantId)]);
  if (!kit) throw new HttpError(404, 'Sada nenalezena.');
  return json(expandKit(kit, kitAmount(b.amount), (i) => finalPrice(i, settings)));
});

// ---------- Nabídky ----------

const STATUSES = ['koncept', 'odeslana', 'prijata', 'zamitnuta', 'fakturovana'];
const QUOTE_TEXT = {
  title: 200, customer_name: 200, customer_address: 400, customer_email: 200, customer_phone: 60,
  customer_ico: 20, valid_until: 10, note: 4000, payment_terms: 1000, extra_work: 1000,
};
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

async function loadQuote(env, tenantId, id) {
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  const [lines, files] = await Promise.all([
    env.DB.prepare('SELECT id, item_id, kind, name, unit, qty, unit_price, free FROM quote_lines WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY position')
      .bind(tenantId, id).all(),
    env.DB.prepare('SELECT id, name, mime, size, created FROM files WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY created')
      .bind(tenantId, id).all(),
  ]);
  return { ...q, lines: lines.results, files: files.results };
}

// Starší nabídky nemají platební podmínky a vícepráce: doplní se výchozí texty z Nastavení.
function withTerms(q, settings) {
  const out = { ...q };
  if (out.extra_work == null) {
    if (/^Případné vícepráce/.test(out.note || '')) { out.extra_work = out.note; out.note = ''; }
    else out.extra_work = settings.quoteExtra;
  }
  if (out.payment_terms == null) out.payment_terms = settings.quotePayment;
  const d = depositSet(out);
  out.deposit_type = d.type; out.deposit_value = d.value;
  return out;
}

route('GET', '/api/quotes', async ({ env, session }) => {
  const { results } = await env.DB.prepare(
    `SELECT id, number, status, title, customer_name, company_id, total, vat_payer, invoice_no, invoice_due, created, updated, created_name,
            CASE WHEN invoice_no IS NULL THEN 0 ELSE (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.tenant_id = ?1 AND p.quote_id = quotes.id) END AS paid
       FROM quotes WHERE tenant_id = ?1 AND (?2 IS NULL OR company_id IN (SELECT value FROM json_each(?2))) ORDER BY created DESC LIMIT 500`
  ).bind(session.tenantId, companiesJson(session)).all();
  const day = pragueDate(now());
  return json({ quotes: results.map(({ invoice_due, paid, ...q }) => ({ ...q, pay: q.invoice_no ? invoiceState(q.total, paid, invoice_due, day) : null })) });
});

route('POST', '/api/quotes', async ({ env, session }) => {
  const { settings, plan } = await getSettings(env, session.tenantId);
  await checkQuoteAllowed(env, { id: session.tenantId, plan });
  const company = await env.DB.prepare('SELECT id, vat_payer FROM companies WHERE tenant_id = ?1 AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2))) ORDER BY is_default DESC, created LIMIT 1')
    .bind(session.tenantId, companiesJson(session)).first();
  // Člen omezený na vybrané firmy by nabídku bez firmy hned přestal vidět.
  if (!company && allowedCompanies(session)) throw new HttpError(403, 'Nemáte přístup k žádné firmě. Požádejte majitele účtu, ať vám ho nastaví.');
  // Číslo nabídky: atomické zvýšení počítadla v nastavení účtu.
  const counter = await env.DB.prepare(
    `UPDATE tenants SET settings = json_set(settings, '$.nextQuoteNo', COALESCE(json_extract(settings, '$.nextQuoteNo'), 1) + 1)
      WHERE id = ?1 RETURNING json_extract(settings, '$.nextQuoteNo') - 1 AS no`
  ).bind(session.tenantId).first();
  const year = new Date().getFullYear();
  const number = `N${year}${String(counter.no).padStart(4, '0')}`;
  const valid = addDays(today(), settings.quoteValidDays);
  const id = uid(), t = now();
  await env.DB.prepare(
    `INSERT INTO quotes (id, tenant_id, number, company_id, status, valid_until, note, payment_terms, extra_work, vat_payer, vat_rate, created, updated, deposit_type, deposit_value, created_by, created_name)
     VALUES (?1, ?2, ?3, ?4, 'koncept', ?5, ?6, ?10, ?11, ?7, ?8, ?9, ?9, ?12, ?13, ?14, ?15)`
  ).bind(id, session.tenantId, number, company ? company.id : null, valid, settings.quoteNote, company ? company.vat_payer : 0, settings.vatRate, t,
    settings.quotePayment, settings.quoteExtra, settings.depositType, settings.depositValue, session.userId, author(session).name).run();
  return json({ id, number }, 201);
});

// Majitel smaže cokoli bez faktury. Kolega jen svůj koncept, který ještě nikdo nedostal, aby při odchodu nesmazal práci týmu.
const canDelete = (session, q, versions) => !q.invoice_no && (isOwner(session)
  || (q.created_by === session.userId && q.status === 'koncept' && !q.sent_at && !q.share_token && !q.accepted_at && !versions));

route('GET', '/api/quotes/:id', async ({ env, session, params }) => {
  const [{ q, c }, payments, versions] = await Promise.all([quoteWithCompany(env, session.tenantId, params.id), listPayments(env, session.tenantId, params.id), listVersions(env, session.tenantId, params.id)]);
  const { accepted_ip, editor, created_by, edited_by, ...quote } = q;
  return json({ quote: { ...quote, can_delete: canDelete(session, q, versions.length), payments, versions, share_changed: versions.length ? await shareChanged(env, session.tenantId, q, c) : false } });
});

// Liší se koncept od toho, co má zákazník?
async function shareChanged(env, tenantId, q, c) {
  const v = await latestVersion(env, tenantId, q.id);
  return !!v && v.snapshot !== snapshotOf(q, c);
}

const staleQuote = (q, session) => new HttpError(409, q.edited_by && q.edited_by !== session.userId
  ? `Nabídku mezitím upravil někdo další z týmu: ${q.edited_name}.` : 'Tuhle nabídku mezitím upravilo jiné okno nebo zařízení.', 'stale');

route('PUT', '/api/quotes/:id', async ({ env, request, session, params }) => {
  const b = await readJson(request);
  const tenantId = session.tenantId;
  const q = await env.DB.prepare('SELECT id, vat_rate, vat_payer, invoice_no, total, company_id, customer_name, share_token, accepted_at, deposit_type, deposit_value, rev, editor, edited_by, edited_name FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  // Okno, které vychází ze starší podoby, nesmí přepsat úpravy z jiného okna. Opakované uložení ze stejného okna
  // (odpověď se ztratila kvůli výpadku) projde. Starší okno aplikace rev neposílá, chová se jako dřív.
  const editor = str(b.editor, 40) || null;
  if (b.rev !== undefined && Number(b.rev) !== q.rev && (!editor || editor !== q.editor)) {
    throw staleQuote(q, session);
  }

  // Firma musí patřit stejnému účtu.
  let company = null;
  if (b.company_id) {
    company = await env.DB.prepare('SELECT id, vat_payer FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(b.company_id, tenantId).first();
    if (!company || !companyOk(session, company.id)) throw new HttpError(400, 'Vybraná firma neexistuje.');
  } else if (allowedCompanies(session)) throw new HttpError(400, 'Vyberte dodavatele.');

  const rawLines = Array.isArray(b.lines) ? b.lines.slice(0, 500) : [];
  // Odkazy na ceník ověříme proti ceníku tohoto účtu; cizí ID se zahodí.
  const ids = [...new Set(rawLines.map((l) => l.item_id).filter(Boolean).map(String))];
  const own = new Set();
  for (let k = 0; k < ids.length; k += 90) {
    const chunk = ids.slice(k, k + 90);
    const { results } = await env.DB.prepare(
      `SELECT id FROM price_items WHERE tenant_id = ?1 AND id IN (${chunk.map((_, i) => `?${i + 2}`).join(',')})`
    ).bind(tenantId, ...chunk).all();
    results.forEach((r) => own.add(r.id));
  }
  const lines = rawLines.map((l, i) => ({
    id: uid(),
    position: i,
    item_id: l.item_id && own.has(String(l.item_id)) ? String(l.item_id) : null,
    kind: KINDS.includes(l.kind) ? l.kind : 'prace',
    name: str(l.name, 300) || 'Položka',
    unit: str(l.unit, 20) || 'ks',
    qty: round2(num(l.qty)),
    unit_price: round2(num(l.unit_price)),
  })).map((l, i) => ({ ...l, free: l.unit_price === 0 && rawLines[i].free ? 1 : 0 }));

  // Plátce DPH se volí na dokladu, výchozí je nastavení firmy (posílá ho i starší okno aplikace, které volbu nezná).
  // Vystavené faktuře se nemění, ani když se firma mezitím stala plátcem.
  const wantVat = b.vat_payer === undefined ? null : b.vat_payer ? 1 : 0;
  if (q.invoice_no && wantVat !== null && wantVat !== q.vat_payer) {
    throw new HttpError(409, `K nabídce je vystavená faktura ${q.invoice_no}, DPH už na ní nejde změnit.`);
  }
  const vatPayer = q.invoice_no ? q.vat_payer : !company ? 0 : wantVat ?? company.vat_payer;
  const vatRate = num(q.vat_rate);
  const subtotal = round2(lines.reduce((s, l) => s + l.qty * l.unit_price, 0));
  // Sleva na celou nabídku: procento zadá řemeslník, částku a součty počítá kód. DPH až ze základu po slevě.
  const disc = discountOf(lines, b.discount_kinds, b.discount_pct);
  const discountPct = disc.pct;
  const discountKinds = Object.keys(disc.kinds).length ? JSON.stringify(disc.kinds) : null;
  const discount = disc.discount;
  const vat = vatPayer ? round2((subtotal - discount) * vatRate / 100) : 0;
  const total = round2(subtotal - discount + vat);
  // Vystavená faktura je účetní doklad: částky, dodavatel a odběratel se už nesmí měnit.
  if (q.invoice_no && (total !== round2(num(q.total)) || (company ? company.id : null) !== q.company_id || str(b.customer_name, 200) !== (q.customer_name || ''))) {
    throw new HttpError(409, `K nabídce je vystavená faktura ${q.invoice_no}, položky, ceny ani odběratele už nejde měnit. Pro změnu vytvořte novou nabídku.`);
  }

  const dep = readDepositSet(b.deposit_type, b.deposit_value) || { type: q.deposit_type, value: q.deposit_value };
  // Nabídka sdílená dřív, než vznikly verze: než ji úprava změní, uloží se to, co má zákazník.
  if (q.share_token || q.accepted_at) await ensureVersion(env, tenantId, params.id, await quoteWithCompany(env, tenantId, params.id));

  const text = {};
  for (const [k, max] of Object.entries(QUOTE_TEXT)) text[k] = str(b[k], max);
  const status = STATUSES.includes(b.status) ? b.status : 'koncept';

  // Celé uložení platí, jen když nabídku od přečtení nikdo nezměnil ani nevyfakturoval. Podmínka je v každém zápisu, takže
  // když dva lidé uloží ve stejnou chvíli, nesmíchají se položky jednoho se součtem druhého. Úprava hlavičky jde poslední a zvedne rev.
  const same = 'EXISTS (SELECT 1 FROM quotes WHERE id = ?1 AND tenant_id = ?2 AND rev = ?3 AND invoice_no IS ?4)';
  const stmts = [
    env.DB.prepare(`DELETE FROM quote_lines WHERE quote_id = ?1 AND tenant_id = ?2 AND ${same}`).bind(params.id, tenantId, q.rev, q.invoice_no),
    ...lines.map((l) => env.DB.prepare(
      `INSERT INTO quote_lines (quote_id, tenant_id, id, position, item_id, kind, name, unit, qty, unit_price, free) SELECT ?1, ?2, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE ${same}`
    ).bind(params.id, tenantId, q.rev, q.invoice_no, l.id, l.position, l.item_id, l.kind, l.name, l.unit, l.qty, l.unit_price, l.free)),
    env.DB.prepare(
      // Nabídku přijatou zákazníkem online nevrátí do stavu Koncept/Odeslaná automatické ukládání ze staršího okna.
      `UPDATE quotes SET company_id = ?3, status = CASE WHEN accepted_at IS NOT NULL AND status = 'prijata' AND ?4 IN ('koncept', 'odeslana') THEN status ELSE ?4 END, title = ?5, customer_name = ?6, customer_address = ?7, customer_email = ?8,
              customer_phone = ?9, customer_ico = ?10, valid_until = ?11, note = ?12, vat_payer = ?13,
              subtotal = ?14, vat = ?15, total = ?16, updated = ?17, payment_terms = ?18, extra_work = ?19,
              invoice_issued = COALESCE(?20, invoice_issued), invoice_duzp = COALESCE(?21, invoice_duzp), invoice_due = COALESCE(?22, invoice_due),
              discount_pct = ?23, discount = ?24, discount_kinds = ?25, deposit_type = ?26, deposit_value = ?27, rev = rev + 1, editor = ?28,
              edited_at = ?17, edited_by = ?29, edited_name = ?30
        WHERE id = ?1 AND tenant_id = ?2 AND rev = ?31 AND invoice_no IS ?32`
    ).bind(params.id, tenantId, company ? company.id : null, status, text.title, text.customer_name, text.customer_address,
      text.customer_email, text.customer_phone, text.customer_ico, text.valid_until, text.note, vatPayer,
      subtotal, vat, total, now(), text.payment_terms, text.extra_work,
      isoDate(b.invoice_issued), isoDate(b.invoice_duzp), isoDate(b.invoice_due), discountPct, discount, discountKinds, dep.type, dep.value, editor,
      session.userId, author(session).name, q.rev, q.invoice_no),
  ];
  const saved = (await env.DB.batch(stmts)).at(-1);
  if (!saved.meta.changes) {
    const now3 = await env.DB.prepare('SELECT editor, edited_by, edited_name FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, tenantId).first();
    if (!now3) throw new HttpError(404, 'Nabídka nenalezena.');
    // Předběhlo ho dřívější uložení ze stejného okna, kterému jen nedorazila odpověď: aplikace to sama zkusí znovu.
    if (editor && now3.editor === editor) throw new HttpError(503, 'Nabídka se ještě ukládá. Zkoušíme to znovu.');
    throw staleQuote(now3, session);
  }
  const after = await env.DB.prepare('SELECT status, accepted_at, accepted_by, rev, updated, edited_name, edited_at FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, tenantId).first();
  const now2 = await latestVersion(env, tenantId, params.id) ? await quoteWithCompany(env, tenantId, params.id) : null;
  return json({ share_changed: now2 ? await shareChanged(env, tenantId, now2.q, now2.c) : false, subtotal, discount, discount_pct: discountPct, discount_kinds: disc.kinds, vat, total, vat_payer: vatPayer, status: after.status, accepted_at: after.accepted_at, accepted_by: after.accepted_by, rev: after.rev, updated: after.updated, edited_name: after.edited_name, edited_at: after.edited_at });
});

route('DELETE', '/api/quotes/:id', async ({ env, session, params }) => {
  // Vystavený doklad musí zůstat v evidenci (číselná řada, účetní). Podmínka je i v samotném smazání.
  const q = await env.DB.prepare('SELECT invoice_no, status, sent_at, share_token, accepted_at, created_by FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  if (q.invoice_no) throw new HttpError(409, `K nabídce je vystavená faktura ${q.invoice_no}, proto ji smazat nejde.`);
  if (!canDelete(session, q, (await listVersions(env, session.tenantId, params.id)).length)) throw new HttpError(403, 'Tuhle nabídku může smazat jen majitel účtu. Vy můžete mazat svoje koncepty, které ještě nikdo nedostal.', 'forbidden');
  const { results: files } = await env.DB.prepare('SELECT r2_key FROM files WHERE tenant_id = ?1 AND quote_id = ?2')
    .bind(session.tenantId, params.id).all();
  const res = await env.DB.prepare('DELETE FROM quotes WHERE id = ?1 AND tenant_id = ?2 AND invoice_no IS NULL').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Nabídka nenalezena.');
  if (env.FILES && files.length) await env.FILES.delete(files.map((f) => f.r2_key));
  return json({ ok: true });
});

// ---------- Fotky k nabídce (R2) ----------

const MAX_PHOTO = 10 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

route('POST', '/api/quotes/:id/files', async ({ env, request, session, params }) => {
  if (!env.FILES) throw new HttpError(503, 'Úložiště souborů (R2) není nastavené.');
  const q = await env.DB.prepare('SELECT id FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM files WHERE tenant_id = ?1 AND quote_id = ?2').bind(session.tenantId, params.id).first();
  if (count.n >= 30) throw new HttpError(400, 'K nabídce jde nahrát max. 30 fotek.');
  const used = { b: await storageUsed(env, session.tenantId) };
  const capMb = Number(env.STORAGE_LIMIT_MB) || 2048;
  if (used.b > capMb * 1048576) throw new HttpError(400, `Úložiště fotek je plné (${capMb} MB). Smažte staré fotky, nebo napište na kontakt@krafto.cz.`);
  const form = await request.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string') throw new HttpError(400, 'Chybí soubor.');
  if (!PHOTO_TYPES.includes(file.type)) throw new HttpError(400, 'Nahrát jde jen fotku (JPG, PNG, WebP).');
  if (file.size > MAX_PHOTO) throw new HttpError(400, 'Fotka je větší než 10 MB.');
  const id = uid();
  const key = `t/${session.tenantId}/q/${params.id}/${id}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  await env.DB.prepare('INSERT INTO files (id, tenant_id, quote_id, r2_key, name, mime, size, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(id, session.tenantId, params.id, key, str(file.name, 200), file.type, file.size, now()).run();
  return json({ id }, 201);
});

route('GET', '/api/files/:id', async ({ env, session, params }) => {
  const f = await env.DB.prepare('SELECT r2_key, mime FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!f || !env.FILES) throw new HttpError(404, 'Soubor nenalezen.');
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) throw new HttpError(404, 'Soubor nenalezen.');
  // Kolegovi se fotka do prohlížeče neukládá, aby ji po odebrání z týmu už neotevřel.
  return new Response(obj.body, { headers: { 'content-type': f.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
});

route('DELETE', '/api/files/:id', async ({ env, session, params }) => {
  const f = await env.DB.prepare('SELECT r2_key FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!f) throw new HttpError(404, 'Soubor nenalezen.');
  if (env.FILES) await env.FILES.delete(f.r2_key);
  await env.DB.prepare('DELETE FROM files WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  return json({ ok: true });
});

// ---------- AI ----------

const MAX_DOC = 15 * 1024 * 1024;

// Dlouhé PDF čte AI po částech: 4 strany na jedno volání (odpověď se vždy vejde do limitu délky),
// každých 20 stran = 1 dotaz z limitu účtu. Souběžně běží IMPORT_CONCURRENCY částí (výchozí 4).
const PDF_CHUNK = 4, PAGES_PER_QUERY = 20, MAX_PAGES = 60;

// Dlouhý text (CSV, vložený ceník) se čte po částech podle řádků, ať se odpověď vejde do limitu délky.
const TEXT_CHUNK = 12000, CHARS_PER_QUERY = 40000;
function splitText(text) {
  const out = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if (cur.length + line.length + 1 > TEXT_CHUNK && cur) { out.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line.slice(0, TEXT_CHUNK);
  }
  if (cur.trim()) out.push(cur);
  return out;
}

route('POST', '/api/ai/import-pricelist', async ({ env, request, session, ctx }) => {
  const form = await request.formData();
  const file = form.get('file');
  const text = str(form.get('text'), 200000);
  const wantStream = form.get('stream') === '1';
  const settings = await getSettings(env, session.tenantId);
  const vatRate = settings.settings.vatRate;
  const tenant = { id: session.tenantId, plan: settings.plan, aiLimit: settings.aiLimit, user: author(session) };
  // Části ke čtení: { label, blocks, text, size } – size = stran nebo znaků (pro počet dotazů).
  let parts = [];
  let pdfInfo = null;
  let fileText = '';
  if (file && typeof file !== 'string') {
    if (file.size > MAX_DOC) throw new HttpError(400, 'Soubor je větší než 15 MB.');
    const buf = await file.arrayBuffer();
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (isPdf) {
      const from = Math.round(num(form.get('from'))) || null;
      const to = Math.round(num(form.get('to'))) || null;
      const sp = await splitPdf(new Uint8Array(buf), { from, to, size: PDF_CHUNK });
      if (sp.error) throw new HttpError(400, 'PDF se nepodařilo otevřít. Zkuste ho uložit znovu (Tisk → Uložit jako PDF), nebo nahrajte fotky stránek.');
      const count = sp.to - sp.from + 1;
      if (count > MAX_PAGES) {
        throw new HttpError(400, from || to
          ? `Najednou jde přečíst nejvýš ${MAX_PAGES} stran, vybrali jste ${count}. Zmenšete rozsah.`
          : `Ceník má ${sp.total} stran. Vyberte rozsah stran (nejvýš ${MAX_PAGES} najednou), třeba jen oddíly, které opravdu prodáváte.`);
      }
      if (sp.encrypted) {
        // Zabezpečené PDF neumíme rozdělit; krátké pošleme celé a necháme AI zkusit štěstí.
        if (sp.total > PDF_CHUNK || from || to) throw new HttpError(400, 'PDF je zabezpečené, takže ho nejde rozdělit na části. Uložte ho bez ochrany (Tisk → Uložit jako PDF), nebo nahrajte fotky stránek.');
        parts = [{ from: 1, to: sp.total, blocks: [fileBlock('application/pdf', bufToBase64(buf))] }];
      } else {
        parts = sp.chunks.map((c) => ({ from: c.from, to: c.to, blocks: [fileBlock('application/pdf', bufToBase64(c.bytes))] }));
      }
      pdfInfo = { from: sp.from, to: sp.to, total: sp.total };
    } else {
      const block = fileBlock(file.type, bufToBase64(buf));
      if (block) parts = [{ blocks: [block] }];
      else if (/^text\/|csv|json/.test(file.type) || /\.(csv|txt|tsv)$/i.test(file.name)) fileText = new TextDecoder().decode(buf).slice(0, 200000);
      else throw new HttpError(400, 'Tento typ souboru neumím přečíst. Nahrajte PDF, fotku nebo CSV (z Excelu: Uložit jako → CSV).');
    }
  }
  const extra = [fileText, text].filter(Boolean).join('\n\n');
  if (!parts.length && !extra) throw new HttpError(400, 'Nahrajte ceník nebo vložte text.');
  if (!parts.length) parts = splitText(extra).map((t) => ({ blocks: [], text: t }));
  else if (extra) parts[0].text = extra; // doplňující text k souboru jde s první částí

  const queries = pdfInfo
    ? Math.max(1, Math.ceil((pdfInfo.to - pdfInfo.from + 1) / PAGES_PER_QUERY))
    : Math.max(1, Math.ceil(extra.length / CHARS_PER_QUERY));
  await useAi(env, tenant, queries);

  // Čtení po částech souběžně; onProgress hlásí průběh (pro postupné zobrazení v aplikaci).
  const run = async (onProgress) => {
    const results = new Array(parts.length);
    let next = 0, done = 0;
    const many = parts.length > 1 || (pdfInfo && (pdfInfo.total > parts[0].to || pdfInfo.from > 1));
    const worker = async () => {
      while (next < parts.length) {
        const i = next++;
        const p = parts[i];
        try {
          results[i] = { ok: true, ...(await extractPricelist(env, {
            blocks: p.blocks, text: p.text || '', vatRate, tenantId: session.tenantId,
            pages: pdfInfo && many ? `${p.from}–${p.to}` : null,
          })) };
        } catch (e) { results[i] = { ok: false, error: e }; }
        done++;
        await onProgress(done, parts.length);
      }
    };
    const conc = Math.min(8, Math.max(1, Number(env.IMPORT_CONCURRENCY) || 4));
    await Promise.all(Array.from({ length: Math.min(conc, parts.length) }, worker));
    const failed = results.filter((r) => !r.ok);
    if (failed.length === results.length) {
      await refundAi(env, session.tenantId, queries, session.userId);
      throw failed[0].error;
    }
    // Dotazy za části, které se nepovedly, vrátíme (poměrně podle počtu částí).
    const refund = Math.floor((failed.length / results.length) * queries);
    if (refund) await refundAi(env, session.tenantId, refund, session.userId);
    const out = { items: [], warnings: applyVat(results.filter((r) => r.ok), vatRate) };
    results.forEach((r, i) => {
      if (r.ok) { out.items.push(...r.items); out.warnings.push(...r.warnings); }
      else {
        const where = parts[i].from ? `Strany ${parts[i].from}–${parts[i].to}` : `Část ${i + 1} z ${parts.length}`;
        out.warnings.unshift(`${where}: ${r.error.message} Zkuste je načíst znovu zvlášť.`);
      }
    });
    const items = out.items.slice(0, 3000).map((it) => ({
      category: str(it.category, 120), name: str(it.name, 300), unit: str(it.unit, 20) || 'ks',
      price: Math.max(0, round2(num(it.price))), kind: KINDS.includes(it.kind) ? it.kind : 'prace',
    })).filter((it) => it.name);
    return {
      items, warnings: out.warnings.slice(0, 30).map((w) => str(w, 400)),
      pages: pdfInfo ? { ...pdfInfo, queries: queries - refund } : null,
    };
  };

  if (!wantStream) return json(await run(async () => {}));

  // Postupná odpověď (NDJSON): aplikace ukazuje „přečteno 3 z 13 částí“.
  const ts = new TransformStream();
  const writer = ts.writable.getWriter();
  const enc = new TextEncoder();
  const send = (obj) => writer.write(enc.encode(`${JSON.stringify(obj)}\n`));
  ctx.waitUntil((async () => {
    try {
      await send({ type: 'start', parts: parts.length });
      const result = await run((done, total) => send({ type: 'progress', done, total }));
      await send({ type: 'result', ...result });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      await send({ type: 'error', status: e.status || 500, error: e instanceof HttpError ? e.message : 'Na serveru nastala chyba. Zkuste to znovu.' }).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  })());
  return new Response(ts.readable, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
});

route('POST', '/api/ai/intake', async ({ env, request, session }) => {
  const b = await readJson(request);
  const text = str(b.text, 6000);
  const answers = (Array.isArray(b.answers) ? b.answers : []).slice(0, 20).map((x) => ({ q: str(x && x.q, 300), a: str(x && x.a, 200) })).filter((x) => x.q && x.a);
  const imgs = Array.isArray(b.images) ? b.images.slice(0, 6) : [];
  const images = [];
  for (const dataUrl of imgs) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw new HttpError(400, 'Fotka má neplatný formát.');
    if (m[2].length > 7_000_000) throw new HttpError(400, 'Fotka je příliš velká.');
    images.push({ type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } });
  }
  if (!text && !images.length) throw new HttpError(400, 'Popište zakázku nebo přidejte fotku.');
  const { settings, aiLimit, plan } = await getSettings(env, session.tenantId);
  const { results: all } = await env.DB.prepare(
    'SELECT id, category, name, unit, price, kind, markup FROM price_items WHERE tenant_id = ?1 ORDER BY category, name LIMIT 10000'
  ).bind(session.tenantId).all();
  const kits = await loadKits(env, session.tenantId);
  const maxCat = Number(env.INTAKE_CATALOG_MAX) || 160;
  let catalog = all, needs = [];
  // Cache ceníku u Claude API (zápis je o 25 % dražší než běžné čtení) se vyplatí, jen když se ptá znovu
  // do 5 minut a posílá se celý stejný ceník. Jinak cache nepoužijeme.
  const last = await env.DB.prepare('SELECT last_intake_at FROM tenants WHERE id = ?1').bind(session.tenantId).first();
  const useCache = all.length <= maxCat && all.length >= 60 && !!last && last.last_intake_at > now() - 5 * 60000;
  // Jen na dev.krafto.cz: jeden dotaz jde poslat jiným modelem nebo s jiným úsilím a vrátí se spotřeba (porovnání modelů).
  const dev = env.ENVIRONMENT === 'dev';
  const pick = dev && b.ai && typeof b.ai === 'object' ? b.ai : {};
  const calls = [];
  const out = await withAi(env, { id: session.tenantId, plan, aiLimit, user: author(session) },
    async () => {
      const onUsage = dev ? (u) => calls.push(u) : undefined;
      if (all.length > maxCat) {
        // Když první krok selže, hledá se aspoň podle slov z popisu; nabídka kvůli tomu nespadne.
        needs = await planNeeds(env, { text: [text, ...answers.map((x) => `${x.q} ${x.a}`)].join('\n'), images, overview: overview(all), trade: settings.trade, tradeHint: settings.tradeKey ? TRADES[settings.tradeKey].hint : '', tenantId: session.tenantId, onUsage })
          .catch((e) => { console.error('planNeeds', e && e.message); return []; });
        catalog = pickCatalog(all, text, needs, maxCat);
      }
      return proposeLines(env, { text, images, answers, catalog, kits, trade: settings.trade, tradeHint: settings.tradeKey ? TRADES[settings.tradeKey].hint : '', tenantId: session.tenantId, cache: useCache,
      model: AI_MODELS.includes(pick.model) ? pick.model : env.CLAUDE_MODEL, effort: AI_EFFORTS.includes(pick.effort) ? pick.effort : env.CLAUDE_EFFORT,
      onUsage });
    });
  await env.DB.prepare('UPDATE tenants SET last_intake_at = ?2 WHERE id = ?1').bind(session.tenantId, now()).run();
  // Dotaz mimo zakázky (recept, překlad…): nic z odpovědi modelu se nevrací. Do limitu se počítá, i takový dotaz něco stojí.
  if (out.offTopic) return json({ ...(dev ? { ai: calls } : {}), off_topic: true, summary: '', lines: [], warnings: [], questions: [] });
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const lines = out.lines.slice(0, 100).map((l) => {
    let item = l.item_id ? byId.get(String(l.item_id)) : null;
    let reason = str(l.reason, 300);
    // AI položku v ceníku nenašla: zkusíme ji přiřadit podle názvu (ať v nabídce není cena 0 Kč).
    if (!item) {
      const m = matchByName(all, l.name, l.unit);
      if (m) { item = m; reason = `${reason}${reason ? ' ' : ''}(přiřazeno podle názvu, ověřte)`; }
    }
    return {
      item_id: item ? item.id : null,
      // Položka mimo ceník: druh navrhuje AI, neznámý musí doplnit řemeslník.
      kind: item ? item.kind : KINDS.includes(l.kind) ? l.kind : null,
      name: item ? item.name : str(l.name, 150),
      unit: item ? item.unit : str(l.unit, 20) || 'ks',
      qty: Math.max(0, round2(num(l.qty))),
      unit_price: item ? finalPrice(item, settings) : 0,
      reason,
    };
  });
  // Sady: AI vrací jen zkratku a množství, položky a počty doplní kód ze sady tohoto účtu.
  const kitLines = [], warnings = [];
  for (const k of out.kits.slice(0, 20)) {
    const code = str(k && k.code, 60).toLowerCase();
    const kit = kits.find((x) => x.code === code);
    const amount = num(k && k.amount);
    if (!kit) { warnings.push(`Sadu „${code}“ v ceníku nemáte.`); continue; }
    if (!(amount > 0) || amount > 100000) { warnings.push(`U sady ${code} se nepodařilo určit množství. Přidejte ji ručně, třeba „${code} 25“.`); continue; }
    const r = expandKit(kit, amount, (i) => finalPrice(i, settings));
    kitLines.push(...r.lines);
    warnings.push(...r.warnings);
  }
  lines.unshift(...kitLines);
  // questions (jen texty) čte ještě starší okno aplikace, ask je pro formulář s odpověďmi.
  const ask = cleanQuestions(out.questions);
  return json({ ...(dev ? { ai: calls, vyber: { polozek: catalog.length, potreby: needs } } : {}), summary: str(out.summary, 250), lines, warnings, questions: ask.map((q) => q.text), ask });
});

route('POST', '/api/ai/transcribe', async ({ env, request, session }) => {
  const form = await request.formData();
  const audio = form.get('audio');
  if (!audio || typeof audio === 'string') throw new HttpError(400, 'Chybí nahrávka.');
  if (audio.size > 10 * 1024 * 1024) throw new HttpError(400, 'Nahrávka je moc dlouhá.');
  const t = await getSettings(env, session.tenantId);
  const buf = await audio.arrayBuffer();
  const text = await withAi(env, { id: session.tenantId, plan: t.plan, aiLimit: t.aiLimit, user: author(session) }, () => transcribe(env, bufToBase64(buf)));
  return json({ text });
});

// ---------- Správa platformy (jen ADMIN_EMAILS) ----------
// Admin vidí přehled účtů a počty záznamů, ne obsah nabídek a ceníků jednotlivých řemeslníků.

route('GET', '/api/admin/tenants', async ({ env, url }) => json({
  ...(await listAccounts(env, url.searchParams)),
  plans: adminPlans(),
  registrationMode: env.REGISTRATION_MODE || 'open',
}), { admin: true });

const adminPlans = () => Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { name: p.name, ai: p.aiTotal ?? p.aiMonth, aiPeriod: p.aiTotal != null ? 'total' : 'month' }]));

// Jen názvy a e-maily pro výběr účtu (ruční zadání platby).
route('GET', '/api/admin/tenant-names', async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.name, (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id ORDER BY m.created LIMIT 1) AS email
       FROM tenants t ORDER BY t.name COLLATE NOCASE`).all();
  return json({ tenants: results });
}, { admin: true });

route('GET', '/api/admin/outreach', async ({ env }) => json({ people: await outreach(env) }), { admin: true });

route('GET', '/api/admin/tenants/:id', async ({ env, params }) => json({ ...(await accountDetail(env, params.id)), plans: adminPlans() }), { admin: true });

route('POST', '/api/admin/tenants/:id/grant', async ({ env, request, params }) => json(await grant(env, params.id, await readJson(request))), { admin: true });

// Správce si označí, že se ozval (nebo to vrátí).
route('POST', '/api/admin/tenants/:id/contacted', async ({ env, request, params }) => {
  const b = await readJson(request);
  const res = await env.DB.prepare('UPDATE tenants SET contacted_at = ?2 WHERE id = ?1').bind(params.id, b.undo ? null : now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Účet nenalezen.');
  return json({ ok: true });
}, { admin: true });

// ---------- Tým: pozvánky a členové (src/team.js) ----------

async function sendInviteMail(env, session, account, inv, isNew) {
  const who = session.name || session.email, url = `${appUrl(env)}/app#/pozvanka/${inv.token}`;
  try {
    await sendMail(env, {
      to: [inv.email], fromName: 'Krafto', replyTo: session.email, subject: `${who} vás zve do Krafta`,
      html: layout(`<p style="margin:0 0 14px;">Dobrý den,<br><b>${escHtml(who)}</b> (${escHtml(session.email)}) vás zve do účtu <b>${escHtml(account)}</b> v aplikaci Krafto. Budete v něm společně dělat cenové nabídky a faktury.</p>
        ${mailButton(url, 'Přijmout pozvánku')}<p style="margin:0;color:#5B656B;font-size:13px;">Odkaz platí 48 hodin a jde použít jen jednou, nikomu ho neposílejte dál. Pokud odesílatele neznáte, e-mail ignorujte.</p>`,
        'Krafto, cenové nabídky pro řemeslníky. Dotazy na kontakt@krafto.cz.'),
      text: `${who} (${session.email}) vás zve do účtu ${account} v aplikaci Krafto.\n\nPozvánku přijmete tady:\n${url}\n\nOdkaz platí 48 hodin a jde použít jen jednou. Pokud odesílatele neznáte, e-mail ignorujte.`,
    });
  } catch (e) {
    if (isNew) await dropInvite(env, session.tenantId, inv.id);
    throw e;
  }
  return { id: inv.id, email: inv.email, expires: inv.expires };
}

function canInvite(env, session) {
  if (env.TEAM_ENABLED !== '1') throw new HttpError(404, 'Nenalezeno.');
  if (!session.verified) throw new HttpError(403, 'Nejdřív potvrďte svůj e-mail v Nastavení, pak můžete zvát kolegy.', 'unverified');
  if (!mailReady(env)) throw new HttpError(503, 'Odesílání e-mailů teď nefunguje. Zkuste to prosím později.');
}

route('GET', '/api/team', async ({ env, session }) => json(await teamOverview(env, session)));

route('POST', '/api/team/invites', async ({ env, request, session }) => {
  canInvite(env, session);
  const inv = await createInvite(env, session, await readJson(request));
  const { name } = await getSettings(env, session.tenantId);
  return json({ invite: await sendInviteMail(env, session, name, inv, true) }, 201);
});

route('POST', '/api/team/invites/:id/resend', async ({ env, session, params }) => {
  canInvite(env, session);
  const inv = await renewInvite(env, session, params.id);
  const { name } = await getSettings(env, session.tenantId);
  return json({ invite: await sendInviteMail(env, session, name, inv) });
});

route('DELETE', '/api/team/invites/:id', async ({ env, session, params }) => { await revokeInvite(env, session.tenantId, params.id); return json({ ok: true }); });

route('PUT', '/api/team/members/:id', async ({ env, request, session, params }) => { await updateMember(env, session.tenantId, params.id, await readJson(request)); return json({ ok: true }); });

route('DELETE', '/api/team/members/:id', async ({ env, session, params }) => { await removeMember(env, session.tenantId, params.id); return json({ ok: true }); });

// Pozvaný člověk: kdo a kam ho zve, a založení přístupu. Odkaz jde jen v těle požadavku, v adrese je ve fragmentu.
route('POST', '/api/auth/invite', async ({ env, request }) => {
  const b = await readJson(request);
  await hitLimit(env, `inviteip:${clientIp(request)}`, 60, 3600000, 'Příliš mnoho pokusů. Zkuste to za hodinu.');
  return json(await inspectInvite(env, b.token));
}, { auth: false });

route('POST', '/api/auth/invite/accept', async ({ env, request, secure }) => {
  const b = await readJson(request);
  await hitLimit(env, `inviteip:${clientIp(request)}`, 60, 3600000, 'Příliš mnoho pokusů. Zkuste to za hodinu.');
  const m = await acceptInvite(env, b);
  await destroySession(env, request);
  return json({ ok: true }, 201, { 'set-cookie': await createSession(env, m.userId, m.tenantId, secure) });
}, { auth: false });

// ---------- Export a smazání účtu ----------

route('GET', '/api/account/export', async ({ env, session }) => {
  await hitLimit(env, `export:${session.tenantId}`, 5, 3600000, 'Export jde stáhnout nejvýš pětkrát za hodinu.');
  return new Response(exportZip(env, session.tenantId), { headers: {
    'content-type': 'application/zip', 'content-disposition': `attachment; filename="krafto-export-${today()}.zip"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  } });
}, { allowInactive: true });

async function removeAccount(env, ctx, tenantId, email, admin) {
  // Zaplacené platby musí mít fakturu, ta v účetnictví zůstane i po smazání.
  for (const id of await unpaidInvoices(env, tenantId)) await autoInvoice(env, id);
  if ((await unpaidInvoices(env, tenantId)).length) {
    throw new HttpError(409, admin ? 'Účet má zaplacenou platbu bez faktury. Nejdřív ve Fakturaci doplňte údaje dodavatele.'
      : 'K vaší platbě ještě chybí faktura, proto účet teď nejde smazat automaticky. Napište nám přes Podporu a smažeme ho.');
  }
  await deleteAccount(env, tenantId);
  ctx.waitUntil(purgeFiles(env, tenantId).catch((e) => logError(env, 'purge', 500, e && e.message).catch(() => {})));
  if (mailReady(env) && email && emailOk(email)) {
    const text = 'Dobrý den,\nváš účet v Kraftu je smazaný i s ceníkem, nabídkami a fotkami. Vystavené faktury za předplatné musíme podle zákona uchovat. Ze záloh data zmizí nejpozději do 30 dnů.\nPokud jste o smazání nežádali, napište nám na kontakt@krafto.cz.';
    ctx.waitUntil(sendMail(env, { to: [email], fromName: 'Krafto', replyTo: 'kontakt@krafto.cz', subject: 'Váš účet v Kraftu je smazaný', text,
      html: layout(text.split('\n').map((l) => `<p style="margin:0 0 14px;">${escHtml(l)}</p>`).join(''), 'krafto.cz') }).catch(() => {}));
  }
}

// Řemeslník maže vlastní účet: heslo, případně i kód z ověřovací aplikace.
route('POST', '/api/account/delete', async ({ env, request, session, secure, ctx }) => {
  const b = await readJson(request);
  if (session.isAdmin) throw new HttpError(403, 'Účet správce platformy smazat nejde.');
  if (session.role !== 'owner') throw new HttpError(403, 'Účet může smazat jen jeho majitel.');
  await hitLimit(env, `delacc:${session.userId}`, 10, 900000, 'Příliš mnoho pokusů. Zkuste to za 15 minut.');
  const u = await env.DB.prepare('SELECT id, pass_hash, pass_salt, totp_secret, totp_recovery, totp_last FROM users WHERE id = ?1').bind(session.userId).first();
  const { hash } = await hashPassword(String(b.password || '').slice(0, 200), u.pass_salt);
  if (!safeEqual(hash, u.pass_hash)) throw new HttpError(400, 'Heslo nesedí.');
  if (u.totp_secret && !(await checkSecondFactor(env, u, str(b.code, 20)))) throw new HttpError(400, 'Kód z ověřovací aplikace nesedí.');
  await removeAccount(env, ctx, session.tenantId, session.email, false);
  return json({ ok: true }, 200, { 'set-cookie': clearCookie(secure) });
}, { allowInactive: true });

// Správce maže účet na žádost: musí opsat jeho e-mail.
route('POST', '/api/admin/tenants/:id/delete', async ({ env, request, params, session, ctx }) => {
  const b = await readJson(request);
  const { tenant } = await accountDetail(env, params.id);
  if (tenant.is_admin || tenant.id === session.tenantId) throw new HttpError(403, 'Účet správce platformy smazat nejde.');
  if (str(b.email, 200).toLowerCase() !== String(tenant.email || '').toLowerCase()) throw new HttpError(400, 'E-mail nesedí s účtem, nic se nesmazalo.');
  await removeAccount(env, ctx, tenant.id, tenant.email, true);
  return json({ ok: true });
}, { admin: true });

route('PUT', '/api/admin/tenants/:id', async ({ env, request, params }) => {
  const b = await readJson(request);
  const status = ['active', 'pending', 'blocked'].includes(b.status) ? b.status : null;
  const aiLimit = b.ai_limit === null || b.ai_limit === '' || b.ai_limit === undefined ? null : Math.max(0, Math.round(num(b.ai_limit)));
  const plan = PLANS[b.plan] ? b.plan : null;
  // Ručně nastavený tarif bez objednávky nemá konec, tester také ne. Přepnutí na zkušební verzi spustí nových 14 dní.
  const res = await env.DB.prepare(
    `UPDATE tenants SET status = COALESCE(?2, status), ai_limit = ?3, plan = COALESCE(?4, plan),
            plan_until = CASE WHEN ?4 IS NOT NULL AND ?4 <> plan THEN NULL ELSE plan_until END,
            plan_segments = CASE WHEN ?4 IS NOT NULL AND ?4 <> plan THEN NULL ELSE plan_segments END,
            trial_until = CASE WHEN ?4 = 'free' AND plan <> 'free' THEN ?5 ELSE trial_until END
      WHERE id = ?1`)
    .bind(params.id, status, aiLimit, plan, addDays(today(), TRIAL_DAYS)).run();
  if (!res.meta.changes) throw new HttpError(404, 'Účet nenalezen.');
  // Zablokovaný účet se hned odhlásí ze všech zařízení.
  if (status === 'blocked') await env.DB.prepare('DELETE FROM sessions WHERE tenant_id = ?1').bind(params.id).run();
  return json({ ok: true });
}, { admin: true });

// ---------- PDF a odeslání nabídky e-mailem ----------

async function quoteWithCompany(env, tenantId, id) {
  const [raw, { settings }] = await Promise.all([loadQuote(env, tenantId, id), getSettings(env, tenantId)]);
  const q = withTerms(raw, settings);
  const c = q.company_id
    ? await env.DB.prepare('SELECT * FROM companies WHERE id = ?1 AND tenant_id = ?2').bind(q.company_id, tenantId).first()
    : null;
  q.prepaid = await prepaidOf(env, tenantId, q);
  return { q, c };
}

const docKind = (v) => (v === 'invoice' ? 'invoice' : 'quote');
const pdfName = (q, kind = 'quote') => kind === 'invoice'
  ? `Faktura-${String(q.invoice_no).replace(/[^\w-]/g, '')}.pdf`
  : `Nabidka-${String(q.number).replace(/[^\w-]/g, '')}.pdf`;
const noInvoice = () => new HttpError(400, 'Faktura zatím není vystavená. Vystavte ji v náhledu faktury.');

// Vystavení faktury z nabídky: číslo z vlastní řady účtu, datum vystavení, DUZP a splatnost.
route('POST', '/api/quotes/:id/invoice', async ({ env, request, session, params }) => {
  const b = await readJson(request);
  const { settings } = await getSettings(env, session.tenantId);
  const q = await env.DB.prepare('SELECT id, invoice_no, total, vat_payer FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  if (q.invoice_no) throw new HttpError(409, 'Faktura k této nabídce už je vystavená.');
  // Faktura se nevystaví s jiným DPH, než jaké řemeslník vidí v náhledu.
  if (b.vat_payer !== undefined && (b.vat_payer ? 1 : 0) !== q.vat_payer) throw new HttpError(409, 'Změna DPH se ještě neuložila. Zkuste fakturu vystavit znovu.');
  const issued = isoDate(b.invoice_issued) || today();
  const duzp = isoDate(b.invoice_duzp) || issued;
  const due = isoDate(b.invoice_due) || new Date(Date.parse(`${issued}T12:00:00Z`) + settings.dueDays * 86400000).toISOString().slice(0, 10);
  const deposit = readDeposit(b.deposit, q.total, issued);
  const counter = await env.DB.prepare(
    `UPDATE tenants SET settings = json_set(settings, '$.nextInvoiceNo', COALESCE(json_extract(settings, '$.nextInvoiceNo'), 1) + 1)
      WHERE id = ?1 RETURNING json_extract(settings, '$.nextInvoiceNo') - 1 AS no`
  ).bind(session.tenantId).first();
  const number = `${issued.slice(0, 4)}${String(counter.no).padStart(4, '0')}`;
  const stmts = [env.DB.prepare(
    `UPDATE quotes SET invoice_no = ?3, invoice_issued = ?4, invoice_duzp = ?5, invoice_due = ?6, status = 'fakturovana', updated = ?7
      WHERE id = ?1 AND tenant_id = ?2 AND invoice_no IS NULL`
  ).bind(params.id, session.tenantId, number, issued, duzp, due, now())];
  // Záloha se zapíše jen k faktuře, kterou vystavil tenhle požadavek (dvojí kliknutí ji nezapíše dvakrát).
  if (deposit) stmts.push(env.DB.prepare(
    `INSERT INTO payments (id, tenant_id, quote_id, paid_on, amount, method, created)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 FROM quotes WHERE id = ?3 AND tenant_id = ?2 AND invoice_no = ?8`
  ).bind(uid(), session.tenantId, params.id, deposit.paid_on, deposit.amount, deposit.method, now(), number));
  await env.DB.batch(stmts);
  return json({ invoice_no: number, invoice_issued: issued, invoice_duzp: duzp, invoice_due: due, status: 'fakturovana', payments: await listPayments(env, session.tenantId, params.id) });
});

// ---------- Faktury: platby, přehled a podklady pro účetní ----------

route('POST', '/api/quotes/:id/payments', async ({ env, request, session, params }) =>
  json({ payments: await addPayment(env, session.tenantId, params.id, await readJson(request)) }, 201));

route('DELETE', '/api/payments/:id', async ({ env, session, params }) => json({ payments: await deletePayment(env, session.tenantId, params.id) }));

route('GET', '/api/invoices', async ({ env, session, url }) => json(await invoiceOverview(env, session.tenantId, url.searchParams.get('company') || '', allowedCompanies(session))));

const packResponse = (body, url) => new Response(body, { headers: {
  'content-type': 'application/zip', 'content-disposition': `attachment; filename="podklady-${url.searchParams.get('from')}-${url.searchParams.get('to')}.zip"`,
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
} });

route('GET', '/api/invoices/export', async ({ env, session, url }) => {
  await hitLimit(env, `accexp:${session.tenantId}`, 20, 3600000, 'Podklady jde stáhnout nejvýš 20× za hodinu.');
  return packResponse(await accountantZip(env, session.tenantId, url.searchParams, allowedCompanies(session)), url);
});

route('GET', '/api/admin/accountant', async ({ env, url }) => packResponse(await platformZip(env, url.searchParams), url), { admin: true });

// Výdaje: stejné cesty pro řemeslníka (/api/expenses) a pro provozovatele Krafta (/api/admin/expenses, jen správce).
for (const [base, scope, opt] of [['/api/expenses', (s) => tenantScope(s.tenantId, allowedCompanies(s)), {}], ['/api/admin/expenses', () => platformScope, { admin: true }]]) {
  route('GET', base, async ({ env, session }) => json(await listExpenses(env, scope(session))), opt);
  route('POST', base, async ({ env, session, request }) => json(await saveExpense(env, scope(session), request), 201), opt);
  route('PUT', `${base}/:id`, async ({ env, session, request, params }) => json(await saveExpense(env, scope(session), request, params.id)), opt);
  route('DELETE', `${base}/:id`, async ({ env, session, params }) => { await deleteExpense(env, scope(session), params.id); return json({ ok: true }); }, opt);
  route('GET', `${base}/:id/file`, async ({ env, session, params }) => expenseFile(env, scope(session), params.id), opt);
}

route('GET', '/api/quotes/:id/pdf', async ({ env, session, params, url }) => {
  const kind = docKind(url.searchParams.get('doc'));
  const { q, c } = await quoteWithCompany(env, session.tenantId, params.id);
  if (kind === 'invoice' && !q.invoice_no) throw noInvoice();
  if (kind === 'quote' && q.lines.length) assertSendable(q);
  const bytes = await docPdf(kind, kind === 'quote' ? (await docState(env, session.tenantId, q, c)).q : q, c);
  const disp = url.searchParams.get('dl') ? 'attachment' : 'inline';
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `${disp}; filename="${pdfName(q, kind)}"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
});

// Záznam o odeslaném dokladu. „sent“ znamená, že zprávu převzala poštovní služba, ne že dorazila do schránky.
function logMail(env, { tenantId, q, to, kind, status, version = null, error = null, messageId = null }) {
  return env.DB.prepare('INSERT INTO email_log (id, tenant_id, quote_id, to_addr, kind, status, error, created, doc_no, version, message_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)')
    .bind(uid(), tenantId, q.id, to, kind, status, error, now(), (kind.startsWith('invoice') ? q.invoice_no : q.number) || null, version, messageId ? str(messageId, 200) : null);
}

async function checkMailAllowed(env, tenantId, plan) {
  // Globální denní strop pro celou platformu: ochrana domény krafto.cz před zneužitím k rozesílání.
  const global = Number(env.MAIL_GLOBAL_DAILY) || 500;
  const g = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_log WHERE status = 'sent' AND created >= ?1").bind(now() - 86400000).first();
  if (g.n >= global) throw new HttpError(503, 'Odesílání e-mailů je dnes přetížené. Nabídku zatím stáhněte jako PDF, nebo to zkuste zítra.');
  if (plan === 'free') {
    if (await mailsSent(env, tenantId) >= MAIL_LIMITS.freeTotal) throw new HttpError(402, `Bez placeného tarifu jde z Krafta odeslat ${MAIL_LIMITS.freeTotal} e-maily a ty už jsou využité. Doklad můžete poslat ze svého e-mailu, nebo si vyberte tarif.`);
  } else {
    if (await mailsSent(env, tenantId, now() - 86400000) >= MAIL_LIMITS.perDay) throw new HttpError(429, `Za den jde odeslat nejvýš ${MAIL_LIMITS.perDay} e-mailů. Zkuste to zítra.`);
  }
}

function quoteMail(q, c, message, senderName, kind = 'quote', link = null) {
  const inv = kind === 'invoice';
  const due = dueOf(q.total, q.prepaid);
  const lines = [];
  if (message) lines.push(`<p style="margin:0 0 16px;white-space:pre-line;">${escHtml(message)}</p>`);
  else lines.push(`<p style="margin:0 0 16px;">Dobrý den,<br>v příloze posílám ${inv ? 'fakturu' : 'cenovou nabídku'}${q.title ? ` ${inv ? 'za' : 'na'} zakázku ${escHtml(q.title)}` : ''}.</p>`);
  lines.push(`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px;width:100%;border-top:1px solid #D3D8D4;">
    <tr><td style="padding:10px 0;color:#5B656B;">${inv ? 'Faktura' : 'Nabídka'}</td><td style="padding:10px 0;text-align:right;">${escHtml(inv ? q.invoice_no : q.number)}</td></tr>
    ${inv && q.invoice_due ? `<tr><td style="padding:0 0 10px;color:#5B656B;">Splatnost</td><td style="padding:0 0 10px;text-align:right;">${escHtml(dateCz(q.invoice_due))}</td></tr>` : ''}
    ${!inv && q.valid_until ? `<tr><td style="padding:0 0 10px;color:#5B656B;">Platí do</td><td style="padding:0 0 10px;text-align:right;">${escHtml(dateCz(q.valid_until))}</td></tr>` : ''}
    ${inv && due.paid > 0 ? `<tr><td style="padding:0 0 10px;color:#5B656B;">Už zaplaceno</td><td style="padding:0 0 10px;text-align:right;">${escHtml(kc(due.paid))} z ${escHtml(kc(q.total))}</td></tr>` : ''}
    <tr><td style="padding:10px 0;border-top:1px solid #D3D8D4;font-weight:bold;">${inv ? 'K úhradě' : q.vat_payer ? 'Celkem s DPH' : 'Celkem'}</td>
        <td style="padding:10px 0;border-top:1px solid #D3D8D4;text-align:right;font-weight:bold;font-size:18px;">${escHtml(kc(inv ? due.left : q.total))}</td></tr></table>`);
  if (link) lines.push(`<p style="margin:0 0 6px;">Nabídku si můžete prohlédnout a přijmout i online:</p>${mailButton(link, 'Zobrazit a přijmout nabídku')}`);
  // Vlastní zpráva už podpis obvykle obsahuje; doplníme ho jen k výchozímu textu.
  const sign = [senderName, c && c.name !== senderName ? c.name : '', c && c.phone, c && c.email].filter(Boolean).map(escHtml).join('<br>');
  if (!message) lines.push(`<p style="margin:0;">S pozdravem<br>${sign}</p>`);
  const text = [
    message || `Dobrý den,\nv příloze posílám ${inv ? 'fakturu' : 'cenovou nabídku'}${q.title ? ` ${inv ? 'za' : 'na'} zakázku ${q.title}` : ''}.`,
    '', inv ? `Faktura: ${q.invoice_no}` : `Nabídka: ${q.number}`,
    inv ? (q.invoice_due ? `Splatnost: ${dateCz(q.invoice_due)}` : '') : (q.valid_until ? `Platí do: ${dateCz(q.valid_until)}` : ''),
    ...(inv && due.paid > 0 ? [`Už zaplaceno: ${kc(due.paid)} z ${kc(q.total)}`] : []),
    `${inv ? 'K úhradě' : q.vat_payer ? 'Celkem s DPH' : 'Celkem'}: ${kc(inv ? due.left : q.total)}`,
    ...(link ? ['', `Prohlédnout a přijmout online: ${link}`] : []),
    ...(message ? [] : ['', 'S pozdravem', senderName, c && c.name !== senderName ? c.name : '', c && c.phone, c && c.email]),
    '', '--', 'Odesláno přes Krafto (krafto.cz). Odpověď dorazí přímo odesílateli.',
  ].filter((x) => x !== false && x != null).join('\n');
  return { html: layout(lines.join(''), 'Odesláno přes <a href="https://krafto.cz" style="color:#5B656B;">Krafto</a>. Na tento e-mail můžete rovnou odpovědět, odpověď dorazí odesílateli.'), text };
}

// Stav nabídky po odeslání: nová verze může zrušit platnost dřívějšího přijetí.
async function sentState(env, tenantId, id, kind) {
  const q = await env.DB.prepare('SELECT status, accepted_at, accepted_by FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first();
  return kind === 'quote' ? { ...q, versions: await listVersions(env, tenantId, id), share_changed: false } : { status: q.status };
}

route('POST', '/api/quotes/:id/send', async ({ env, request, session, params }) => {
  const b = await readJson(request);
  const self = !!b.self;
  const to = str(b.to, 200).toLowerCase();
  if (!self && !emailOk(to)) throw new HttpError(400, 'Zadejte platný e-mail zákazníka.');
  const message = str(b.message, 3000);
  if (!session.verified) throw new HttpError(403, 'Nejdřív potvrďte svůj e-mail. Nový odkaz si pošlete přímo v okně odesílání nebo v Nastavení.', 'unverified');
  const { name: tenantName, plan } = await getSettings(env, session.tenantId);
  await checkMailAllowed(env, session.tenantId, plan);
  const kind = docKind(b.doc);
  const { q, c } = await quoteWithCompany(env, session.tenantId, params.id);
  if (!q.lines.length) throw new HttpError(400, 'Nabídka nemá žádné položky.');
  if (kind === 'invoice' && !q.invoice_no) throw noInvoice();
  // Zákazník dostává vždy konkrétní verzi: co je v PDF, to je i na odkazu.
  if (kind === 'quote' && self) assertSendable(q);
  if (kind === 'quote' && !self) await publishVersion(env, session.tenantId, q.id, { q, c });

  const senderName = (c && c.name) || session.name || tenantName;
  const replyTo = (c && emailOk(c.email || '') && c.email) || session.email;
  // PDF má stejné datum jako stránka zákazníka, tedy den zveřejnění verze.
  const doc = kind === 'quote' ? await docState(env, session.tenantId, q, c) : { version: null, q };
  const pdf = await docPdf(kind, doc.q, c);
  // K nabídce pro zákazníka přidáme odkaz, kde si ji prohlédne a přijme jedním tlačítkem.
  const link = kind === 'quote' && !self && b.link !== false ? shareUrl(env, await ensureShareToken(env, session.tenantId, q.id)) : null;
  const { html, text } = quoteMail(q, c, message, senderName, kind, link);
  const subject = kind === 'invoice'
    ? `Faktura ${q.invoice_no}${q.title ? `: ${q.title}` : ''}`
    : `Cenová nabídka ${q.number}${q.title ? `: ${q.title}` : ''}`;
  const recipients = self ? [session.email] : [to];
  const copy = !self && b.copy ? [session.email] : null;
  const log = { tenantId: session.tenantId, q, to: recipients[0], kind: `${kind}${self ? '_self' : ''}`, version: doc.version };
  let sent;
  try {
    sent = await sendMail(env, {
      to: recipients, bcc: copy, fromName: senderName, replyTo, subject, html, text,
      attachments: [{ content: pdf, filename: pdfName(q, kind), type: 'application/pdf', disposition: 'attachment' }],
    });
  } catch (e) {
    await logMail(env, { ...log, status: 'failed', error: str(e.message, 200) }).run();
    throw e;
  }
  const stmts = [logMail(env, { ...log, status: 'sent', messageId: sent && sent.messageId })];
  if (!self && kind === 'quote') {
    stmts.push(env.DB.prepare(`UPDATE quotes SET sent_at = ?3, reminded_at = NULL, status = CASE WHEN status = 'koncept' THEN 'odeslana' ELSE status END
      WHERE id = ?1 AND tenant_id = ?2`).bind(q.id, session.tenantId, now()));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, to: recipients[0], ...(self ? { status: q.status } : await sentState(env, session.tenantId, q.id, kind)), share_token: link ? link.split('/n/')[1] : undefined });
});

// Řemeslník poslal nabídku ze své pošty (sdílení v mobilu, mailto na počítači). Krafto to samo nepozná, proto to potvrdí ručně.
// V email_log má stav „own“, aby se nepočítala do limitů e-mailů a neposílaly se na ni připomínky zákazníkovi.
route('POST', '/api/quotes/:id/sent-own', async ({ env, request, session, params }) => {
  const b = await readJson(request);
  const to = str(b.to, 200).toLowerCase();
  if (to && !emailOk(to)) throw new HttpError(400, 'Zadejte platný e-mail zákazníka.');
  const kind = docKind(b.doc);
  const { q, c } = await quoteWithCompany(env, session.tenantId, params.id);
  if (!q.lines.length) throw new HttpError(400, 'Nabídka nemá žádné položky.');
  if (kind === 'invoice' && !q.invoice_no) throw noInvoice();
  await hitLimit(env, `sentown:${session.tenantId}`, 200, 86400000, 'Dnes už je označených odeslání příliš mnoho. Zkuste to zítra.');
  const version = kind === 'quote' ? (await publishVersion(env, session.tenantId, q.id, { q, c })).version : null;
  const stmts = [logMail(env, { tenantId: session.tenantId, q, to, kind, status: 'own', version })];
  if (kind === 'quote') {
    stmts.push(env.DB.prepare(`UPDATE quotes SET sent_at = ?3, reminded_at = NULL, status = CASE WHEN status = 'koncept' THEN 'odeslana' ELSE status END
      WHERE id = ?1 AND tenant_id = ?2`).bind(q.id, session.tenantId, now()));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, ...(await sentState(env, session.tenantId, q.id, kind)) });
});

// ---------- Odkaz na nabídku pro zákazníka ----------

async function ensureShareToken(env, tenantId, id) {
  const q = await env.DB.prepare('SELECT share_token FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first();
  if (!q) throw new HttpError(404, 'Nabídka nenalezena.');
  if (q.share_token) return q.share_token;
  const token = newShareToken();
  await env.DB.prepare('UPDATE quotes SET share_token = ?3 WHERE id = ?1 AND tenant_id = ?2 AND share_token IS NULL').bind(id, tenantId, token).run();
  const again = await env.DB.prepare('SELECT share_token FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(id, tenantId).first();
  return again.share_token;
}
const shareUrl = (env, token) => `${appUrl(env)}/n/${token}`;

// Odkaz vždy ukazuje poslední zveřejněnou verzi. Úpravy konceptu se k zákazníkovi dostanou, až když je řemeslník
// výslovně zveřejní (publish) nebo nabídku znovu pošle.
route('POST', '/api/quotes/:id/share', async ({ env, request, session, params }) => {
  const b = await request.json().catch(() => ({}));
  const qc = await quoteWithCompany(env, session.tenantId, params.id);
  const legacy = qc.q.share_token || qc.q.accepted_at ? await ensureVersion(env, session.tenantId, params.id, qc) : await latestVersion(env, session.tenantId, params.id);
  const v = !legacy || (b && b.publish === true) ? await publishVersion(env, session.tenantId, params.id, qc) : legacy;
  const token = await ensureShareToken(env, session.tenantId, params.id);
  return json({ url: shareUrl(env, token), version: v.version, total: v.total, versions: await listVersions(env, session.tenantId, params.id), share_changed: v.snapshot !== snapshotOf(qc.q, qc.c) });
});

route('GET', '/api/quotes/:id/versions/:v/pdf', async ({ env, session, params }) => {
  const { q, c } = fromVersion(await getVersion(env, session.tenantId, params.id, params.v));
  // Starší verze mohla být za jinou firmu, než má nabídka teď.
  if (!companyOk(session, q.company_id)) throw new HttpError(404, 'Verze nabídky nenalezena.');
  return new Response(await docPdf('quote', q, c), { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${pdfName(q)}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
});

route('POST', '/api/quotes/:id/versions/:v/restore', async ({ env, session, params }) => {
  if (!companyOk(session, fromVersion(await getVersion(env, session.tenantId, params.id, params.v)).q.company_id)) throw new HttpError(404, 'Verze nabídky nenalezena.');
  await restoreVersion(env, session.tenantId, params.id, params.v, author(session));
  return json({ ok: true });
});

// Zrušení odkazu: starý přestane fungovat, příště vznikne nový.
route('DELETE', '/api/quotes/:id/share', async ({ env, session, params }) => {
  const res = await env.DB.prepare('UPDATE quotes SET share_token = NULL WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Nabídka nenalezena.');
  return json({ ok: true });
});

// Majitel a u jedné nabídky i její autor, dokud je v týmu a má k její firmě přístup.
async function ownerEmails(env, tenantId, quoteId = null) {
  const t = quoteId && await env.DB.prepare('SELECT plan, plan_until, plan_segments FROM tenants WHERE id = ?1').bind(tenantId).first();
  if (t && teamSeats(env, effectivePlan(t).plan) < 2) quoteId = null; // bez tarifu Tým nemá kolega do účtu přístup
  const { results } = await env.DB.prepare(
    "SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ?1 AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM quotes q WHERE q.id = ?2 AND q.tenant_id = ?1 AND q.created_by = m.user_id AND (m.all_companies = 1 OR q.company_id IN (SELECT mc.company_id FROM member_companies mc WHERE mc.tenant_id = ?1 AND mc.user_id = m.user_id)))) ORDER BY m.role = 'owner' DESC, m.created LIMIT 5"
  ).bind(tenantId, quoteId).all();
  return results.map((r) => r.email).filter(emailOk);
}

// Veřejné stránky /n/<token>. Token je jediný klíč, nabídka a firma se načtou jen přes jeho tenant_id.
async function handlePublic(request, env, url, ctx) {
  const m = /^\/n\/([A-Za-z0-9_-]{20,64})(\/pdf|\/prijmout)?\/?$/.exec(url.pathname);
  const page = (html, status = 200) => new Response(html, { status, headers: PUBLIC_HEADERS });
  if (!m) return page(notFoundPage(), 404);
  const [, token, sub] = m;
  const row = await env.DB.prepare('SELECT id, tenant_id FROM quotes WHERE share_token = ?1').bind(token).first();
  if (!row) return page(notFoundPage(), 404);
  // Zákazník vidí snímek poslední zveřejněné verze. Z živé nabídky se bere jen stav (přijatá, zamítnutá, vyfakturovaná).
  const load = async (version) => {
    const live = await quoteWithCompany(env, row.tenant_id, row.id);
    const last = await ensureVersion(env, row.tenant_id, row.id, live);
    const { q, c } = fromVersion(version ? await getVersion(env, row.tenant_id, row.id, version) : last);
    const { status, accepted_at, accepted_by, invoice_no } = live.q;
    return { q: { ...q, id: row.id, status, accepted_at, accepted_by, invoice_no }, c };
  };

  if (sub === '/pdf' && request.method === 'GET') {
    let doc;
    // Otevřená starší stránka stahuje PDF své verze, ne jiné ceny.
    try { doc = await load(url.searchParams.get('v')); } catch (e) { if (e instanceof HttpError) return page(notFoundPage(), 404); throw e; }
    const { q, c } = doc;
    const pdf = await docPdf('quote', q, c);
    return new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${pdfName(q)}"`, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }

  if (sub === '/prijmout' && request.method === 'POST') {
    // Formulář smí přijít jen z naší stránky. Některé prohlížeče posílají Origin: null, pak rozhoduje Sec-Fetch-Site.
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    const sameSite = origin === url.origin || (site === 'same-origin' && (!origin || origin === 'null')) || (!origin && !site);
    if (!sameSite) {
      const { q, c } = await load();
      return page(quotePage({ q, c, token, state: acceptState(q, today()), error: 'Nabídku se nepodařilo přijmout. Otevřete prosím odkaz z e-mailu znovu a klikněte na tlačítko ještě jednou.' }), 403);
    }
    const ip = clientIp(request);
    try {
      await hitLimit(env, `accept:${ip}`, 20, 3600000, 'Příliš mnoho pokusů.');
    } catch {
      const { q, c } = await load();
      return page(quotePage({ q, c, token, state: acceptState(q, today()), error: 'Příliš mnoho pokusů z této sítě. Zkuste to za hodinu.' }), 429);
    }
    const form = await request.formData().catch(() => null);
    const name = str(form && form.get('name'), 120);
    const seen = Math.round(num(form && form.get('version')));
    const { q, c } = await load();
    const state = acceptState(q, today());
    if (!state.can) return page(quotePage({ q, c, token, state }));
    // Zákazník potvrzuje jen to, co měl na obrazovce.
    if (seen !== q.version) return page(quotePage({ q, c, token, state, updated: true }), 409);
    if (!name) return page(quotePage({ q, c, token, state, error: 'Vyplňte prosím své jméno.' }), 400);
    const done = await acceptVersion(env, row.tenant_id, row.id, seen, { name, ip });
    if (!done) {
      // Mezitím vznikla nová verze, nebo nabídku přijal někdo dřív.
      const again = await load();
      const st = acceptState(again.q, today());
      return page(quotePage({ ...again, token, state: st, updated: st.can }), 409);
    }
    if (mailReady(env)) {
      ctx.waitUntil((async () => {
        const to = await ownerEmails(env, row.tenant_id, row.id);
        if (!to.length) return;
        const link = `${appUrl(env)}/app#/nabidka/${q.id}`;
        await sendMail(env, {
          to, fromName: 'Krafto', subject: `Zákazník přijal nabídku ${q.number}${q.title ? `: ${q.title}` : ''}`,
          html: layout(`<p style="margin:0 0 14px;"><b>${escHtml(name)}</b> právě přijal(a) nabídku <b>${escHtml(q.number)}</b>${q.version > 1 ? `, verze ${q.version}` : ''}${q.title ? ` (${escHtml(q.title)})` : ''} na <b>${escHtml(kc(q.total))}</b>.</p>
            ${mailButton(link, 'Otevřít nabídku')}<p style="margin:0;color:#5B656B;font-size:13px;">Nabídka je v Krafto označená jako přijatá. Dál můžete vystavit fakturu.</p>`, 'Krafto, cenové nabídky pro řemeslníky.'),
          text: `${name} přijal(a) nabídku ${q.number} na ${kc(q.total)}.\n${link}`,
        });
      })().catch((e) => console.error('accept mail', e)));
    }
    return new Response(null, { status: 303, headers: { location: `/n/${token}?prijato=1`, 'cache-control': 'no-store' } });
  }

  if (request.method !== 'GET') return page(notFoundPage(), 405);
  const { q, c } = await load();
  return page(quotePage({ q, c, token, state: acceptState(q, today()), justAccepted: url.searchParams.has('prijato') && !!q.accepted_at }));
}

const REMIND_CRON = '7 8 * * *';
// ---------- Připomínky neodpovězených nabídek (zapíná si řemeslník v Nastavení) ----------
// Jednou denně: nabídky odeslané zákazníkovi před X dny (výchozí 3), které nikdo nepřijal ani nezamítl.
// Režim „me“: souhrnný e-mail řemeslníkovi. Režim „customer“: zdvořilá připomínka zákazníkovi s odkazem na nabídku,
// jen když odkaz platí.
async function runReminders(env) {
  if (!mailReady(env)) return { sent: 0 };
  const t = now();
  const { results } = await env.DB.prepare(
    `SELECT q.id, q.tenant_id, q.number, q.title, q.total, q.customer_name, q.valid_until, q.company_id,
            json_extract(t.settings, '$.remind') AS mode, t.plan, t.plan_until, t.plan_segments, t.name AS tenant_name,
            (SELECT e.to_addr FROM email_log e WHERE e.tenant_id = q.tenant_id AND e.quote_id = q.id AND e.kind = 'quote' AND e.status = 'sent' ORDER BY e.created DESC LIMIT 1) AS to_addr
       FROM quotes q JOIN tenants t ON t.id = q.tenant_id
      WHERE q.status = 'odeslana' AND q.sent_at IS NOT NULL AND q.reminded_at IS NULL AND q.accepted_at IS NULL AND q.invoice_no IS NULL
        AND t.status = 'active' AND json_extract(t.settings, '$.remind') IN ('me', 'customer')
        AND (json_extract(t.settings, '$.remind') = 'me' OR q.share_token IS NOT NULL)
        AND q.sent_at < ?1 - COALESCE(json_extract(t.settings, '$.remindDays'), 3) * 86400000
        AND q.sent_at > ?1 - 60 * 86400000
      ORDER BY q.tenant_id LIMIT 300`
  ).bind(t).all();
  const day = today();
  let sent = 0;
  const byTenant = new Map();
  for (const r of results) {
    if (r.valid_until && r.valid_until < day) continue;
    if (!byTenant.has(r.tenant_id)) byTenant.set(r.tenant_id, []);
    byTenant.get(r.tenant_id).push(r);
  }
  for (const [tenantId, list] of byTenant) {
    try {
      const mode = list[0].mode;
      const plan = effectivePlan(list[0]).plan;
      if (mode === 'me') {
        const to = await ownerEmails(env, tenantId);
        if (!to.length) continue;
        const rows = list.map((r) => `<li><a href="${escHtml(`${appUrl(env)}/app#/nabidka/${r.id}`)}">${escHtml(r.number)}</a> ${escHtml(r.customer_name || r.title || '')}, ${escHtml(kc(r.total))}</li>`).join('');
        await sendMail(env, {
          to, fromName: 'Krafto', subject: list.length === 1 ? `Nabídka ${list[0].number} zatím bez odpovědi` : `${list.length} nabídky zatím bez odpovědi`,
          html: layout(`<p style="margin:0 0 10px;">Dobrý den,<br>tyhle nabídky jste poslali zákazníkům a zatím na ně neodpověděli. Možná stojí za to se jim ozvat:</p><ul style="margin:0 0 14px;padding-left:20px;">${rows}</ul>
            <p style="margin:0;color:#5B656B;font-size:13px;">Připomínky vypnete v Krafto v Nastavení.</p>`, 'Krafto, cenové nabídky pro řemeslníky.'),
          text: `Nabídky bez odpovědi:\n${list.map((r) => `${r.number} ${r.customer_name || ''} ${kc(r.total)}`).join('\n')}\n\nPřipomínky vypnete v Krafto v Nastavení.`,
        });
        sent++;
      } else {
        for (const r of list) {
          if (!r.to_addr || !emailOk(r.to_addr)) continue;
          try { await checkMailAllowed(env, tenantId, plan); } catch { break; }
          const { q, c } = fromVersion(await ensureVersion(env, tenantId, r.id, await quoteWithCompany(env, tenantId, r.id)));
          if (q.valid_until && q.valid_until < day) continue;
          const senderName = (c && c.name) || r.tenant_name;
          const replyTo = (c && emailOk(c.email || '') && c.email) || (await ownerEmails(env, tenantId))[0];
          // Zrušený odkaz připomínka neobnoví: bez platného odkazu se zákazníkovi nepíše.
          const live = await env.DB.prepare('SELECT share_token FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(r.id, tenantId).first();
          if (!live || !live.share_token) continue;
          const link = shareUrl(env, live.share_token);
          const sign = [senderName, c && c.phone, c && c.email].filter(Boolean).map(escHtml).join('<br>');
          const mail = await sendMail(env, {
            to: [r.to_addr], fromName: senderName, replyTo, subject: `Připomínka: cenová nabídka ${q.number}${q.title ? `: ${q.title}` : ''}`,
            html: layout(`<p style="margin:0 0 14px;">Dobrý den,<br>před pár dny jsem vám posílal(a) cenovou nabídku${q.title ? ` na zakázku ${escHtml(q.title)}` : ''} za <b>${escHtml(kc(q.total))}</b>. Chtěl(a) jsem se zeptat, jestli vám vyhovuje, nebo jestli k ní máte nějaké dotazy.</p>
              ${mailButton(link, 'Zobrazit a přijmout nabídku')}<p style="margin:0;">S pozdravem<br>${sign}</p>`,
              'Odesláno přes <a href="https://krafto.cz" style="color:#5B656B;">Krafto</a>. Na tento e-mail můžete rovnou odpovědět, odpověď dorazí odesílateli.'),
            text: `Dobrý den,\npřed pár dny jsem vám posílal(a) cenovou nabídku${q.title ? ` na zakázku ${q.title}` : ''} za ${kc(q.total)}. Vyhovuje vám, nebo k ní máte dotazy?\n\nNabídka online: ${link}\n\nS pozdravem\n${senderName}`,
          });
          await logMail(env, { tenantId, q: { ...q, id: r.id }, to: r.to_addr, kind: 'reminder', status: 'sent', version: q.version, messageId: mail && mail.messageId }).run();
          sent++;
        }
      }
      // Každá nabídka dostane nejvýš jednu připomínku (nové odeslání nabídky ji zase povolí).
      const ids = list.map((r) => r.id);
      await env.DB.prepare(`UPDATE quotes SET reminded_at = ?2 WHERE tenant_id = ?1 AND id IN (${ids.map((_, i) => `?${i + 3}`).join(',')})`)
        .bind(tenantId, now(), ...ids).run();
    } catch (e) {
      console.error('reminders', tenantId, e);
    }
  }
  return { sent, quotes: results.length };
}

route('POST', '/api/admin/reminders', async ({ env }) => json(await runReminders(env)), { admin: true });

route('GET', '/api/quotes/:id/emails', async ({ env, session, params }) => {
  const own = await env.DB.prepare('SELECT number, invoice_no FROM quotes WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!own) throw new HttpError(404, 'Nabídka nenalezena.');
  const { results } = await env.DB.prepare(
    'SELECT to_addr, kind, status, created, doc_no, version FROM email_log WHERE tenant_id = ?1 AND quote_id = ?2 ORDER BY created DESC LIMIT 50'
  ).bind(session.tenantId, params.id).all();
  // Starší záznamy znají jen druh dokladu. Číslo k němu jde doplnit jistě (nabídka i její faktura ho mají jediné), verze ne.
  return json({ emails: results.map(({ doc_no: no, ...m }) => {
    const inv = m.kind.startsWith('invoice'), self = m.kind.endsWith('_self');
    return { ...m, doc: inv ? 'invoice' : m.kind === 'reminder' ? 'reminder' : 'quote', self, number: no || (inv ? own.invoice_no : own.number), draft: !!no && !m.version && m.kind === 'quote_self' };
  }) });
});

// ---------- Předplatné ----------

const MONTHS = [1, 3, 6, 12];
const monthsCz = (m) => (m === 1 ? '1 měsíc' : m < 5 ? `${m} měsíce` : `${m} měsíců`);

function payment(env, sub) {
  const account = str(env.PAY_ACCOUNT, 40);
  const iban = str(env.PAY_IBAN, 40).replace(/\s/g, '') || czIban(account);
  if (!account && !iban) return { configured: false, vs: sub.vs, amount: sub.amount_czk };
  const msg = (isPack(sub.plan) ? `KRAFTO AI ${PACKS[sub.plan].calls}` : `KRAFTO ${PLANS[sub.plan].name.toUpperCase()} ${sub.months}M`).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return {
    configured: true, account: account || iban, iban, vs: sub.vs, amount: sub.amount_czk,
    spayd: iban ? `SPD*1.0*ACC:${iban}*AM:${sub.amount_czk.toFixed(2)}*CC:CZK*X-VS:${sub.vs}*MSG:${msg}` : null,
  };
}

const publicSub = (s) => ({
  id: s.id, plan: s.plan, planName: productName(s.plan), pack: isPack(s.plan), months: s.months, amount: s.amount_czk,
  vs: s.vs, status: s.status, change: s.change_mode, period_from: s.period_from, period_to: s.period_to, created: s.created, paid_at: s.paid_at,
  invoice_id: s.invoice_id || null, invoice_no: s.invoice_no || null,
});

async function nextVs(env) {
  const r = await env.DB.prepare('SELECT MAX(CAST(vs AS INTEGER)) AS m FROM subscriptions').first();
  return String(Math.max(Number(r && r.m) || 0, 26000000) + 1);
}

async function restOf(env, tenantId) {
  const t = await env.DB.prepare('SELECT plan, plan_until, plan_segments FROM tenants WHERE id = ?1').bind(tenantId).first();
  return remaining(t, await paidPeriods(env, tenantId));
}

route('GET', '/api/billing', async ({ env, session }) => {
  const { plan, planInfo, aiExtra } = await getSettings(env, session.tenantId);
  const { results } = await env.DB.prepare(
    `SELECT s.*, i.id AS invoice_id, i.number AS invoice_no FROM subscriptions s
       LEFT JOIN platform_invoices i ON i.subscription_id = s.id AND i.tenant_id = s.tenant_id
      WHERE s.tenant_id = ?1 ORDER BY s.created DESC LIMIT 20`
  ).bind(session.tenantId).all();
  const pending = results.find((s) => s.status === 'pending');
  // Co by se stalo se zbytkem jiného tarifu, kdyby platba dorazila dnes. Počítá server, aplikace jen ukáže výsledek.
  const rest = planInfo.expired || !PAID.includes(plan) ? [] : await restOf(env, session.tenantId);
  const change = rest.length ? Object.fromEntries(PAID.map((p) => [p, Object.fromEntries(MONTHS.map((m) => [m, changeOptions(rest, { plan: p, months: m, amount: PRICES[p][m] })]))])) : null;
  return json({
    change,
    plans: PAID.map((k) => ({ id: k, name: PLANS[k].name, aiMonth: PLANS[k].aiMonth, companies: PLANS[k].companies, seats: teamSeats(env, k), packs: PACK_PLANS.includes(k), prices: PRICES[k] })),
    current: { id: plan, name: PLANS[plan].name, until: planInfo.until, next: planNext(planInfo), expired: planInfo.expired, stored: planInfo.stored, aiExtra },
    packs: Object.entries(PACKS).map(([id, x]) => ({ id, name: x.name, calls: x.calls, price: x.price })),
    canBuyPacks: PACK_PLANS.includes(plan),
    orders: results.map(publicSub),
    pending: pending ? { ...publicSub(pending), payment: payment(env, pending) } : null,
  });
});

route('POST', '/api/billing/order', async ({ env, request, session, ctx }) => {
  const b = await readJson(request);
  let plan, months, amount, change = 'keep';
  if (b.pack != null) {
    // Dokoupení AI dotazů: jen k aktivnímu tarifu Profi nebo Tým.
    if (!isPack(b.pack)) throw new HttpError(400, 'Vyberte balíček AI dotazů.');
    const { plan: cur } = await getSettings(env, session.tenantId);
    if (!PACK_PLANS.includes(cur)) throw new HttpError(403, 'AI dotazy navíc jdou dokoupit k tarifu Profi nebo Tým.');
    plan = b.pack; months = 0; amount = PACKS[plan].price;
  } else {
    plan = PAID.includes(b.plan) ? b.plan : null;
    months = MONTHS.includes(Number(b.months)) ? Number(b.months) : null;
    if (!plan || !months) throw new HttpError(400, 'Vyberte tarif a délku předplatného.');
    amount = PRICES[plan][months];
    if (b.change === 'convert') {
      const opt = changeOptions(await restOf(env, session.tenantId), { plan, months, amount });
      if (!opt || !opt.convert) throw new HttpError(400, 'Zbytek tarifu teď přepočítat nejde. Obnovte stránku a vyberte znovu.');
      change = 'convert';
    }
  }
  // Každá objednávka posílá e-maily zákazníkovi i nám, proto nejvýš 5 objednávek za den.
  await hitLimit(env, `order:${session.tenantId}`, 5, 86400000, 'Dnes jste vytvořili už 5 objednávek. Pokud potřebujete pomoct, napište na kontakt@krafto.cz.');
  // Nezaplacenou objednávku nahradí nová, ať zákazník nemá víc platebních údajů najednou.
  await env.DB.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE tenant_id = ?1 AND status = 'pending'").bind(session.tenantId).run();
  const sub = { id: uid(), plan, months, amount_czk: amount, status: 'pending', change_mode: change, created: now() };
  for (let attempt = 0; ; attempt++) {
    sub.vs = await nextVs(env);
    try {
      await env.DB.prepare("INSERT INTO subscriptions (id, tenant_id, plan, months, amount_czk, vs, status, source, created, change_mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 'order', ?7, ?8)")
        .bind(sub.id, session.tenantId, plan, months, sub.amount_czk, sub.vs, sub.created, change).run();
      break;
    } catch (e) { if (attempt >= 3) throw e; }
  }
  const pay = payment(env, sub);
  if (mailReady(env)) ctx.waitUntil(orderMails(env, session, sub, pay).catch((e) => console.error('order mail', e)));
  return json({ order: { ...publicSub(sub), payment: pay } }, 201);
});

route('DELETE', '/api/billing/order/:id', async ({ env, session, params }) => {
  const res = await env.DB.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE id = ?1 AND tenant_id = ?2 AND status = 'pending'")
    .bind(params.id, session.tenantId).run();
  if (!res.meta.changes) throw new HttpError(404, 'Objednávka nenalezena.');
  return json({ ok: true });
});

async function orderMails(env, session, sub, pay) {
  const what = isPack(sub.plan) ? PACKS[sub.plan].name : `${PLANS[sub.plan].name} na ${monthsCz(sub.months)}`;
  const change = sub.change_mode === 'convert' ? 'Zbytek současného tarifu přepočítáme na dny nového podle dne, kdy platba dorazí.' : '';
  // Na testovacím webu se nic neplatí, tarif zapíná správce ručně v adminu.
  const test = /^https?:\/\/dev\./.test(appUrl(env)) ? 'Tohle je objednávka z testovacího webu. Nic neplaťte, tarif zapne správce.' : '';
  const payHtml = test ? `<p><b>${test}</b></p>` : pay.configured
    ? `<p>Zaplaťte prosím <b>${escHtml(kc(sub.amount_czk))}</b> na účet <b>${escHtml(pay.account)}</b>, variabilní symbol <b>${escHtml(sub.vs)}</b>.
       QR kód pro platbu najdete v aplikaci v části Předplatné. Tarif zapneme hned, jak platba dorazí.</p>`
    : `<p>Platební údaje vám pošleme v dalším e-mailu. Variabilní symbol objednávky je <b>${escHtml(sub.vs)}</b>.</p>`;
  await sendMail(env, {
    to: [session.email], fromName: 'Krafto', replyTo: 'kontakt@krafto.cz',
    subject: `Objednávka předplatného Krafto ${what}`,
    html: layout(`<p style="margin:0 0 14px;">Dobrý den,<br>děkujeme za objednávku předplatného <b>${escHtml(what)}</b>.</p>${change ? `<p>${change}</p>` : ''}${payHtml}<p style="margin:14px 0 0;">Tým Krafto</p>`,
      'Krafto, cenové nabídky pro řemeslníky. Dotazy na kontakt@krafto.cz.'),
    text: `Děkujeme za objednávku předplatného ${what}.\n${change ? `${change}\n` : ''}${test ? `${test}\n` : ''}Částka: ${kc(sub.amount_czk)}\n${pay.configured && !test ? `Účet: ${pay.account}\n` : ''}Variabilní symbol: ${sub.vs}\n\nTým Krafto`,
  });
  const admin = String(env.ADMIN_EMAILS || '').split(',').map((x) => x.trim()).filter(emailOk)[0];
  if (admin) {
    await sendMail(env, {
      to: [admin], fromName: 'Krafto', subject: `Nová objednávka: ${what} (${session.email})`,
      html: layout(`<p style="margin:0;">${escHtml(session.email)} objednal ${escHtml(what)} za ${escHtml(kc(sub.amount_czk))}, VS ${escHtml(sub.vs)}.<br>Po přijetí platby ji potvrďte v adminu v části Předplatné.</p>`, 'Krafto admin'),
      text: `${session.email} objednal ${what} za ${kc(sub.amount_czk)}, VS ${sub.vs}.`,
    });
  }
}

// Zaplacené platby za tarif, ze kterých se počítá hodnota zbytku u účtů bez uloženého rozvrhu.
async function paidPeriods(env, tenantId) {
  const { results } = await env.DB.prepare("SELECT plan, amount_czk, period_from, period_to FROM subscriptions WHERE tenant_id = ?1 AND status = 'paid' AND period_to IS NOT NULL")
    .bind(tenantId).all();
  return results;
}

// Zaplacená objednávka: stejný tarif se prodlouží, u jiného rozhodne volba zákazníka (viz schedule.js).
// Zápis platí jen tehdy, když objednávka pořád čeká na platbu a rozvrh mezitím nikdo nezměnil. Jinak se počítá znovu.
async function activateSubscription(env, sub) {
  const pending = "EXISTS (SELECT 1 FROM subscriptions WHERE id = ?2 AND tenant_id = ?1 AND status = 'pending')";
  if (isPack(sub.plan)) {
    // Zaplacený balíček AI dotazů jen přičte dotazy navíc, tarif ani jeho platnost nemění.
    const res = await env.DB.batch([
      env.DB.prepare(`UPDATE tenants SET ai_extra = ai_extra + ?3 WHERE id = ?1 AND ${pending}`).bind(sub.tenant_id, sub.id, PACKS[sub.plan].calls),
      env.DB.prepare("UPDATE subscriptions SET status = 'paid', paid_at = ?2 WHERE id = ?1 AND status = 'pending'").bind(sub.id, now()),
    ]);
    if (!res[0].meta.changes) throw new HttpError(409, 'Objednávka už je zaplacená nebo zrušená.');
    return { pack: sub.plan, calls: PACKS[sub.plan].calls };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const t = await env.DB.prepare('SELECT plan, plan_until, plan_segments FROM tenants WHERE id = ?1').bind(sub.tenant_id).first();
    if (!t) throw new HttpError(404, 'Účet nenalezen.');
    const day = today(), rest = remaining(t, await paidPeriods(env, sub.tenant_id), day);
    const order = { plan: sub.plan, months: sub.months, amount: sub.amount_czk };
    const plan = (sub.change_mode === 'convert' && schedule(rest, order, 'convert', day)) || schedule(rest, order, 'keep', day);
    const cur = plan.segments[0];
    const res = await env.DB.batch([
      env.DB.prepare(`UPDATE tenants SET plan = ?3, plan_until = ?4, plan_segments = ?5, status = CASE WHEN status = 'pending' THEN 'active' ELSE status END
         WHERE id = ?1 AND ${pending} AND plan IS ?6 AND plan_until IS ?7 AND plan_segments IS ?8`)
        .bind(sub.tenant_id, sub.id, cur.plan, cur.to, JSON.stringify(plan.segments), t.plan, t.plan_until, t.plan_segments),
      env.DB.prepare("UPDATE subscriptions SET status = 'paid', paid_at = ?2, period_from = ?3, period_to = ?4 WHERE id = ?1 AND status = 'pending' AND EXISTS (SELECT 1 FROM tenants WHERE id = ?5 AND plan_segments = ?6)")
        .bind(sub.id, now(), plan.from, plan.to, sub.tenant_id, JSON.stringify(plan.segments)),
    ]);
    if (res[0].meta.changes) return { from: plan.from, to: plan.to, creditDays: plan.creditDays || 0 };
    const s = await env.DB.prepare('SELECT status FROM subscriptions WHERE id = ?1').bind(sub.id).first();
    if (!s || s.status !== 'pending') break;
  }
  throw new HttpError(409, 'Objednávka už je zaplacená nebo zrušená.');
}

// Jednou denně posune účty, kterým začal další zaplacený úsek. Aplikace se řídí rozvrhem hned, tohle je kvůli přehledům v adminu.
async function advancePlans(env) {
  const { results } = await env.DB.prepare('SELECT id, plan, plan_until, plan_segments FROM tenants WHERE plan_segments IS NOT NULL AND plan_until < ?1').bind(today()).all();
  for (const t of results) {
    const a = planAt(t);
    if (a.until !== t.plan_until) {
      await env.DB.prepare('UPDATE tenants SET plan = ?2, plan_until = ?3 WHERE id = ?1 AND plan_until IS ?4 AND plan_segments = ?5').bind(t.id, a.plan, a.until, t.plan_until, t.plan_segments).run();
    }
  }
}

// ---------- Admin: předplatné ----------

route('GET', '/api/admin/subscriptions', async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT s.*, t.name AS tenant_name,
            (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = s.tenant_id ORDER BY m.created LIMIT 1) AS email
       FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id
      ORDER BY CASE s.status WHEN 'pending' THEN 0 ELSE 1 END, s.created DESC LIMIT 300`
  ).all();
  return json({
    subscriptions: results.map((s) => ({ ...publicSub(s), tenant_id: s.tenant_id, tenant_name: s.tenant_name, email: s.email, source: s.source })),
    prices: PRICES, plans: Object.fromEntries(PAID.map((k) => [k, PLANS[k].name])),
  });
}, { admin: true });

route('POST', '/api/admin/subscriptions/:id/paid', async ({ env, params }) => {
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ?1 AND status = 'pending'").bind(params.id).first();
  if (!sub) throw new HttpError(404, 'Nezaplacená objednávka nenalezena.');
  const res = await activateSubscription(env, sub);
  return json({ ...res, invoice: await autoInvoice(env, sub.id) });
}, { admin: true });

route('POST', '/api/admin/subscriptions/:id/cancel', async ({ env, params }) => {
  const res = await env.DB.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE id = ?1 AND status = 'pending'").bind(params.id).run();
  if (!res.meta.changes) throw new HttpError(404, 'Nezaplacená objednávka nenalezena.');
  return json({ ok: true });
}, { admin: true });

// Platba mimo objednávku (hotově, převodem po domluvě): rovnou zaplacený záznam.
route('POST', '/api/admin/subscriptions', async ({ env, request }) => {
  const b = await readJson(request);
  const plan = PAID.includes(b.plan) ? b.plan : null;
  const months = MONTHS.includes(Number(b.months)) ? Number(b.months) : null;
  if (!plan || !months) throw new HttpError(400, 'Vyberte tarif a délku.');
  const t = await env.DB.prepare('SELECT id FROM tenants WHERE id = ?1').bind(str(b.tenant_id, 60)).first();
  if (!t) throw new HttpError(400, 'Účet nenalezen.');
  const amount = b.amount === '' || b.amount == null ? PRICES[plan][months] : Math.max(0, Math.round(num(b.amount)));
  const sub = { id: uid(), tenant_id: t.id, plan, months, amount_czk: amount };
  for (let attempt = 0; ; attempt++) {
    sub.vs = await nextVs(env);
    try {
      await env.DB.prepare("INSERT INTO subscriptions (id, tenant_id, plan, months, amount_czk, vs, status, source, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 'manual', ?7)")
        .bind(sub.id, t.id, plan, months, amount, sub.vs, now()).run();
      break;
    } catch (e) { if (attempt >= 3) throw e; }
  }
  const res = await activateSubscription(env, sub);
  return json({ ...res, invoice: await autoInvoice(env, sub.id) }, 201);
}, { admin: true });

// Po zaplacení rovnou vystavit fakturu (když jsou vyplněné údaje dodavatele). Chyba faktury nesmí
// zastavit zapnutí tarifu, objednávka pak jen zůstane v seznamu „bez faktury“.
async function autoInvoice(env, subId) {
  try {
    const inv = await issueInvoice(env, subId);
    return inv ? inv.number : null;
  } catch (e) {
    console.error('invoice', e);
    await logError(env, '/api/admin/invoicing', 500, e && e.message).catch(() => {});
    return null;
  }
}

// ---------- Admin: fakturace a přehled plateb ----------

const invoiceRow = (r) => {
  const x = parseInvoice(r);
  return { id: x.id, number: x.number, issued: x.issued, paid: x.paid, amount: x.amount_czk, item: x.item, vs: x.vs,
    tenant_id: x.tenant_id, customer: x.customer };
};

route('GET', '/api/admin/invoicing', async ({ env, url }) => {
  const thisYear = pragueDate(now()).slice(0, 4);
  const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : thisYear;
  const supplier = await getSupplier(env);
  const [{ results: subs }, { results: invs }, { results: tenants }, missing] = await Promise.all([
    env.DB.prepare(
      `SELECT s.id, s.tenant_id, s.plan, s.months, s.amount_czk, s.vs, s.source, s.period_from, s.period_to, s.paid_at, i.id AS invoice_id, i.number AS invoice_no
         FROM subscriptions s LEFT JOIN platform_invoices i ON i.subscription_id = s.id
        WHERE s.status = 'paid' ORDER BY s.paid_at DESC`
    ).all(),
    env.DB.prepare('SELECT * FROM platform_invoices WHERE issued LIKE ?1 ORDER BY number DESC').bind(`${year}-%`).all(),
    env.DB.prepare(
      `SELECT t.id, t.name, t.plan, t.plan_until, t.plan_segments, t.ai_extra,
              (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id ORDER BY m.created LIMIT 1) AS email
         FROM tenants t WHERE t.id IN (SELECT tenant_id FROM subscriptions WHERE status = 'paid')`
    ).all(),
    unbilled(env),
  ]);
  const yrs = new Set([thisYear]);
  const months = Array(12).fill(0);
  const byProduct = {};
  const per = new Map(tenants.map((t) => [t.id, { ...t, total: 0, count: 0, last: 0, payments: [] }]));
  for (const x of subs) {
    const d = pragueDate(x.paid_at);
    yrs.add(d.slice(0, 4));
    const p = { id: x.id, product: productName(x.plan), pack: isPack(x.plan), months: x.months, amount: x.amount_czk, paid: d,
      period_from: x.period_from, period_to: x.period_to, vs: x.vs, source: x.source, invoice_id: x.invoice_id, invoice_no: x.invoice_no };
    const t = per.get(x.tenant_id);
    if (t) { t.total += x.amount_czk; t.count++; t.last = Math.max(t.last, x.paid_at); t.payments.push(p); }
    if (d.startsWith(year)) {
      months[Number(d.slice(5, 7)) - 1] += x.amount_czk;
      byProduct[p.product] = (byProduct[p.product] || 0) + x.amount_czk;
    }
  }
  const customers = [...per.values()].sort((a, b) => b.last - a.last).map((t) => ({
    id: t.id, name: t.name, email: t.email, plan: t.plan, planName: PLANS[planKey(planAt(t).plan)].name, until: planAt(t).until, next: planNext(planAt(t)), aiExtra: t.ai_extra,
    total: t.total, count: t.count, last: t.last ? pragueDate(t.last) : null, payments: t.payments,
  }));
  return json({
    year, years: [...yrs].sort().reverse(), supplier, ready: supplierReady(supplier),
    income: { total: months.reduce((a, b) => a + b, 0), months, byProduct: Object.entries(byProduct).sort((a, b) => b[1] - a[1]) },
    unbilled: missing.length, customers, invoices: invs.map(invoiceRow),
  });
}, { admin: true });

route('PUT', '/api/admin/invoicing/supplier', async ({ env, request }) => {
  const s = await saveSupplier(env, await readJson(request));
  return json({ supplier: s, ready: supplierReady(s) });
}, { admin: true });

// Vystaví faktury ke všem zaplaceným objednávkám, které ji ještě nemají (např. po doplnění IČO).
route('POST', '/api/admin/invoicing/issue', async ({ env }) => {
  const s = await getSupplier(env);
  if (!supplierReady(s)) throw new HttpError(400, 'Nejdřív vyplňte údaje dodavatele včetně IČO.');
  const ids = (await unbilled(env)).slice(0, 200);
  const issued = [];
  for (const id of ids) {
    const inv = await issueInvoice(env, id, s);
    if (inv) issued.push(inv.number);
  }
  return json({ issued });
}, { admin: true });

route('GET', '/api/admin/invoicing/export', async ({ env, url }) => {
  const year = /^\d{4}$/.test(url.searchParams.get('year') || '') ? url.searchParams.get('year') : pragueDate(now()).slice(0, 4);
  const { results } = await env.DB.prepare('SELECT * FROM platform_invoices WHERE issued LIKE ?1 ORDER BY number').bind(`${year}-%`).all();
  return new Response(invoicesCsv(results.map(parseInvoice)), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="krafto-faktury-${year}.csv"`, 'cache-control': 'no-store' },
  });
}, { admin: true });

route('GET', '/api/admin/invoicing/:id/pdf', async ({ env, params }) => {
  const row = await env.DB.prepare('SELECT * FROM platform_invoices WHERE id = ?1').bind(params.id).first();
  if (!row) throw new HttpError(404, 'Faktura nenalezena.');
  return invoicePdfResponse(row);
}, { admin: true });

async function invoicePdfResponse(row) {
  const pdf = await platformInvoicePdf(parseInvoice(row));
  return new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="Krafto-faktura-${row.number}.pdf"`, 'cache-control': 'no-store' } });
}

// Řemeslník si stáhne fakturu za své předplatné (jen svého účtu).
route('GET', '/api/billing/invoices/:id/pdf', async ({ env, params, session }) => {
  const row = await env.DB.prepare('SELECT * FROM platform_invoices WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!row) throw new HttpError(404, 'Faktura nenalezena.');
  return invoicePdfResponse(row);
}, { allowInactive: true });

// ---------- Podpora: tikety ----------
// Řemeslník založí tiket (předmět, popis, e-mail pro odpověď, volitelně snímek obrazovky), správce odpovídá
// z adminu a odpověď odchází e-mailem. Potvrzení o přijetí jde jen na ověřený e-mail přihlášeného účtu. Na jinou
// adresu odchází e-mail až s odpovědí, kterou napíše člověk, aby formulář nešel zneužít k rozesílání na cizí adresy.

const TICKET_STATUS = { nova: 'Čeká na odpověď', odpovezeno: 'Odpovězeno', uzavreno: 'Vyřešeno' };
const TICKET_CATEGORY = { dotaz: 'Dotaz', chyba: 'Něco nefunguje', platby: 'Platby a faktury', napad: 'Nápad' };
const ticketPublic = (t) => ({ id: t.id, number: t.number, email: t.email, subject: t.subject, category: t.category, status: t.status, unread: !!t.unread, created: t.created, updated: t.updated });
const adminAddress = (env) => String(env.ADMIN_EMAILS || '').split(',').map((x) => x.trim()).filter(emailOk)[0] || '';

async function ticketForm(request) {
  const form = await request.formData().catch(() => null);
  if (!form) throw new HttpError(400, 'Neplatný formulář.');
  const file = form.get('file');
  return {
    subject: str(form.get('subject'), 150), body: String(form.get('body') || '').trim().slice(0, 5000),
    category: TICKET_CATEGORY[form.get('category')] ? form.get('category') : 'dotaz',
    email: str(form.get('email'), 200).toLowerCase(), context: str(form.get('context'), 500),
    file: file && typeof file !== 'string' && file.size ? file : null,
  };
}

// Snímek obrazovky k tiketu: stejná pravidla a úložiště jako fotky k nabídkám, klíč pod t/<tenant>/s/.
async function saveTicketFile(env, tenantId, ticketId, file) {
  if (!file) return null;
  if (!env.FILES) throw new HttpError(503, 'Úložiště souborů (R2) není nastavené.');
  if (!PHOTO_TYPES.includes(file.type)) throw new HttpError(400, 'Přiložit jde jen obrázek (JPG, PNG, WebP).');
  if (file.size > MAX_PHOTO) throw new HttpError(400, 'Obrázek je větší než 10 MB.');
  const used = { b: await storageUsed(env, tenantId) };
  const capMb = Number(env.STORAGE_LIMIT_MB) || 2048;
  if (used.b > capMb * 1048576) throw new HttpError(400, `Úložiště je plné (${capMb} MB). Pošlete tiket bez obrázku.`);
  const id = uid();
  const key = `t/${tenantId}/s/${ticketId}/${id}`;
  await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  await env.DB.prepare('INSERT INTO files (id, tenant_id, ticket_id, r2_key, name, mime, size, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(id, tenantId, ticketId, key, str(file.name, 200), file.type, file.size, now()).run();
  return id;
}

async function notifyAdminTicket(env, t, body, isNew, who) {
  const to = adminAddress(env);
  if (!to || !mailReady(env)) return;
  const link = `${appUrl(env)}/app#/admin/podpora/${t.id}`;
  await sendMail(env, {
    to: [to], fromName: 'Krafto', replyTo: t.email,
    subject: `${isNew ? 'Nový tiket' : 'Doplnění tiketu'} #${t.number}: ${t.subject}`,
    html: layout(`<p style="margin:0 0 10px;"><b>${escHtml(who)}</b> (${escHtml(t.email)}) ${isNew ? 'založil tiket' : 'doplnil tiket'} <b>#${t.number}: ${escHtml(t.subject)}</b>.</p>
      <p style="margin:0 0 14px;white-space:pre-wrap;">${escHtml(body.slice(0, 2000))}</p>${mailButton(link, 'Otevřít v adminu')}`, 'Krafto admin'),
    text: `${who} (${t.email}) ${isNew ? 'založil' : 'doplnil'} tiket #${t.number}: ${t.subject}\n\n${body.slice(0, 2000)}\n\n${link}`,
  });
}

// E-mail řemeslníkovi: text, tlačítko do aplikace a pod ním zpráva, na kterou se odpovídá.
async function mailTicket(env, t, { heading, body, quoted, label, foot }) {
  const link = `${appUrl(env)}/app#/podpora/${t.id}`;
  const status = TICKET_STATUS[t.status];
  await sendMail(env, {
    to: [t.email], fromName: 'Krafto podpora', replyTo: 'kontakt@krafto.cz',
    subject: `${heading ? '' : 'Re: '}${t.subject} [Krafto #${t.number}]`,
    html: layout(`<p style="margin:0 0 4px;color:#5B656B;font-size:13px;">Požadavek #${t.number}, ${escHtml(status.toLowerCase())}</p>
      <h1 style="margin:0 0 18px;font-size:20px;line-height:1.3;">${escHtml(heading || t.subject)}</h1>
      <p style="margin:0 0 18px;white-space:pre-wrap;">${escHtml(body)}</p>
      ${mailButton(link, label)}
      ${quoted ? `<p style="margin:0 0 6px;color:#5B656B;font-size:13px;">Vaše zpráva</p>
      <p style="margin:0 0 18px;padding:2px 0 2px 14px;border-left:3px solid #D3D8D4;color:#5B656B;white-space:pre-wrap;">${escHtml(quoted.slice(0, 1500))}${quoted.length > 1500 ? '…' : ''}</p>` : ''}
      <p style="margin:0;color:#5B656B;font-size:13px;">${escHtml(foot)}</p>`,
      'Krafto, cenové nabídky pro řemeslníky. Dotazy na kontakt@krafto.cz.'),
    text: `${heading ? `${heading}\n\n` : ''}${body}\n\n${label}: ${link}\n${quoted ? `\nVaše zpráva:\n${quoted.slice(0, 1500).replace(/^/gm, '> ')}\n` : ''}\n---\nPožadavek #${t.number}: ${t.subject}\n${foot}`,
  });
}

async function ticketMessages(env, ticketId, tenantId) {
  const { results } = await env.DB.prepare(
    'SELECT id, author, body, file_id, created FROM ticket_messages WHERE ticket_id = ?1 AND tenant_id = ?2 ORDER BY created'
  ).bind(ticketId, tenantId).all();
  return results;
}

route('GET', '/api/tickets', async ({ env, session }) => {
  const { results } = await env.DB.prepare('SELECT * FROM tickets WHERE tenant_id = ?1 AND (?2 IS NULL OR user_id = ?2) ORDER BY updated DESC LIMIT 50').bind(session.tenantId, isOwner(session) ? null : session.userId).all();
  return json({ tickets: results.map(ticketPublic), statuses: TICKET_STATUS, categories: TICKET_CATEGORY });
}, { allowInactive: true });

route('POST', '/api/tickets', async ({ env, request, session, ctx }) => {
  const f = await ticketForm(request);
  if (f.subject.length < 3) throw new HttpError(400, 'Napište krátce, o co jde (předmět).');
  if (!f.body) throw new HttpError(400, 'Popište prosím problém nebo dotaz.');
  if (!emailOk(f.email)) throw new HttpError(400, 'Zadejte platný e-mail, kam vám odpovíme.');
  await hitLimit(env, `ticket:${session.tenantId}`, 10, 86400000, 'Dnes jste založili už 10 tiketů. Napište prosím do některého z nich, nebo na kontakt@krafto.cz.');
  const t = { id: uid(), tenant_id: session.tenantId, email: f.email, subject: f.subject, category: f.category, status: 'nova', created: now() };
  t.updated = t.created;
  for (let attempt = 0; ; attempt++) {
    const r = await env.DB.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets').first();
    t.number = r.n;
    try {
      await env.DB.prepare('INSERT INTO tickets (id, number, tenant_id, user_id, email, subject, status, context, created, updated, category) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10)')
        .bind(t.id, t.number, session.tenantId, session.userId || null, t.email, t.subject, 'nova', f.context, t.created, t.category).run();
      break;
    } catch (e) { if (attempt >= 3) throw e; }
  }
  const fileId = await saveTicketFile(env, session.tenantId, t.id, f.file);
  await env.DB.prepare("INSERT INTO ticket_messages (id, ticket_id, tenant_id, author, body, file_id, created) VALUES (?1, ?2, ?3, 'user', ?4, ?5, ?6)")
    .bind(uid(), t.id, session.tenantId, f.body, fileId, t.created).run();
  ctx.waitUntil(notifyAdminTicket(env, t, f.body, true, session.email).catch((e) => console.error('ticket mail', e)));
  const confirmed = session.verified && t.email === session.email.toLowerCase() && mailReady(env);
  if (confirmed) ctx.waitUntil(mailTicket(env, t, {
    heading: 'Váš požadavek jsme přijali', body: `Dobrý den,\n\nděkujeme za zprávu „${t.subject}“. Odpověď vám přijde na tento e-mail a uvidíte ji i v aplikaci.`,
    quoted: f.body, label: 'Zobrazit požadavek', foot: 'Chcete něco doplnit? Napište to přímo do požadavku v aplikaci.',
  }).catch((e) => console.error('ticket confirm mail', e)));
  return json({ ticket: ticketPublic(t) }, 201);
}, { allowInactive: true });

route('GET', '/api/tickets/:id', async ({ env, session, params }) => {
  const t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!t) throw new HttpError(404, 'Tiket nenalezen.');
  const messages = await ticketMessages(env, t.id, session.tenantId);
  if (t.unread) await env.DB.prepare('UPDATE tickets SET unread = 0 WHERE id = ?1 AND tenant_id = ?2').bind(t.id, session.tenantId).run();
  return json({ ticket: ticketPublic(t), messages, statuses: TICKET_STATUS, categories: TICKET_CATEGORY });
}, { allowInactive: true });

// Řemeslník označí svůj požadavek za vyřešený. Další zpráva ho zase otevře.
route('POST', '/api/tickets/:id/resolve', async ({ env, session, params }) => {
  const res = await env.DB.prepare("UPDATE tickets SET status = 'uzavreno', unread = 0, updated = ?3 WHERE id = ?1 AND tenant_id = ?2").bind(params.id, session.tenantId, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Tiket nenalezen.');
  return json({ ok: true, status: 'uzavreno' });
}, { allowInactive: true });

route('POST', '/api/tickets/:id/messages', async ({ env, request, session, params, ctx }) => {
  const t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1 AND tenant_id = ?2').bind(params.id, session.tenantId).first();
  if (!t) throw new HttpError(404, 'Tiket nenalezen.');
  const f = await ticketForm(request);
  if (!f.body) throw new HttpError(400, 'Napište zprávu.');
  await hitLimit(env, `tmsg:${session.tenantId}`, 40, 86400000, 'Dnes už jste poslali hodně zpráv. Pokračujte prosím zítra, nebo napište na kontakt@krafto.cz.');
  const fileId = await saveTicketFile(env, session.tenantId, t.id, f.file);
  const at = now();
  // Nová zpráva od řemeslníka vrací tiket mezi čekající, i když byl uzavřený.
  await env.DB.batch([
    env.DB.prepare("INSERT INTO ticket_messages (id, ticket_id, tenant_id, author, body, file_id, created) VALUES (?1, ?2, ?3, 'user', ?4, ?5, ?6)")
      .bind(uid(), t.id, session.tenantId, f.body, fileId, at),
    env.DB.prepare("UPDATE tickets SET status = 'nova', updated = ?3 WHERE id = ?1 AND tenant_id = ?2").bind(t.id, session.tenantId, at),
  ]);
  ctx.waitUntil(notifyAdminTicket(env, t, f.body, false, session.email).catch((e) => console.error('ticket mail', e)));
  return json({ ok: true }, 201);
}, { allowInactive: true });

// ---------- Admin: podpora ----------

route('GET', '/api/admin/tickets', async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT tk.*, tn.name AS tenant_name, tn.plan,
            (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = tk.id) AS messages,
            (SELECT m.author FROM ticket_messages m WHERE m.ticket_id = tk.id ORDER BY m.created DESC LIMIT 1) AS last_author
       FROM tickets tk JOIN tenants tn ON tn.id = tk.tenant_id
      ORDER BY CASE tk.status WHEN 'nova' THEN 0 WHEN 'odpovezeno' THEN 1 ELSE 2 END, tk.updated DESC LIMIT 300`
  ).all();
  return json({
    tickets: results.map((t) => ({ ...ticketPublic(t), tenant_id: t.tenant_id, tenant_name: t.tenant_name, plan: t.plan, messages: t.messages, last_author: t.last_author })),
    statuses: TICKET_STATUS, categories: TICKET_CATEGORY,
  });
}, { admin: true });

route('GET', '/api/admin/tickets/:id', async ({ env, params }) => {
  const t = await env.DB.prepare('SELECT tk.*, tn.name AS tenant_name, tn.plan FROM tickets tk JOIN tenants tn ON tn.id = tk.tenant_id WHERE tk.id = ?1').bind(params.id).first();
  if (!t) throw new HttpError(404, 'Tiket nenalezen.');
  return json({
    ticket: { ...ticketPublic(t), tenant_id: t.tenant_id, tenant_name: t.tenant_name, plan: t.plan, context: t.context },
    messages: await ticketMessages(env, t.id, t.tenant_id), statuses: TICKET_STATUS, categories: TICKET_CATEGORY,
  });
}, { admin: true });

// Přílohy tiketů pro správce: jen soubory, které patří k nějakému tiketu (ne fotky k nabídkám).
route('GET', '/api/admin/ticket-files/:id', async ({ env, params }) => {
  const f = await env.DB.prepare('SELECT r2_key, mime FROM files WHERE id = ?1 AND ticket_id IS NOT NULL').bind(params.id).first();
  if (!f || !env.FILES) throw new HttpError(404, 'Soubor nenalezen.');
  const obj = await env.FILES.get(f.r2_key);
  if (!obj) throw new HttpError(404, 'Soubor nenalezen.');
  return new Response(obj.body, { headers: { 'content-type': f.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}, { admin: true });

route('POST', '/api/admin/tickets/:id/reply', async ({ env, request, params }) => {
  const b = await readJson(request);
  const body = String(b.body || '').trim().slice(0, 10000);
  if (!body) throw new HttpError(400, 'Napište odpověď.');
  const t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?1').bind(params.id).first();
  if (!t) throw new HttpError(404, 'Tiket nenalezen.');
  const status = b.close ? 'uzavreno' : 'odpovezeno';
  const at = now();
  const asked = await env.DB.prepare("SELECT body FROM ticket_messages WHERE ticket_id = ?1 AND tenant_id = ?2 AND author = 'user' ORDER BY created DESC LIMIT 1").bind(t.id, t.tenant_id).first();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO ticket_messages (id, ticket_id, tenant_id, author, body, created) VALUES (?1, ?2, ?3, 'admin', ?4, ?5)")
      .bind(uid(), t.id, t.tenant_id, body, at),
    env.DB.prepare('UPDATE tickets SET status = ?2, updated = ?3, unread = 1 WHERE id = ?1').bind(t.id, status, at),
  ]);
  let sent = false;
  if (mailReady(env)) {
    try {
      await mailTicket(env, { ...t, status }, {
        body, quoted: asked ? asked.body : '', label: 'Otevřít požadavek a odpovědět',
        foot: 'Pokračovat můžete v aplikaci, nebo odpovědí na tento e-mail.',
      });
      sent = true;
    } catch (e) {
      console.error('ticket reply mail', e);
      await logError(env, '/api/admin/tickets/reply', 502, e && e.message).catch(() => {});
    }
  }
  return json({ ok: true, status, sent });
}, { admin: true });

route('POST', '/api/admin/tickets/:id/status', async ({ env, request, params }) => {
  const b = await readJson(request);
  if (!TICKET_STATUS[b.status]) throw new HttpError(400, 'Neplatný stav.');
  const res = await env.DB.prepare('UPDATE tickets SET status = ?2, updated = ?3 WHERE id = ?1').bind(params.id, b.status, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Tiket nenalezen.');
  return json({ ok: true });
}, { admin: true });

// ---------- Admin: úložiště a zálohy ----------

route('GET', '/api/admin/storage', async ({ env }) => {
  const [f, ai] = await Promise.all([env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM (SELECT size FROM files UNION ALL SELECT file_size FROM expenses WHERE file_key IS NOT NULL UNION ALL SELECT file_size FROM platform_expenses WHERE file_key IS NOT NULL)').first(), aiToday(env)]);
  return json({
    aiToday: ai,
    dbBytes: await dbSize(env), filesBytes: f.b, filesCount: f.n,
    backups: env.FILES ? await backupList(env) : [],
    // Co je v ceně Workers Paid (k 12/2026): D1 5 GB, R2 10 GB měsíčně.
    included: { dbBytes: 5 * 1024 ** 3, r2Bytes: 10 * 1024 ** 3 },
  });
}, { admin: true });

route('POST', '/api/admin/backup', async ({ env }) => {
  await hitLimit(env, 'backup:manual', 6, 3600000, 'Záloha se dá ručně spustit nejvýš 6× za hodinu.');
  return json(await runBackup(env, false));
}, { admin: true });

// ---------- Admin: přehled a grafy ----------

route('GET', '/api/admin/stats', async ({ env }) => {
  const t = now();
  const day = today();
  const monthStart = day.slice(0, 8) + '01';
  const monthStartMs = Date.parse(`${monthStart}T00:00:00Z`);
  const weekMs = 7 * 86400000;
  // Týdny začínají pondělím (UTC); 12 týdnů zpět včetně aktuálního.
  const d0 = new Date(`${day}T00:00:00Z`);
  const mondayMs = d0.getTime() - ((d0.getUTCDay() + 6) % 7) * 86400000;
  const firstWeek = mondayMs - 11 * weekMs;
  const sixMonths = addMonths(monthStart, -5);

  const [totals, plans, regs, quotes, revenue, aiMonths, mails, errors, pending] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS accounts,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN plan IN ('start','profi','tym') AND (plan_until IS NULL OR plan_until >= ?1) THEN 1 ELSE 0 END) AS paying,
              SUM(CASE WHEN plan = 'tester' THEN 1 ELSE 0 END) AS testers,
              SUM(CASE WHEN created >= ?2 THEN 1 ELSE 0 END) AS new_month
         FROM tenants`).bind(day, monthStartMs).first(),
    env.DB.prepare(
      `SELECT CASE WHEN plan IN ('start','profi','tym') AND plan_until IS NOT NULL AND plan_until < ?1 THEN 'free' ELSE COALESCE(plan, 'free') END AS p,
              COUNT(*) AS n FROM tenants GROUP BY p`).bind(day).all(),
    env.DB.prepare('SELECT CAST((created - ?1) / ?2 AS INTEGER) AS w, COUNT(*) AS n FROM tenants WHERE created >= ?1 GROUP BY w').bind(firstWeek, weekMs).all(),
    env.DB.prepare('SELECT CAST((created - ?1) / ?2 AS INTEGER) AS w, COUNT(*) AS n FROM quotes WHERE created >= ?1 GROUP BY w').bind(firstWeek, weekMs).all(),
    // Platby smazaných účtů zůstávají jen jako vystavené faktury.
    env.DB.prepare(
      `SELECT m, SUM(czk) AS czk FROM (
         SELECT strftime('%Y-%m', paid_at / 1000, 'unixepoch') AS m, amount_czk AS czk FROM subscriptions WHERE status = 'paid'
         UNION ALL
         SELECT substr(i.paid, 1, 7), i.amount_czk FROM platform_invoices i WHERE NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.id = i.subscription_id)
       ) GROUP BY m`).all(),
    env.DB.prepare("SELECT substr(day, 1, 7) AS m, SUM(cost_uusd) AS uusd, SUM(calls) AS calls FROM ai_usage WHERE day >= ?1 GROUP BY m").bind(sixMonths).all(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM email_log WHERE status = 'sent' AND created >= ?1").bind(monthStartMs).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM error_log WHERE created >= ?1').bind(t - 86400000).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'pending'").first(),
  ]);

  const rate = num(env.USD_CZK) || 21;
  const weeks = Array.from({ length: 12 }, (_, i) => new Date(firstWeek + i * weekMs).toISOString().slice(0, 10));
  const byWeek = (rows) => weeks.map((_, i) => (rows.results.find((r) => r.w === i) || { n: 0 }).n);
  const months = Array.from({ length: 6 }, (_, i) => addMonths(sixMonths, i).slice(0, 7));
  const rev = (m) => (revenue.results.find((r) => r.m === m) || { czk: 0 }).czk || 0;
  const ai = (m) => (aiMonths.results.find((r) => r.m === m) || { uusd: 0 }).uusd || 0;
  const thisMonth = day.slice(0, 7);
  return json({
    totals: {
      accounts: totals.accounts || 0, active: totals.active || 0, paying: totals.paying || 0, testers: totals.testers || 0,
      newMonth: totals.new_month || 0,
      revenueMonth: rev(thisMonth), revenueTotal: revenue.results.reduce((a, r) => a + (r.czk || 0), 0),
      aiCostMonthCzk: Math.round((ai(thisMonth) / 1e6) * rate), mailsMonth: mails.n || 0, errorsDay: errors.n || 0,
      pendingOrders: pending.n || 0,
    },
    weeks, registrations: byWeek(regs), quotes: byWeek(quotes),
    months, revenue: months.map(rev), aiCostCzk: months.map((m) => Math.round((ai(m) / 1e6) * rate)),
    plans: Object.fromEntries(Object.keys(PLANS).map((k) => [k, (plans.results.find((r) => r.p === k) || { n: 0 }).n])),
    planNames: Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, p.name])),
    usdCzk: rate,
  });
}, { admin: true });

// ---------- Stav služby (veřejný) a oznámení ----------

const NOTICE_KINDS = ['maintenance', 'incident', 'info'];

route('GET', '/api/status', async ({ env, request, ctx }) => {
  // Veřejná stránka: odpověď držíme 30 s v cache Cloudflaru, aby se nedala zahltit databáze.
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(new URL('/api/status', request.url).toString());
  if (cache) { const hit = await cache.match(cacheKey); if (hit) return hit; }
  const resp = await statusResponse(env);
  if (cache) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}, { auth: false });

async function statusResponse(env) {
  const t = now();
  const components = [];
  const add = (id, name, state, note = '') => components.push({ id, name, state, note });

  let dbOk = true;
  try { await env.DB.prepare('SELECT 1 AS ok').first(); } catch { dbOk = false; }
  let recentErrors = 0, aiErrors = 0, mailErrors = 0;
  if (dbOk) {
    const r = await env.DB.prepare(
      `SELECT COUNT(*) AS all_n,
              SUM(CASE WHEN path LIKE '/api/ai/%' THEN 1 ELSE 0 END) AS ai_n
         FROM error_log WHERE created >= ?1`).bind(t - 30 * 60000).first();
    recentErrors = r.all_n || 0; aiErrors = r.ai_n || 0;
    const m = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_log WHERE status = 'failed' AND created >= ?1").bind(t - 30 * 60000).first();
    mailErrors = m.n || 0;
  }
  add('app', 'Aplikace a web', !dbOk ? 'down' : recentErrors - aiErrors >= 5 ? 'degraded' : 'ok');
  add('db', 'Databáze', dbOk ? 'ok' : 'down');
  let filesOk = !!env.FILES;
  if (filesOk) { try { await env.FILES.head('health-check'); } catch { filesOk = false; } }
  add('files', 'Fotky a soubory', filesOk ? 'ok' : 'down');
  add('ai', 'AI (fotky, diktování, import ceníku)', !env.ANTHROPIC_API_KEY ? 'down' : aiErrors >= 3 ? 'degraded' : 'ok');
  add('mail', 'Odesílání e-mailů', !mailReady(env) ? 'off' : mailErrors >= 3 ? 'degraded' : 'ok', !mailReady(env) ? 'Připravujeme' : '');

  let notices = [];
  if (dbOk) {
    const { results } = await env.DB.prepare(
      `SELECT id, kind, title, body, starts, ends, resolved_at, created FROM status_notices
        WHERE (resolved_at IS NULL AND (ends IS NULL OR ends >= ?1)) OR starts >= ?2 OR COALESCE(resolved_at, ends, starts) >= ?2
        ORDER BY starts DESC LIMIT 30`).bind(t, t - 30 * 86400000).all();
    notices = results.map((n) => ({
      ...n,
      phase: n.resolved_at || (n.ends && n.ends < t) ? 'past' : n.starts > t ? 'upcoming' : 'active',
    }));
  }
  // Probíhající údržba nebo výpadek ovlivní celkový stav.
  const activeIncident = notices.some((n) => n.phase === 'active' && n.kind === 'incident');
  const activeMaint = notices.some((n) => n.phase === 'active' && n.kind === 'maintenance');
  // Výpadek aplikace nebo databáze = služba nefunguje; potíže jedné části (AI, e-maily) = částečné potíže.
  const core = components.filter((c) => c.id === 'app' || c.id === 'db');
  const rest = components.filter((c) => c.id !== 'app' && c.id !== 'db');
  const overall = core.some((c) => c.state === 'down') || activeIncident ? 'down'
    : activeMaint ? 'maintenance'
      : core.some((c) => c.state === 'degraded') || rest.some((c) => c.state === 'down' || c.state === 'degraded') ? 'degraded' : 'ok';
  return json({ overall, components, notices, checked: t }, 200, { 'cache-control': 'public, max-age=30' });
}

route('GET', '/api/admin/errors', async ({ env }) => {
  const { results } = await env.DB.prepare('SELECT created, path, status, message FROM error_log ORDER BY created DESC LIMIT 50').all();
  return json({ errors: results });
}, { admin: true });

route('GET', '/api/admin/notices', async ({ env }) => {
  const { results } = await env.DB.prepare('SELECT * FROM status_notices ORDER BY starts DESC LIMIT 100').all();
  return json({ notices: results });
}, { admin: true });

function noticeFromBody(b) {
  const kind = NOTICE_KINDS.includes(b.kind) ? b.kind : null;
  const title = str(b.title, 160);
  const starts = Date.parse(b.starts);
  const ends = b.ends ? Date.parse(b.ends) : null;
  if (!kind || !title) throw new HttpError(400, 'Vyplňte typ a nadpis oznámení.');
  if (!Number.isFinite(starts)) throw new HttpError(400, 'Zadejte začátek.');
  if (ends != null && (!Number.isFinite(ends) || ends < starts)) throw new HttpError(400, 'Konec musí být po začátku.');
  return { kind, title, body: str(b.body, 2000), starts, ends };
}

route('POST', '/api/admin/notices', async ({ env, request }) => {
  const n = noticeFromBody(await readJson(request));
  const id = uid();
  await env.DB.prepare('INSERT INTO status_notices (id, kind, title, body, starts, ends, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(id, n.kind, n.title, n.body, n.starts, n.ends, now()).run();
  return json({ id }, 201);
}, { admin: true });

route('POST', '/api/admin/notices/:id/resolve', async ({ env, params }) => {
  const res = await env.DB.prepare('UPDATE status_notices SET resolved_at = ?2 WHERE id = ?1 AND resolved_at IS NULL').bind(params.id, now()).run();
  if (!res.meta.changes) throw new HttpError(404, 'Oznámení nenalezeno.');
  return json({ ok: true });
}, { admin: true });

route('DELETE', '/api/admin/notices/:id', async ({ env, params }) => {
  const res = await env.DB.prepare('DELETE FROM status_notices WHERE id = ?1').bind(params.id).run();
  if (!res.meta.changes) throw new HttpError(404, 'Oznámení nenalezeno.');
  return json({ ok: true });
}, { admin: true });

// Záznam chyby serveru: jen cesta (ID nahrazená), stav a krátký popis, žádná data z požadavku.
async function logError(env, path, status, message) {
  if (!env.DB) return;
  // Při záplavě chyb (útok, výpadek) nezapisujeme každou: nejvýš 200 za 5 minut.
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM error_log WHERE created >= ?1').bind(now() - 300000).first();
  if (recent && recent.n >= 200) return;
  const p = path.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id').slice(0, 120);
  await env.DB.prepare('INSERT INTO error_log (created, path, status, message) VALUES (?1, ?2, ?3, ?4)')
    .bind(now(), p, status, String(message || '').slice(0, 200)).run();
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM error_log WHERE created < ?1').bind(now() - 30 * 86400000).run();
}

// ---------- Vstupní bod ----------

// Rychlá pojistka proti zahlcení (Cloudflare Rate Limiting). Počítá se v paměti na hraně, bez čtení a zápisu
// do D1, takže zastaví záplavu požadavků dřív, než se začne počítat hash hesla nebo volat AI. Limity jsou
// přibližné a platí pro každé datové centrum zvlášť; přesné limity (pokusy o heslo, registrace, AI dotazy)
// dál hlídají tabulky v D1. Když binding chybí (lokální testy bez něj), pojistka se přeskočí.
const RL_MSG = 'Příliš mnoho požadavků. Zkuste to za minutu.';
async function rateGate(env, binding, key) {
  const rl = env[binding];
  if (!rl || !key) return true;
  try {
    const { success } = await rl.limit({ key });
    return success !== false;
  } catch (e) {
    console.error('rate limit', binding, e);
    return true;
  }
}

async function handleApi(request, env, url, ctx) {
  const secure = url.protocol === 'https:';
  if (!env.DB) throw new HttpError(500, 'Chybí databáze D1 (binding DB).');

  // Ochrana proti CSRF: změny přijímáme jen ze stejné domény. Bez hlavičky Origin rozhodne Sec-Fetch-Site.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('origin');
    let foreign = false;
    if (origin) { try { foreign = new URL(origin).host !== url.host; } catch { foreign = true; } }
    else foreign = request.headers.get('sec-fetch-site') === 'cross-site';
    if (foreign) throw new HttpError(403, 'Požadavek z cizí stránky byl odmítnut.');
    // Velikost těla ověříme dřív, než ho Worker načte do paměti.
    const len = Number(request.headers.get('content-length') || 0);
    const max = /^\/api\/ai\/intake$/.test(url.pathname) ? 45 : /^\/api\/(ai\/import-pricelist|ai\/transcribe|quotes\/[^/]+\/files|(?:admin\/)?expenses|(?:admin\/)?expenses\/[^/]+|tickets|tickets\/[^/]+\/messages)$/.test(url.pathname) ? 16 : 2;
    if (len > max * 1048576) throw new HttpError(413, 'Požadavek je příliš velký.');
  }

  // Přihlášení, registrace, hesla a ověření e-mailu: podle IP (účet ještě neznáme).
  const ip = clientIp(request);
  if (/^\/api\/auth\//.test(url.pathname) && request.method === 'POST' && !(await rateGate(env, 'RL_AUTH', ip))) {
    throw new HttpError(429, RL_MSG);
  }

  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const params = {};
    try { r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); } catch { throw new HttpError(404, 'Nenalezeno.'); }
    const session = r.auth ? await requireSession(env, request, { allowInactive: r.allowInactive }) : null;
    if (r.admin && !session.isAdmin) throw new HttpError(404, 'Nenalezeno.');
    if (r.rule) await authorize(env, session, r.rule, params);
    // AI je drahá: krátkodobý strop na účet navíc k dennímu a měsíčnímu limitu tarifu.
    if (session && /^\/api\/ai\//.test(url.pathname) && !(await rateGate(env, 'RL_AI', `t:${session.tenantId}`))) {
      throw new HttpError(429, 'Moc dotazů na AI najednou. Počkejte prosím minutu.');
    }
    return r.handler({ request, env, url, params, session, secure, ctx });
  }
  throw new HttpError(404, 'Nenalezeno.');
}

async function serve(request, env, ctx) {
  const url = new URL(request.url);
  // Jediná oficiální adresa je krafto.cz (cookie přihlášení platí jen pro ni).
  if (url.hostname === 'www.krafto.cz') {
    url.hostname = 'krafto.cz';
    return Response.redirect(url.toString(), 301);
  }
  // Obecný strop na API a veřejné nabídky z jedné IP (běžné používání se k němu nepřiblíží).
  if ((url.pathname.startsWith('/api/') || url.pathname.startsWith('/n/')) && !(await rateGate(env, 'RL_API', clientIp(request)))) {
    return url.pathname.startsWith('/n/')
      ? new Response(RL_MSG, { status: 429, headers: { ...PUBLIC_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'retry-after': '60' } })
      : json({ error: RL_MSG }, 429, { 'retry-after': '60' });
  }
  if (url.pathname.startsWith('/n/')) {
    try {
      return await handlePublic(request, env, url, ctx);
    } catch (e) {
      console.error(e);
      ctx.waitUntil(logError(env, '/n/…', 500, e && e.message).catch(() => {}));
      return new Response(notFoundPage(), { status: 500, headers: PUBLIC_HEADERS });
    }
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      return await handleApi(request, env, url, ctx);
    } catch (e) {
      if (e instanceof HttpError) {
        // Chyby AI a e-mailů (502) se počítají do stavu služby.
        if (e.status === 502) ctx.waitUntil(logError(env, url.pathname, e.status, e.message).catch(() => {}));
        return json({ error: e.message, code: e.code }, e.status);
      }
      console.error(e);
      ctx.waitUntil(logError(env, url.pathname, 500, e && e.message).catch(() => {}));
      return json({ error: 'Na serveru nastala chyba. Zkuste to znovu. Stav služby najdete na krafto.cz/status.' }, 500);
    }
  }
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    if (env.MOBILE_PREVIEW !== '1') return serve(request, env, ctx);
    // Jen dev: náhled v šířce telefonu (src/preview.js).
    const { pathname } = new URL(request.url);
    if (pathname === '/mobil' || pathname === '/index_mobile.php') return previewPage();
    return !pathname.startsWith('/api/') ? frameable(await serve(freshRequest(request), env, ctx)) : serve(request, env, ctx);
  },

  // Cron (wrangler.jsonc → triggers): v noci záloha databáze do R2, ráno připomínky nabídek.
  async scheduled(event, env, ctx) {
    if (event.cron === REMIND_CRON) {
      ctx.waitUntil(checkBackupAge(env).then((ok) => (ok ? null : logError(env, 'cron:backup', 500, 'Denní záloha je stará nebo chybí.'))).catch(() => {}));
      ctx.waitUntil(runReminders(env).catch((e) => logError(env, 'cron:reminders', 500, e && e.message).catch(() => {})));
      return;
    }
    ctx.waitUntil(advancePlans(env).catch((e) => logError(env, 'cron:plans', 500, e && e.message).catch(() => {})));
    ctx.waitUntil(purgePending(env).catch((e) => logError(env, 'cron:purge', 500, e && e.message).catch(() => {})));
    ctx.waitUntil(scheduledBackup(env).catch((e) => logError(env, 'cron:backup', 500, e && e.message).catch(() => {})));
  },
};
