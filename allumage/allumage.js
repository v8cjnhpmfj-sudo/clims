// Allumage et extinction programmés des clims, lancés par GitHub toutes les 5 minutes environ.
// L'appli range pour chaque clim une donnée « allumage » et/ou « extinction » dans le cloud Fujitsu :
//   { "at": <heure prévue en ms>, "h": "07:00", "mode": 6, "quotidien": true }
// Ici on envoie l'ordre aux clims dont l'heure est passée, puis on efface la donnée
// (ou on la décale au lendemain si c'est tous les jours).
const USER = 'https://user-field-eu.aylanetworks.com', ADS = 'https://ads-eu.aylanetworks.com';
const RETARD_MAX = 2 * 3600e3; // au-delà de 2 h de retard (GitHub en panne…), on n'envoie plus l'ordre

async function req(method, url, body, token) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) h.Authorization = 'auth_token ' + token;
  const r = await fetch(url, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) { const e = new Error(`${method} ${url.replace(/^https:\/\/[^/]+/, '')} -> ${r.status}`); e.status = r.status; throw e; }
  return t ? JSON.parse(t) : null;
}

// Le serveur Fujitsu ne garde qu'un petit nombre de sessions par compte : en ouvrir une à chaque passage
// coupait les autres (dont celle du téléphone). On garde donc la session d'un passage à l'autre, chiffrée
// dans le cache de GitHub (.ayla/etat.enc), et on ne la renouvelle qu'à l'expiration (environ une fois par jour).
const fs = require('fs'), crypto = require('crypto');
const ETAT = '.ayla/etat.enc', CLE = crypto.createHash('sha256').update(process.env.AYLA_KEY || '').digest();
function lireEtat() {
  try {
    const b = fs.readFileSync(ETAT), d = crypto.createDecipheriv('aes-256-gcm', CLE, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString());
  } catch { return null; }
}
function ecrireEtat(e) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', CLE, iv);
  const corps = Buffer.concat([c.update(JSON.stringify(e)), c.final()]);
  fs.mkdirSync('.ayla', { recursive: true });
  fs.writeFileSync(ETAT, Buffer.concat([iv, c.getAuthTag(), corps]));
  fs.writeFileSync('.ayla/change', '1'); // dit au workflow d'enregistrer le nouveau cache
}
async function jeton() {
  if (!process.env.AYLA_KEY) throw new Error('secret AYLA_KEY manquant');
  const e = lireEtat();
  if (e && e.exp > Date.now() + 15 * 60e3) return e.access;
  const essais = [e && e.refresh, process.env.AYLA_REFRESH].filter(Boolean);
  for (const rf of essais) {
    try {
      const d = await req('POST', USER + '/users/refresh_token.json', { user: { refresh_token: rf } });
      ecrireEtat({ access: d.access_token, refresh: d.refresh_token, exp: Date.now() + (d.expires_in || 3600) * 1000 });
      console.log('session Fujitsu renouvelée');
      return d.access_token;
    } catch (x) { console.log('renouvellement refusé :', x.message); }
  }
  throw new Error('plus de session Fujitsu valable : il faut redonner une autorisation (secret AYLA_REFRESH)');
}

(async () => {
  const t = await jeton();
  const devs = (await req('GET', ADS + '/apiv1/devices.json', null, t)).map(x => x.device);
  const now = Date.now();
  for (const d of devs) for (const key of ['extinction', 'allumage']) {
    let p;
    try { p = JSON.parse((await req('GET', `${ADS}/apiv1/dsns/${d.dsn}/data/${key}.json`, null, t)).datum.value); }
    catch (e) { if (e.status !== 404) console.log(d.dsn, key, 'lecture impossible :', e.message); continue; }
    if (!p.at || p.at > now) { console.log(d.dsn, key, 'prévu à', p.h, '— pas encore'); continue; }
    if (now - p.at <= RETARD_MAX) {
      const v = key === 'allumage' ? (p.mode > 1 ? p.mode : 6) : 0;
      await req('POST', `${ADS}/apiv1/dsns/${d.dsn}/properties/operation_mode/datapoints.json`, { datapoint: { value: v } }, t);
      console.log(d.dsn, key, 'fait (prévu', p.h + ', retard', Math.round((now - p.at) / 60000), 'min)');
    } else console.log(d.dsn, key, 'heure dépassée de plus de 2 h, ordre non envoyé');
    if (p.quotidien) {
      while (p.at <= now) p.at += 864e5;
      await req('PUT', `${ADS}/apiv1/dsns/${d.dsn}/data/${key}.json`, { datum: { value: JSON.stringify(p) } }, t);
    } else await req('DELETE', `${ADS}/apiv1/dsns/${d.dsn}/data/${key}.json`, null, t);
  }
})().catch(e => { console.error('ERREUR :', e.message); process.exit(1); });
