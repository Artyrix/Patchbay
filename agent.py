#!/usr/bin/env python3
"""Agent du tableau réseau.

Chaque seconde, diffuse sur le réseau local (broadcast UDP, port 8099) les compteurs
de la carte réseau de cette machine. Le mini-PC les reçoit où qu'il soit : aucune
adresse à configurer. Ne lit que /sys/class/net, n'ouvre aucun port, ne demande aucun droit.

Usage : agent.py [interface]     (par défaut : celle de la route par défaut)
"""
import json
import socket
import subprocess
import sys
import time

PORT = 8099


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


def main():
    forcee = sys.argv[1] if len(sys.argv) > 1 else None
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
            so.sendto(json.dumps(msg).encode(), ("255.255.255.255", PORT))
        except Exception:
            iface = None
            time.sleep(4)
        time.sleep(1)


if __name__ == "__main__":
    main()
