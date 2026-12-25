'use strict';
/* Fiche du Cisco : vue d'ensemble, appareils connectés, console série, ports, VLAN, commandes IOS,
   configuration et journal. Tout passe par le serveur du mini-PC (SSH vers le switch, port série
   pour la console). Rien n'est gardé au redémarrage du switch tant qu'on ne clique pas « Enregistrer ». */

const R = { ouvert: false, onglet: 'apercu', etat: null, port: 'Fa0/1', charge: false, connecte: false, pts: [] };
const ONGLETS_R = [['apercu', 'Vue d\'ensemble'], ['connectes', 'Connectés'], ['serie', 'Console série'], ['ports', 'Ports'],
  ['vlan', 'VLAN'], ['commandes', 'Commandes IOS'], ['config', 'Configuration'], ['journal', 'Journal']];
const BESOIN_ETAT = ['apercu', 'ports', 'vlan'];

async function api(url, corps) {
  const opt = corps === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) };
  const r = await fetch(url, opt);
  let j = {};
  try { j = await r.json(); } catch { j = { erreur: 'réponse illisible (' + r.status + ')' }; }
  if (r.status === 401) { R.connecte = false; rendreReglages(); throw new Error('connexion requise'); }
  if (!r.ok || j.erreur) throw new Error(j.erreur || ('erreur ' + r.status));
  return j;
}
const $r = id => document.getElementById(id);
const ciscoSnap = () => S.snap && S.snap.equipements.find(e => CISCOS[e.style]);
/* port qui mène à la box (ou, à défaut, le premier port gigabit) */
function portMontant(eq) {
  return eq.ports.find(p => p.cable && eqDe(p.cable.vers[0])?.genre === 'box') || eq.ports.find(p => p.id.startsWith('Gi'));
}
function quiSurPort(sp) {
  if (sp.cable) return 'câble → ' + nomPort(sp.cable.vers);
  const noms = sp.appareils.map(m => S.snap.appareils[m]?.nom || m).join(', ');
  return noms || (sp.macs.length ? sp.macs.length + ' adresse(s) MAC' : '—');
}

async function ouvrirReglages(onglet, port) {
  if (onglet) R.onglet = onglet === 'systeme' ? 'apercu' : onglet === 'console' ? 'commandes' : onglet;
  if (port) R.port = port;
  R.ouvert = true;
  $r('reglages').hidden = false;
  try { R.connecte = (await (await fetch('/api/session')).json()).connecte; } catch { R.connecte = false; }
  const eq = ciscoSnap();
  if (eq && !eq.ports.some(p => p.id === R.port)) R.port = eq.ports[0].id;
  if (eq && !R.pts.length) historique('eq/' + eq.id).then(p => { R.pts = p.concat(R.pts); });
  rendreReglages();
  if (R.connecte && !R.etat) chargerEtat();
}
function fermerReglages() { R.ouvert = false; $r('reglages').hidden = true; terminalStop(); }

async function chargerEtat() {
  R.charge = true; majBarre();
  try { R.etat = await api('/api/cisco/etat'); R.erreur = null; }
  catch (e) { R.erreur = e.message; }
  R.charge = false;
  if (['apercu', 'ports', 'vlan'].includes(R.onglet) || !$r('r-corps')) rendreReglages(); else majBarre();
}

/* appelé par app.js à chaque instantané (1 s) */
function majFiche() {
  const eq = ciscoSnap();
  if (eq) { R.pts.push([S.snap.t, eq.total.vers, eq.total.depuis]); if (R.pts.length > 900) R.pts.shift(); }
  if (R.ouvert && R.direct) R.direct();
}

/* ------------------------------------------------------------------ squelette */
function rendreReglages() {
  const box = $r('reglages');
  R.direct = null;
  if (R.onglet !== 'serie') terminalStop();
  const eq = ciscoSnap();
  const nom = (R.etat && R.etat.hostname) || (eq && eq.nom) || 'Cisco';
  if (!R.connecte) {
    const mdp = h('input', { type: 'password', placeholder: 'mot de passe', autocomplete: 'current-password' });
    const msg = h('div', { class: 'r-erreur' });
    const go = async () => {
      msg.textContent = '';
      try { await api('/api/connexion', { mot_de_passe: mdp.value }); R.connecte = true; rendreReglages(); chargerEtat(); }
      catch (e) { msg.textContent = e.message; mdp.select(); }
    };
    mdp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    box.replaceChildren(h('div', { class: 'r-barre' }, h('div', { class: 'r-titre' }, h('small', null, 'CISCO'), nom), h('div', { class: 'r-esp' }),
      h('button', { class: 'r-fermer', onclick: fermerReglages, title: 'Retour à la baie (Échap)' }, '×')),
    h('div', { class: 'r-login' }, h('h3', null, 'Accès à la fiche Cisco'),
      h('p', null, 'Mot de passe d\'administration du tableau.'), mdp, h('button', { onclick: go }, 'Entrer'), msg));
    setTimeout(() => mdp.focus(), 30);
    return;
  }
  box.replaceChildren(
    h('div', { class: 'r-barre' },
      h('div', { class: 'r-titre', id: 'r-titre' }, h('small', null, 'CISCO'), nom),
      h('div', { class: 'onglets r-onglets' }, ...ONGLETS_R.map(([id, n]) =>
        h('button', { class: id === R.onglet ? 'actif' : '', onclick: () => { R.onglet = id; rendreReglages(); } }, n))),
      h('div', { class: 'r-esp' }),
      h('span', { id: 'r-sauve' }),
      h('button', { id: 'r-enreg', onclick: enregistrer, title: 'write memory : garder les réglages au redémarrage du switch' }, 'Enregistrer'),
      h('button', { onclick: chargerEtat, title: 'Relire le switch' }, '↻'),
      h('button', { onclick: async () => { await api('/api/deconnexion', {}); R.connecte = false; R.etat = null; rendreReglages(); }, title: 'Se déconnecter' }, 'Quitter'),
      h('button', { class: 'r-fermer', onclick: fermerReglages, title: 'Retour à la baie (Échap)' }, '×')),
    h('div', { class: 'r-corps', id: 'r-corps' }));
  majBarre();
  const corps = $r('r-corps');
  if (BESOIN_ETAT.includes(R.onglet)) {
    if (R.erreur && !R.etat) { corps.append(h('div', { class: 'r-vide r-erreur' }, 'Le switch ne répond pas en SSH : ' + R.erreur + ' · la console série reste disponible.')); return; }
    if (!R.etat) { corps.append(h('div', { class: 'r-vide' }, 'lecture du switch… (quelques secondes)')); return; }
  }
  ({ apercu: page_apercu, connectes: page_connectes, serie: page_serie, ports: page_ports, vlan: page_vlan,
    commandes: page_commandes, config: page_config, journal: page_journal })[R.onglet](corps);
}

function majBarre() {
  const e = R.etat, s = $r('r-sauve'), b = $r('r-enreg'), t = $r('r-titre');
  if (!s) return;
  if (t && e && e.hostname) t.replaceChildren(h('small', null, 'CISCO'), e.hostname);
  if (R.charge) { s.className = 'r-pill'; s.textContent = 'lecture…'; }
  else if (!e) { s.className = 'r-pill'; s.textContent = ''; }
  else if (e.non_enregistre) { s.className = 'r-pill mi'; s.textContent = 'modifications non enregistrées'; }
  else { s.className = 'r-pill ok'; s.textContent = 'tout est enregistré'; }
  if (b) b.classList.toggle('important', !!(e && e.non_enregistre));
}

async function enregistrer() {
  const s = $r('r-sauve');
  s.className = 'r-pill'; s.textContent = 'enregistrement…';
  try { await api('/api/cisco/enregistrer', {}); await chargerEtat(); }
  catch (e) { s.className = 'r-pill ko'; s.textContent = e.message; }
}

/* applique un réglage protégé par confirmation : si la page perd le contact, le serveur annule seul */
async function appliquerConfirme(url, corps, msg) {
  msg.className = 'r-msg'; msg.textContent = 'application sur le switch…';
  const r = await api(url, corps);
  if (r.erreurs && r.erreurs.length) { msg.className = 'r-msg ko'; msg.textContent = 'IOS a refusé : ' + r.erreurs.join(' · '); }
  if (!r.confirmation) { if (!r.erreurs?.length) { msg.className = 'r-msg'; msg.textContent = 'rien à changer'; } return r; }
  msg.textContent = 'appliqué, vérification que la page garde le contact…';
  await new Promise(ok => setTimeout(ok, 3000));
  for (let i = 0; i < 15; i++) {
    try {
      const c = await api('/api/cisco/confirmer', { jeton: r.confirmation });
      if (c.ok) {
        if (!r.erreurs?.length) { msg.className = 'r-msg ok'; msg.textContent = 'appliqué ✓ (pense à « Enregistrer » pour le garder au redémarrage)'; }
        return r;
      }
      msg.className = 'r-msg ko'; msg.textContent = 'trop tard : le serveur a déjà annulé ce réglage'; return r;
    } catch (e) { msg.textContent = 'contact perdu, nouvel essai… (annulation automatique après 60 s)'; }
    await new Promise(ok => setTimeout(ok, 3000));
  }
  return r;
}

/* ------------------------------------------------------------------ Vue d'ensemble */
function page_apercu(corps) {
  const eq = ciscoSnap();
  const tuileStat = (lib, cls) => { const b = h('b', { class: cls || '' }, '—'); return [h('div', { class: 'r-stat' }, h('small', null, lib), b), b]; };
  const [t1, v1] = tuileStat('Ports actifs'), [t2, v2] = tuileStat('Appareils vus'), [t3, v3] = tuileStat('↓ sortant (total)', 'v'),
    [t4, v4] = tuileStat('↑ entrant (total)', 'd'), [t5, v5] = tuileStat('Lien montant ' + (eq ? portMontant(eq).id : ''));
  const cv = h('canvas', { class: 'r-graphe' });
  const bande = h('div', { class: 'r-stats' }, t1, t2, t3, t4, t5, h('div', { class: 'r-stat r-stat-graphe' }, h('small', null, 'Trafic du switch, 15 min'), cv));
  const sous = h('div', { class: 'r-apercu-bas' });
  corps.append(h('div', { class: 'r-apercu' }, bande, sous));
  page_systeme(sous);
  R.direct = () => {
    const e = ciscoSnap();
    if (!e) return;
    const vus = new Set(); e.ports.forEach(p => p.macs.forEach(m => vus.add(m)));
    v1.textContent = `${e.actifs} / ${e.ports.length}`;
    v2.textContent = vus.size;
    v3.textContent = debit(e.total.vers); v4.textContent = debit(e.total.depuis);
    const g = portMontant(e);
    v5.textContent = g && g.lien ? (g.vitesse ? g.vitesse + ' Mb/s' : 'actif') : 'coupé';
    graphe(cv, R.pts, 900, false);
  };
  R.direct();
}

/* ------------------------------------------------------------------ Connectés */
function page_connectes(corps) {
  const tous = h('input', { type: 'checkbox' });
  const corpsT = h('tbody');
  const resume = h('small', { class: 'note' });
  corps.append(h('div', { class: 'r-carte r-plein' },
    h('div', { class: 'r-ligne' }, h('h3', null, 'Ce qui est branché sur le switch'), resume, h('div', { class: 'r-esp' }),
      h('label', { class: 'case' }, tous, 'afficher aussi les ports vides')),
    h('div', { class: 'r-defile' }, h('table', { class: 'r-table r-connectes' },
      h('thead', null, h('tr', null, ...['Port', 'Description', 'État', 'Vitesse', 'VLAN', 'Branché', 'Adresse MAC', 'Adresse IP', '↓ sortant', '↑ entrant', ''].map(t => h('th', null, t)))),
      corpsT))));
  tous.addEventListener('change', () => { R.sigC = ''; R.direct(); });
  R.sigC = '';
  R.direct = () => {
    const e = ciscoSnap();
    if (!e) return;
    const live = new Map((R.etat?.ports || []).map(p => [p.id, p]));
    const lignes = e.ports.filter(p => tous.checked || p.lien || p.cable || p.appareils.length || p.macs.length);
    resume.textContent = `${e.actifs} lien(s) actif(s) sur ${e.ports.length} ports · mis à jour chaque seconde`;
    const sig = JSON.stringify(lignes.map(p => [p.id, p.lien, p.cable && p.cable.vers, p.appareils, p.macs, p.vitesse, p.alias]));
    if (sig !== R.sigC) {
      R.sigC = sig;
      corpsT.replaceChildren(...lignes.map(p => {
        const lp = live.get(p.id) || {}, apps = p.appareils.map(m => S.snap.appareils[m]).filter(Boolean);
        const tr = h('tr', { class: p.lien ? '' : 'eteint' },
          h('td', null, h('b', null, p.id)), h('td', null, p.alias || lp.description || ''),
          h('td', null, h('i', { class: 'pt-etat ' + (p.lien ? 'ok' : p.lien === false ? 'nu' : 'mi') }), p.lien ? ' actif' : ' —'),
          h('td', null, p.vitesse ? p.vitesse + ' Mb/s' : '—'),
          h('td', null, lp.mode === 'trunk' ? 'trunk' : (lp.live?.vlan || lp.vlan || '—')),
          h('td', null, quiSurPort(p)),
          h('td', { class: 'mono' }, (apps.length ? apps.map(a => a.manuel ? '—' : a.mac) : p.macs).slice(0, 3).join('\n') + (p.macs.length > 3 && !apps.length ? `\n+${p.macs.length - 3}` : '')),
          h('td', { class: 'mono' }, apps.map(a => a.ip || '').filter(Boolean).join('\n') || '—'),
          h('td', { class: 'v', 'data-v': p.id }, '—'), h('td', { class: 'd', 'data-d': p.id }, '—'),
          h('td', null, h('button', { onclick: () => { R.port = p.id; R.onglet = 'ports'; rendreReglages(); } }, 'Régler')));
        return tr;
      }));
    }
    for (const p of lignes) {
      const v = corpsT.querySelector(`[data-v="${p.id}"]`), d = corpsT.querySelector(`[data-d="${p.id}"]`);
      if (v) v.textContent = debit(p.vers); if (d) d.textContent = debit(p.depuis);
    }
  };
  R.direct();
}

/* ------------------------------------------------------------------ Ports */
function infoPort(id) { return R.etat.ports.find(p => p.id === id); }
function vlansOptions(choisi) {
  return R.etat.vlans.map(v => { const o = h('option', { value: v.id }, `${v.id} · ${v.nom}`); if (v.id === +choisi) o.selected = true; return o; });
}
function tuile(p) {
  const live = p.live || {}, on = live.etat === 'connected', coupe = p.actif === false || live.etat === 'disabled';
  const err = /err-disabled/.test(live.etat || '');
  const sous = p.mode === 'trunk' ? 'trunk' : (p.mode === 'access' ? 'v' + p.vlan : 'auto');
  const t = h('button', {
    class: 'r-tuile' + (on ? ' on' : '') + (coupe ? ' off' : '') + (err ? ' err' : '') + (p.admin ? ' admin' : '') + (p.id === R.port ? ' sel' : ''),
    title: `${p.id}${p.description ? ' · ' + p.description : ''}\n${live.etat || '?'}`,
    onclick: () => { R.port = p.id; rendreReglages(); }
  }, h('b', null, !p.id.includes('/') ? p.id : p.id.startsWith('Gi') ? 'G' + p.id.split('/')[1] : p.id.split('/')[1]), h('small', null, p.admin ? 'admin' : p.route ? 'WAN' : sous));
  return t;
}
function page_ports(corps) {
  const court = ciscoSnap()?.style === 'cisco891';      // une rangée de 8, puis les ports WAN
  const fa = R.etat.ports.filter(p => court ? !p.route : p.id.startsWith('Fa')), gi = R.etat.ports.filter(p => court ? p.route : p.id.startsWith('Gi'));
  const haut = fa.filter((_, i) => court || i % 2 === 0), bas = fa.filter((_, i) => !court && i % 2 === 1);
  const facade = h('div', { class: 'r-facade' + (court ? ' court' : '') },
    h('div', { class: 'r-rangees' }, h('div', { class: 'r-rangee' }, ...haut.map(tuile)), h('div', { class: 'r-rangee' }, ...bas.map(tuile))),
    h('div', { class: 'r-rangees r-gi' }, h('div', { class: 'r-rangee' }, ...gi.map(tuile))));
  const leg = h('div', { class: 'r-legende' }, h('span', null, h('i', { class: 'lg on' }), 'lien actif'), h('span', null, h('i', { class: 'lg' }), 'rien de branché'),
    h('span', null, h('i', { class: 'lg off' }), 'désactivé'), h('span', null, h('i', { class: 'lg err' }), 'bloqué (err-disabled)'),
    h('span', null, 'v1 = VLAN d\'accès · trunk = plusieurs VLAN · admin = port du mini-PC (verrouillé)'));
  corps.append(facade, leg, formePort(infoPort(R.port)));
}
function formePort(p) {
  const live = p.live || {};
  const ch = {
    description: h('input', { value: p.description || '', maxlength: 60, placeholder: 'ex. NAS, salon, imprimante…' }),
    actif: h('input', { type: 'checkbox' }),
    mode: h('select', null, h('option', { value: 'access' }, 'Accès : un seul VLAN (appareil)'), h('option', { value: 'trunk' }, 'Trunk : plusieurs VLAN (autre switch, serveur)'), R.etat.modes.includes('auto') ? h('option', { value: 'auto' }, 'Automatique (DTP, défaut Cisco)') : null),
    vlan: h('select', null, ...vlansOptions(p.vlan)),
    natif: h('select', null, ...vlansOptions(p.natif)),
    autorises: h('input', { value: p.autorises === 'all' ? 'tous' : p.autorises, placeholder: 'tous, ou 1,99,10-20' }),
    vitesse: h('select', null, ...['auto', '10', '100'].concat(p.id.startsWith('Gi') ? ['1000'] : []).map(v => h('option', { value: v }, v === 'auto' ? 'automatique' : v + ' Mb/s'))),
    duplex: h('select', null, h('option', { value: 'auto' }, 'automatique'), h('option', { value: 'full' }, 'full'), h('option', { value: 'half' }, 'half')),
    portfast: h('input', { type: 'checkbox' }), bpduguard: h('input', { type: 'checkbox' }),
  };
  ch.actif.checked = p.actif !== false; ch.mode.value = p.mode || 'auto'; ch.vitesse.value = p.vitesse || 'auto';
  ch.duplex.value = p.duplex || 'auto'; ch.portfast.checked = !!p.portfast; ch.bpduguard.checked = !!p.bpduguard;
  const zAcces = h('label', null, 'VLAN', ch.vlan);
  const zTrunk = [h('label', null, 'VLAN natif (non étiqueté)', ch.natif), h('label', null, 'VLAN autorisés', ch.autorises)];
  const majMode = () => { zAcces.hidden = ch.mode.value !== 'access'; zTrunk.forEach(z => { z.hidden = ch.mode.value !== 'trunk'; }); };
  ch.mode.addEventListener('change', majMode); majMode();
  if (!R.etat.bpduguard) ch.bpduguard.disabled = true;
  if (p.route) { zAcces.hidden = true; zTrunk.forEach(z => { z.hidden = true; }); for (const k of ['mode', 'portfast', 'bpduguard']) ch[k].disabled = true; }
  if (p.admin) for (const k in ch) if (k !== 'description') ch[k].disabled = true;
  const msg = h('div', { class: 'r-msg' });
  const btn = h('button', { class: 'principal', onclick: async () => {
    const v = { port: p.id }; for (const k in ch) v[k] = ch[k].type === 'checkbox' ? ch[k].checked : ch[k].value;
    if (p.id === portMontant(ciscoSnap()).id && (!v.actif || v.mode !== p.mode || +v.vlan !== p.vlan)
      && !confirm(p.id + ' est le lien montant du réseau.\nSi le réglage coupe la page, il sera annulé tout seul au bout de 60 s.\nContinuer ?')) return;
    btn.disabled = true;
    try { await appliquerConfirme('/api/cisco/port', v, msg); } catch (e) { msg.className = 'r-msg ko'; msg.textContent = e.message; }
    btn.disabled = false;
    const garde = msg.cloneNode(true);
    await chargerEtat();
    const m2 = document.querySelector('#r-corps .r-msg'); if (m2) { m2.className = garde.className; m2.textContent = garde.textContent; }
  } }, 'Appliquer');
  // ce que le tableau voit sur ce port (SNMP)
  const sw = ciscoSnap();
  const sp = sw && sw.ports.find(x => x.id === p.id);
  const qui = sp ? quiSurPort(sp) : '—';
  const infos = [['État', live.etat === 'connected' ? 'lien actif' : live.etat === 'notconnect' ? 'rien de branché' : (live.etat || '?')],
    ['Vitesse / duplex', (live.vitesse || '?') + ' · ' + (live.duplex || '?')], ['VLAN en service', live.vlan || '?'],
    ['Type', live.type || '?'], ['Branché', qui],
    ['Trafic', sp && sp.vers != null ? `↓ ${debit(sp.vers)} · ↑ ${debit(sp.depuis)}` : '—']];
  if (sp && sp.macs.length) infos.push(['MAC vues', sp.macs.join(' ')]);
  return h('div', { class: 'r-port' },
    h('div', { class: 'r-carte r-port-forme' },
      h('h3', null, 'Port ' + p.id, p.admin ? h('span', { class: 'r-pill mi' }, 'port du mini-PC : seule la description se change') : p.route ? h('span', { class: 'r-pill' }, 'port de routeur, hors du switch') : null),
      h('div', { class: 'r-grille' },
        h('label', { class: 'large' }, 'Description', ch.description),
        h('label', { class: 'case' }, ch.actif, 'Port activé'),
        h('label', null, 'Mode', ch.mode), zAcces, ...zTrunk,
        h('label', null, 'Vitesse', ch.vitesse), h('label', null, 'Duplex', ch.duplex),
        h('label', { class: 'case', title: 'Le port passe en service tout de suite au branchement (appareils seulement, pas de switch).' }, ch.portfast, 'PortFast (mise en service immédiate)'),
        h('label', { class: 'case', title: 'Coupe le port si un switch y est branché (protection contre les boucles).' }, ch.bpduguard, 'BPDU Guard (refuse un switch)')),
      h('div', { class: 'r-actions' }, btn, h('button', { onclick: () => rendreReglages() }, 'Annuler'), msg)),
    h('div', { class: 'r-carte' }, h('h3', null, 'En direct'),
      h('table', { class: 'infos' }, ...infos.map(([a, b]) => h('tr', null, h('td', null, a), h('td', null, b)))),
      h('p', { class: 'note' }, 'Un réglage appliqué marche tout de suite mais disparaît au redémarrage du switch tant que tu n\'as pas cliqué « Enregistrer ». Si un réglage coupe cette page, le serveur le défait tout seul au bout de 60 s.')));
}

/* ------------------------------------------------------------------ VLAN */
function page_vlan(corps) {
  const msg = h('div', { class: 'r-msg' });
  const proteges = new Set([1, 99]);
  const action = async (corpsReq) => {
    try { await appliquerConfirme('/api/cisco/vlan', corpsReq, msg); const g = [msg.className, msg.textContent]; await chargerEtat(); const m = document.querySelector('#r-corps .r-msg'); if (m) { m.className = g[0]; m.textContent = g[1]; } }
    catch (e) { msg.className = 'r-msg ko'; msg.textContent = e.message; }
  };
  const lignes = R.etat.vlans.map(v => {
    const nom = h('input', { value: v.nom, maxlength: 32 });
    nom.disabled = v.id === 1;
    const trunks = R.etat.ports.filter(p => p.mode === 'trunk' && (p.autorises === 'all' || vlanDans(v.id, p.autorises))).map(p => p.id);
    return h('tr', null, h('td', null, h('b', null, v.id)), h('td', null, nom),
      h('td', null, v.ports.length ? `${v.ports.length} port(s) d'accès` : '—', trunks.length ? h('small', null, ' · trunk : ' + trunks.join(', ')) : null),
      h('td', null, h('div', { class: 'r-boutons' },
        v.id === 1 ? h('small', null, 'VLAN par défaut') : h('button', { onclick: () => action({ action: 'renommer', id: v.id, nom: nom.value }) }, 'Renommer'),
        proteges.has(v.id) ? h('small', null, v.id === 99 ? ' administration, protégé' : '') :
          h('button', { class: 'danger', onclick: () => { if (confirm(`Supprimer le VLAN ${v.id} ? Ses ports d'accès deviendront inactifs.`)) action({ action: 'supprimer', id: v.id }); } }, 'Supprimer'))));
  });
  const nid = h('input', { type: 'number', min: 2, max: 1001, placeholder: 'numéro (2-1001)' });
  const nnom = h('input', { maxlength: 32, placeholder: 'nom (ex. INVITES)' });
  corps.append(h('div', { class: 'r-colonnes' },
    h('div', { class: 'r-carte' }, h('h3', null, 'VLAN du switch'),
      h('table', { class: 'r-table' }, h('tr', null, h('th', null, 'N°'), h('th', null, 'Nom'), h('th', null, 'Ports'), h('th', null, '')), ...lignes)),
    h('div', { class: 'r-carte' }, h('h3', null, 'Créer un VLAN'), h('div', { class: 'r-grille' }, h('label', null, 'Numéro', nid), h('label', null, 'Nom', nnom)),
      h('div', { class: 'r-actions' }, h('button', { class: 'principal', onclick: () => action({ action: 'creer', id: nid.value, nom: nnom.value }) }, 'Créer'), msg),
      h('p', { class: 'note' }, 'Un VLAN sépare le réseau en morceaux qui ne se voient pas (ex. invités, objets connectés). Pour y mettre un appareil : onglet Ports, mode Accès, choisir le VLAN. Le VLAN 99 sert à l\'administration du switch par le mini-PC et ne peut pas être supprimé.'))));
}
function vlanDans(id, liste) {
  return String(liste).split(',').some(m => { const [a, b] = m.split('-').map(Number); return b ? id >= a && id <= b : id === a; });
}

/* ------------------------------------------------------------------ Système */
function enFrancais(d) {
  if (!d) return d;
  const mots = { year: 'an', years: 'ans', week: 'semaine', weeks: 'semaines', day: 'jour', days: 'jours',
    hour: 'heure', hours: 'heures', minute: 'minute', minutes: 'minutes' };
  return d.replace(/\b(years?|weeks?|days?|hours?|minutes?)\b/g, m => mots[m]);
}
function page_systeme(corps) {
  const e = R.etat, v = e.version || {};
  const hn = h('input', { value: e.hostname || '', maxlength: 31 });
  const ct = h('input', { value: e.contact || '', maxlength: 60, placeholder: 'ex. service réseau' });
  const em = h('input', { value: e.emplacement || '', maxlength: 60, placeholder: 'ex. bureau, baie' });
  const msg = h('div', { class: 'r-msg' }), msgH = h('div', { class: 'r-msg' });
  const horloge = h('b', null, e.horloge || '?');
  const barre = (x, lib) => h('div', { class: 'r-barre-pct' }, h('span', null, lib), h('div', null, h('i', { style: `width:${Math.min(100, x)}%` })), h('b', null, x + ' %'));
  const memPct = e.memoire ? Math.round(100 * e.memoire.utilise / e.memoire.total) : 0;
  const date = t => t ? new Date(t * 1000).toLocaleString('fr-FR') : '—';
  corps.append(h('div', { class: 'r-colonnes trois' },
    h('div', { class: 'r-carte' }, h('h3', null, 'Matériel'), h('table', { class: 'infos' }, ...[
      ['Modèle', v.modele], ['N° de série', v.serie], ['IOS', v.ios], ['Image', (v.image || '').split('/').pop()],
      ['Adresse MAC', v.mac], ['Alimentation', v.alim], ['Allumé depuis', enFrancais(v.uptime)], ['Dernier redémarrage', v.redemarrage]]
      .map(([a, b]) => h('tr', null, h('td', null, a), h('td', null, b || '—'))))),
    h('div', { class: 'r-carte' }, h('h3', null, 'Santé'),
      h('div', { class: 'r-env' }, ...e.env.map(l => h('div', { class: /OK/.test(l) ? 'ok' : /NOT PRESENT/.test(l) ? 'nu' : 'ko' }, h('i'), l.replace('is NOT PRESENT', ': absent (normal)').replace(' is OK', ' : OK')))),
      e.cpu ? h('div', null, barre(e.cpu[0], 'CPU 5 s'), barre(e.cpu[1], 'CPU 1 min'), barre(e.cpu[2], 'CPU 5 min')) : null,
      barre(memPct, 'Mémoire'),
      h('h3', null, 'Horloge'), h('div', { class: 'r-ligne' }, horloge, h('button', { onclick: async () => {
        try { const r = await api('/api/cisco/heure', {}); horloge.textContent = r.horloge; msgH.className = 'r-msg ok'; msgH.textContent = 'remis à l\'heure du mini-PC'; }
        catch (er) { msgH.className = 'r-msg ko'; msgH.textContent = er.message; } } }, 'Mettre à l\'heure')), msgH,
      h('p', { class: 'note' }, 'Le switch n\'a pas d\'accès Internet : le mini-PC lui donne l\'heure au démarrage du tableau puis toutes les 6 h.')),
    h('div', { class: 'r-carte' }, h('h3', null, 'Identité'),
      h('div', { class: 'r-grille' }, h('label', { class: 'large' }, 'Nom du switch (hostname)', hn), h('label', { class: 'large' }, 'Contact', ct), h('label', { class: 'large' }, 'Emplacement', em)),
      h('div', { class: 'r-actions' }, h('button', { class: 'principal', onclick: async () => {
        try {
          const r = await api('/api/cisco/systeme', { hostname: hn.value, contact: ct.value, emplacement: em.value });
          msg.className = r.erreurs.length ? 'r-msg ko' : 'r-msg ok'; msg.textContent = r.erreurs.length ? r.erreurs.join(' · ') : 'appliqué ✓';
          const g = [msg.className, msg.textContent]; await chargerEtat(); const m = document.querySelector('#r-corps .r-msg'); if (m) { m.className = g[0]; m.textContent = g[1]; }
        } catch (er) { msg.className = 'r-msg ko'; msg.textContent = er.message; } } }, 'Appliquer'), msg),
      h('h3', null, 'Sauvegarde'),
      h('table', { class: 'infos' }, h('tr', null, h('td', null, 'Dernière modification'), h('td', null, date(e.derniere_modif))),
        h('tr', null, h('td', null, 'Dernier enregistrement'), h('td', null, date(e.derniere_sauvegarde)))),
      h('h3', null, 'Dernières actions du tableau'),
      h('div', { class: 'r-histo' }, ...(e.historique.length ? e.historique.slice().reverse().map(x =>
        h('div', { class: x.erreurs.length ? 'ko' : '' }, h('small', null, new Date(x.t * 1000).toLocaleTimeString('fr-FR')), ' ', x.action, x.erreurs.length ? ' · ' + x.erreurs.length + ' erreur(s)' : ''))
        : [h('small', null, 'aucune depuis le démarrage du tableau')])))));
}

/* ------------------------------------------------------------------ Configuration / Journal / Console */
function pageTexte(corps, url, titre, note) {
  const pre = h('pre', { class: 'r-texte' }, 'lecture…');
  const charger = async () => {
    pre.textContent = 'lecture…';
    try { pre.textContent = (await api(url)).texte || '(vide)'; if (url.includes('journal')) pre.scrollTop = pre.scrollHeight; }
    catch (e) { pre.textContent = 'erreur : ' + e.message; }
  };
  corps.append(h('div', { class: 'r-carte r-plein' }, h('div', { class: 'r-ligne' }, h('h3', null, titre), h('small', { class: 'note' }, note), h('div', { class: 'r-esp' }),
    h('button', { onclick: charger }, 'Relire')), pre));
  charger();
}
function page_config(corps) { pageTexte(corps, '/api/cisco/config', 'Configuration en service (running-config)', 'mots de passe, communauté SNMP et clés masqués'); }
function page_journal(corps) { pageTexte(corps, '/api/cisco/journal', 'Journal du switch', 'les 32 derniers Ko, effacé au redémarrage du switch ; la console série complète est gardée sur le mini-PC (onglet Console série)'); }

/* ------------------------------------------------------------------ Console série (terminal) */
/* Petit terminal : le serveur garde le port série ouvert et diffuse tout ce que le switch écrit ;
   chaque touche part telle quelle vers le switch, comme avec un vrai câble console. */
const T = { es: null, lignes: [''], col: 0, esc: '', pre: null, file: [], envoi: false, etat: '', dec: new TextDecoder('latin1') };

function terminalStop() { if (T.es) { T.es.close(); T.es = null; } }
function terminalEcrire(s) {
  for (const ch of s) {
    if (T.esc) {   // séquence ANSI : on l'ignore jusqu'à sa lettre finale
      T.esc += ch;
      if (T.esc.length > 1 && (/[A-Za-z~]/.test(ch) && (T.esc[1] !== '[' || T.esc.length > 2) || T.esc.length > 16)) {
        if (T.esc[1] === '[' && ch === 'K') { const l = T.lignes.length - 1; T.lignes[l] = T.lignes[l].slice(0, T.col); }   // effacer la fin de ligne
        T.esc = '';
      }
      continue;
    }
    const l = T.lignes.length - 1;
    if (ch === '\x1b') T.esc = ch;
    else if (ch === '\n') { T.lignes.push(''); T.col = 0; }
    else if (ch === '\r') T.col = 0;
    else if (ch === '\b') T.col = Math.max(0, T.col - 1);
    else if (ch === '\t') { const n = 8 - (T.col % 8); T.lignes[l] = T.lignes[l].padEnd(T.col, ' ') + ' '.repeat(n) + T.lignes[l].slice(T.col + n); T.col += n; }
    else if (ch >= ' ' || ch > '\x7f') {
      const ligne = T.lignes[l].padEnd(T.col, ' ');
      T.lignes[l] = ligne.slice(0, T.col) + ch + ligne.slice(T.col + 1);
      T.col++;
    }
  }
  if (T.lignes.length > 3000) T.lignes.splice(0, T.lignes.length - 3000);
}
function terminalAfficher() {
  if (!T.pre) return;
  const bas = T.pre.scrollHeight - T.pre.scrollTop - T.pre.clientHeight < 40;
  const fin = T.lignes[T.lignes.length - 1].padEnd(T.col + 1, ' ');
  T.pre.replaceChildren(T.lignes.slice(0, -1).join('\n') + (T.lignes.length > 1 ? '\n' : '') + fin.slice(0, T.col),
    h('span', { class: 'curseur' }, fin[T.col]), fin.slice(T.col + 1));
  if (bas) T.pre.scrollTop = T.pre.scrollHeight;
}
async function terminalEnvoyer(s) {
  T.file.push(s);
  if (T.envoi) return;
  T.envoi = true;
  while (T.file.length) {
    const lot = T.file.splice(0).join('');
    try { await api('/api/serie/envoi', { texte: lot }); }
    catch (e) { terminalEcrire('\r\n[envoi impossible : ' + e.message + ']\r\n'); terminalAfficher(); }
  }
  T.envoi = false;
}
function toucheVersTexte(e) {
  if (e.ctrlKey && !e.altKey && e.key.length === 1 && /[a-z@\[\]\\^_]/i.test(e.key)) {
    if (e.key.toLowerCase() === 'v' && e.shiftKey) return null;   // Ctrl+Maj+V : coller
    return String.fromCharCode(e.key.toUpperCase().charCodeAt(0) & 0x1f);
  }
  const speciales = { Enter: '\r', Backspace: '\b', Tab: '\t', Escape: '\x1b', Delete: '\x7f',
    ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D', Home: '\x01', End: '\x05' };
  if (speciales[e.key]) return speciales[e.key];
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) return e.key;
  return null;
}
function page_serie(corps) {
  const etat = h('span', { class: 'r-pill' }, 'connexion…');
  const pre = h('pre', { class: 'r-terminal', tabindex: 0, title: 'Clique ici puis tape : chaque touche part vers le switch' });
  T.pre = pre;
  const bouton = (lib, s, titre) => h('button', { title: titre || '', onclick: () => { terminalEnvoyer(s); pre.focus(); } }, lib);
  corps.append(h('div', { class: 'r-carte r-plein r-serie' },
    h('div', { class: 'r-ligne' }, h('h3', null, 'Console série'), etat,
      h('small', { class: 'note' }, 'câble console sur le mini-PC, /dev/ttyS2 à 9600 bauds · fonctionne même si le réseau du switch est coupé'),
      h('div', { class: 'r-esp' }),
      bouton('Entrée', '\r'), bouton('?', '?', 'Aide contextuelle IOS'), bouton('Tab', '\t', 'Compléter la commande'),
      bouton('Ctrl+C', '\x03', 'Interrompre'), bouton('Ctrl+Z', '\x1a', 'Sortir du mode configuration'),
      bouton('Ctrl+Maj+6', '\x1e', 'Interrompre un ping / traceroute'),
      h('button', { class: 'danger', title: 'Signal BREAK : au démarrage du switch, il entre en ROMMON (récupération)', onclick: async () => {
        if (!confirm('Envoyer un signal BREAK ?\nSans effet en marche normale ; pendant le démarrage du switch, il l\'arrête en mode ROMMON (récupération).')) return;
        try { await api('/api/serie/break', {}); } catch (e) { alert(e.message); }
        pre.focus();
      } }, 'BREAK'),
      h('button', { onclick: () => { T.lignes = ['']; T.col = 0; terminalAfficher(); pre.focus(); } }, 'Effacer')),
    pre,
    h('p', { class: 'note' }, 'Clique dans le terminal puis tape comme sur un vrai câble console. Ctrl+Maj+V pour coller. Tout ce qui passe sur la console est enregistré sur le mini-PC (console.log), même quand cette page est fermée.')));
  pre.addEventListener('keydown', e => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') return;   // copier
    const s = toucheVersTexte(e);
    if (s == null) return;
    e.preventDefault();
    terminalEnvoyer(s);
  });
  pre.addEventListener('paste', e => {
    e.preventDefault();
    const t = (e.clipboardData.getData('text') || '').replace(/\r?\n/g, '\r');
    if (t.length > 200 && !confirm(`Coller ${t.length} caractères dans la console ?`)) return;
    terminalEnvoyer(t);
  });
  terminalStop();
  T.lignes = ['']; T.col = 0; T.esc = '';
  terminalAfficher();
  const es = T.es = new EventSource('/api/serie/flux');
  es.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.d) { const b = Uint8Array.from(atob(m.d), c => c.charCodeAt(0)); terminalEcrire(T.dec.decode(b)); terminalAfficher(); }
    const ouvert = m.etat === 'ouverte';
    etat.className = 'r-pill ' + (ouvert ? 'ok' : 'ko');
    etat.textContent = ouvert ? 'port série ouvert' : m.etat;
  };
  es.onerror = () => { etat.className = 'r-pill ko'; etat.textContent = 'flux coupé, reconnexion…'; };
  setTimeout(() => pre.focus(), 50);
}

/* ------------------------------------------------------------------ Commandes IOS (par SSH) */
function page_commandes(corps) {
  const zone = h('textarea', { class: 'r-saisie', spellcheck: 'false', placeholder: 'show interfaces status\nshow mac address-table\n\nconfigure terminal\n interface Fa0/5\n  description Imprimante\nend' });
  const sortie = h('pre', { class: 'r-texte' }, '');
  const go = async () => {
    btn.disabled = true; sortie.textContent = 'envoi au switch…';
    try { sortie.textContent = (await api('/api/cisco/console', { commandes: zone.value })).sortie; }
    catch (e) { sortie.textContent = 'erreur : ' + e.message; }
    btn.disabled = false; sortie.scrollTop = 0;
  };
  const btn = h('button', { class: 'principal', onclick: go }, 'Exécuter (Ctrl+Entrée)');
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); go(); } });
  corps.append(h('div', { class: 'r-colonnes console' },
    h('div', { class: 'r-carte r-plein' }, h('h3', null, 'Commandes IOS (SSH)'), zone, h('div', { class: 'r-actions' }, btn),
      h('p', { class: 'note' }, 'Envoyées d\'un bloc par SSH, en mode privilégié (#), une session par envoi : pratique pour plusieurs « show » à la suite. Pour la configuration, commence par « configure terminal ». Pas de garde-fou ici : c\'est l\'accès complet au switch. Pour une vraie session interactive, onglet Console série.')),
    h('div', { class: 'r-carte r-plein' }, h('h3', null, 'Réponse'), sortie)));
  setTimeout(() => zone.focus(), 30);
}

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !R.ouvert) return;
  if (document.activeElement && (document.activeElement.tagName === 'TEXTAREA' || document.activeElement === T.pre)) return;
  fermerReglages();
});
// lien direct : http://…:8080/#reglages ou #reglages/serie, #reglages/ports/Gi0/1
if (location.hash.startsWith('#reglages') || location.hash.startsWith('#cisco')) {
  const [, onglet, ...port] = location.hash.slice(1).split('/');
  ouvrirReglages(onglet || 'apercu', port.length ? port.join('/') : null);
}
