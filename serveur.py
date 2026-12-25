#!/usr/bin/env python3
"""Tableau réseau : serveur web du mini-PC switch-admin.

Bibliothèque standard Python seulement. Le réseau est décrit comme une baie :
  - des équipements (racks) avec leurs ports : switches, box, routeurs… ;
  - des câbles entre deux ports ;
  - des appareils (cartes) branchés sur un port.
Sources de données en direct :
  - la carte réseau du mini-PC (/proc/net/dev)               -> trafic réel du mini-PC
  - la table ARP + un balayage nmap toutes les 30 s          -> appareils présents
  - les agents (agent.py) qui envoient leurs compteurs       -> trafic réel des autres machines, disques d'un NAS
  - les équipements administrables par SNMP (IF-MIB, BRIDGE-MIB) -> ports, débits, MAC
  - l'antenne Starlink (API locale)                          -> état et débit internet
  - la console série du Cisco (/dev/ttyS2)                   -> console dans la page
Les instantanés partent au navigateur chaque seconde (Server-Sent Events).
Convention : sur un port, « vers » = sortant du port (vers ce qui y est branché), « depuis » = entrant.
Sur un câble a→b : « ab » = de a vers b, « ba » = de b vers a.
"""
import base64
import copy
import hashlib
import hmac
import ipaddress
import json
import math
import os
import random
import re
import secrets
import socket
import struct
import subprocess
import sys
import termios
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import agent as agent_local
import cisco as cisco_admin

ICI = os.path.dirname(os.path.abspath(__file__))
STATIQUE = os.path.join(ICI, "statique")
DONNEES = os.environ.get("RESEAU_DONNEES", os.path.join(ICI, "donnees"))
FICHIER_CONFIG = os.path.join(DONNEES, "config.json")
PORT_HTTP = int(os.environ.get("RESEAU_PORT", "8080"))
PORT_SERIE = os.environ.get("RESEAU_SERIE", "/dev/ttyS2")
HIST = 900            # points d'historique (1 par seconde = 15 min)
PRESENCE_S = 90       # un appareil vu il y a moins de 90 s est « présent »

TYPES = ["box", "pc", "minipc", "nas", "switch", "telephone", "console", "tv", "imprimante", "serveur",
         "wifi", "inconnu"]
GENRES = ["switch", "routeur", "box", "parefeu", "wifi", "serveur", "ordinateur", "autre"]
STYLES = ["generique", "cisco2960", "cisco891", "starlink", "nas2u", "pc2u", "minipc"]
MACHINES = ("nas2u", "pc2u", "minipc")  # façades reliées à une machine par sa MAC (agent, ou ce serveur)
CISCO = tuple(cisco_admin.MODELES)     # façades avec une fiche de réglages
SEUIL_DISQUE = 50e3                    # octets/s : en dessous, un disque est considéré au repos

CONFIG_DEFAUT = {
    "version": 2,
    "titre": "Patchbay",
    "interface": "",          # vide = carte de la route par défaut
    "lan": "",                # vide = réseau de cette carte
    "appareils": {},
    "equipements": [],
    "cables": [],
}


def journal(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def norm_mac(m):
    return (m or "").strip().lower()


def ports_de(eq):
    """Identifiants des ports d'un équipement, dans l'ordre de la façade."""
    if eq.get("style") in CISCO:
        return list(cisco_admin.MODELES[eq["style"]]["ports"])
    return [str(i) for i in range(1, int(eq.get("ports", 8)) + 1)]


def nouvel_id(prefixe):
    return prefixe + secrets.token_hex(3)


# --------------------------------------------------------------------------- config

class Config:
    def __init__(self):
        self.v = threading.RLock()
        os.makedirs(DONNEES, exist_ok=True)
        if os.path.exists(FICHIER_CONFIG):
            with open(FICHIER_CONFIG, encoding="utf-8") as f:
                self.d = json.load(f)
            if self.d.get("version", 1) < 2:
                self.migrer()
                self.sauver()
        else:
            self.d = json.loads(json.dumps(CONFIG_DEFAUT))
            self.sauver()

    def migrer(self):
        """Ancien format (switches + affectations + liens) -> équipements + câbles + branchements."""
        d = self.d
        fd = os.open(FICHIER_CONFIG + ".v1", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)   # contient l'empreinte du mot de passe
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(d, f, indent=2, ensure_ascii=False)
        eqs, cables = [], []
        box = next((m for m, a in d.get("appareils", {}).items() if a.get("type") == "box"), None)
        if box:
            eqs.append({"id": "starlink", "nom": d["appareils"][box].get("nom", "Box Starlink"), "genre": "box",
                        "style": "starlink", "gere": False, "ports": 2, "mac": box})
        for s in d.get("switches", []):
            if s.get("genre") == "cisco2960":
                e = {k: v for k, v in s.items() if k not in ("genre", "masque")}
                e.update(genre="switch", style="cisco2960", gere=True)
                eqs.append(e)
            else:
                eqs.append({"id": s["id"], "nom": s.get("nom", "Switch"), "genre": "switch", "style": "generique",
                            "gere": False, "ports": int(s.get("ports", 8)), "modele": s.get("modele", ""),
                            "vitesse": 100})
                for port, mac in s.get("affectation", {}).items():
                    if mac == box:
                        cables.append({"id": nouvel_id("c"), "a": ["starlink", "1"], "b": [s["id"], str(port)]})
                    elif mac in d.get("appareils", {}):
                        d["appareils"][mac]["branche"] = [s["id"], str(port)]
        for l in d.get("liens", []):
            cables.append({"id": nouvel_id("c"), "a": [l["a"][0], str(l["a"][1])], "b": [l["b"][0], str(l["b"][1])]})
        for k in ("switches", "liens"):
            d.pop(k, None)
        d.update(version=2, equipements=eqs, cables=cables)
        journal("config : migrée vers le format équipements + câbles")

    def sauver(self):
        with self.v:
            tmp = FICHIER_CONFIG + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.d, f, indent=2, ensure_ascii=False)
            os.chmod(tmp, 0o600)
            os.replace(tmp, FICHIER_CONFIG)

    def equipement(self, ident):
        for e in self.d.get("equipements", []):
            if e["id"] == ident:
                return e
        return None

    def cisco(self):
        """Le Cisco piloté par la fiche : le premier équipement à façade Cisco."""
        return next((e for e in self.d.get("equipements", []) if e.get("style") in CISCO), {})

    def port_existe(self, eq_id, port):
        e = self.equipement(eq_id)
        return bool(e) and str(port) in ports_de(e)

    def occupant(self, eq_id, port):
        """Ce qui est branché sur un port : ('cable', câble) / ('appareil', mac) / None."""
        p = [eq_id, str(port)]
        for c in self.d.get("cables", []):
            if c["a"] == p or c["b"] == p:
                return ("cable", c)
        for m, a in self.d.get("appareils", {}).items():
            if a.get("branche") == p:
                return ("appareil", m)
        return None

    def liberer(self, eq_id, port):
        p = [eq_id, str(port)]
        self.d["cables"] = [c for c in self.d.get("cables", []) if c["a"] != p and c["b"] != p]
        for a in self.d.get("appareils", {}).values():
            if a.get("branche") == p:
                a.pop("branche", None)


# --------------------------------------------------------------------------- débits

class Debit:
    """Débit (bits/s) calculé à partir de compteurs d'octets cumulés."""

    def __init__(self):
        self.prec = None
        self.t = 0.0
        self.vers = 0.0
        self.depuis = 0.0

    def maj(self, vers_oct, depuis_oct, t=None):
        t = t or time.time()
        if self.prec is None:
            self.prec, self.t = (t, vers_oct, depuis_oct), t
            return
        t0, v0, d0 = self.prec
        dt = t - t0
        if dt < 0.2:
            return
        dv, dd = vers_oct - v0, depuis_oct - d0
        if dv < 0 or dd < 0:          # compteur remis à zéro
            dv = dd = 0
        self.vers, self.depuis = dv * 8 / dt, dd * 8 / dt
        self.prec, self.t = (t, vers_oct, depuis_oct), t

    def lire(self, age_max=6):
        if self.prec is None or time.time() - self.t > age_max:
            return None
        return (self.vers, self.depuis)


def charger_vendeurs():
    res = {}
    try:
        with open("/usr/share/nmap/nmap-mac-prefixes", encoding="utf-8", errors="replace") as f:
            for l in f:
                if l.startswith("#") or len(l) < 8:
                    continue
                p, _, nom = l.strip().partition(" ")
                if len(p) == 6:
                    res[p.upper()] = nom
    except OSError:
        pass
    return res


def ping(hote):
    try:
        return subprocess.run(["ping", "-c1", "-W1", hote], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, timeout=5).returncode == 0
    except Exception:
        return False


def heure(t):
    return time.strftime("%H:%M:%S", time.localtime(t)) if t else "?"


def _ip_json(*args):
    try:
        return json.loads(subprocess.run(["ip", "-j", "-4", *args], capture_output=True, text=True, timeout=5).stdout or "[]")
    except Exception:
        return []


def interface_defaut():
    return next((r["dev"] for r in _ip_json("route", "show", "default") if r.get("dev")), "eth0")


def reseau_de(iface):
    """Réseau IPv4 de la carte, ex. 192.168.1.0/24."""
    return next((r["dst"] for r in _ip_json("route", "show", "dev", iface, "scope", "link") if "/" in r.get("dst", "")),
                "192.168.1.0/24")


# --------------------------------------------------------------------------- état

class Etat:
    def __init__(self, cfg):
        self.cfg = cfg
        self.v = threading.RLock()
        self.iface = cfg.d.get("interface") or interface_defaut()
        self.lan = cfg.d.get("lan") or reseau_de(self.iface)
        self.moi = self._lire(f"/sys/class/net/{self.iface}/address").lower()
        self.voisins = {}          # mac -> {ip, vu, dns}
        self.debits = {}           # mac -> Debit (mini-PC local + agents)
        self.agents = {}           # mac -> {vitesse, nom, vu, ip}
        self.disques = {}          # mac -> {nom du disque: {infos, debit: Debit, actif: heure de la dernière activité}}
        self.snmp = {}             # id d'équipement -> {etat, detail, ports, vitesses, alias, macs, …}
        self.debits_snmp = {}      # (id, port) -> Debit
        self.hist = {}             # clé -> deque([t, vers, depuis])
        self.hist_demo = {}
        self.systemes = {}         # mac -> {charge, températures, mémoire…, vu}
        self.cond = threading.Condition()
        self.instantane = b"{}"
        self.instantane_demo = b"{}"
        self.demo_etat = {}
        self.starlink = {"etat": "inconnu"}
        self.vendeurs = charger_vendeurs()

    @staticmethod
    def _lire(chemin, defaut=""):
        try:
            with open(chemin) as f:
                return f.read().strip()
        except OSError:
            return defaut

    def vendeur(self, mac):
        return self.vendeurs.get(mac.replace(":", "")[:6].upper(), "")

    def vu(self, mac, ip, maintenant=None):
        mac = norm_mac(mac)
        if not mac or mac == "00:00:00:00:00:00":
            return
        with self.v:
            v = self.voisins.setdefault(mac, {"ip": None, "vu": 0, "dns": None})
            if ip and v["ip"] != ip:
                v["ip"] = ip
                v["dns"] = None
                threading.Thread(target=self._dns, args=(mac, ip), daemon=True).start()
            if maintenant:
                v["vu"] = time.time()

    def _dns(self, mac, ip):
        try:
            nom = socket.gethostbyaddr(ip)[0]
        except Exception:
            return
        with self.v:
            if mac in self.voisins and self.voisins[mac]["ip"] == ip:
                self.voisins[mac]["dns"] = nom.split(".")[0]


# --------------------------------------------------------------------------- console série

class Serie:
    """Le serveur tient la console série du Cisco : il garde tout dans console.log et la diffuse à la page."""

    def __init__(self, chemin, dossier):
        self.chemin = chemin
        self.fichier = os.path.join(dossier, "console.log")
        self.fd = None
        self.tampon = bytearray()     # 64 derniers Ko
        self.seq = 0                  # octets reçus depuis le démarrage
        self.cond = threading.Condition()
        self.etat = "fermée"
        threading.Thread(target=self._boucle, daemon=True, name="serie").start()

    def _ouvrir(self):
        fd = os.open(self.chemin, os.O_RDWR | os.O_NOCTTY)
        a = termios.tcgetattr(fd)
        a[0] = 0
        a[1] = 0
        a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
        a[3] = 0
        a[4] = a[5] = termios.B9600
        a[6][termios.VMIN] = 1
        a[6][termios.VTIME] = 0
        termios.tcsetattr(fd, termios.TCSANOW, a)
        return fd

    def _boucle(self):
        while True:
            try:
                self.fd = self._ouvrir()
                self.etat = "ouverte"
                log = open(self.fichier, "ab", buffering=0)
                while True:
                    d = os.read(self.fd, 4096)
                    if not d:
                        continue
                    log.write(d)
                    if log.tell() > 5_000_000:
                        log.close()
                        os.replace(self.fichier, self.fichier + ".1")
                        log = open(self.fichier, "ab", buffering=0)
                    with self.cond:
                        self.tampon += d
                        del self.tampon[:-65536]
                        self.seq += len(d)
                        self.cond.notify_all()
            except Exception as e:
                if self.etat != f"erreur : {e}":     # une seule ligne au journal tant que l'erreur dure
                    journal("série:", e)
                self.etat = f"erreur : {e}"
                try:
                    os.close(self.fd)
                except Exception:
                    pass
                self.fd = None
                time.sleep(5)

    def ecrire(self, data):
        if self.fd is None:
            raise RuntimeError("console série fermée (" + self.etat + ")")
        os.write(self.fd, data)

    def pause(self):
        """Signal BREAK (entrée en ROMMON au démarrage du switch)."""
        if self.fd is None:
            raise RuntimeError("console série fermée")
        termios.tcsendbreak(self.fd, 0)

    def lignes(self):
        v = struct.unpack("i", __import__("fcntl").ioctl(self.fd, termios.TIOCMGET, struct.pack("i", 0)))[0] \
            if self.fd is not None else 0
        return {"cts": bool(v & termios.TIOCM_CTS), "dsr": bool(v & termios.TIOCM_DSR)}


# --------------------------------------------------------------------------- collecteurs

def boucle_local(E):
    """Compteurs de la carte réseau du mini-PC (son propre câble)."""
    d = E.debits.setdefault(E.moi, Debit())
    S = agent_local.Systeme()
    while True:
        try:
            with E.v:
                E.systemes[E.moi] = dict(lire_systeme(S.lire()), vu=time.time())
            with open("/proc/net/dev") as f:
                for l in f:
                    nom, _, reste = l.partition(":")
                    if nom.strip() == E.iface:
                        c = reste.split()
                        d.maj(int(c[0]), int(c[8]))   # reçu = vers lui, émis = depuis lui
        except Exception as e:
            journal("local:", e)
        time.sleep(1)


def boucle_voisins(E):
    dernier_scan = 0.0
    while True:
        try:
            r = subprocess.run(["ip", "-j", "-4", "neigh", "show", "dev", E.iface],
                               capture_output=True, text=True, timeout=5)
            for n in json.loads(r.stdout or "[]"):
                mac = n.get("lladdr")
                actif = any(s in ("REACHABLE", "DELAY", "PROBE") for s in n.get("state", []))
                if mac:
                    E.vu(mac, n.get("dst"), maintenant=actif)
            if time.time() - dernier_scan > 30:
                dernier_scan = time.time()
                scanner(E)
        except Exception as e:
            journal("voisins:", e)
        time.sleep(3)


def scanner(E):
    lan = E.lan
    ipaddress.ip_network(lan)   # refuse une valeur bizarre
    r = subprocess.run(["nmap", "-sn", "-n", "--privileged", "-oX", "-", lan],
                       capture_output=True, text=True, timeout=180)
    if not r.stdout.strip():
        journal("nmap:", r.stderr.strip()[:200])
        return
    racine = ET.fromstring(r.stdout)
    for h in racine.findall("host"):
        st = h.find("status")
        if st is None or st.get("state") != "up":
            continue
        ip = mac = None
        for a in h.findall("address"):
            if a.get("addrtype") == "ipv4":
                ip = a.get("addr")
            elif a.get("addrtype") == "mac":
                mac = a.get("addr")
        if mac:
            E.vu(mac, ip, maintenant=True)


# ---- antenne Starlink : API locale gRPC-web (192.168.100.1:9201), décodage protobuf minimal

def _varint(n):
    out = b""
    while True:
        b, n = n & 0x7F, n >> 7
        if n:
            out += bytes([b | 0x80])
        else:
            return out + bytes([b])


def _lire_varint(b, i):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        s += 7
        if c < 0x80:
            return r, i


def protobuf(b):
    """{numéro de champ: valeur} (dernier gagne) pour un message protobuf, sans schéma."""
    i, res = 0, {}
    while i < len(b):
        k, i = _lire_varint(b, i)
        f, w = k >> 3, k & 7
        if w == 0:
            v, i = _lire_varint(b, i)
        elif w == 1:
            v = struct.unpack("<d", b[i:i + 8])[0]
            i += 8
        elif w == 5:
            v = struct.unpack("<f", b[i:i + 4])[0]
            i += 4
        elif w == 2:
            n, i = _lire_varint(b, i)
            v = b[i:i + n]
            i += n
        else:
            break
        res[f] = v
    return res


def starlink_statut(hote="192.168.100.1"):
    pb = _varint((1004 << 3) | 2) + b"\x00"            # Request { get_status {} }
    corps = b"\x00" + struct.pack(">I", len(pb)) + pb
    req = urllib.request.Request(f"http://{hote}:9201/SpaceX.API.Device.Device/Handle", data=corps,
                                 headers={"Content-Type": "application/grpc-web+proto", "X-Grpc-Web": "1"})
    d = urllib.request.urlopen(req, timeout=3).read()
    n = struct.unpack(">I", d[1:5])[0]
    st = protobuf(protobuf(d[5:5 + n]).get(2004, b""))   # Response.dish_get_status
    info = protobuf(st.get(1, b""))
    etat = protobuf(st.get(2, b""))
    return {
        "down": float(st.get(1007, 0.0)), "up": float(st.get(1008, 0.0)),
        "latence": float(st[1009]) if 1009 in st else None,
        "pertes": float(st.get(1003, 0.0)),
        "uptime": etat.get(1), "version": info.get(3, b"").decode(errors="replace"),
        "materiel": info.get(2, b"").decode(errors="replace"),
        "pays": info.get(4, b"").decode(errors="replace"),
        "azimut": float(st[1011]) if 1011 in st else None,
        "elevation": float(st[1012]) if 1012 in st else None,
    }


def boucle_starlink(E):
    while True:
        try:
            r = starlink_statut()
            with E.v:
                E.starlink = dict(r, etat="en ligne", t=time.time())
        except Exception as e:
            with E.v:
                if E.starlink.get("etat") != "muette":
                    journal("starlink:", e)
                E.starlink = {"etat": "muette", "detail": str(e)[:120]}
            time.sleep(4)
        time.sleep(1)


def boucle_udp(E):
    """Les agents diffusent leurs compteurs en broadcast UDP (port 8099) : aucune adresse à configurer."""
    so = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    so.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    so.bind(("0.0.0.0", 8099))
    while True:
        try:
            data, (ip, _) = so.recvfrom(4096)
            m = json.loads(data)
            if m.get("tableau") != "agent":
                continue
            recevoir_agent(E, m, ip)
        except Exception:
            pass


def lire_disques(brut):
    """Liste de disques envoyée par un agent, vérifiée champ par champ."""
    res = {}
    for d in brut[:16]:
        nom = str(d["nom"])[:16]
        if not re.fullmatch(r"[\w. -]+", nom):
            raise ValueError("nom de disque")
        while nom in res:
            nom += "'"
        entier = lambda k: max(0, int(d[k])) if d.get(k) is not None else None
        res[nom] = {"modele": str(d.get("modele") or "").strip()[:24], "ssd": bool(d.get("ssd")), "taille": entier("taille"),
                    "total": entier("total"), "libre": entier("libre"), "lu": entier("lu") or 0, "ecrit": entier("ecrit") or 0}
    return res


def noter_disques(E, mac, recus, t):
    anciens = E.disques.get(mac, {})
    for nom, d in recus.items():
        a = anciens.get(nom, {})
        d["debit"] = a.get("debit") or Debit()
        d["debit"].maj(d["ecrit"], d["lu"], t)
        bouge = (d["ecrit"], d["lu"]) != (a.get("ecrit"), a.get("lu"))
        d["actif"] = t if a and bouge else a.get("actif")
        d["depuis"] = a.get("depuis", t)
    E.disques[mac] = recus


def lire_systeme(s):
    """Mesures d'une machine (agent ou serveur), vérifiées champ par champ."""
    pct = lambda v: max(0, min(100, int(v)))
    paire = lambda v: [max(0, int(v[0])), max(0, int(v[1]))]
    temp = lambda v: int(v) if v is not None and -50 < int(v) < 200 else None
    c = s.get("carte")
    return {"processeur": str(s.get("processeur") or "")[:32], "coeurs": [pct(v) for v in s["coeurs"][:64]], "temp": temp(s.get("temp")),
            "ram": paire(s["ram"]), "allume": max(0, int(s.get("allume") or 0)),
            "carte": {"charge": pct(c["charge"]), "temp": temp(c.get("temp")), "vram": paire(c["vram"])} if c else None}


def recevoir_agent(E, corps, ip):
    mac = norm_mac(corps["mac"])
    if not re.fullmatch(r"([0-9a-f]{2}:){5}[0-9a-f]{2}", mac):
        raise ValueError("mac")
    recus = lire_disques(corps["disques"]) if corps.get("disques") else None
    systeme = lire_systeme(corps["systeme"]) if corps.get("systeme") else None
    with E.v:
        if systeme:
            E.systemes[mac] = dict(systeme, vu=time.time())
        if recus is not None:
            noter_disques(E, mac, recus, time.time())
        E.debits.setdefault(mac, Debit()).maj(int(corps["rx"]), int(corps["tx"]))
        E.agents[mac] = {"vitesse": corps.get("vitesse"), "nom": str(corps.get("nom", ""))[:40],
                         "vu": time.time(), "ip": ip}
    E.vu(mac, ip, maintenant=True)


# ---- équipements administrables : SNMP v2c en lecture seule (IF-MIB + BRIDGE-MIB)

OID = {
    "descr": "1.3.6.1.2.1.2.2.1.2",
    "type": "1.3.6.1.2.1.2.2.1.3",
    "oper": "1.3.6.1.2.1.2.2.1.8",
    "vitesse": "1.3.6.1.2.1.31.1.1.1.15",
    "alias": "1.3.6.1.2.1.31.1.1.1.18",
    "in": "1.3.6.1.2.1.31.1.1.1.6",
    "out": "1.3.6.1.2.1.31.1.1.1.10",
    "fdb_port": "1.3.6.1.2.1.17.4.3.1.2",
    "base_ifindex": "1.3.6.1.2.1.17.1.4.1.2",
}


def snmp_walk(hote, comm, oid):
    r = subprocess.run(["snmpbulkwalk", "-v2c", "-c", comm, "-On", "-Oq", "-Oe", "-OU",
                        "-t", "2", "-r", "1", hote, oid],
                       capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or "SNMP sans réponse").strip().splitlines()[-1])
    pref = "." + oid + "."
    res = {}
    for l in r.stdout.splitlines():
        if l.startswith(pref):
            k, _, val = l[len(pref):].partition(" ")
            res[k] = val.strip().strip('"')
    return res


def noms_ports(eq, hote, comm):
    """ifIndex -> identifiant de port sur la façade."""
    descr = snmp_walk(hote, comm, OID["descr"])
    if eq.get("style") in CISCO:
        connus = set(ports_de(eq))
        return {i: cisco_admin.nom_court(n) for i, n in descr.items() if cisco_admin.nom_court(n) in connus}
    # autre marque : les interfaces Ethernet dans l'ordre des ifIndex = ports 1, 2, 3…
    types = snmp_walk(hote, comm, OID["type"])
    eth = sorted((int(i) for i, t in types.items() if t in ("6", "ethernetCsmacd")))
    ids = ports_de(eq)
    return {str(i): ids[k] for k, i in enumerate(eth[:len(ids)])}


def releve_snmp(E, eq, cache):
    snmp = eq.get("snmp", {})
    hote, comm = snmp.get("hote", ""), snmp.get("communaute", "")
    eid = eq["id"]
    st = E.snmp.setdefault(eid, {"etat": "inconnu", "detail": "", "ports": {}, "macs": {}, "panne_depuis": None})
    if not hote:
        st.update(etat="snmp absent", detail="adresse SNMP non renseignée", ports={})
        return
    if not ping(hote):
        nouvelle = E.voisins.get(norm_mac(eq.get("mac")), {}).get("ip")
        if nouvelle and nouvelle != hote and ping(nouvelle):      # adresse donnée par DHCP : elle a changé
            with E.cfg.v:
                snmp["hote"] = nouvelle
                E.cfg.sauver()
            journal(f"{eid} : nouvelle adresse {nouvelle} (avant : {hote})")
            return
        if st["etat"] != "hors ligne":
            st["panne_depuis"] = time.time()
        st.update(etat="hors ligne", ports={},
                  detail=f"ne répond pas au ping ({hote}) depuis {heure(st['panne_depuis'])}")
        return
    if not comm:
        st.update(etat="snmp absent", panne_depuis=None, ports={},
                  detail=f"répond au ping ({hote}) mais la communauté SNMP n'est pas renseignée")
        return
    try:
        maintenant = time.time()
        c = cache.setdefault(eid, {"noms": {}, "lent": 0.0, "cle": None})
        if c["cle"] != (hote, comm, len(ports_de(eq))):
            c.update(noms={}, cle=(hote, comm, len(ports_de(eq))))
        if not c["noms"] or maintenant - c["lent"] > 30:
            c["noms"] = noms = noms_ports(eq, hote, comm)
            vit = snmp_walk(hote, comm, OID["vitesse"])
            alias = snmp_walk(hote, comm, OID["alias"])
            macs = {}
            for vlan in snmp.get("vlans", [1]):
                try:
                    suffixe = f"@{vlan}" if eq.get("style") in CISCO else ""
                    fdb = snmp_walk(hote, comm + suffixe, OID["fdb_port"])
                    base = snmp_walk(hote, comm + suffixe, OID["base_ifindex"])
                except RuntimeError:
                    continue
                for suf, bport in fdb.items():
                    octets = suf.split(".")
                    port = noms.get(base.get(bport, ""))
                    if len(octets) == 6 and port:
                        macs.setdefault(port, set()).add(":".join(f"{int(o):02x}" for o in octets))
                if not suffixe:
                    break
            with E.v:
                st["macs"] = {p: sorted(m) for p, m in macs.items()}
                st["vitesses"] = {noms[i]: int(v or 0) for i, v in vit.items() if i in noms}
                st["alias"] = {noms[i]: a for i, a in alias.items() if i in noms and a}
            c["lent"] = maintenant
        noms = c["noms"]
        oper = snmp_walk(hote, comm, OID["oper"])
        ent = snmp_walk(hote, comm, OID["in"])
        sor = snmp_walk(hote, comm, OID["out"])
        t = time.time()
        ports = {}
        for i, p in noms.items():
            ports[p] = {"lien": oper.get(i) == "1"}
            if i in ent and i in sor:
                E.debits_snmp.setdefault((eid, p), Debit()).maj(int(sor[i]), int(ent[i]), t)
        with E.v:
            st.update(etat="en ligne", ports=ports, vu=t, panne_depuis=None,
                      detail=f"SNMP {hote} · {sum(1 for x in ports.values() if x['lien'])} ports actifs")
    except Exception as e:
        with E.v:
            st.update(etat="snmp muet", ports={}, detail=f"répond au ping mais pas au SNMP : {e}")


def boucle_snmp(E):
    cache = {}
    while True:
        debut = time.time()
        for eq in list(E.cfg.d.get("equipements", [])):
            if eq.get("gere"):
                releve_snmp(E, eq, cache)
        with E.v:
            for eid in [k for k in E.snmp if not (E.cfg.equipement(k) or {}).get("gere")]:
                del E.snmp[eid]
        time.sleep(max(0.5, 2.0 - (time.time() - debut)))


# --------------------------------------------------------------------------- instantané

def marche(E, cle, base, ampl, rafale=0.0):
    """Marche aléatoire lissée, avec rafales occasionnelles (bits/s) : trafic de la démo."""
    s = E.demo_etat.setdefault(cle, {"x": 0.0, "r": 0.0, "t": 0})
    if s["t"] != int(time.time()):
        s["t"] = int(time.time())
        s["x"] = max(-1.0, min(1.0, s["x"] + random.gauss(0, 0.25)))
        if rafale and random.random() < rafale:
            s["r"] = random.uniform(3, 10)
        s["r"] *= 0.85
    return max(0.0, base * (1 + 0.6 * s["x"]) * (1 + s["r"]) + random.uniform(0, ampl))


def ip_locale(iface):
    try:
        r = subprocess.run(["ip", "-j", "-4", "addr", "show", "dev", iface],
                           capture_output=True, text=True, timeout=3)
        return json.loads(r.stdout)[0]["addr_info"][0]["local"]
    except Exception:
        return None


def activite_nas(disques, recu, envoye):
    """Phrase courte : ce que fait le NAS. Débits en octets/s ; les fichiers eux-mêmes ne sont pas connus."""
    recoit, envoie = (recu or 0) > 1e6, (envoye or 0) > 1e6
    # pendant un transfert, quelques ko/s sur un autre disque ne sont pas le fichier transféré
    ecrits = [d["nom"] for d in disques if (d["ecriture"] or 0) > (1e6 if recoit else SEUIL_DISQUE)]
    lus = [d["nom"] for d in disques if (d["lecture"] or 0) > (1e6 if envoie else SEUIL_DISQUE)]
    if ecrits and lus and not recoit and not envoie:
        return f"Travail interne : lit {', '.join(lus)}, écrit {', '.join(ecrits)}"
    morceaux = []
    if recoit or ecrits:
        morceaux.append("Reçoit des données, encore en mémoire" if not ecrits else
                        ("Reçoit des fichiers → " if recoit else "Écrit sur ") + ", ".join(ecrits))
    if envoie or lus:
        morceaux.append("Envoie des données déjà en mémoire" if not lus else
                        ("Envoie des fichiers ← " if envoie else "Lit ") + ", ".join(lus))
    return " · ".join(morceaux) or "Au repos"


def disques_nas(E, mac, demo):
    """Disques d'un NAS pour l'instantané ; None si aucun agent récent n'en envoie."""
    now, res = time.time(), []
    frais = now - E.agents.get(mac, {}).get("vu", 0) < 10
    connus = E.disques.get(mac, {}) if frais else {}
    if demo and not connus:
        connus = {f"d{i}": {"modele": "Démo 4 To", "ssd": False, "taille": 4e12, "total": 4e12, "libre": 4e12 * (1 - i / 6)} for i in range(1, 5)}
    for i, (nom, d) in enumerate(connus.items()):
        r = d["debit"].lire() if "debit" in d else None
        e = {"nom": nom, "ecriture": r[0] / 8 if r else None, "lecture": r[1] / 8 if r else None,
             "repos": round(now - (d.get("actif") or d["depuis"])) if "depuis" in d else None}
        e.update({k: d.get(k) for k in ("modele", "ssd", "taille", "total", "libre")})
        if demo:
            tour = int(now / 12) % len(connus)
            e.update(repos=0 if i == tour else 300, ecriture=marche(E, f"{mac}{nom}e", 8e7, 5e6) if i == tour else 0.0,
                     lecture=marche(E, f"{mac}{nom}l", 3e7, 5e6) if i == (tour + 2) % len(connus) else 0.0)
        res.append(e)
    return res or None


def systeme_machine(E, e, mac, demo):
    """Mesures d'une façade PC ou mini-PC ; None sans mesure récente."""
    s = E.systemes.get(mac)
    s = dict(s) if s and time.time() - s["vu"] < 10 else None
    if demo:
        pc = e["style"] == "pc2u"
        go = 1 << 30
        s = {"processeur": "Démo 8 cœurs" if pc else "Démo 4 cœurs", "temp": 58 if pc else 44, "allume": 90000,
             "coeurs": [round(min(100, marche(E, f"{e['id']}c{i}", 35 if pc else 12, 8))) for i in range(16 if pc else 4)],
             "ram": [int((14 if pc else 0.7) * go), (32 if pc else 2) * go],
             "carte": {"charge": round(min(100, marche(E, e["id"] + "g", 45, 5))), "temp": 61, "vram": [6 * go, 16 * go]} if pc else None}
    if s:
        s.pop("vu", None)
        s["cpu"] = round(sum(s["coeurs"]) / max(1, len(s["coeurs"])))
    return s


def construire(E, demo=False):
    cfg = E.cfg.d
    now = time.time()
    with E.v:
        eqs_cfg = cfg.get("equipements", [])
        macs_racks = {norm_mac(e.get("mac")) for e in eqs_cfg if e.get("mac")}

        # -- appareils
        appareils = {}
        toutes = (set(E.voisins) | set(cfg["appareils"]) | set(E.debits) | {E.moi}) - macs_racks
        toutes.discard("")
        for mac in toutes:
            c = cfg["appareils"].get(mac, {})
            v = E.voisins.get(mac, {})
            a = E.agents.get(mac, {})
            d = E.debits[mac].lire() if mac in E.debits else None
            manuel = mac.startswith("man-")
            present = mac == E.moi or (v.get("vu") and now - v["vu"] < PRESENCE_S) or d is not None
            ip = v.get("ip") or a.get("ip") or c.get("ip")
            if mac == E.moi:
                ip = ip or ip_locale(E.iface)
            vend = "" if manuel else E.vendeur(mac)
            appareils[mac] = {
                "mac": mac, "manuel": manuel,
                "nom": c.get("nom") or a.get("nom") or v.get("dns") or vend or mac,
                "type": c.get("type", "inconnu"), "ip": ip, "dns": v.get("dns"), "vendeur": vend,
                "present": bool(present) if not manuel else None, "vu": v.get("vu") or None, "connu": bool(c),
                "mesure": d is not None, "source": ("mini-PC" if mac == E.moi else "agent") if d else None,
                "vers": d[0] if d else None, "depuis": d[1] if d else None,
                "vitesse": int(E._lire(f"/sys/class/net/{E.iface}/speed", "0") or 0) if mac == E.moi
                else a.get("vitesse"),
                "branche": c.get("branche"), "auto": False,
            }
            if demo and appareils[mac]["branche"]:
                appareils[mac].update(present=True, mesure=True, source="démo",
                                      vers=marche(E, "a" + mac + "v", 2e6, 2e5, .04),
                                      depuis=marche(E, "a" + mac + "d", 6e5, 6e4, .04))

        # -- internet (antenne Starlink)
        sl = dict(E.starlink)
        frais = sl.get("etat") == "en ligne" and now - sl.get("t", 0) < 6
        internet = {"etat": sl.get("etat"), "detail": sl.get("detail")}
        if frais:
            for k in ("down", "up", "latence", "pertes", "uptime", "version", "materiel", "pays", "azimut", "elevation"):
                internet[k] = sl[k]
        if demo:
            internet.update(etat="en ligne", down=marche(E, "netd", 25e6, 2e6, .05), up=marche(E, "netu", 3e6, 3e5, .05),
                            latence=25 + 8 * math.sin(now / 7) + random.uniform(0, 4), pertes=0.0)

        # -- ports des équipements
        eqs, pidx = [], {}
        for e in eqs_cfg:
            st = E.snmp.get(e["id"]) if e.get("gere") else None
            en_ligne = bool(st and st["etat"] == "en ligne")
            ports = []
            for p in ports_de(e):
                pe = {"id": p, "lien": None, "vitesse": None, "alias": None, "vers": None, "depuis": None,
                      "macs": [], "cable": None, "appareils": [], "mesure": False}
                if en_ligne:
                    pe["lien"] = st["ports"].get(p, {}).get("lien")
                    pe["vitesse"] = st.get("vitesses", {}).get(p)
                    pe["alias"] = st.get("alias", {}).get(p)
                    pe["macs"] = st.get("macs", {}).get(p, [])
                    r = E.debits_snmp.get((e["id"], p))
                    r = r.lire() if r else None
                    if r:
                        pe.update(vers=r[0], depuis=r[1], mesure=True)
                ports.append(pe)
                pidx[(e["id"], p)] = pe
            etat, detail = "sans gestion", "non administrable : liens et trafic déduits des voisins"
            if e.get("gere"):
                etat, detail = (st["etat"], st["detail"]) if st else ("inconnu", "démarrage…")
            if e.get("style") == "starlink":
                etat = "en ligne" if internet.get("etat") == "en ligne" else (internet.get("etat") or "inconnu")
                # un seul port LAN câblé : tout le trafic internet passe par lui (mesuré par l'antenne)
                cables_eq = [p for p in ports if any(c[k] == [e["id"], p["id"]] for c in cfg.get("cables", []) for k in ("a", "b"))]
                if len(cables_eq) == 1 and internet.get("etat") == "en ligne" and internet.get("down") is not None:
                    cables_eq[0].update(lien=True, mesure=True, vers=internet["down"], depuis=internet["up"])
                detail = "antenne Starlink : " + ("en ligne" if etat == "en ligne" else (internet.get("detail") or "muette"))
            elif e.get("mac") and not e.get("gere") and (norm_mac(e["mac"]) == E.moi or now - E.agents.get(norm_mac(e["mac"]), {}).get("vu", 0) < 10):
                mac = norm_mac(e["mac"])
                r = E.debits[mac].lire() if mac in E.debits else None
                if mac == E.moi:
                    a = {"vitesse": int(E._lire(f"/sys/class/net/{E.iface}/speed", "0") or 0) or None}
                    etat, detail = "en ligne", "cette machine fait tourner le tableau"
                else:
                    a = E.agents[mac]
                    etat, detail = "en ligne", f"agent sur la machine ({a['ip']})"
                # l'agent mesure une seule carte : on sait laquelle s'il n'y a qu'une prise, ou une seule de câblée
                cables_eq = [p for p in ports if any(c[k] == [e["id"], p["id"]] for c in cfg.get("cables", []) for k in ("a", "b"))]
                prise = ports[0] if len(ports) == 1 else cables_eq[0] if len(cables_eq) == 1 else None
                if r and prise:
                    prise.update(lien=True, mesure=True, vers=r[1], depuis=r[0], vitesse=a.get("vitesse"))
            elif e.get("mac") and not e.get("gere"):
                v = E.voisins.get(norm_mac(e["mac"]), {})
                vu = v.get("vu") and now - v["vu"] < PRESENCE_S
                etat, detail = ("présent", f"répond sur le réseau ({v.get('ip') or e['mac']})") if vu else \
                    ("absent", "pas vu sur le réseau" + (f" depuis {heure(v['vu'])}" if v.get("vu") else ""))
            nas = None
            if e.get("style") == "nas2u":
                mac = norm_mac(e.get("mac"))
                d = disques_nas(E, mac, demo)
                r = E.debits[mac].lire() if mac in E.debits else None
                nas = {"baies": max(int(e.get("baies", 8)), len(d or [])), "disques": d or [],
                       "activite": activite_nas(d, *((r[0] / 8, r[1] / 8) if r and not demo else (0, 0))) if d else
                       "Disques inconnus : lance agent.py --disques sur le NAS"}
            systeme = systeme_machine(E, e, norm_mac(e.get("mac")), demo) if e.get("style") in ("pc2u", "minipc") else None
            if demo and e.get("style") in MACHINES:
                etat, detail = "en ligne", "démo : mesures simulées"
            eqs.append({"id": e["id"], "nom": e.get("nom", e["id"]), "nas": nas, "systeme": systeme,
                        "tableau": bool(e.get("mac")) and norm_mac(e["mac"]) == E.moi, "genre": e.get("genre", "switch"),
                        "style": e.get("style", "generique"), "gere": bool(e.get("gere")), "modele": e.get("modele", ""),
                        "vitesse_ports": e.get("vitesse", 1000 if e.get("style") in (*CISCO, *MACHINES) else 100),
                        "mac": e.get("mac"), "etat": etat, "detail": detail, "ports": ports,
                        "snmp_hote": (e.get("snmp") or {}).get("hote") if e.get("gere") else None,
                        "port_admin": e.get("port_admin")})

        # -- démo : trafic simulé sur les ports occupés des équipements administrables
        occupes = set()
        for c in cfg.get("cables", []):
            occupes.add(tuple(c["a"]))
            occupes.add(tuple(c["b"]))
        for m, a in cfg["appareils"].items():
            if a.get("branche"):
                occupes.add(tuple(a["branche"]))
        if demo:
            for e in eqs:
                if e["gere"]:
                    e.update(etat="en ligne", detail="démo : trafic simulé")
                    # le mini-PC sur son port d'administration, comme le placerait le SNMP
                    pa = e.get("port_admin")
                    moi = appareils.get(E.moi)
                    if pa and moi and not moi["branche"] and (e["id"], pa) not in occupes:
                        moi.update(branche=[e["id"], pa], auto=True, present=True, mesure=True, source="démo",
                                   vers=marche(E, "moiv", 1e6, 1e5, .04), depuis=marche(E, "moid", 3e5, 3e4, .04))
                        occupes.add((e["id"], pa))
                    for pe in e["ports"]:
                        if (e["id"], pe["id"]) in occupes:
                            pe.update(lien=True, vitesse=pe["vitesse"] or 100, mesure=True,
                                      vers=marche(E, e["id"] + pe["id"] + "v", 3e6, 3e5, .04),
                                      depuis=marche(E, e["id"] + pe["id"] + "d", 1e6, 1e5, .04))

        # -- câbles : le trafic vient du bout administrable (ou d'un appareil mesuré)
        cables = []
        for c in cfg.get("cables", []):
            pa, pb = pidx.get(tuple(c["a"])), pidx.get(tuple(c["b"]))
            if not pa or not pb:
                continue
            cab = {"id": c["id"], "a": c["a"], "b": c["b"], "couleur": c.get("couleur"), "lien": None,
                   "ab": None, "ba": None, "vitesse": None}
            if pa["mesure"]:
                cab.update(lien=pa["lien"], ab=pa["vers"], ba=pa["depuis"], vitesse=pa["vitesse"])
            elif pb["mesure"]:
                cab.update(lien=pb["lien"], ab=pb["depuis"], ba=pb["vers"], vitesse=pb["vitesse"])
            elif pa["lien"] is not None or pb["lien"] is not None:
                cab["lien"] = pa["lien"] if pa["lien"] is not None else pb["lien"]
            for pe, sens in ((pa, "a"), (pb, "b")):
                pe["cable"] = {"id": c["id"], "vers": c["b"] if sens == "a" else c["a"]}
                if not pe["mesure"]:
                    if cab["ab"] is not None:
                        pe.update(vers=cab["ab"] if sens == "a" else cab["ba"],
                                  depuis=cab["ba"] if sens == "a" else cab["ab"])
                    if pe["lien"] is None:
                        pe["lien"] = cab["lien"]
                    pe["vitesse"] = pe["vitesse"] or cab["vitesse"]
            cables.append(cab)

        # -- appareils branchés à la main
        for mac, ap in appareils.items():
            br = ap["branche"]
            pe = pidx.get(tuple(br)) if br else None
            if not pe:
                ap["branche"] = None
                continue
            pe["appareils"].append(mac)
            if not pe["mesure"]:
                if ap["mesure"]:
                    pe.update(vers=ap["vers"], depuis=ap["depuis"])
                if ap["present"] is not None and not pe["lien"]:
                    pe["lien"] = ap["present"]
                pe["vitesse"] = pe["vitesse"] or ap["vitesse"]
            elif not ap["mesure"]:
                ap.update(vers=pe["vers"], depuis=pe["depuis"], mesure=pe["vers"] is not None,
                          source=ap["source"] or "compteurs du switch")

        # -- placement automatique : MAC vues sur un port administrable libre (3 au plus)
        for e in eqs:
            if not e["gere"]:
                continue
            for pe in e["ports"]:
                if pe["cable"] or pe["appareils"] or not pe["macs"] or len(pe["macs"]) > 3:
                    if len(pe["macs"]) > 3 and not pe["cable"]:
                        pe["plusieurs"] = len(pe["macs"])
                    continue
                for m in pe["macs"]:
                    ap = appareils.get(m)
                    if ap and not ap["branche"]:
                        ap.update(branche=[e["id"], pe["id"]], auto=True)
                        if not ap["mesure"] and pe["vers"] is not None:
                            ap.update(vers=pe["vers"], depuis=pe["depuis"], mesure=True, source="compteurs du switch")
                        pe["appareils"].append(m)

        for e in eqs:
            v = [p["vers"] for p in e["ports"] if p["vers"] is not None]
            d = [p["depuis"] for p in e["ports"] if p["depuis"] is not None]
            e["total"] = {"vers": sum(v) if v else None, "depuis": sum(d) if d else None}
            e["actifs"] = sum(1 for p in e["ports"] if p["lien"])
    return {"t": now, "demo": demo, "titre": cfg.get("titre", "Patchbay"), "equipements": eqs, "cables": cables, "appareils": appareils,
            "types": TYPES, "genres": GENRES, "styles": STYLES, "internet": internet}


def enregistrer(hist, snap):
    t = round(snap["t"], 1)
    for e in snap["equipements"]:
        for p in e["ports"]:
            if p["vers"] is not None or f"eq/{e['id']}/{p['id']}" in hist:
                hist.setdefault(f"eq/{e['id']}/{p['id']}", deque(maxlen=HIST)).append((t, p["vers"], p["depuis"]))
        hist.setdefault(f"eq/{e['id']}", deque(maxlen=HIST)).append((t, e["total"]["vers"], e["total"]["depuis"]))
        for d in (e["nas"] or {}).get("disques", []):
            hist.setdefault(f"disque/{e['id']}/{d['nom']}", deque(maxlen=HIST)).append((t, d["ecriture"], d["lecture"]))
    for c in snap["cables"]:
        hist.setdefault(f"cable/{c['id']}", deque(maxlen=HIST)).append((t, c["ab"], c["ba"]))
    net = snap.get("internet", {})
    hist.setdefault("internet", deque(maxlen=HIST)).append((t, net.get("down"), net.get("up"), net.get("latence")))
    for mac, a in snap["appareils"].items():
        hist.setdefault(f"app/{mac}", deque(maxlen=HIST)).append((t, a["vers"], a["depuis"]))


def boucle_instantane(E):
    """Chaque seconde : l'instantané réel et celui de la démo (flux séparés)."""
    while True:
        debut = time.time()
        try:
            reel = construire(E)
            demo = construire(E, demo=True)
            with E.v:
                enregistrer(E.hist, reel)
                enregistrer(E.hist_demo, demo)
            b1 = json.dumps(reel, ensure_ascii=False, separators=(",", ":")).encode()
            b2 = json.dumps(demo, ensure_ascii=False, separators=(",", ":")).encode()
            with E.cond:
                E.instantane, E.instantane_demo = b1, b2
                E.cond.notify_all()
        except Exception as e:
            journal("instantané:", repr(e))
        time.sleep(max(0.05, 1.0 - (time.time() - debut)))


# --------------------------------------------------------------------------- HTTP

TYPES_MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
              ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
              ".ico": "image/x-icon"}


class Gestionnaire(BaseHTTPRequestHandler):
    server_version = "TableauReseau/2.0"
    E = None

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        demo = q.get("demo", ["0"])[0] == "1"
        if u.path == "/api/flux":
            return self._flux(demo)
        if u.path == "/api/etat":
            with self.E.cond:
                b = self.E.instantane
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
            return
        if u.path == "/api/session":
            return self._json({"connecte": self._session(), "protege": bool(self.E.cfg.d.get("admin"))})
        if u.path == "/api/serie/flux":
            if not self._session():
                return self._json({"erreur": "connexion requise"}, 401)
            return self._serie_flux()
        if u.path.startswith("/api/cisco/"):
            if not self._session():
                return self._json({"erreur": "connexion requise"}, 401)
            try:
                if u.path == "/api/cisco/etat":
                    return self._json(self.E.admin.etat())
                if u.path == "/api/cisco/config":
                    return self._json({"texte": self.E.admin.config_texte()})
                if u.path == "/api/cisco/journal":
                    return self._json({"texte": self.E.admin.journal_switch()})
            except Exception as e:
                return self._json({"erreur": str(e)}, 502)
            return self._json({"erreur": "introuvable"}, 404)
        if u.path == "/api/historique":
            cle = q.get("cle", [""])[0]
            with self.E.v:
                h = list((self.E.hist_demo if demo else self.E.hist).get(cle, []))
            return self._json({"cle": cle, "points": h})
        chemin = "index.html" if u.path in ("/", "") else u.path.lstrip("/")
        complet = os.path.realpath(os.path.join(STATIQUE, chemin))
        if not complet.startswith(os.path.realpath(STATIQUE) + os.sep) or not os.path.isfile(complet):
            return self._json({"erreur": "introuvable"}, 404)
        with open(complet, "rb") as f:
            b = f.read()
        self.send_response(200)
        self.send_header("Content-Type", TYPES_MIME.get(os.path.splitext(complet)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(b)

    def _flux(self, demo):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        try:
            with self.E.cond:
                b = self.E.instantane_demo if demo else self.E.instantane
            while True:
                self.wfile.write(b"data: " + b + b"\n\n")
                self.wfile.flush()
                with self.E.cond:
                    self.E.cond.wait(timeout=15)
                    b = self.E.instantane_demo if demo else self.E.instantane
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    # ---- sessions des Réglages (mot de passe défini par --mot-de-passe)
    SESSIONS = {}

    def _jeton(self):
        for morceau in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = morceau.strip().partition("=")
            if k == "tableau_jeton":
                return v
        return None

    def _session(self):
        if not self.E.cfg.d.get("admin"):
            return False
        j = self._jeton()
        fin = self.SESSIONS.get(j) if j else None
        if fin and fin > time.time():
            return True
        self.SESSIONS.pop(j, None)
        return False

    def _connexion(self, corps):
        a = self.E.cfg.d.get("admin") or {}
        if not a:
            return self._json({"erreur": "aucun mot de passe défini sur le serveur"}, 403)
        calc = hashlib.pbkdf2_hmac("sha256", str(corps.get("mot_de_passe", "")).encode(),
                                   bytes.fromhex(a["sel"]), a.get("tours", 200000)).hex()
        if not hmac.compare_digest(calc, a["hash"]):
            time.sleep(1.5)
            journal("connexion refusée depuis", self.client_address[0])
            return self._json({"erreur": "mot de passe incorrect"}, 403)
        j = secrets.token_urlsafe(24)
        self.SESSIONS[j] = time.time() + 12 * 3600
        b = json.dumps({"ok": True}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Set-Cookie", f"tableau_jeton={j}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200")
        self.end_headers()
        self.wfile.write(b)

    def _cisco_post(self, chemin, corps):
        A = self.E.admin
        if chemin == "/api/cisco/port":
            erreurs, jeton = A.regler_port(str(corps["port"]), corps)
            return {"ok": not erreurs, "erreurs": erreurs, "confirmation": jeton}
        if chemin == "/api/cisco/vlan":
            erreurs, jeton = A.regler_vlan(corps["action"], corps["id"], corps.get("nom", ""))
            return {"ok": not erreurs, "erreurs": erreurs, "confirmation": jeton}
        if chemin == "/api/cisco/confirmer":
            return {"ok": A.confirmer(str(corps.get("jeton", "")))}
        if chemin == "/api/cisco/systeme":
            erreurs = A.regler_systeme(corps)
            return {"ok": not erreurs, "erreurs": erreurs}
        if chemin == "/api/cisco/heure":
            return {"ok": True, "horloge": A.mettre_a_l_heure()}
        if chemin == "/api/cisco/enregistrer":
            return {"ok": A.enregistrer()}
        if chemin == "/api/cisco/console":
            return {"ok": True, "sortie": A.console(corps.get("commandes", ""))}
        return None

    # ---- console série (protégée par la même session que les réglages)
    def _serie_flux(self):
        S = self.E.serie
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        try:
            with S.cond:
                donnees, seq = bytes(S.tampon[-16384:]), S.seq
            self.wfile.write(b"data: " + json.dumps({"d": base64.b64encode(donnees).decode(), "etat": S.etat}).encode() + b"\n\n")
            self.wfile.flush()
            while True:
                with S.cond:
                    S.cond.wait(timeout=15)
                    nouveau = S.seq - seq
                    donnees = bytes(S.tampon[-nouveau:]) if 0 < nouveau <= len(S.tampon) else b""
                    seq = S.seq
                self.wfile.write(b"data: " + json.dumps({"d": base64.b64encode(donnees).decode(), "etat": S.etat}).encode() + b"\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def _serie_post(self, chemin, corps):
        S = self.E.serie
        if chemin == "/api/serie/envoi":
            d = str(corps.get("texte", ""))[:4096].encode("latin-1", "replace")
            S.ecrire(d)
            return {"ok": True}
        if chemin == "/api/serie/break":
            S.pause()
            return {"ok": True}
        if chemin == "/api/serie/etat":
            return {"ok": True, "etat": S.etat, "lignes": S.lignes()}
        return None

    # ---- topologie : équipements, câbles, appareils
    def _equipement(self, corps):
        cfg = self.E.cfg
        action = corps.get("action", "modifier")
        with cfg.v:
            eqs = cfg.d.setdefault("equipements", [])
            if action == "ordonner":
                ordre = [str(x) for x in corps["ordre"]]
                if sorted(ordre) != sorted(e["id"] for e in eqs):
                    raise ValueError("la baie a changé entre-temps, recommence")
                eqs.sort(key=lambda e: ordre.index(e["id"]))
                cfg.sauver()
                return {"ok": True}
            if action == "creer":
                e = {"id": None}
                eqs.append(e)
            else:
                e = cfg.equipement(str(corps.get("id")))
                if not e:
                    raise ValueError("équipement inconnu")
            # la MAC compte : c'est elle qu'on suit quand l'adresse change
            acces = lambda x: ((x.get("snmp") or {}).get("hote"), (x.get("snmp") or {}).get("communaute"), x.get("port_admin"),
                               x.get("mac") if x.get("gere") else None)
            avant = None if action == "creer" else acces(e)
            if action == "supprimer":
                for p in ports_de(e):
                    cfg.liberer(e["id"], p)
                eqs.remove(e)
                cfg.sauver()
                return {"ok": True}
            if action in ("monter", "descendre"):
                i = eqs.index(e)
                j = i - 1 if action == "monter" else i + 1
                if 0 <= j < len(eqs):
                    eqs[i], eqs[j] = eqs[j], eqs[i]
                cfg.sauver()
                return {"ok": True}
            if "nom" in corps or action == "creer":
                nom = str(corps.get("nom", "")).strip()[:40]
                if not nom:
                    raise ValueError("nom vide")
                e["nom"] = nom
            if e["id"] is None:
                base = re.sub(r"[^a-z0-9]+", "-", e["nom"].lower()).strip("-")[:20] or "rack"
                e["id"], n = base, 2
                while sum(1 for x in eqs if x["id"] == e["id"]) > 1:
                    e["id"], n = f"{base}-{n}", n + 1
            if "genre" in corps:
                if corps["genre"] not in GENRES:
                    raise ValueError("genre inconnu")
                e["genre"] = corps["genre"]
            e.setdefault("genre", "switch")
            if "style" in corps:
                if corps["style"] not in STYLES:
                    raise ValueError("style inconnu")
                e["style"] = corps["style"]
            e.setdefault("style", "generique")
            if "modele" in corps:
                e["modele"] = str(corps["modele"]).strip()[:40]
            if "vitesse" in corps:
                e["vitesse"] = 1000 if int(corps["vitesse"]) >= 1000 else 100
            if "ports" in corps and e["style"] not in CISCO:
                n, maxi = int(corps["ports"]), 4 if e["style"] in MACHINES else 52
                if not 1 <= n <= maxi:
                    raise ValueError(f"1 à {maxi} ports")
                for p in ports_de(e)[n:]:
                    cfg.liberer(e["id"], p)
                e["ports"] = n
            e.setdefault("ports", 1 if e["style"] in MACHINES else 8)
            if "baies" in corps and e["style"] == "nas2u":
                n = int(corps["baies"])
                if not 1 <= n <= 16:
                    raise ValueError("1 à 16 baies")
                e["baies"] = n
            if "mac" in corps:
                m = norm_mac(corps["mac"])
                if m and not re.fullmatch(r"([0-9a-f]{2}:){5}[0-9a-f]{2}", m):
                    raise ValueError("adresse MAC invalide")
                e["mac"] = m or None
                if m and m in cfg.d["appareils"]:
                    cfg.d["appareils"][m].pop("branche", None)
            if "gere" in corps:
                e["gere"] = bool(corps["gere"])
            if e.get("gere") or "snmp" in corps:
                s = e.setdefault("snmp", {"hote": "", "communaute": "", "vlans": [1]})
                n = corps.get("snmp") or {}
                h = str(n.get("hote", s["hote"])).strip()
                if h != s["hote"]:
                    if h:
                        ipaddress.ip_address(h)
                    if s["communaute"] and not n.get("communaute"):
                        raise ValueError("nouvelle adresse : redonne aussi la communauté SNMP")
                    s["hote"] = h
                if n.get("communaute"):          # vide = garder l'ancienne (jamais renvoyée au navigateur)
                    c = str(n["communaute"]).strip()
                    if not re.fullmatch(r"[\x21-\x7e]{1,64}", c):
                        raise ValueError("communauté SNMP invalide")
                    s["communaute"] = c
            if e["style"] in CISCO and corps.get("port_admin"):
                if corps["port_admin"] not in ports_de(e):
                    raise ValueError("port d'administration inconnu")
                e["port_admin"] = corps["port_admin"]
            if avant and cfg.d.get("admin") and acces(e) != avant and not self._session():
                raise PermissionError("connecte-toi d'abord dans la fiche du switch pour changer son accès")
            cfg.sauver()
            return {"ok": True, "id": e["id"]}

    def _cable(self, corps):
        cfg = self.E.cfg
        action = corps.get("action", "creer")
        with cfg.v:
            cables = cfg.d.setdefault("cables", [])
            if action == "supprimer":
                cfg.d["cables"] = [c for c in cables if c["id"] != corps.get("id")]
                cfg.sauver()
                return {"ok": True}
            if action == "modifier":
                c = next((c for c in cables if c["id"] == corps.get("id")), None)
                if not c:
                    raise ValueError("câble inconnu")
                coul = str(corps.get("couleur") or "")
                if coul and not re.fullmatch(r"#[0-9a-fA-F]{6}", coul):
                    raise ValueError("couleur invalide")
                c["couleur"] = coul or None
                cfg.sauver()
                return {"ok": True}
            a, b = [str(x) for x in corps["a"]], [str(x) for x in corps["b"]]
            if not cfg.port_existe(*a) or not cfg.port_existe(*b):
                raise ValueError("port inconnu")
            if a == b:
                raise ValueError("un câble relie deux prises différentes")
            occ = [o for o in (cfg.occupant(*a), cfg.occupant(*b)) if o]
            if occ and not corps.get("remplacer"):
                return {"ok": False, "occupe": True,
                        "erreur": "prise déjà utilisée : remplacer ce qui y est branché ?"}
            cfg.liberer(*a)
            cfg.liberer(*b)
            c = {"id": nouvel_id("c"), "a": a, "b": b}
            cfg.d["cables"].append(c)      # liberer() a remplacé la liste
            cfg.sauver()
            return {"ok": True, "id": c["id"]}

    def _appareil(self, corps):
        cfg = self.E.cfg
        with cfg.v:
            apps = cfg.d.setdefault("appareils", {})
            if corps.get("creer"):
                mac = norm_mac(corps.get("mac")) or nouvel_id("man-")
                if not mac.startswith("man-") and not re.fullmatch(r"([0-9a-f]{2}:){5}[0-9a-f]{2}", mac):
                    raise ValueError("adresse MAC invalide")
            else:
                mac = norm_mac(corps["mac"])
            if corps.get("oublier"):
                apps.pop(mac, None)
                cfg.sauver()
                return {"ok": True}
            a = apps.setdefault(mac, {})
            if "nom" in corps:
                a["nom"] = str(corps["nom"]).strip()[:40]
            if corps.get("type") in TYPES:
                a["type"] = corps["type"]
            if "ip" in corps and mac.startswith("man-"):
                ip = str(corps["ip"]).strip()
                if ip:
                    ipaddress.ip_address(ip)
                a["ip"] = ip or None
            if "branche" in corps:
                br = corps["branche"]
                if br:
                    br = [str(br[0]), str(br[1])]
                    if not cfg.port_existe(*br):
                        raise ValueError("port inconnu")
                    occ = cfg.occupant(*br)
                    if occ and occ != ("appareil", mac) and not corps.get("remplacer"):
                        return {"ok": False, "occupe": True, "mac": mac,
                                "erreur": "prise déjà utilisée : remplacer ce qui y est branché ?"}
                    if occ != ("appareil", mac):
                        cfg.liberer(*br)
                    a["branche"] = br
                else:
                    a.pop("branche", None)
            cfg.sauver()
            return {"ok": True, "mac": mac}

    def do_POST(self):
        u = urlparse(self.path)
        # impose le contrôle CORS du navigateur : un autre site ne peut pas envoyer d'ordres au tableau
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self._json({"erreur": "Content-Type application/json attendu"}, 415)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            corps = json.loads(self.rfile.read(min(n, 65536)) or b"{}")
        except Exception:
            return self._json({"erreur": "JSON invalide"}, 400)
        E = self.E
        if u.path == "/api/connexion":
            return self._connexion(corps)
        if u.path == "/api/deconnexion":
            self.SESSIONS.pop(self._jeton(), None)
            return self._json({"ok": True})
        if u.path.startswith(("/api/cisco/", "/api/serie/")):
            if not self._session():
                return self._json({"erreur": "connexion requise"}, 401)
            try:
                r = (self._cisco_post if u.path.startswith("/api/cisco/") else self._serie_post)(u.path, corps)
            except (KeyError, ValueError, TypeError) as e:
                return self._json({"erreur": f"réglage refusé : {e}"}, 400)
            except Exception as e:
                return self._json({"erreur": str(e)}, 502)
            return self._json(r) if r is not None else self._json({"erreur": "introuvable"}, 404)
        try:
            if u.path == "/api/agent":
                recevoir_agent(E, corps, self.client_address[0])
                return self._json({"ok": True})
            routes = {"/api/equipement": self._equipement, "/api/cable": self._cable, "/api/appareil": self._appareil}
            if u.path in routes:
                with E.cfg.v:                    # tout ou rien : une requête refusée ne laisse aucune trace
                    copie = copy.deepcopy(E.cfg.d)
                    try:
                        r = routes[u.path](corps)
                    except PermissionError as e:
                        E.cfg.d = copie
                        return self._json({"erreur": str(e)}, 401)
                    except Exception:
                        E.cfg.d = copie
                        raise
                return self._json(r, 200 if r.get("ok") or r.get("occupe") else 400)
        except (KeyError, ValueError, TypeError) as e:
            return self._json({"erreur": f"requête invalide ({e})"}, 400)
        return self._json({"erreur": "introuvable"}, 404)


def definir_mot_de_passe():
    """python3 serveur.py --mot-de-passe : protège la fiche du switch (seule l'empreinte est gardée)."""
    import getpass
    un, deux = getpass.getpass("Nouveau mot de passe : "), getpass.getpass("Encore une fois : ")
    if un != deux or len(un) < 8:
        raise SystemExit("mots de passe différents, ou moins de 8 caractères : rien n'est changé")
    cfg, sel = Config(), secrets.token_bytes(16)
    cfg.d["admin"] = {"sel": sel.hex(), "tours": 200000,
                      "hash": hashlib.pbkdf2_hmac("sha256", un.encode(), sel, 200000).hex()}
    cfg.sauver()
    print("Mot de passe enregistré. Redémarre le service pour qu'il soit pris en compte.")


def main():
    if "--mot-de-passe" in sys.argv:
        return definir_mot_de_passe()
    cfg = Config()
    E = Etat(cfg)
    E.admin = cisco_admin.Cisco(DONNEES, cfg, journal)
    E.serie = Serie(PORT_SERIE, DONNEES)
    Gestionnaire.E = E
    for f in (boucle_local, boucle_voisins, boucle_snmp, boucle_starlink, boucle_udp, boucle_instantane):
        threading.Thread(target=f, args=(E,), daemon=True, name=f.__name__).start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT_HTTP), Gestionnaire)
    srv.daemon_threads = True
    journal(f"tableau réseau sur http://0.0.0.0:{PORT_HTTP} (interface {E.iface}, moi {E.moi})")
    srv.serve_forever()


if __name__ == "__main__":
    main()
