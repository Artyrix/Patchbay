'use strict';
/* Tableau réseau : une baie d'équipements (façades de rack), des câbles qu'on pose en glissant
   d'une prise à l'autre, des appareils en cartes. Tout bouge au rythme des vraies mesures. */

const NS = 'http://www.w3.org/2000/svg';
const W = 1600;
const C_VERS = '#3fd8ff', C_DEPUIS = '#ffb444', C_VERT = '#3dff7a', C_LED_OFF = '#141a21', C_CABLE = '#d6c35a';
const COULEUR = { box: '#5aa9ff', pc: '#a08cff', minipc: '#4fe0b0', nas: '#ffcf5a', switch: '#d6c35a',
  telephone: '#ff7eb6', console: '#7dff8a', tv: '#ff9966', imprimante: '#b8c0c8', serveur: '#6fd3ff',
  wifi: '#c39bff', inconnu: '#8893a0' };
const NOM_TYPE = { box: 'Box / routeur', pc: 'PC', minipc: 'Mini-PC', nas: 'NAS', switch: 'Switch',
  telephone: 'Téléphone', console: 'Console', tv: 'Télé', imprimante: 'Imprimante', serveur: 'Serveur',
  wifi: 'Borne Wi-Fi', inconnu: 'Inconnu' };
const NOM_GENRE = { switch: 'Switch', routeur: 'Routeur', box: 'Box internet', parefeu: 'Pare-feu',
  wifi: 'Point d\'accès Wi-Fi', serveur: 'Serveur', autre: 'Autre' };
const NOM_STYLE = { generique: 'Générique', cisco2960: 'Cisco Catalyst 2960', starlink: 'Starlink' };

const S = { snap: null, demo: false, es: null, sel: null, selCle: null, onglet: 'reseau', geo: null, sig: '',
  liens: [], particules: [], pool: [], drag: null, live: null, sigListe: '', selPts: [] };

/* ------------------------------------------------------------------ utilitaires */
function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function txt(parent, x, y, s, attrs) {
  const t = el('text', Object.assign({ x, y }, attrs || {}), parent);
  t.textContent = s;
  return t;
}
function h(tag, attrs, ...enfants) {
  const e = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    if (attrs[k] == null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]);
    else if (k === 'class') e.className = attrs[k];
    else e.setAttribute(k, attrs[k]);
  }
  for (const c of enfants.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}
function debit(bps) {
  if (bps == null) return '—';
  for (const [n, v] of [['Gb/s', 1e9], ['Mb/s', 1e6], ['kb/s', 1e3]]) {
    if (bps >= v) { const x = bps / v; return x.toLocaleString('fr-FR', { maximumFractionDigits: x < 10 ? 1 : 0 }) + ' ' + n; }
  }
  return Math.round(bps) + ' b/s';
}
function heure(t) { return t ? new Date(t * 1000).toLocaleTimeString('fr-FR') : '?'; }
function coupe(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
async function poster(url, corps) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
  let j = {}; try { j = await r.json(); } catch { j = { erreur: 'réponse illisible' }; }
  return j;
}
/* POST avec la question « remplacer ? » si la prise est occupée */
async function posterRemplacer(url, corps) {
  let r = await poster(url, corps);
  if (r.occupe && confirm(r.erreur)) r = await poster(url, Object.assign({}, corps, { remplacer: true }));
  if (r.erreur && !r.occupe) alert(r.erreur);
  return r;
}
async function historique(cle) {
  try { return (await (await fetch('/api/historique?cle=' + encodeURIComponent(cle) + (S.demo ? '&demo=1' : ''))).json()).points || []; }
  catch { return []; }
}
const eqDe = id => S.snap && S.snap.equipements.find(e => e.id === id);
const portDe = (eid, pid) => { const e = eqDe(eid); return e && e.ports.find(p => p.id === pid); };
function libellePort(eq, pid) {
  if (!eq) return pid;
  if (eq.style === 'starlink') return 'LAN ' + pid;
  return eq.style === 'cisco2960' ? pid : 'port ' + pid;
}
function nomPort(ref) { const e = eqDe(ref[0]); return `${e ? e.nom : ref[0]} · ${libellePort(e, ref[1])}`; }

/* ------------------------------------------------------------------ icônes */
function icone(g, type, x, y, c) {
  const a = { fill: 'none', stroke: c, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
  const G = el('g', { transform: `translate(${x},${y})` }, g);
  switch (type) {
    case 'box':
      el('rect', Object.assign({ x: 2, y: 18, width: 32, height: 13, rx: 3 }, a), G);
      el('path', Object.assign({ d: 'M9 18 L6 5 M27 18 L30 5' }, a), G);
      for (let i = 0; i < 3; i++) el('circle', { cx: 9 + i * 6, cy: 24.5, r: 1.6, fill: c }, G);
      break;
    case 'pc':
      el('rect', Object.assign({ x: 2, y: 4, width: 32, height: 21, rx: 2 }, a), G);
      el('path', Object.assign({ d: 'M13 31 H23 M18 25 V31' }, a), G);
      break;
    case 'minipc':
      el('rect', Object.assign({ x: 4, y: 11, width: 28, height: 15, rx: 3 }, a), G);
      el('circle', { cx: 10, cy: 18.5, r: 2, fill: c }, G);
      el('path', Object.assign({ d: 'M17 16 H28 M17 21 H25' }, a, { 'stroke-width': 1.4 }), G);
      break;
    case 'nas': case 'serveur':
      el('rect', Object.assign({ x: 6, y: 3, width: 24, height: 30, rx: 3 }, a), G);
      for (let i = 0; i < 4; i++) {
        el('path', Object.assign({ d: `M10 ${9 + i * 6} H22` }, a, { 'stroke-width': 1.5 }), G);
        el('circle', { cx: 26, cy: 9 + i * 6, r: 1.3, fill: c }, G);
      }
      break;
    case 'switch':
      el('rect', Object.assign({ x: 1, y: 11, width: 34, height: 14, rx: 2 }, a), G);
      for (let i = 0; i < 5; i++) el('rect', { x: 5 + i * 5.5, y: 16, width: 3.6, height: 4, fill: c }, G);
      break;
    case 'wifi':
      el('path', Object.assign({ d: 'M6 14 Q18 3 30 14 M10 19 Q18 12 26 19 M14 24 Q18 21 22 24' }, a), G);
      el('circle', { cx: 18, cy: 29, r: 2, fill: c }, G);
      break;
    case 'telephone':
      el('rect', Object.assign({ x: 10, y: 2, width: 16, height: 31, rx: 3 }, a), G);
      el('path', Object.assign({ d: 'M16 28 H20' }, a), G);
      break;
    case 'console':
      el('path', Object.assign({ d: 'M8 10 H28 Q34 10 34 18 L33 26 Q32 31 27 28 L23 24 H13 L9 28 Q4 31 3 26 L2 18 Q2 10 8 10 Z' }, a), G);
      el('path', Object.assign({ d: 'M9 16 V22 M6 19 H12' }, a, { 'stroke-width': 1.6 }), G);
      break;
    case 'tv':
      el('rect', Object.assign({ x: 1, y: 5, width: 34, height: 22, rx: 2 }, a), G);
      el('path', Object.assign({ d: 'M11 32 L14 27 M25 32 L22 27' }, a), G);
      break;
    case 'imprimante':
      el('rect', Object.assign({ x: 3, y: 13, width: 30, height: 13, rx: 2 }, a), G);
      el('path', Object.assign({ d: 'M9 13 V4 H27 V13 M9 22 H27 V32 H9 Z' }, a), G);
      break;
    default:
      el('circle', Object.assign({ cx: 18, cy: 18, r: 14 }, a), G);
      txt(G, 18, 24, '?', { fill: c, 'font-size': 17, 'font-weight': 700, 'text-anchor': 'middle' });
  }
  return G;
}

/* ------------------------------------------------------------------ façades */
function prise(g, x, y, w, hh, retournee, clair) {
  const G = el('g', {}, g);
  el('rect', { x: x - 1.5, y: y - 1.5, width: w + 3, height: hh + 3, rx: 2.5, fill: clair ? '#d8d8d8' : '#596473', opacity: clair ? .7 : .35 }, G);
  el('rect', { x, y, width: w, height: hh, rx: 2, fill: 'url(#g-prise)', stroke: '#03050a', 'stroke-width': 1 }, G);
  const ew = w * 0.42, eh = hh * 0.22, ex = x + (w - ew) / 2;
  el('rect', { x: ex, y: retournee ? y + hh - eh - 1 : y + 1, width: ew, height: eh, fill: '#1c232c' }, G);
  const cy = retournee ? y + 4 : y + hh - 9;
  for (let i = 0; i < 8; i++) el('rect', { x: x + 6 + i * ((w - 12) / 7.6), y: cy, width: 1.4, height: 5, fill: '#a8893c', opacity: .8 }, G);
  return G;
}
function oreilles(g, Y, H, fond) {
  for (const x of [4, W - 28]) el('rect', { x, y: Y + 2, width: 24, height: H - 4, rx: 3, fill: fond || '#2a3139', stroke: '#141920' }, g);
  for (const x of [16, W - 16]) for (const y of [Y + 18, Y + H - 18]) el('ellipse', { cx: x, cy: y, rx: 4, ry: 6, fill: '#0b0e12' }, g);
}

function facadeCisco(g, eq, Y) {
  const ports = new Map(), H = 148;
  oreilles(g, Y, H);
  el('rect', { x: 26, y: Y, width: W - 52, height: H, rx: 4, fill: 'url(#g-cisco)', stroke: '#0f1318', 'stroke-width': 1.5, class: 'fond-rack' }, g);
  el('rect', { x: 34, y: Y + H - 14, width: 220, height: 8, fill: 'url(#p-trous)', opacity: .9, 'pointer-events': 'none' }, g);
  const deco = el('g', { 'pointer-events': 'none' }, g);
  txt(deco, 50, Y + 44, 'CISCO', { fill: '#dfe6ee', 'font-size': 24, 'font-weight': 800, 'letter-spacing': 3 });
  txt(deco, 50, Y + 62, 'Catalyst 2960-Plus Series', { fill: '#8d9aa8', 'font-size': 11.5 });
  txt(deco, 50, Y + 76, coupe(eq.nom, 30), { fill: '#6f7c8a', 'font-size': 10.5, 'font-style': 'italic' });
  const leds = {};
  ['SYST', 'RPS', 'STAT', 'DUPLX', 'SPEED'].forEach((n, i) => {
    const x = 56 + i * 38;
    leds[n] = el('circle', { cx: x, cy: Y + 96, r: 4.2, fill: C_LED_OFF, stroke: '#05070a', 'pointer-events': 'none' }, g);
    txt(deco, x, Y + 113, n, { class: 'num', 'font-size': 8 });
  });
  el('rect', { x: 248, y: Y + 89, width: 30, height: 14, rx: 4, fill: '#1a1f26', stroke: '#596473', 'pointer-events': 'none' }, g);
  txt(deco, 263, Y + 113, 'MODE', { class: 'num', 'font-size': 8 });
  const x0 = 330, pas = 43, bloc = 22, pw = 36, ph = 30;
  for (let n = 1; n <= 48; n++) {
    const c = (n - 1) >> 1, haut = n % 2 === 1;
    const x = x0 + c * pas + Math.floor(c / 6) * bloc;
    const y = haut ? Y + 32 : Y + 78;
    prise(g, x, y, pw, ph, !haut);
    const led = el('rect', { x: x + pw / 2 - 7, y: haut ? y - 9 : y + ph + 4, width: 14, height: 4.5, rx: 1, fill: C_LED_OFF }, g);
    txt(deco, x + pw / 2, haut ? y - 13 : y + ph + 19, n, { class: 'num' });
    ports.set('Fa0/' + n, { x, y, w: pw, h: ph, cx: x + pw / 2, cy: y + ph / 2, led, haut, dx: 11 });
  }
  for (const n of [1, 2]) {
    const x = x0 + 24 * pas + 3 * bloc + 18 + (n - 1) * 46, y = Y + 32;
    prise(g, x, y, pw, ph, false);
    const led = el('rect', { x: x + pw / 2 - 7, y: y - 9, width: 14, height: 4.5, rx: 1, fill: C_LED_OFF }, g);
    txt(deco, x + pw / 2, y - 13, 'G' + n, { class: 'num' });
    el('rect', { x: x + 1, y: Y + 84, width: pw - 2, height: 20, rx: 2, fill: '#07090c', stroke: '#596473', 'stroke-opacity': .5 }, g);
    txt(deco, x + pw / 2, Y + 117, 'SFP', { class: 'num', 'font-size': 7.5 });
    ports.set('Gi0/' + n, { x, y, w: pw, h: ph, cx: x + pw / 2, cy: y + ph / 2, led, haut: true, dx: 11 });
  }
  return { ports, h: H, leds, cadre: { x: 26, y: Y, w: W - 52, h: H } };
}

function grillePorts(g, eq, Y, H, opts) {
  // ports alignés à droite, par blocs de 8 (ou 6 sur deux rangées)
  const ports = new Map(), n = eq.ports.length, deux = n > 24;
  const pas = 43, bloc = 18, pw = 36, ph = 30, parBloc = deux ? 6 : 8;
  const cols = deux ? Math.ceil(n / 2) : n, blocs = Math.floor((cols - 1) / parBloc);
  const x0 = W - 60 - cols * pas - blocs * bloc + (pas - pw);
  eq.ports.forEach((p, i) => {
    const c = deux ? i >> 1 : i, haut = !deux || i % 2 === 0;
    const x = x0 + c * pas + Math.floor(c / parBloc) * bloc;
    const y = deux ? (haut ? Y + 32 : Y + 78) : Y + (H - ph) / 2 + 6;
    prise(g, x, y, pw, ph, deux && !haut, opts.clair);
    const led = el('rect', { x: x + pw / 2 - 7, y: haut ? y - 9 : y + ph + 4, width: 14, height: 4.5, rx: 1, fill: C_LED_OFF }, g);
    const t = txt(g, x + pw / 2, haut ? y - 13 : y + ph + 19, opts.etiquette ? opts.etiquette(p.id) : p.id, { class: 'num', 'pointer-events': 'none' });
    if (opts.clair) t.setAttribute('fill', '#cfcfcf');
    ports.set(p.id, { x, y, w: pw, h: ph, cx: x + pw / 2, cy: y + ph / 2, led, haut: deux && haut, dx: deux ? 11 : 0 });
  });
  return { ports, x0 };
}

function facadeGenerique(g, eq, Y) {
  const deux = eq.ports.length > 24, H = deux ? 148 : 104;
  oreilles(g, Y, H);
  el('rect', { x: 26, y: Y, width: W - 52, height: H, rx: 4, fill: 'url(#g-simple)', stroke: '#0c0d10', 'stroke-width': 1.5, class: 'fond-rack' }, g);
  const deco = el('g', { 'pointer-events': 'none' }, g);
  el('rect', { x: 32, y: Y + 4, width: W - 64, height: 3, rx: 1.5, fill: '#fff', opacity: .05 }, deco);
  txt(deco, 50, Y + 40, coupe(eq.nom, 30), { fill: '#e6eaee', 'font-size': 19, 'font-weight': 700 });
  const sous = [NOM_GENRE[eq.genre] || eq.genre, eq.modele, `${eq.ports.length} ports ${eq.vitesse_ports >= 1000 ? 'gigabit' : '10/100'}`].filter(Boolean).join(' · ');
  txt(deco, 50, Y + 60, coupe(sous, 60), { fill: '#8a919b', 'font-size': 11.5 });
  el('circle', { cx: 56, cy: Y + H - 24, r: 4.2, fill: C_VERT, filter: 'url(#f-lueur)' }, deco);
  txt(deco, 66, Y + H - 20, 'PWR', { fill: '#8a919b', 'font-size': 9.5 });
  const syst = eq.gere ? el('circle', { cx: 112, cy: Y + H - 24, r: 4.2, fill: C_LED_OFF }, deco) : null;
  if (eq.gere) txt(deco, 122, Y + H - 20, 'SYST', { fill: '#8a919b', 'font-size': 9.5 });
  txt(deco, eq.gere ? 170 : 90, Y + H - 20, eq.gere ? 'administrable (SNMP)' : 'non administrable', { fill: eq.gere ? '#6fb4e6' : '#5f6670', 'font-size': 10 });
  const { ports } = grillePorts(g, eq, Y, H, {});
  return { ports, h: H, leds: { SYST: syst }, cadre: { x: 26, y: Y, w: W - 52, h: H } };
}

/* Petit écran LCD rétroéclairé : chiffres à 7 segments (les segments éteints restent un peu visibles) */
const LCD_ENCRE = '#0f1a20';
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g' };
function chiffre7(g, x, y) {
  const w = 15, m = 13, e = 1.7;    // largeur, demi-hauteur, demi-épaisseur
  const hz = v => `M1.6,${v} l${e},${-e} H${w - 1.6 - e} l${e},${e} l${-e},${e} H${1.6 + e} Z`;
  const vt = (u, v) => `M${u},${v + 1.6} l${e},${e} V${v + m - 1.6 - e} l${-e},${e} l${-e},${-e} V${v + 1.6 + e} Z`;
  const formes = { a: hz(0), g: hz(m), d: hz(2 * m), f: vt(0, 0), b: vt(w, 0), e: vt(0, m), c: vt(w, m) };
  const G = el('g', { transform: `translate(${x},${y}) skewX(-6)`, fill: LCD_ENCRE }, g), segs = {};
  for (const k in formes) segs[k] = el('path', { d: formes[k], opacity: .06 }, G);
  const virgule = el('path', { d: `M${w + 3.2},${2 * m - 1} h3 l-2,5.5 h-1.6 Z`, opacity: .06 }, G);
  return (c, v) => {
    const on = SEGMENTS[c] || '';
    for (const k in segs) segs[k].setAttribute('opacity', on.includes(k) ? .92 : .06);
    virgule.setAttribute('opacity', v ? .92 : .06);
  };
}
function ecranLcd(g, x, y) {
  const w = 520, hh = 78;
  el('rect', { x, y, width: w, height: hh, rx: 6, fill: '#050505', stroke: '#333', 'stroke-width': 1.2 }, g);
  const E = el('g', { transform: `translate(${x + 7},${y + 7})` }, g), ew = w - 14, eh = hh - 14;
  const fond = el('rect', { width: ew, height: eh, rx: 2.5, fill: 'url(#g-lcd)' }, E);
  el('rect', { width: ew, height: eh, rx: 2.5, fill: 'url(#p-lcd)' }, E);
  const police = { fill: LCD_ENCRE, 'font-family': 'ui-monospace, Consolas, monospace', 'font-weight': 700 };
  const valeur = (px, lib) => {
    txt(E, px, 14, lib, Object.assign({ 'font-size': 9, 'letter-spacing': 1.2, opacity: .8 }, police));
    const cases = [0, 1, 2].map(i => chiffre7(E, px + 4 + i * 24, 24)), unite = txt(E, px + 78, 50, '', Object.assign({ 'font-size': 11 }, police));
    return (nombre, u) => {      // nombre : « 253 », « 4,4 » ; null = pas de mesure
      const c = [];
      for (const ch of nombre == null ? '---' : nombre) if (ch === ',') c[c.length - 1][1] = true; else c.push([ch, false]);
      while (c.length < 3) c.unshift([' ', false]);
      cases.forEach((f, i) => f(...c[i]));
      unite.textContent = u;
    };
  };
  const down = valeur(14, 'RÉCEPTION'), up = valeur(146, 'ENVOI'), lat = valeur(278, 'LATENCE');
  el('path', { d: `M136,9 V${eh - 9} M268,9 V${eh - 9} M392,9 V${eh - 9}`, stroke: LCD_ENCRE, opacity: .22 }, E);
  txt(E, 402, 14, 'RÉC. 30 S', Object.assign({ 'font-size': 9, 'letter-spacing': 1, opacity: .8 }, police));
  const barres = [...Array(30).keys()].map(i => el('rect', { x: 402 + i * 3.1, width: 2.2, fill: LCD_ENCRE, opacity: .8 }, E));
  return (n, ok) => {
    const d = v => { const [a, b] = ok && v != null ? debit(v).split(' ') : [null, 'Mb/s']; return [a && a.replace(',', '').length > 3 ? '999' : a, b]; };
    down(...d(n.down)); up(...d(n.up)); lat(ok && n.latence != null ? String(Math.min(999, Math.round(n.latence))) : null, 'ms');
    fond.setAttribute('opacity', ok ? 1 : .45);          // rétroéclairage baissé quand l'antenne ne répond pas
    const pts = NET.pts.slice(-30).map(p => p[1] || 0), max = Math.max(1, ...pts);
    barres.forEach((b, i) => { const v = pts[pts.length - 30 + i] || 0, t = Math.max(1, Math.round(v / max * 11) * 3); b.setAttribute('y', 54 - t); b.setAttribute('height', t); });
  };
}

function facadeStarlink(g, eq, Y) {
  const H = 104;
  oreilles(g, Y, H, '#111');
  el('rect', { x: 26, y: Y, width: W - 52, height: H, rx: 3, fill: 'url(#g-starlink)', stroke: '#2a2a2a', 'stroke-width': 1.2, class: 'fond-rack' }, g);
  const deco = el('g', { 'pointer-events': 'none' }, g);
  txt(deco, 56, Y + 46, 'STARLINK', { fill: '#f4f4f4', 'font-size': 26, 'font-weight': 300, 'letter-spacing': 9 });
  txt(deco, 58, Y + 68, coupe(eq.nom, 34) + (eq.modele ? ' · ' + eq.modele : ''), { fill: '#8a8a8a', 'font-size': 11 });
  const pastille = el('circle', { cx: 62, cy: Y + 85, r: 3.5, fill: '#555' }, deco);
  const statut = txt(deco, 72, Y + 89, '', { fill: '#bdbdbd', 'font-size': 11 });
  const lcd = eq.ports.length <= 8 ? ecranLcd(deco, 500, Y + 13) : null;
  const { ports } = grillePorts(g, eq, Y, H, { clair: true, etiquette: id => 'LAN ' + id });
  return { ports, h: H, leds: {}, cadre: { x: 26, y: Y, w: W - 52, h: H }, starlink: { pastille, statut, lcd } };
}

/* ------------------------------------------------------------------ scène */
function signature(snap) {
  return JSON.stringify([snap.demo, S.selCle,
    snap.equipements.map(e => [e.id, e.nom, e.style, e.genre, e.gere, e.modele, e.vitesse_ports, e.ports.length,
      ['hors ligne', 'snmp muet', 'absent', 'snmp absent'].includes(e.etat) ? e.etat : '',
      e.ports.map(p => [p.appareils, p.plusieurs || 0])]),
    snap.cables.map(c => [c.id, c.a, c.b, c.couleur]),
    Object.values(snap.appareils).filter(a => a.branche).map(a => [a.mac, a.nom, a.type, a.present, a.branche, a.auto, a.ip])]);
}

/* Câblage rangé : une prise du haut sort au-dessus du rack, les autres en dessous ; le câble file à
   droite dans l'intervalle, prend le passe-câble vertical, puis repart à gauche vers son arrivée.
   Chaque câble a sa voie dans chaque intervalle et dans le passe-câble : jamais deux l'un sur l'autre. */
const VOIE = 9, MARGE = 13, X_GOULOTTE = W + 8;
const hauteurIntervalle = n => Math.max(26, 2 * MARGE + (n - 1) * VOIE);

function coudes(points) {
  // ligne brisée à angles droits, coins arrondis
  const P = points.filter((p, i) => !i || Math.abs(p[0] - points[i - 1][0]) + Math.abs(p[1] - points[i - 1][1]) > .01);
  let d = `M${P[0][0]},${P[0][1]}`;
  for (let i = 1; i < P.length - 1; i++) {
    const [a, b, c] = [P[i - 1], P[i], P[i + 1]];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]), r = Math.min(7, l1 / 2, l2 / 2);
    d += ` L${b[0] - (b[0] - a[0]) / l1 * r},${b[1] - (b[1] - a[1]) / l1 * r} Q${b[0]},${b[1]} ${b[0] + (c[0] - b[0]) / l2 * r},${b[1] + (c[1] - b[1]) / l2 * r}`;
  }
  const f = P[P.length - 1];
  return d + ` L${f[0]},${f[1]}`;
}

function construireScene(snap) {
  const svg = document.getElementById('scene');
  svg.textContent = '';
  svg.classList.remove('range');
  const gGoulotte = el('g', { 'pointer-events': 'none' }, svg), gRacks = el('g', {}, svg), gCables = el('g', { class: 'cables' }, svg);
  const gZones = el('g', { class: 'zones' }, svg), gPaquets = el('g', { class: 'paquets', filter: 'url(#f-paquet)', 'pointer-events': 'none' }, svg);
  const gCartes = el('g', { class: 'cartes' }, svg);
  S.gTemp = el('g', { 'pointer-events': 'none' }, svg);
  S.gPaquets = gPaquets; S.particules = []; S.pool = []; S.liens = [];
  const geo = { eq: new Map(), cartes: new Map() };

  // 1. façades, dessinées à l'origine puis posées à leur hauteur une fois les câbles comptés
  snap.equipements.forEach((e, rang) => {
    const g = el('g', { class: 'rack' + (S.sel && S.sel.type === 'eq' && S.sel.id === e.id ? ' sel' : ''), 'data-eq': e.id }, gRacks);
    const f = e.style === 'cisco2960' ? facadeCisco(g, e, 0) : e.style === 'starlink' ? facadeStarlink(g, e, 0) : facadeGenerique(g, e, 0);
    if (e.etat === 'hors ligne' || e.etat === 'snmp muet' || e.etat === 'absent') g.setAttribute('opacity', .6);
    if (e.gere && e.etat !== 'en ligne') tampon(g, f.cadre, e.etat);
    boutonEditer(g, e, f);
    g.addEventListener('pointerdown', ev => debutRack(ev, e.id));
    Object.assign(f, { g, rang });
    for (const gp of f.ports.values()) gp.g = g;
    geo.eq.set(e.id, f);
  });
  const nR = snap.equipements.length;
  if (!nR) txt(svg, W / 2, 150, 'La baie est vide : ajoute un premier équipement avec « + Équipement ».', { fill: '#7c8a99', 'font-size': 20, 'text-anchor': 'middle' });

  // 2. cartes : place en largeur, sous leur prise quand c'est possible
  const cartes = [];
  for (const a of Object.values(snap.appareils)) {
    if (!a.branche) continue;
    const f = geo.eq.get(a.branche[0]), gp = f && f.ports.get(a.branche[1]);
    if (gp) cartes.push({ a, gp, f });
  }
  cartes.sort((p, q) => (p.gp.cx - q.gp.cx) || (p.f.rang - q.f.rang));
  const cw = cartes.length > 9 ? 136 : 172, ch = 86, ecart = 14;
  const parRangee = Math.max(1, Math.floor((W - 40) / (cw + ecart))), nRangees = Math.ceil(cartes.length / parRangee);
  for (let r = 0; r < nRangees; r++) {
    const rang = cartes.slice(r * parRangee, (r + 1) * parRangee);
    let xs = rang.map(c => c.gp.cx + c.gp.dx - cw / 2);
    for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + cw + ecart);
    const deb = xs[xs.length - 1] + cw - (W - 20);
    if (deb > 0) xs = xs.map(x => x - deb);
    for (let i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - cw - ecart);
    const dec = 20 - xs[0];
    if (dec > 0) xs = xs.map(x => x + dec);
    rang.forEach((c, i) => { c.x = xs[i]; c.rangee = r; });
  }

  // 3. trajets : quels intervalles chaque câble traverse (k = au-dessus du rack k ; nR + r = au-dessus de la rangée r)
  const voies = Array.from({ length: nR + Math.max(1, nRangees) }, () => ({ bas: [], direct: [], haut: [] }));
  const boutPort = (f, gp) => ({ x: gp.cx + gp.dx, gp, inter: gp.haut ? f.rang : f.rang + 1, haut: gp.haut });
  const trajets = [];
  const trajet = (A, B, o) => {
    const t = { A, B, o };
    if (B.carte && A.inter === B.inter && !A.haut) {       // carte juste en dessous : pas besoin du passe-câble
      if (Math.abs(A.x - B.x) > 1) voies[A.inter].direct.push(t);
      t.direct = true;
    } else for (const b of [A, B]) voies[b.inter][b.haut ? 'haut' : 'bas'].push(b);
    trajets.push(t);
  };
  for (const c of snap.cables) {
    const fa = geo.eq.get(c.a[0]), fb = geo.eq.get(c.b[0]), pa = fa && fa.ports.get(c.a[1]), pb = fb && fb.ports.get(c.b[1]);
    if (pa && pb) trajet(boutPort(fa, pa), boutPort(fb, pb), { coul: c.couleur || C_CABLE, sel: { type: 'cable', id: c.id }, cable: c, plugs: [pa, pb] });
  }
  for (const c of cartes) {
    trajet(boutPort(c.f, c.gp), { x: c.x + cw / 2, inter: nR + c.rangee, haut: true, carte: c }, { coul: COULEUR[c.a.type] || COULEUR.inconnu,
      sel: { type: 'app', mac: c.a.mac }, mac: c.a.mac, plugs: [c.gp], present: c.a.present !== false, auto: c.a.auto });
  }

  // 4. ordre des voies (celui qui évite les croisements), puis hauteurs
  let y = 4;
  geo.inter = voies.map((v, k) => {
    v.bas.sort((p, q) => q.x - p.x);
    v.haut.sort((p, q) => p.x - q.x);
    const gauche = v.direct.filter(t => t.B.x < t.A.x).sort((p, q) => p.A.x - q.A.x), droite = v.direct.filter(t => t.B.x >= t.A.x).sort((p, q) => q.A.x - p.A.x);
    const ordre = [...v.bas, ...gauche, ...droite, ...v.haut], hInter = hauteurIntervalle(ordre.length) + (k === nR ? 14 : 0);
    ordre.forEach((b, i) => { b.y = y + MARGE + i * VOIE; });
    const I = { y, h: hInter };
    y += hInter;
    if (k < nR) {
      const f = geo.eq.get(snap.equipements[k].id);
      f.y = y;
      f.g.style.transform = `translate(0px, ${y}px)`;
      for (const gp of f.ports.values()) { gp.ly = gp.y; gp.y += y; gp.cy += y; }
      y += f.h;
    } else if (k - nR < nRangees) {
      for (const c of cartes) if (c.rangee === k - nR) c.y = y;
      y += ch;
    }
    return I;
  });

  // 5. passe-câble : les trajets courts au plus près des racks
  const passants = trajets.filter(t => !t.direct).sort((p, q) => Math.abs(p.A.y - p.B.y) - Math.abs(q.A.y - q.B.y));
  const largeur = Math.max(54, 32 + passants.length * VOIE);
  passants.forEach((t, i) => { t.xg = X_GOULOTTE + 20 + i * VOIE; });
  if (nR) goulotte(gGoulotte, X_GOULOTTE, 4, largeur, y - 4);

  for (const e of snap.equipements) {
    const f = geo.eq.get(e.id);
    for (const p of e.ports) {
      const gp = f.ports.get(p.id);
      if (!gp) continue;
      gp.etat = { on: false, minuteur: 0 };
      const z = el('rect', { x: gp.x - 3, y: gp.y - 3, width: gp.w + 6, height: gp.h + 6, rx: 3, fill: 'transparent',
        class: 'zone', 'data-eq': e.id, 'data-port': p.id }, gZones);
      gp.zone = z; gp.titre = el('title', {}, z);
      z.addEventListener('pointerdown', ev => debutGlisser(ev, { genre: 'port', eq: e.id, port: p.id, x: gp.cx, y: gp.cy }));
    }
  }
  for (const t of trajets) {
    const { A, B } = t, yB = B.carte ? B.carte.y : B.gp.cy;
    const points = t.direct ? [[A.x, A.gp.cy], ...(t.y ? [[A.x, t.y], [B.x, t.y]] : []), [t.y ? B.x : A.x, yB]]
      : [[A.x, A.gp.cy], [A.x, A.y], [t.xg, A.y], [t.xg, B.y], [B.x, B.y], [B.x, yB]];
    ajouterLien(gCables, Object.assign(t.o, { d: coudes(points) }));
  }
  for (const c of cartes) { carte(gCartes, c, cw, ch); geo.cartes.set(c.a.mac, c); }
  svg.setAttribute('viewBox', `0 0 ${X_GOULOTTE + largeur + 6} ${Math.max(y + 12, 300)}`);
  S.geo = geo;
}

function goulotte(g, x, y, w, hh) {
  el('rect', { x, y, width: w, height: hh, rx: 5, fill: '#0d1218', stroke: '#27313c', 'stroke-width': 1.4 }, g);
  for (let v = y + 9; v < y + hh - 6; v += VOIE) for (const dx of [3, w - 12]) el('rect', { x: x + dx, y: v, width: 9, height: 4, rx: 1.5, fill: '#212a34' }, g);
}

/* ------------------------------------------------------------------ racks : bouton Éditer, déplacement à la souris */
function boutonEditer(g, e, f) {
  const [x, y] = e.style === 'cisco2960' ? [238, 28] : e.style === 'starlink' ? [400, 40] : [274, f.h - 35];
  const B = el('g', { class: 'b-editer', transform: `translate(${x},${y})` }, g);
  el('rect', { width: 64, height: 21, rx: 5 }, B);
  txt(B, 32, 14.5, 'Éditer', { 'font-size': 11.5, 'text-anchor': 'middle' });
  B.addEventListener('pointerdown', ev => ev.stopPropagation());
  B.addEventListener('click', () => {
    selectionner({ type: 'eq', id: e.id });
    const nom = document.querySelector('#p-contenu .p-grille input');
    if (nom) { nom.closest('.p-bloc').scrollIntoView({ block: 'nearest' }); nom.select(); }
  });
}
let clicRack = { id: null, t: 0 };
function debutRack(ev, id) {
  if (ev.button !== 0 || S.rack) return;
  ev.preventDefault();
  if (document.activeElement) document.activeElement.blur();
  const svg = document.getElementById('scene'), y0 = pointSvg(ev).y, p0 = [ev.clientX, ev.clientY], geo = S.geo;
  const depart = S.snap.equipements.map(e => e.id), f = geo.eq.get(id);
  let ordre = depart.slice(), actif = false;
  const placer = (v, y) => { v.g.style.transform = `translate(0px, ${y}px)`; };
  // positions des emplacements pour un ordre donné
  const cases = o => { let y = geo.eq.get(depart[0]).y; return new Map(o.map((k, i) => { const r = [k, y]; y += geo.eq.get(k).h + (geo.inter[i + 1] ? geo.inter[i + 1].h : 26); return r; })); };
  const bouge = e => {
    if (!actif) {
      if (S.demo || depart.length < 2 || Math.hypot(e.clientX - p0[0], e.clientY - p0[1]) < 6) return;
      actif = true; S.rack = id;
      svg.classList.add('range'); f.g.classList.add('tenu');
      f.g.parentNode.appendChild(f.g);
    }
    const y = f.y + pointSvg(e).y - y0, c = cases(ordre), milieu = y + f.h / 2;
    placer(f, y);
    const autres = ordre.filter(k => k !== id);
    const avant = autres.filter(k => c.get(k) + geo.eq.get(k).h / 2 < milieu).length;
    const nouveau = [...autres.slice(0, avant), id, ...autres.slice(avant)];
    if (nouveau.join() !== ordre.join()) {
      ordre = nouveau;
      for (const [k, v] of cases(ordre)) if (k !== id) placer(geo.eq.get(k), v);
    }
  };
  const fin = async e => {
    window.removeEventListener('pointermove', bouge);
    window.removeEventListener('pointerup', fin);
    window.removeEventListener('pointercancel', fin);
    if (!actif) {
      if (e.type === 'pointercancel') return;
      const double = clicRack.id === id && performance.now() - clicRack.t < 400;
      clicRack = { id, t: performance.now() };
      const eq = eqDe(id);
      if (double && eq && eq.style === 'cisco2960') ouvrirReglages('apercu'); else selectionner({ type: 'eq', id });
      return;
    }
    if (e.type === 'pointercancel') ordre = depart;
    f.g.classList.remove('tenu');
    placer(f, cases(ordre).get(id));                       // le rack s'enclenche dans son emplacement
    await new Promise(ok => setTimeout(ok, 170));
    S.rack = null;
    if (ordre.join() !== depart.join()) {
      S.ordre = { ids: ordre, fin: Date.now() + 5000 };    // garde l'ordre voulu le temps que le serveur le renvoie
      const r = await posterOrdre(ordre);
      if (r.erreur) { S.ordre = null; alert(r.erreur); }
    }
    S.sig = '';
    appliquerOrdre(S.snap);
    majScene(S.snap);
    if (S.onglet === 'reseau') rendrePanneau();
  };
  window.addEventListener('pointermove', bouge);
  window.addEventListener('pointerup', fin);
  window.addEventListener('pointercancel', fin);
}
async function posterOrdre(ids) {
  try { return await poster('/api/equipement', { action: 'ordonner', ordre: ids }); }
  catch { return { erreur: 'le serveur ne répond pas : l\'ordre des racks n\'est pas enregistré' }; }
}
function appliquerOrdre(snap) {
  const o = S.ordre;
  if (!o) return;
  if (Date.now() > o.fin || snap.equipements.map(e => e.id).join() === o.ids.join()) { if (Date.now() > o.fin) S.ordre = null; return; }
  const rang = e => { const i = o.ids.indexOf(e.id); return i < 0 ? 99 : i; };
  snap.equipements.sort((a, b) => rang(a) - rang(b));
}

function tampon(g, k, etat) {
  const lib = { 'hors ligne': 'HORS LIGNE', 'snmp absent': 'SNMP NON CONFIGURÉ', 'snmp muet': 'SNMP MUET' }[etat] || etat.toUpperCase();
  const coul = etat === 'snmp absent' ? '#ffc04d' : '#ff5a5a';
  const cx = k.x + k.w * 0.55, cy = k.y + k.h / 2;
  const G = el('g', { transform: `rotate(-3 ${cx} ${cy})`, 'pointer-events': 'none' }, g);
  const lw = lib.length * 24 + 50;
  el('rect', { x: cx - lw / 2, y: cy - 24, width: lw, height: 48, rx: 7, fill: '#0a0e13', 'fill-opacity': .65, stroke: coul, 'stroke-width': 3 }, G);
  txt(G, cx, cy + 11, lib, { fill: coul, 'font-size': 30, 'font-weight': 900, 'letter-spacing': 5, 'text-anchor': 'middle' });
}

function ajouterLien(gCables, o) {
  const present = o.present !== false;
  for (const pg of o.plugs) {   // fiche RJ45 enfichée dans la prise
    el('rect', { x: pg.x + 4, y: pg.ly + 3, width: pg.w - 8, height: pg.h - 6, rx: 2, fill: o.coul, opacity: present ? .85 : .35, 'pointer-events': 'none' }, pg.g);
    el('rect', { x: pg.x + 9, y: pg.ly + 6, width: pg.w - 18, height: pg.h - 12, rx: 1, fill: '#000', opacity: .25, 'pointer-events': 'none' }, pg.g);
  }
  el('path', { d: o.d, fill: 'none', stroke: '#000', 'stroke-width': 6, opacity: .45, 'stroke-linecap': 'round', 'pointer-events': 'none' }, gCables);
  const path = el('path', { d: o.d, fill: 'none', stroke: o.coul, 'stroke-width': 3.4, opacity: present ? .55 : .2, 'pointer-events': 'none',
    'stroke-linecap': 'round', 'stroke-dasharray': present ? (o.auto ? '2 6' : '') : '6 6' }, gCables);
  const zone = el('path', { d: o.d, fill: 'none', stroke: 'transparent', 'stroke-width': VOIE, class: 'prise-cable' }, gCables);
  zone.addEventListener('click', () => selectionner(o.sel));
  const L = Object.assign(o, { path, pts: echantillonner(path, 240), long: Math.min(2.6, Math.max(1, path.getTotalLength() / 550)), accV: Math.random(), accD: Math.random(), present });
  S.liens.push(L);
  return L;
}

function carte(g, c, cw, ch) {
  const a = c.a, present = a.present !== false, couleur = COULEUR[a.type] || COULEUR.inconnu;
  const G = el('g', { class: 'carte' + (S.sel && S.sel.type === 'app' && S.sel.mac === a.mac ? ' sel' : ''), transform: `translate(${c.x},${c.y})` }, g);
  el('rect', { class: 'fond', width: cw, height: ch, rx: 12, fill: 'url(#g-carte)', stroke: couleur,
    'stroke-opacity': present ? .85 : .3, 'stroke-width': 1.4, 'stroke-dasharray': present ? '' : '5 4' }, G);
  el('rect', { x: cw / 2 - 10, y: -3, width: 20, height: 6, rx: 2, fill: couleur, opacity: present ? 1 : .4 }, G);
  const big = cw > 150;
  icone(G, a.type, 10, big ? 14 : 8, present ? couleur : '#4b5563').setAttribute('transform', `translate(10,${big ? 14 : 8}) scale(${big ? 1 : .8})`);
  const tx = big ? 54 : 44;
  txt(G, tx, 26, coupe(a.nom, big ? 16 : 11), { fill: present ? '#e8eef4' : '#7b8794', 'font-size': 13.5, 'font-weight': 650 });
  txt(G, tx, 43, coupe(a.ip || (a.manuel ? 'ajouté à la main' : a.mac), big ? 20 : 13), { fill: '#7c8a99', 'font-size': 11 });
  const tv = txt(G, 12, 66, '', { fill: C_VERS, 'font-size': 12, 'font-weight': 600 });
  const td = txt(G, cw / 2 + 4, 66, '', { fill: C_DEPUIS, 'font-size': 12, 'font-weight': 600 });
  const tn = txt(G, 12, 66, '', { fill: '#5f6c7a', 'font-size': 11, 'font-style': 'italic' });
  txt(G, cw - 10, 79, (a.auto ? 'détecté · ' : '') + libellePort(eqDe(a.branche[0]), a.branche[1]), { fill: '#4f5b68', 'font-size': 9.5, 'text-anchor': 'end' });
  G.addEventListener('pointerdown', ev => debutGlisser(ev, { genre: 'carte', mac: a.mac, x: c.x + cw / 2, y: c.y }));
  c.G = G; c.tv = tv; c.td = td; c.tn = tn;
}

function echantillonner(path, n) {
  const L = path.getTotalLength(), pts = [];
  for (let i = 0; i <= n; i++) { const p = path.getPointAtLength(L * i / n); pts.push([p.x, p.y]); }
  return pts;
}
function pointSur(pts, f) {
  const k = Math.max(0, Math.min(1, f)) * (pts.length - 1), i = Math.floor(k), r = k - i;
  const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)];
  return [a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r];
}

/* ------------------------------------------------------------------ glisser pour câbler */
function pointSvg(ev) {
  const svg = document.getElementById('scene'), pt = svg.createSVGPoint();
  pt.x = ev.clientX; pt.y = ev.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}
function cibleSous(ev) {
  const e = document.elementFromPoint(ev.clientX, ev.clientY);
  if (!e) return null;
  if (e.classList && e.classList.contains('zone')) return { genre: 'port', eq: e.dataset.eq, port: e.dataset.port, el: e };
  const c = e.closest && e.closest('.carte');
  if (c) for (const [mac, k] of S.geo.cartes) if (k.G === c) return { genre: 'carte', mac, el: c };
  return null;
}
function debutGlisser(ev, src) {
  if (ev.button !== 0) return;
  ev.preventDefault();
  const p0 = { x: ev.clientX, y: ev.clientY };
  S.drag = { src, actif: false, ligne: null, survol: null };
  const bouge = e => {
    const D = S.drag; if (!D) return;
    if (!D.actif && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) > 6) {
      if (S.demo) return;
      D.actif = true;
      D.ligne = el('path', { fill: 'none', stroke: '#fff', 'stroke-width': 3, 'stroke-dasharray': '7 5', opacity: .9 }, S.gTemp);
      document.body.classList.add('cablage');
    }
    if (!D.actif) return;
    const q = pointSvg(e), m = (src.y + q.y) / 2;
    D.ligne.setAttribute('d', coudes([[src.x, src.y], [src.x, m], [q.x, m], [q.x, q.y]]));
    const c = cibleSous(e);
    if (D.survol && D.survol.el) D.survol.el.classList.remove('survol');
    D.survol = c && !(c.genre === 'carte' && src.genre === 'carte') ? c : null;
    if (D.survol) D.survol.el.classList.add('survol');
  };
  const fin = async () => {
    window.removeEventListener('pointermove', bouge);
    window.removeEventListener('pointerup', fin);
    const D = S.drag; S.drag = null;
    document.body.classList.remove('cablage');
    if (D && D.ligne) D.ligne.remove();
    if (D && D.survol && D.survol.el) D.survol.el.classList.remove('survol');
    if (!D || !D.actif) {   // simple clic : sélection
      selectionner(src.genre === 'port' ? { type: 'port', eq: src.eq, port: src.port } : { type: 'app', mac: src.mac });
      return;
    }
    const c = D.survol;
    if (!c) return;
    if (src.genre === 'port' && c.genre === 'port' && !(c.eq === src.eq && c.port === src.port)) {
      const r = await posterRemplacer('/api/cable', { action: 'creer', a: [src.eq, src.port], b: [c.eq, c.port] });
      if (r.ok) selectionner({ type: 'cable', id: r.id });
    } else if (src.genre === 'port' && c.genre === 'carte') {
      await posterRemplacer('/api/appareil', { mac: c.mac, branche: [src.eq, src.port] });
    } else if (src.genre === 'carte' && c.genre === 'port') {
      await posterRemplacer('/api/appareil', { mac: src.mac, branche: [c.eq, c.port] });
    }
  };
  window.addEventListener('pointermove', bouge);
  window.addEventListener('pointerup', fin);
}

/* ------------------------------------------------------------------ mise à jour chaque seconde */
function majScene(snap) {
  if (S.rack) return;          // un rack est en main : on ne redessine rien sous la souris
  const sig = signature(snap);
  if (sig !== S.sig) { S.sig = sig; construireScene(snap); }
  const geo = S.geo;
  for (const e of snap.equipements) {
    const f = geo.eq.get(e.id);
    if (!f) continue;
    for (const p of e.ports) {
      const gp = f.ports.get(p.id);
      if (!gp || !gp.etat) continue;
      gp.etat.lien = !!p.lien;
      gp.etat.act = Math.max(p.vers || 0, p.depuis || 0);
      const qui = p.cable ? 'câble → ' + nomPort(p.cable.vers) : p.appareils.map(m => snap.appareils[m]?.nom || m).join(', ')
        || (p.plusieurs ? p.plusieurs + ' appareils' : 'libre');
      gp.titre.textContent = `${libellePort(e, p.id)} : ${qui}\n` + (p.lien == null ? 'état inconnu' : p.lien ? 'lien actif' : 'pas de lien')
        + (p.vers != null ? `\n↓ ${debit(p.vers)}   ↑ ${debit(p.depuis)}` : '') + '\n(glisser vers une autre prise pour câbler)';
      gp.zone.classList.toggle('sel', !!(S.sel && S.sel.type === 'port' && S.sel.eq === e.id && S.sel.port === p.id));
    }
    if (f.leds && f.leds.SYST) {
      const vivant = e.etat === 'en ligne' || e.etat === 'snmp absent' || e.etat === 'snmp muet';
      f.leds.SYST.setAttribute('fill', vivant ? C_VERT : C_LED_OFF);
      f.leds.SYST.setAttribute('filter', vivant ? 'url(#f-lueur)' : '');
      if (f.leds.STAT) f.leds.STAT.setAttribute('fill', vivant ? C_VERT : C_LED_OFF);
    }
    if (f.starlink) {
      const n = snap.internet || {}, ok = n.etat === 'en ligne', k = f.starlink;
      k.pastille.setAttribute('fill', ok ? '#3ecf5a' : '#e5484d');
      k.statut.textContent = ok ? `En ligne · pertes ${(100 * (n.pertes || 0)).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %` : (n.etat === 'muette' ? 'Antenne muette' : 'Hors ligne');
      if (k.lcd) k.lcd(n, ok);
    }
  }
  for (const L of S.liens) {
    if (L.cable) { const c = snap.cables.find(x => x.id === L.cable.id) || {}; L.vers = c.ab; L.depuis = c.ba; }
    else { const a = snap.appareils[L.mac] || {}; L.vers = a.present === false ? null : a.vers; L.depuis = a.present === false ? null : a.depuis; }
    const act = Math.max(L.vers || 0, L.depuis || 0);
    const sel = S.sel && ((L.sel.type === 'cable' && S.sel.type === 'cable' && S.sel.id === L.sel.id) || (L.sel.type === 'app' && S.sel.type === 'app' && S.sel.mac === L.mac));
    L.path.setAttribute('opacity', !L.present ? .2 : sel ? 1 : act > 0 ? Math.min(.95, .5 + .07 * Math.log10(1 + act / 1e3)) : .5);
    L.path.setAttribute('stroke-width', sel ? 5.5 : 3.4);
  }
  for (const [mac, c] of geo.cartes) {
    const a = snap.appareils[mac] || {};
    const mes = a.vers != null, abs = a.present === false;
    c.tn.textContent = abs ? 'absent' + (a.vu ? ' depuis ' + heure(a.vu) : '') : (mes ? '' : 'trafic non mesuré');
    c.tv.textContent = mes && !abs ? '↓ ' + debit(a.vers) : '';
    c.td.textContent = mes && !abs ? '↑ ' + debit(a.depuis) : '';
  }
}

/* ------------------------------------------------------------------ animation */
function frequence(r) { return r > 0 ? Math.min(14, Math.max(1.5, 1.5 + 2.2 * Math.log10(Math.max(1, r / 1e3)))) : 0; }
function cadence(r) { return r > 0 ? Math.min(12, Math.max(0.35, 1.5 * Math.log10(Math.max(1, r / 150)))) : 0; }
let tPrec = performance.now();
function boucle(t) {
  const dt = Math.min(0.1, (t - tPrec) / 1000);
  tPrec = t;
  if (S.geo && !S.rack) {
    for (const f of S.geo.eq.values()) for (const gp of f.ports.values()) {
      const e = gp.etat;
      if (!e) continue;
      let allume;
      if (!e.lien) allume = false;
      else if (e.act > 0) {
        e.minuteur -= dt;
        if (e.minuteur <= 0) { e.on = !e.on; e.minuteur = (0.5 / frequence(e.act)) * (0.55 + 0.9 * Math.random()); }
        allume = e.on;
      } else allume = true;
      if (allume !== e.affiche) {
        e.affiche = allume;
        gp.led.setAttribute('fill', allume ? C_VERT : (e.lien ? '#1d4a2b' : C_LED_OFF));
        gp.led.setAttribute('filter', allume ? 'url(#f-lueur)' : '');
      }
    }
    for (const L of S.liens) {
      if (!L.present) continue;
      L.accV += cadence(L.vers || 0) * dt;
      L.accD += cadence(L.depuis || 0) * dt;
      while (L.accV >= 1) { L.accV -= 1; lancer(L, true); }
      while (L.accD >= 1) { L.accD -= 1; lancer(L, false); }
    }
    const vivantes = [];
    for (const p of S.particules) {
      p.f += dt / p.duree;
      if (p.f >= 1) { p.e.setAttribute('r', 0); S.pool.push(p.e); continue; }
      const [x, y] = pointSur(p.L.pts, p.vers ? p.f : 1 - p.f);
      p.e.setAttribute('cx', x.toFixed(1)); p.e.setAttribute('cy', y.toFixed(1));
      vivantes.push(p);
    }
    S.particules = vivantes;
  }
  requestAnimationFrame(boucle);
}
function lancer(L, vers) {
  if (S.particules.length > 700) return;
  const r = vers ? L.vers : L.depuis;
  const e = S.pool.pop() || el('circle', {}, S.gPaquets);
  e.setAttribute('r', Math.min(5, 2 + 0.55 * Math.log10(Math.max(1, r / 1e3))).toFixed(1));
  e.setAttribute('fill', vers ? C_VERS : C_DEPUIS);
  const duree = Math.max(0.6, 1.5 - 0.09 * Math.log10(Math.max(1, r))) * (0.9 + 0.2 * Math.random()) * L.long;
  S.particules.push({ e, L, vers, f: 0, duree });
}

/* ------------------------------------------------------------------ graphes */
function graphe(cv, pts, fenetre, mini) {
  const dpr = window.devicePixelRatio || 1, Wc = cv.clientWidth, Hc = cv.clientHeight;
  if (!Wc) return;
  if (cv.width !== Math.round(Wc * dpr) || cv.height !== Math.round(Hc * dpr)) { cv.width = Math.round(Wc * dpr); cv.height = Math.round(Hc * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, Wc, Hc);
  const maintenant = pts.length ? pts[pts.length - 1][0] : Date.now() / 1000;
  const vis = pts.filter(p => p[0] >= maintenant - fenetre);
  let max = 0;
  for (const p of vis) max = Math.max(max, p[1] || 0, p[2] || 0);
  let echelle = 1e3;
  if (max > 0) { const m = max * 1.15, p = Math.pow(10, Math.floor(Math.log10(m))); echelle = [1, 2, 5, 10].map(k => k * p).find(x => x >= m); }
  const mg = 6, bas = Hc - (mini ? 3 : 16), hautY = 6, gauche = 6;
  const X = t => gauche + (Wc - gauche - mg) * (1 - (maintenant - t) / fenetre);
  const Y = v => bas - (bas - hautY) * (v / echelle);
  if (!mini) {
    g.strokeStyle = '#1b2633'; g.lineWidth = 1; g.fillStyle = '#5c6977'; g.font = '10.5px system-ui';
    for (let i = 1; i <= 2; i++) { const y = Y(echelle * i / 2); g.beginPath(); g.moveTo(gauche, y); g.lineTo(Wc - mg, y); g.stroke(); g.fillText(debit(echelle * i / 2), gauche + 3, y + 11); }
    for (let m = 5; m < fenetre / 60; m += 5) { const x = X(maintenant - m * 60); g.fillText(`-${m} min`, x - 16, Hc - 3); }
  }
  const serie = (i, coul, remplir) => {
    g.beginPath(); let debut = null, dernier = null;
    for (const p of vis) {
      if (p[i] == null) continue;
      const x = X(p[0]), y = Y(p[i]);
      if (debut === null) { g.moveTo(x, y); debut = x; } else g.lineTo(x, y);
      dernier = x;
    }
    if (debut === null) return;
    g.strokeStyle = coul; g.lineWidth = 1.6; g.stroke();
    if (remplir) {
      g.lineTo(dernier, bas); g.lineTo(debut, bas); g.closePath();
      const gr = g.createLinearGradient(0, hautY, 0, bas); gr.addColorStop(0, coul + '66'); gr.addColorStop(1, coul + '05');
      g.fillStyle = gr; g.fill();
    }
  };
  serie(1, C_VERS, true); serie(2, C_DEPUIS, false);
  if (!vis.some(p => p[1] != null)) { g.fillStyle = '#4b5763'; g.font = '12px system-ui'; g.textAlign = 'center'; g.fillText('pas de mesure', Wc / 2, Hc / 2 + 4); g.textAlign = 'left'; }
}

/* ------------------------------------------------------------------ sélection et panneau */
function cleSel(sel) {
  if (!sel) return null;
  return { eq: `eq/${sel.id}`, port: `eq/${sel.eq}/${sel.port}`, cable: `cable/${sel.id}`, app: `app/${sel.mac}` }[sel.type] || null;
}
async function selectionner(sel) {
  S.sel = sel;
  S.selCle = sel ? JSON.stringify(sel) : null;
  S.selPts = [];
  if (sel) S.onglet = 'proprietes';
  rendrePanneau();
  if (S.snap) majScene(S.snap);
  const cle = cleSel(sel);
  if (cle) { const pts = await historique(cle); if (S.sel === sel) S.selPts = pts.concat(S.selPts); }
}
function fermer() { selectionner(null); }

function rendrePanneau() {
  for (const b of document.querySelectorAll('#p-onglets button')) b.classList.toggle('actif', b.dataset.onglet === S.onglet);
  const box = document.getElementById('p-contenu');
  S.live = null;
  if (!S.snap) { box.replaceChildren(h('div', { class: 'p-vide' }, 'connexion au mini-PC…')); return; }
  if (S.onglet === 'reseau') panneauReseau(box);
  else if (S.onglet === 'internet') panneauInternet(box);
  else panneauProprietes(box);
  if (S.live) S.live();
}

function pastilleEtat(etat) {
  const c = { 'en ligne': 'ok', 'présent': 'ok', 'hors ligne': 'ko', 'snmp muet': 'ko', absent: 'ko', 'snmp absent': 'mi' }[etat] || 'nu';
  return h('i', { class: 'pt-etat ' + c, title: etat });
}
function panneauReseau(box) {
  const snap = S.snap;
  const eqs = snap.equipements.map((e, i) => h('div', { class: 'p-item' + (S.sel && S.sel.type === 'eq' && S.sel.id === e.id ? ' sel' : ''), onclick: () => selectionner({ type: 'eq', id: e.id }) },
    pastilleEtat(e.etat), h('div', { class: 'p-item-txt' }, h('b', null, e.nom), h('small', null, `${NOM_GENRE[e.genre] || e.genre} · ${e.ports.length} ports · ${e.actifs} actifs`)),
    h('div', { class: 'p-mini' },
      h('button', { title: 'Monter dans la baie', disabled: i === 0 ? '' : null, onclick: ev => { ev.stopPropagation(); poster('/api/equipement', { action: 'monter', id: e.id }); } }, '▲'),
      h('button', { title: 'Descendre dans la baie', disabled: i === snap.equipements.length - 1 ? '' : null, onclick: ev => { ev.stopPropagation(); poster('/api/equipement', { action: 'descendre', id: e.id }); } }, '▼'))));
  const apps = Object.values(snap.appareils).sort((a, b) => ((b.present !== false) - (a.present !== false)) || a.nom.localeCompare(b.nom));
  const ligneApp = a => h('div', { class: 'p-item' + (S.sel && S.sel.type === 'app' && S.sel.mac === a.mac ? ' sel' : ''), onclick: () => selectionner({ type: 'app', mac: a.mac }) },
    h('i', { class: 'pt-type', style: `background:${COULEUR[a.type] || COULEUR.inconnu};opacity:${a.present === false ? .35 : 1}` }),
    h('div', { class: 'p-item-txt' }, h('b', null, a.nom), h('small', null, a.branche ? (a.auto ? 'détecté sur ' : '') + nomPort(a.branche) : (a.ip || a.mac))));
  const places = apps.filter(a => a.branche), libres = apps.filter(a => !a.branche && (a.present !== false || a.connu));
  box.replaceChildren(
    h('div', { class: 'p-section' }, h('div', { class: 'p-titre' }, 'Équipements (baie)', h('button', { onclick: () => selectionner({ type: 'nouvel-eq' }) }, '+ Ajouter')), h('div', { class: 'p-liste' }, eqs)),
    h('div', { class: 'p-section p-grandit' }, h('div', { class: 'p-titre' }, 'Appareils', h('button', { onclick: () => selectionner({ type: 'nouvel-app' }) }, '+ Ajouter')),
      h('div', { class: 'p-liste' }, places.length ? h('div', { class: 'p-sous' }, 'Branchés') : null, places.map(ligneApp),
        libres.length ? h('div', { class: 'p-sous' }, 'Pas encore placés (clique, puis « Branché sur »)') : null, libres.map(ligneApp))));
  S.sigListe = sigListe(snap);
}
function sigListe(snap) {
  return JSON.stringify([snap.equipements.map(e => [e.id, e.nom, e.etat, e.actifs, e.genre, e.ports.length]),
    Object.values(snap.appareils).map(a => [a.mac, a.nom, a.present, a.branche, a.type, a.ip])]);
}

/* -- formulaires */
function champ(lib, ctrl, large) { return h('label', { class: 'p-champ' + (large ? ' large' : '') }, h('span', null, lib), ctrl); }
function choix(options, val) {
  const s = h('select', null, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = val == null ? '' : String(val);
  return s;
}
function liveTrafic(getter) {
  const v = h('b', { class: 'v' }, '—'), d = h('b', { class: 'd' }, '—'), cv = h('canvas', { class: 'p-graphe' });
  const bloc = h('div', null, h('div', { class: 'p-chiffres' }, h('div', null, h('small', null, '↓ sortant'), v), h('div', null, h('small', null, '↑ entrant'), d)), cv);
  return { bloc, maj: () => { const [a, b] = getter(); v.textContent = debit(a); d.textContent = debit(b); graphe(cv, S.selPts, 900, false); } };
}
function messageur() { const m = h('div', { class: 'p-msg' }); return { el: m, ok: t => { m.className = 'p-msg ok'; m.textContent = t; }, ko: t => { m.className = 'p-msg ko'; m.textContent = t; } }; }

function panneauProprietes(box) {
  const sel = S.sel, snap = S.snap;
  if (!sel) { box.replaceChildren(h('div', { class: 'p-vide' }, 'Clique sur un équipement, une prise, un câble ou un appareil pour voir et changer ses propriétés.')); return; }
  const f = { eq: propEq, port: propPort, cable: propCable, app: propApp, 'nouvel-eq': propNouvelEq, 'nouvel-app': propNouvelApp }[sel.type];
  box.replaceChildren(...(f ? f(sel, snap) : []).filter(Boolean));
}

function formEq(e) {
  const c = {
    nom: h('input', { value: e ? e.nom : '', maxlength: 40, placeholder: 'ex. Switch bureau' }),
    genre: choix(Object.entries(NOM_GENRE), e ? e.genre : 'switch'),
    style: choix(Object.entries(NOM_STYLE), e ? e.style : 'generique'),
    modele: h('input', { value: e ? e.modele || '' : '', maxlength: 40, placeholder: 'ex. TL-SG108' }),
    ports: h('input', { type: 'number', min: 1, max: 52, value: e ? e.ports.length : 8 }),
    vitesse: choix([['100', '10/100 Mb/s'], ['1000', 'Gigabit']], e ? e.vitesse_ports : 1000),
    gere: h('input', { type: 'checkbox' }),
    hote: h('input', { value: e && e.snmp_hote || '', placeholder: 'adresse IP (ex. 192.168.1.2)' }),
    comm: h('input', { type: 'password', placeholder: e && e.gere ? 'inchangée' : 'communauté (lecture seule)', autocomplete: 'off' }),
    mac: choix([['', '— aucune —'], ...Object.values(S.snap.appareils).filter(a => !a.manuel).map(a => [a.mac, `${a.nom} (${a.mac})`]),
      ...(e && e.mac && !S.snap.appareils[e.mac] ? [[e.mac, e.mac]] : [])], e ? e.mac || '' : ''),
  };
  c.gere.checked = !!(e && e.gere);
  const ports48 = [...Array(48).keys()].map(i => 'Fa0/' + (i + 1)).concat('Gi0/1', 'Gi0/2');
  c.admin = choix(ports48.map(p => [p, p]), e && e.port_admin || 'Fa0/48');
  const zAdmin = champ('Port du tableau (verrouillé)', c.admin);
  const zPorts = champ('Nombre de ports', c.ports), zSnmp = [champ('Adresse SNMP', c.hote), champ('Communauté SNMP', c.comm)];
  const maj = () => { zPorts.hidden = c.style.value === 'cisco2960'; zAdmin.hidden = !zPorts.hidden; zSnmp.forEach(z => { z.hidden = !c.gere.checked; }); };
  c.style.addEventListener('change', maj); c.gere.addEventListener('change', maj); maj();
  const corps = () => {
    const o = { nom: c.nom.value, genre: c.genre.value, style: c.style.value, modele: c.modele.value, vitesse: +c.vitesse.value,
      gere: c.gere.checked, mac: c.mac.value || null };
    if (c.style.value !== 'cisco2960') o.ports = +c.ports.value; else o.port_admin = c.admin.value;
    if (c.gere.checked) o.snmp = { hote: c.hote.value, communaute: c.comm.value };
    return o;
  };
  const champs = h('div', { class: 'p-grille' }, champ('Nom', c.nom, true), champ('Type', c.genre), champ('Façade', c.style),
    champ('Modèle', c.modele), zPorts, zAdmin, champ('Vitesse des ports', c.vitesse),
    h('label', { class: 'p-case large' }, c.gere, 'Administrable (lecture SNMP : ports, débits, appareils)'), ...zSnmp,
    champ('Adresse MAC (présence sur le réseau)', c.mac, true));
  return { champs, corps };
}

function propNouvelEq() {
  const F = formEq(null), msg = messageur();
  return [h('h2', null, 'Ajouter un équipement'), h('p', { class: 'p-note' }, 'Il apparaît comme une façade de rack dans la baie. Glisse ensuite ses prises vers les autres pour le câbler.'),
    F.champs, h('div', { class: 'p-actions' }, h('button', { class: 'principal', onclick: async () => {
      const r = await poster('/api/equipement', Object.assign({ action: 'creer' }, F.corps()));
      if (r.ok) selectionner({ type: 'eq', id: r.id }); else msg.ko(r.erreur);
    } }, 'Ajouter à la baie'), h('button', { onclick: () => selectionner(null) }, 'Annuler')), msg.el];
}

function propEq(sel) {
  const e = eqDe(sel.id);
  if (!e) return [h('div', { class: 'p-vide' }, 'équipement retiré')];
  const e2 = () => eqDe(sel.id) || e;
  const F = formEq(e), msg = messageur(), T = liveTrafic(() => [e2().total.vers, e2().total.depuis]);
  const etat = h('span'), detail = h('div', { class: 'p-note' });
  S.live = () => { const x = e2(); etat.replaceChildren(pastilleEtat(x.etat), ' ' + x.etat); detail.textContent = x.detail + ` · ${x.actifs} lien(s) actif(s)`; T.maj(); };
  const fiche = e.style === 'cisco2960' ? h('button', { class: 'principal large', onclick: () => ouvrirReglages('apercu') }, 'Ouvrir la fiche du switch') : null;
  return [h('h2', null, e.nom), h('div', { class: 'p-sous-titre' }, etat), detail, fiche,
    fiche ? h('p', { class: 'p-note' }, 'Console série, appareils connectés, statistiques, ports, VLAN, configuration et journal.') : null, T.bloc,
    h('div', { class: 'p-bloc' }, h('h3', null, 'Propriétés'), F.champs,
      h('div', { class: 'p-actions' },
        h('button', { class: 'principal', onclick: async () => { const r = await poster('/api/equipement', Object.assign({ action: 'modifier', id: e.id }, F.corps())); r.ok ? msg.ok('enregistré ✓') : msg.ko(r.erreur); } }, 'Enregistrer'),
        h('button', { class: 'danger', onclick: async () => {
          if (!confirm(`Retirer « ${e.nom} » de la baie ? Ses câbles et branchements seront enlevés.`)) return;
          const r = await poster('/api/equipement', { action: 'supprimer', id: e.id }); if (r.ok) selectionner(null); else msg.ko(r.erreur);
        } }, 'Retirer de la baie')), msg.el)];
}

function selectPort(valeur, exclu) {
  const opts = [['', '— aucune prise —']];
  for (const e of S.snap.equipements) for (const p of e.ports) {
    if (exclu && exclu[0] === e.id && exclu[1] === p.id) continue;
    const occ = p.cable ? ' (câble)' : p.appareils.length ? ' (' + (S.snap.appareils[p.appareils[0]]?.nom || 'occupé') + ')' : '';
    opts.push([e.id + '|' + p.id, `${e.nom} · ${libellePort(e, p.id)}${occ}`]);
  }
  return choix(opts, valeur ? valeur.join('|') : '');
}

function propPort(sel, snap) {
  const e = eqDe(sel.eq), p = portDe(sel.eq, sel.port);
  if (!p) return [h('div', { class: 'p-vide' }, 'prise introuvable')];
  const p2 = () => portDe(sel.eq, sel.port) || p;
  const T = liveTrafic(() => [p2().vers, p2().depuis]);
  const infos = h('table', { class: 'infos' });
  S.live = () => {
    const x = p2();
    infos.replaceChildren(...[['État', x.lien == null ? 'inconnu' : x.lien ? 'lien actif' : 'pas de lien'], ['Vitesse', x.vitesse ? x.vitesse + ' Mb/s' : '—'],
      x.alias ? ['Description (switch)', x.alias] : null, x.macs.length ? ['MAC vues', x.macs.join('\n')] : null].filter(Boolean)
      .map(([a, b]) => h('tr', null, h('td', null, a), h('td', { style: 'white-space:pre-line' }, b))));
    T.maj();
  };
  const lien = (txtLien, s) => h('a', { href: '#', onclick: ev => { ev.preventDefault(); selectionner(s); } }, txtLien);
  const blocs = [];
  if (p.cable) {
    blocs.push(h('div', { class: 'p-bloc' }, h('h3', null, 'Câble'), h('p', null, 'Relié à ', lien(nomPort(p.cable.vers), { type: 'port', eq: p.cable.vers[0], port: p.cable.vers[1] })),
      h('div', { class: 'p-actions' }, h('button', { onclick: () => selectionner({ type: 'cable', id: p.cable.id }) }, 'Voir le câble'),
        h('button', { class: 'danger', onclick: () => poster('/api/cable', { action: 'supprimer', id: p.cable.id }) }, 'Débrancher'))));
  }
  for (const m of p.appareils) {
    const a = snap.appareils[m];
    if (!a) continue;
    blocs.push(h('div', { class: 'p-bloc' }, h('h3', null, a.auto ? 'Appareil détecté' : 'Appareil branché'),
      h('p', null, lien(a.nom, { type: 'app', mac: m }), ' · ', a.ip || a.mac),
      a.auto ? h('p', { class: 'p-note' }, 'Placé tout seul d\'après les adresses MAC vues par le switch.') :
        h('div', { class: 'p-actions' }, h('button', { class: 'danger', onclick: () => poster('/api/appareil', { mac: m, branche: null }) }, 'Débrancher'))));
  }
  if (!p.cable) {
    const choixApp = choix([['', '— choisir un appareil —'], ...Object.values(snap.appareils).sort((a, b) => a.nom.localeCompare(b.nom))
      .map(a => [a.mac, a.nom + (a.branche ? ' (sur ' + nomPort(a.branche) + ')' : '')])], '');
    const choixPort = selectPort(null, [sel.eq, sel.port]);
    blocs.push(h('div', { class: 'p-bloc' }, h('h3', null, 'Brancher'),
      champ('Un appareil (carte en bas)', h('div', { class: 'p-ligne' }, choixApp, h('button', { onclick: async () => {
        if (choixApp.value) await posterRemplacer('/api/appareil', { mac: choixApp.value, branche: [sel.eq, sel.port] });
      } }, 'Brancher')), true),
      champ('Un câble vers une autre prise', h('div', { class: 'p-ligne' }, choixPort, h('button', { onclick: async () => {
        if (!choixPort.value) return; const [eq2, pid2] = choixPort.value.split('|');
        const r = await posterRemplacer('/api/cable', { action: 'creer', a: [sel.eq, sel.port], b: [eq2, pid2] }); if (r.ok) selectionner({ type: 'cable', id: r.id });
      } }, 'Relier')), true),
      h('p', { class: 'p-note' }, 'Plus rapide : glisse la prise vers une autre prise, ou vers une carte.')));
  }
  const fiche = e.style === 'cisco2960' ? h('button', { class: 'principal large', onclick: () => ouvrirReglages('ports', p.id) }, 'Régler ce port sur le switch') : null;
  return [h('h2', null, libellePort(e, p.id)), h('div', { class: 'p-sous-titre' }, lien(e.nom, { type: 'eq', id: e.id })), fiche, T.bloc, infos, ...blocs];
}

function propCable(sel, snap) {
  const c = snap.cables.find(x => x.id === sel.id);
  if (!c) return [h('div', { class: 'p-vide' }, 'câble débranché')];
  const c2 = () => S.snap.cables.find(x => x.id === sel.id) || c;
  const T = liveTrafic(() => [c2().ab, c2().ba]);
  const etat = h('span');
  S.live = () => { const x = c2(); etat.textContent = x.lien == null ? 'état inconnu (aucun bout administrable)' : x.lien ? 'lien actif' + (x.vitesse ? ' · ' + x.vitesse + ' Mb/s' : '') : 'pas de lien'; T.maj(); };
  const coul = h('input', { type: 'color', value: c.couleur || C_CABLE });
  const lienPort = ref => h('a', { href: '#', onclick: ev => { ev.preventDefault(); selectionner({ type: 'port', eq: ref[0], port: ref[1] }); } }, nomPort(ref));
  return [h('h2', null, 'Câble'), h('div', { class: 'p-sous-titre' }, etat),
    h('table', { class: 'infos' }, h('tr', null, h('td', null, 'Bout A'), h('td', null, lienPort(c.a))), h('tr', null, h('td', null, 'Bout B'), h('td', null, lienPort(c.b)))),
    h('p', { class: 'p-note' }, '↓ sortant = de A vers B · ↑ entrant = de B vers A'), T.bloc,
    h('div', { class: 'p-bloc' }, h('h3', null, 'Couleur du cordon'), h('div', { class: 'p-ligne' }, coul,
      h('button', { onclick: () => poster('/api/cable', { action: 'modifier', id: c.id, couleur: coul.value }) }, 'Appliquer'),
      h('button', { onclick: () => poster('/api/cable', { action: 'modifier', id: c.id, couleur: null }) }, 'Par défaut'))),
    h('div', { class: 'p-actions' }, h('button', { class: 'danger', onclick: async () => { await poster('/api/cable', { action: 'supprimer', id: c.id }); selectionner(null); } }, 'Débrancher le câble'))];
}

function formApp(a) {
  return {
    nom: h('input', { value: a ? a.nom : '', maxlength: 40, placeholder: 'ex. PC du salon' }),
    type: choix(S.snap.types.map(t => [t, NOM_TYPE[t] || t]), a ? a.type : 'pc'),
    ip: h('input', { value: a ? a.ip || '' : '', placeholder: 'facultatif' }),
    port: selectPort(a && !a.auto ? a.branche : null),
  };
}
function propNouvelApp() {
  const F = formApp(null), mac = h('input', { placeholder: 'facultatif (aa:bb:cc:dd:ee:ff)' }), msg = messageur();
  return [h('h2', null, 'Ajouter un appareil'), h('p', { class: 'p-note' }, 'Une carte en bas de la baie, reliée à sa prise. Sans adresse MAC, sa présence n\'est pas suivie.'),
    h('div', { class: 'p-grille' }, champ('Nom', F.nom, true), champ('Type', F.type), champ('Adresse IP', F.ip), champ('Adresse MAC', mac, true), champ('Branché sur', F.port, true)),
    h('div', { class: 'p-actions' }, h('button', { class: 'principal', onclick: async () => {
      const corps = { creer: true, mac: mac.value || null, nom: F.nom.value, type: F.type.value, ip: F.ip.value };
      if (F.port.value) corps.branche = F.port.value.split('|');
      const r = await posterRemplacer('/api/appareil', corps);
      if (r.ok) selectionner({ type: 'app', mac: r.mac }); else if (!r.occupe) msg.ko(r.erreur);
    } }, 'Ajouter'), h('button', { onclick: () => selectionner(null) }, 'Annuler')), msg.el];
}
function propApp(sel, snap) {
  const a = snap.appareils[sel.mac];
  if (!a) return [h('div', { class: 'p-vide' }, 'appareil plus vu')];
  const a2 = () => S.snap.appareils[sel.mac] || a;
  const F = formApp(a), msg = messageur(), T = liveTrafic(() => [a2().vers, a2().depuis]);
  const infos = h('table', { class: 'infos' });
  S.live = () => {
    const x = a2();
    infos.replaceChildren(...[['Présence', x.present == null ? 'non suivie (ajouté à la main)' : x.present ? 'présent' : 'absent' + (x.vu ? ' (vu à ' + heure(x.vu) + ')' : '')],
      ['Adresse IP', x.ip || '—'], ['Adresse MAC', x.manuel ? '—' : x.mac], x.vendeur ? ['Fabricant', x.vendeur] : null, x.dns ? ['Nom DNS', x.dns] : null,
      ['Branché sur', x.branche ? (x.auto ? 'détecté : ' : '') + nomPort(x.branche) : 'non placé'],
      ['Mesure du trafic', x.source || 'aucune'], x.vitesse ? ['Vitesse du lien', x.vitesse + ' Mb/s'] : null].filter(Boolean)
      .map(([k, v]) => h('tr', null, h('td', null, k), h('td', null, v))));
    T.maj();
  };
  return [h('h2', null, a.nom), h('div', { class: 'p-sous-titre' }, NOM_TYPE[a.type] || a.type), T.bloc, infos,
    h('div', { class: 'p-bloc' }, h('h3', null, 'Propriétés'),
      h('div', { class: 'p-grille' }, champ('Nom', F.nom, true), champ('Type', F.type), a.manuel ? champ('Adresse IP', F.ip) : h('span'), champ('Branché sur', F.port, true)),
      h('div', { class: 'p-actions' },
        h('button', { class: 'principal', onclick: async () => {
          const corps = { mac: a.mac, nom: F.nom.value, type: F.type.value };
          if (a.manuel) corps.ip = F.ip.value;
          const voulu = F.port.value ? F.port.value.split('|') : null, actuel = a.auto ? null : a.branche;
          if (JSON.stringify(voulu) !== JSON.stringify(actuel)) corps.branche = voulu;
          const r = await posterRemplacer('/api/appareil', corps);
          if (r.ok) msg.ok('enregistré ✓'); else if (!r.occupe) msg.ko(r.erreur);
        } }, 'Enregistrer'),
        a.branche && !a.auto ? h('button', { onclick: () => poster('/api/appareil', { mac: a.mac, branche: null }) }, 'Débrancher') : null,
        h('button', { class: 'danger', onclick: async () => { if (!confirm(`Oublier « ${a.nom} » ? (il reviendra s'il est revu sur le réseau)`)) return; await poster('/api/appareil', { mac: a.mac, oublier: true }); selectionner(null); } }, 'Oublier')), msg.el)];
}

/* -- Internet (antenne Starlink) */
const NET = { pts: [], charge: false };
function panneauInternet(box) {
  const vals = {};
  const carteNet = (cle, lib) => h('div', { class: 'p-net' }, h('small', null, lib), vals[cle] = h('b', null, '—'));
  const cv = h('canvas', { class: 'p-graphe grand' }), sous = h('div', { class: 'p-note' });
  box.replaceChildren(h('h2', null, 'Internet'), h('div', { class: 'p-sous-titre' }, 'antenne Starlink (API locale 192.168.100.1)'),
    h('div', { class: 'p-nets' }, carteNet('statut', 'Statut'), carteNet('lat', 'Latence'), carteNet('down', 'Réception'), carteNet('up', 'Envoi'),
      carteNet('pertes', 'Pertes'), carteNet('uptime', 'Allumée depuis')), cv, sous);
  S.live = () => {
    const n = S.snap.internet || {}, ok = n.etat === 'en ligne';
    vals.statut.textContent = ok ? 'En ligne' : n.etat === 'muette' ? 'Muette' : '—';
    vals.lat.textContent = ok && n.latence != null ? Math.round(n.latence) + ' ms' : '—';
    vals.down.textContent = ok ? debit(n.down) : '—'; vals.up.textContent = ok ? debit(n.up) : '—';
    vals.pertes.textContent = ok ? (100 * (n.pertes || 0)).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %' : '—';
    const u = n.uptime || 0; vals.uptime.textContent = ok ? `${Math.floor(u / 86400)} j ${Math.floor(u % 86400 / 3600)} h` : '—';
    sous.textContent = ok ? `logiciel ${n.version || '?'} · réception (bleu) et envoi (orange), 15 dernières minutes` : (n.detail || "l'antenne ne répond pas");
    graphe(cv, NET.pts, 900, false);
  };
}

/* ------------------------------------------------------------------ application d'un instantané */
function appliquer(snap) {
  const premier = !S.snap;
  appliquerOrdre(snap);
  S.snap = snap;
  majScene(snap);
  const n = snap.internet || {};
  if (!NET.charge) { NET.charge = true; historique('internet').then(p => { NET.pts = p.map(x => [x[0], x[1], x[2]]).concat(NET.pts); }); }
  NET.pts.push([snap.t, n.etat === 'en ligne' ? n.down : null, n.etat === 'en ligne' ? n.up : null]);
  if (NET.pts.length > 900) NET.pts.splice(0, NET.pts.length - 900);
  if (S.sel) {
    let pt = null;
    if (S.sel.type === 'port') { const p = portDe(S.sel.eq, S.sel.port); if (p) pt = [snap.t, p.vers, p.depuis]; }
    else if (S.sel.type === 'eq') { const e = eqDe(S.sel.id); if (e) pt = [snap.t, e.total.vers, e.total.depuis]; }
    else if (S.sel.type === 'cable') { const c = snap.cables.find(x => x.id === S.sel.id); if (c) pt = [snap.t, c.ab, c.ba]; }
    else if (S.sel.type === 'app') { const a = snap.appareils[S.sel.mac]; if (a) pt = [snap.t, a.vers, a.depuis]; }
    if (pt) { S.selPts.push(pt); if (S.selPts.length > 900) S.selPts.shift(); }
  }
  const p = document.getElementById('p-contenu');
  const edite = p.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
  if (premier || (S.onglet === 'reseau' && !edite && sigListe(snap) !== S.sigListe)) rendrePanneau();
  else if (S.live) S.live();
  const apps = Object.values(snap.appareils), presents = apps.filter(a => a.present);
  document.getElementById('stats').replaceChildren(
    h('span', null, h('b', null, snap.equipements.length), ' équipements'),
    h('span', null, h('b', null, snap.cables.length), ' câbles'),
    h('span', null, h('b', null, presents.length), ' appareils présents'),
    h('span', { class: 'v' }, 'internet ↓ ', h('b', null, n.etat === 'en ligne' ? debit(n.down) : '—')),
    h('span', { class: 'd' }, '↑ ', h('b', null, n.etat === 'en ligne' ? debit(n.up) : '—')));
  if (document.title !== snap.titre) document.title = document.getElementById('titre').textContent = snap.titre;
  document.getElementById('bandeau-demo').hidden = !snap.demo;
  document.getElementById('demo').classList.toggle('actif', snap.demo);
  if (typeof majFiche === 'function') majFiche();
}

/* ------------------------------------------------------------------ démarrage */
function connecter() {
  if (S.es) S.es.close();
  const es = S.es = new EventSource('/api/flux' + (S.demo ? '?demo=1' : ''));
  const ind = document.getElementById('direct');
  es.onopen = () => { ind.textContent = 'en direct'; ind.classList.remove('hs'); };
  es.onmessage = e => { try { appliquer(JSON.parse(e.data)); } catch (err) { console.error(err); } };
  es.onerror = () => { ind.textContent = 'déconnecté, reconnexion…'; ind.classList.add('hs'); };
}
for (const b of document.querySelectorAll('#p-onglets button')) b.addEventListener('click', () => { S.onglet = b.dataset.onglet; rendrePanneau(); });
document.getElementById('ajout-eq').addEventListener('click', () => selectionner({ type: 'nouvel-eq' }));
document.getElementById('ajout-app').addEventListener('click', () => selectionner({ type: 'nouvel-app' }));
document.addEventListener('keydown', e => {
  if (!document.getElementById('reglages').hidden) return;
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
  if (e.key === 'Escape' && S.sel) selectionner(null);
  if (e.key === 'Delete' && S.sel && S.sel.type === 'cable' && !S.demo && confirm('Débrancher ce câble ?')) {
    poster('/api/cable', { action: 'supprimer', id: S.sel.id }); selectionner(null);
  }
});
document.getElementById('demo').addEventListener('click', () => {
  S.demo = !S.demo;
  S.sig = ''; NET.pts = []; NET.charge = false;
  document.getElementById('demo').classList.toggle('actif', S.demo);
  connecter();
});
setInterval(() => { document.getElementById('horloge').textContent = new Date().toLocaleTimeString('fr-FR'); }, 1000);
rendrePanneau();
connecter();
requestAnimationFrame(boucle);
