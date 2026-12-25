#!/usr/bin/env python3
"""Agent du tableau réseau.

Chaque seconde, diffuse sur le réseau local (broadcast UDP, port 8099) les compteurs
de la carte réseau de cette machine. Le mini-PC les reçoit où qu'il soit : aucune
adresse à configurer. Ne lit que /sys et /proc, n'ouvre aucun port, ne demande aucun droit.

Usage : agent.py [--disques] [--systeme] [interface]     (par défaut : celle de la route par défaut)

--disques ajoute les compteurs de lecture et d'écriture de chaque disque et son remplissage (façade NAS).
Lire ces compteurs ne réveille pas un disque en veille. Aucun nom de fichier n'est envoyé.
--systeme ajoute la charge, la température, la mémoire et la carte graphique AMD (façades PC et mini-PC).
"""
import glob
import json
import os
import re
import socket
import subprocess
import sys
import time

PORT = 8099
TAILLE_MAX = 1400       # un paquet broadcast ne peut pas être fragmenté


def interface_defaut():
    r = subprocess.run(["ip", "-j", "route", "show", "default"], capture_output=True, text=True)
    routes = json.loads(r.stdout or "[]")
    return routes[0]["dev"] if routes else None


def lire(chemin, defaut=""):
    try:
        with open(chemin) as f:
            return f.read().strip()
    except OSError:
        return defaut


def montages():
    """Partition -> points de montage (ex. sdc1 -> ["/srv/disques/d4"])."""
    res = {}
    for l in lire("/proc/mounts").splitlines():
        c = l.split()
        if len(c) > 1 and c[0].startswith("/dev/"):
            point = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), c[1])
            res.setdefault(os.path.basename(os.path.realpath(c[0])), []).append(point)
    return res


def disques():
    """Compteurs cumulés de chaque disque. Le nom vient du plus grand système de fichiers monté (d1, d2…)."""
    montes, res = montages(), []
    for l in lire("/proc/diskstats").splitlines():
        c = l.split()
        base = "/sys/block/" + c[2]
        if not re.fullmatch(r"(sd[a-z]+|nvme\d+n\d+|vd[a-z]+|mmcblk\d+)", c[2]) or lire(base + "/removable") == "1":
            continue
        d = {"nom": c[2], "modele": lire(base + "/device/model")[:20], "taille": int(lire(base + "/size", "0")) * 512,
             "ssd": lire(base + "/queue/rotational") == "0", "lu": int(c[5]) * 512, "ecrit": int(c[9]) * 512}
        grand = 0
        for part, points in montes.items():
            if part != c[2] and not re.fullmatch(re.escape(c[2]) + r"p?\d+", part):
                continue
            try:
                s = os.statvfs(points[0])
            except OSError:
                continue
            if s.f_blocks * s.f_frsize > grand:
                grand = s.f_blocks * s.f_frsize
                d["nom"] = os.path.basename(points[0].rstrip("/")) or "système"
                d["total"], d["libre"] = grand, s.f_bavail * s.f_frsize
        res.append(d)
    return sorted(res, key=lambda d: d["nom"])


class Systeme:
    """Charge et températures de la machine. La charge du processeur est mesurée entre deux lectures."""

    def __init__(self):
        self.avant = {}
        nom = re.search(r"model name\s*:\s*(.+)", lire("/proc/cpuinfo"))
        nom = re.sub(r"\((R|TM)\)|\bCPU\b|@.*|\d+-Core.*|Processor", "", nom.group(1)).replace("AMD ", "") if nom else ""
        self.nom = " ".join(nom.split())[:32]

    def _charges(self):
        res = []
        for l in lire("/proc/stat").splitlines():
            c = l.split()
            if not re.fullmatch(r"cpu\d+", c[0]):
                continue
            v = [int(x) for x in c[1:9]]
            total, repos = sum(v), v[3] + v[4]
            t0, r0 = self.avant.get(c[0], (total, repos))
            self.avant[c[0]] = (total, repos)
            res.append(round(100 * (1 - (repos - r0) / (total - t0))) if total > t0 else 0)
        return [max(0, min(100, x)) for x in res]

    @staticmethod
    def _temperature(noms, base="/sys/class/hwmon/hwmon*"):
        for h in sorted(glob.glob(base)):
            if lire(h + "/name") in noms:
                t = [int(v) for v in (lire(f) for f in glob.glob(h + "/temp*_input")) if v.isdigit()]
                if noms[0] == "amdgpu" or lire(h + "/name") == "k10temp":
                    t = [int(lire(h + "/temp1_input", "0") or 0)]          # la valeur de référence du capteur
                if t:
                    return round(max(t) / 1000)
        return None

    def _carte(self):
        for d in sorted(glob.glob("/sys/class/drm/card*/device")):
            if not os.path.exists(d + "/gpu_busy_percent") or lire(d + "/power/runtime_status") == "suspended":
                continue                                      # une carte endormie n'est pas réveillée
            n = lambda f: int(lire(d + "/" + f, "0") or 0)
            return {"charge": n("gpu_busy_percent"), "temp": self._temperature(["amdgpu"], d + "/hwmon/hwmon*"),
                    "vram": [n("mem_info_vram_used"), n("mem_info_vram_total")]}
        return None

    def lire(self):
        m = {l.split(":")[0]: int(l.split()[1]) * 1024 for l in lire("/proc/meminfo").splitlines() if l.split()[1:]}
        return {"processeur": self.nom, "coeurs": self._charges()[:64], "temp": self._temperature(["k10temp", "zenpower", "coretemp", "cpu_thermal"]),
                "ram": [m.get("MemTotal", 0) - m.get("MemAvailable", 0), m.get("MemTotal", 0)],
                "allume": int(float(lire("/proc/uptime", "0").split()[0])), "carte": self._carte()}


def paquet(msg):
    """Message en JSON, allégé s'il le faut pour tenir dans un seul paquet."""
    b = json.dumps(msg).encode()
    if len(b) > TAILLE_MAX:
        for d in msg.get("disques", []):
            d.pop("modele", None)
        b = json.dumps(msg).encode()
    while len(b) > TAILLE_MAX and msg.get("disques"):
        msg["disques"].pop()
        b = json.dumps(msg).encode()
    return b


def main():
    args = sys.argv[1:]
    avec_disques = "--disques" in args
    systeme = Systeme() if "--systeme" in args else None
    args = [a for a in args if not a.startswith("--")]
    forcee = args[0] if args else None
    so = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    so.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    nom = socket.gethostname().split(".")[0]
    iface, verif = None, 0.0
    while True:
        try:
            if forcee:
                iface = forcee
            elif iface is None or time.time() - verif > 30:
                iface, verif = interface_defaut(), time.time()
            if not iface:
                time.sleep(5)
                continue
            base = f"/sys/class/net/{iface}"
            vitesse = int(lire(base + "/speed", "0") or 0)
            msg = {
                "tableau": "agent", "nom": nom, "mac": lire(base + "/address"),
                "rx": int(lire(base + "/statistics/rx_bytes", "0")),
                "tx": int(lire(base + "/statistics/tx_bytes", "0")),
                "vitesse": vitesse if vitesse > 0 else None,
            }
            if avec_disques:
                msg["disques"] = disques()
            if systeme:
                msg["systeme"] = systeme.lire()
            so.sendto(paquet(msg), ("255.255.255.255", PORT))
        except Exception:
            iface = None
            time.sleep(4)
        time.sleep(1)


if __name__ == "__main__":
    main()
