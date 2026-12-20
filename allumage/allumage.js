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

(async () => {
  const rf = process.env.AYLA_REFRESH;
  if (!rf) throw new Error('secret AYLA_REFRESH manquant');
  const t = (await req('POST', USER + '/users/refresh_token.json', { user: { refresh_token: rf } })).access_token;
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
