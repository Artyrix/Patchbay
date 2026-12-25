#!/usr/bin/env python3
"""Agent du tableau réseau.

Chaque seconde, diffuse sur le réseau local (broadcast UDP, port 8099) les compteurs
de la carte réseau de cette machine. Le mini-PC les reçoit où qu'il soit : aucune
adresse à configurer. Ne lit que /sys et /proc, n'ouvre aucun port, ne demande aucun droit.

Usage : agent.py [--disques] [interface]     (par défaut : celle de la route par défaut)

--disques ajoute les compteurs de lecture et d'écriture de chaque disque et son remplissage (façade NAS).
Lire ces compteurs ne réveille pas un disque en veille. Aucun nom de fichier n'est envoyé.
"""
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
    args = [a for a in args if a != "--disques"]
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
            so.sendto(paquet(msg), ("255.255.255.255", PORT))
        except Exception:
            iface = None
            time.sleep(4)
        time.sleep(1)


if __name__ == "__main__":
    main()
