"""Administration d'un Cisco (Catalyst 2960 ou routeur C891F) depuis le tableau réseau.

Le serveur parle au Cisco en SSH (clé RSA dédiée) et lui envoie des
lignes de CLI sur l'entrée standard. Rien n'est enregistré au démarrage du switch tant que
l'utilisateur ne clique pas « Enregistrer » (write memory) : un redémarrage du switch efface
donc toute erreur non enregistrée.

Garde-fous :
  - le port du mini-PC (port_admin) ne peut changer que de description ;
  - les VLAN 1, 99 et 1002-1005 ne peuvent pas être supprimés ;
  - chaque changement de port ou de VLAN doit être confirmé par le navigateur dans les 60 s :
    si la page a perdu le contact (port d'arrivée coupé, mauvais VLAN…), l'ancien réglage est remis.
"""
import os
import re
import subprocess
import threading
import time
import unicodedata

PROMPT = re.compile(r"^([A-Za-z][\w.-]*)(\([\w-]+\))?#(.*)$")
VLANS_PROTEGES = {1, 99, 1002, 1003, 1004, 1005}
DELAI_CONFIRMATION = 60
UTILISATEUR = os.environ.get("RESEAU_SSH_UTILISATEUR", "netadm")    # compte du switch, niveau 15


# Ce qui change d'un modèle à l'autre. « routes » : ports de routeur (WAN), hors du switch intégré.
MODELES = {
    "cisco2960": {"ports": [f"Fa0/{i}" for i in range(1, 49)] + ["Gi0/1", "Gi0/2"], "admin": "Fa0/48", "routes": (),
                  "vlans": "show vlan brief", "mode": "auto", "portfast": " edge", "bpduguard": True, "vitesse": 100},
    "cisco891": {"ports": [f"Gi{i}" for i in range(9)] + ["Fa0"], "admin": "Gi3", "routes": ("Gi8", "Fa0"),
                 "vlans": "show vlan-switch brief", "mode": "access", "portfast": "", "bpduguard": False, "vitesse": 1000},
}


def nom_long(p):
    return p.replace("Fa", "FastEthernet").replace("Gi", "GigabitEthernet")


def nom_court(p):
    m = re.match(r"(FastEthernet|GigabitEthernet)(\d+(?:/\d+)?)$", p or "")
    if not m:
        return None
    return {"FastEthernet": "Fa", "GigabitEthernet": "Gi"}[m.group(1)] + m.group(2)


def ascii_propre(s, n):
    """Texte accepté par IOS : ASCII imprimable, sans « ? » (aide en ligne)."""
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode()
    s = re.sub(r"[^A-Za-z0-9 _.,:;()/+=@#'&*<>\[\]-]", "", s)
    return re.sub(r"\s+", " ", s).strip()[:n]


def liste_vlans(s):
    """« 1,99,10-20 » -> chaîne normalisée, ou « all »."""
    s = str(s or "").strip().lower().replace(" ", "")
    if s in ("", "tous", "all"):
        return "all"
    morceaux = []
    for m in s.split(","):
        r = re.fullmatch(r"(\d{1,4})(?:-(\d{1,4}))?", m)
        if not r:
            raise ValueError(f"liste de VLAN invalide : {m}")
        a, b = int(r.group(1)), int(r.group(2) or r.group(1))
        if not (1 <= a <= b <= 4094):
            raise ValueError(f"VLAN hors limites : {m}")
        morceaux.append(f"{a}-{b}" if b != a else str(a))
    return ",".join(morceaux)


def vlan_num(v):
    v = int(v)
    if not 1 <= v <= 4094:
        raise ValueError("VLAN hors limites (1-4094)")
    return v


# --------------------------------------------------------------------------- lecture

def decouper(sortie):
    """Sortie brute d'une session -> [(commande, texte)] en suivant les invites « Nom#cmd »."""
    blocs, cmd, lignes = [], None, []
    for l in sortie.replace("\r", "").split("\n"):
        m = PROMPT.match(l)
        if m:
            if cmd is not None:
                blocs.append((cmd, "\n".join(lignes)))
            cmd, lignes = m.group(3).strip(), []
        elif cmd is not None:
            lignes.append(l)
    if cmd is not None:
        blocs.append((cmd, "\n".join(lignes)))
    return blocs


def lire_running(txt, mode="auto"):
    """Configuration des interfaces, nom d'hôte et lignes globales utiles."""
    res = {"hostname": None, "ports": {}, "vlan_ifs": {}, "contact": "", "emplacement": ""}
    courant = None
    for l in txt.split("\n"):
        if l.startswith("hostname "):
            res["hostname"] = l.split(None, 1)[1].strip()
        elif l.startswith("snmp-server contact "):
            res["contact"] = l[20:].strip()
        elif l.startswith("snmp-server location "):
            res["emplacement"] = l[21:].strip()
        m = re.match(r"^interface (\S+)", l)
        if m:
            court = nom_court(m.group(1))
            if court:
                courant = res["ports"].setdefault(court, {
                    "description": "", "actif": True, "mode": mode, "vlan": 1, "natif": 1,
                    "autorises": "all", "vitesse": "auto", "duplex": "auto",
                    "portfast": False, "bpduguard": False})
            elif m.group(1).startswith("Vlan"):
                courant = res["vlan_ifs"].setdefault(m.group(1), {"lignes": []})
            else:
                courant = None
            continue
        if not l.startswith(" "):
            courant = None
            continue
        if courant is None:
            continue
        s = l.strip()
        if "lignes" in courant:
            courant["lignes"].append(s)
            continue
        if s.startswith("description "):
            courant["description"] = s[12:]
        elif s == "shutdown":
            courant["actif"] = False
        elif s.startswith("switchport mode "):
            courant["mode"] = s.split()[-1]
        elif s.startswith("switchport access vlan "):
            courant["vlan"] = int(s.split()[-1])
        elif s.startswith("switchport trunk native vlan "):
            courant["natif"] = int(s.split()[-1])
        elif s.startswith("switchport trunk allowed vlan add "):
            courant["autorises"] += "," + s.split()[-1]
        elif s.startswith("switchport trunk allowed vlan "):
            courant["autorises"] = s.split()[-1]
        elif s.startswith("speed "):
            courant["vitesse"] = s.split()[-1]
        elif s.startswith("duplex "):
            courant["duplex"] = s.split()[-1]
        elif s.startswith("spanning-tree portfast"):
            courant["portfast"] = True
        elif s == "spanning-tree bpduguard enable":
            courant["bpduguard"] = True
    return res


def lire_status(txt):
    """« show interfaces status » (colonnes alignées sur l'en-tête)."""
    res, cols = {}, None
    for l in txt.split("\n"):
        if l.startswith("Port ") and "Status" in l:
            cols = [l.index(c) for c in ("Port", "Name", "Status", "Vlan", "Duplex", "Speed", "Type")]
            continue
        if not cols or not l.strip():
            continue
        champ = lambda i: l[cols[i]:cols[i + 1] if i + 1 < len(cols) else None].strip()
        p = champ(0)
        if re.fullmatch(r"(Fa|Gi)\d+(/\d+)?", p):
            res[p] = {"etat": champ(2), "vlan": champ(3), "duplex": champ(4), "vitesse": champ(5),
                      "type": champ(6)}
    return res


def lire_vlans(txt):
    res, cur = [], None
    for l in txt.split("\n"):
        m = re.match(r"^(\d+)\s+(\S+)\s+(\S+)\s*(.*)$", l)
        if m:
            cur = {"id": int(m.group(1)), "nom": m.group(2), "etat": m.group(3),
                   "ports": [p.strip() for p in m.group(4).split(",") if p.strip()]}
            res.append(cur)
        elif cur and l.startswith(" ") and l.strip():
            cur["ports"] += [p.strip() for p in l.split(",") if p.strip()]
    return [v for v in res if v["id"] < 1002]


def lire_version(txt):
    def cherche(motif):
        m = re.search(motif, txt, re.M)
        return m.group(1).strip() if m else None
    return {"ios": cherche(r"Cisco IOS Software, .*?Version ([^,]+)"),
            "uptime": cherche(r"uptime is (.+)$"),
            "redemarrage": cherche(r"System returned to ROM by (.+)$"),
            "modele": cherche(r"^Model number\s*:\s*(\S+)") or cherche(r"^Cisco (\S+) \(revision"),
            "serie": cherche(r"^System serial number\s*:\s*(\S+)") or cherche(r"^Processor board ID (\S+)"),
            "mac": cherche(r"^Base ethernet MAC Address\s*:\s*(\S+)"),
            "alim": cherche(r"^Power supply part number\s*:\s*(\S+)"),
            "image": cherche(r'System image file is "([^"]+)"')}


def lire_env(txt):
    """« show env all » -> une ligne par élément surveillé, « … is OK » quand tout va bien."""
    lignes = [l.strip() for l in txt.split("\n") if l.strip()]
    if any(re.search(r" is \w", l) for l in lignes):
        return lignes                                   # Catalyst : déjà sous cette forme
    res = []
    for l in lignes:
        m = re.match(r"(.+?)\s*:\s*(.+?)\.?$", l)
        if m and "Type:" not in l:
            m = re.match(r"(.+?) : (.+)", re.sub(r"^Internal (Power Supply)\s+(\S+) Output Status", r"\1 \2", m.group(1)) + " : " + m.group(2))
            res.append(f"{m.group(1)} is OK" if m.group(2).lower() == "normal" else f"{m.group(1)} : {m.group(2)}")
        elif re.match(r"Battery ", l):
            res.append("Clock battery is OK" if l.startswith("Battery OK") else l)
    return res


MOIS = {m: i + 1 for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])}


def date_config(txt, entete):
    """« ! Last configuration change at 01:49:23 CET Mon Mar 1 1993 » -> horodatage (heure du switch)."""
    m = re.search(r"^! " + entete + r" at (\d+):(\d+):(\d+) \S+ \w+ (\w+) (\d+) (\d{4})", txt, re.M)
    if not m:
        return None
    h, mi, se, mo, j, a = m.groups()
    return time.mktime((int(a), MOIS.get(mo, 1), int(j), int(h), int(mi), int(se), 0, 0, -1))


def normaliser_config(txt):
    garde = []
    for l in txt.split("\n"):
        s = l.rstrip()
        if not s or s == "!" or s.startswith(("Building configuration", "Current configuration",
                                             "! Last configuration change", "! NVRAM config last updated",
                                             "Using ")):
            continue
        garde.append(s)
    return garde


def masquer(txt):
    """Retire de l'affichage les condensats de mots de passe, la communauté SNMP et les clés."""
    sortie, dans_cle = [], False
    for l in txt.split("\n"):
        s = l.strip()
        if dans_cle:
            if s in ("quit", "exit") or not re.fullmatch(r"[0-9A-Fa-f ]+|[A-Za-z0-9+/=]+", s):
                dans_cle = False
            else:
                continue
        if s.startswith(("certificate self-signed", "key-string")):
            sortie.append(l + "  [masqué]")
            dans_cle = True
            continue
        l = re.sub(r"\b(secret|password)( \d)? \S+", r"\1\2 ***", l)
        l = re.sub(r"^(snmp-server community) \S+", r"\1 ***", l)
        sortie.append(l)
    return "\n".join(sortie)


# --------------------------------------------------------------------------- pilotage

class Cisco:
    def __init__(self, donnees, cfg, journal):
        self.cfg = cfg
        self.journal = journal
        self.cle = os.path.join(donnees, "cle_cisco")
        self.hotes = os.path.join(donnees, "known_hosts")
        self.verrou = threading.Lock()
        self.attente = {}          # jeton de confirmation -> (échéance, commandes d'annulation, libellé)
        self.attente_v = threading.Lock()
        self.historique = []       # dernières actions appliquées
        threading.Thread(target=self._boucle_annulation, daemon=True, name="cisco-annulation").start()
        threading.Thread(target=self._boucle_heure, daemon=True, name="cisco-heure").start()

    # ---- bas niveau
    def hote(self):
        sw = self.cfg.cisco()
        h = sw.get("snmp", {}).get("hote")
        if not h:
            raise RuntimeError("aucun Cisco avec une adresse d'administration dans la baie")
        return h

    def modele(self):
        return MODELES[self.cfg.cisco().get("style", "cisco2960")]

    def port_admin(self):
        return self.cfg.cisco().get("port_admin") or self.modele()["admin"]

    def session(self, lignes, delai=60):
        """Envoie les lignes dans une session CLI (mode privilégié) et rend la sortie brute."""
        if not os.path.exists(self.cle):
            raise RuntimeError("clé SSH du tableau absente (" + self.cle + ")")
        entree = "terminal length 0\nterminal width 0\n" + "\n".join(lignes) + "\nexit\n"
        cmd = ["ssh", "-F", "/dev/null", "-T", "-i", self.cle, "-o", "IdentitiesOnly=yes",
               "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
               "-o", "UserKnownHostsFile=" + self.hotes, "-o", "StrictHostKeyChecking=accept-new",
               "-o", "KexAlgorithms=+diffie-hellman-group14-sha1", "-o", "HostKeyAlgorithms=+ssh-rsa",
               "-o", "PubkeyAcceptedAlgorithms=+ssh-rsa", UTILISATEUR + "@" + self.hote()]
        with self.verrou:
            r = subprocess.run(cmd, input=entree, capture_output=True, text=True, timeout=delai,
                               errors="replace")
        if not any(PROMPT.match(l) for l in r.stdout.replace("\r", "").split("\n")):
            err = (r.stderr or "pas de réponse").strip().splitlines()
            raise RuntimeError("SSH vers le Cisco : " + (err[-1] if err else "échec"))
        return r.stdout

    def commandes(self, cmds, delai=60):
        """Exécute des commandes « show » ; rend {commande: sortie}."""
        blocs = decouper(self.session(cmds, delai))
        res = {}
        for c, t in blocs:
            if c in cmds and c not in res:
                res[c] = t.strip("\n")
        return res

    def configurer(self, lignes, libelle):
        """Applique des lignes en mode configuration ; lève une erreur si IOS en refuse une."""
        sortie = self.session(["configure terminal"] + lignes + ["end"])
        erreurs = []
        for c, t in decouper(sortie):
            for l in t.split("\n"):
                if l.startswith("%") and not re.match(r"%\s*(Warning|Portfast)", l):
                    erreurs.append(f"{c} → {l.strip()}" if c else l.strip())
        self.historique.append({"t": time.time(), "action": libelle, "lignes": lignes, "erreurs": erreurs})
        self.historique = self.historique[-30:]
        self.journal("cisco:", libelle, "(erreurs : %d)" % len(erreurs))
        return erreurs

    # ---- état complet pour la page Réglages
    def etat(self):
        M = self.modele()
        cmds = ["show running-config", "show interfaces status", M["vlans"],
                "show version", "show env all", "show processes cpu | include CPU utilization",
                "show memory statistics", "show clock"]
        r = self.commandes(cmds, delai=90)
        run = r.get("show running-config", "")
        conf = lire_running(run, M["mode"])
        statut = lire_status(r.get("show interfaces status", ""))
        ports = []
        for p in M["ports"]:
            c = conf["ports"].get(p) or {}
            ports.append(dict(c, id=p, live=statut.get(p, {}), admin=(p == self.port_admin()), route=p in M["routes"]))
        modif, sauve = date_config(run, "Last configuration change"), date_config(run, "NVRAM config last updated")
        cpu = re.search(r"five seconds: (\d+)%.*one minute: (\d+)%.*five minutes: (\d+)%",
                        r.get("show processes cpu | include CPU utilization", ""))
        mem = re.search(r"Processor\s+\S+\s+(\d+)\s+(\d+)\s+(\d+)", r.get("show memory statistics", ""))
        env = lire_env(r.get("show env all", ""))
        return {
            "hostname": conf["hostname"], "contact": conf["contact"], "emplacement": conf["emplacement"],
            "ports": ports, "vlans": lire_vlans(r.get(M["vlans"], "")), "bpduguard": M["bpduguard"], "modes": ["access", "trunk"] + (["auto"] if M["mode"] == "auto" else []),
            "version": lire_version(r.get("show version", "")), "env": env,
            "cpu": [int(x) for x in cpu.groups()] if cpu else None,
            "memoire": {"total": int(mem.group(1)), "utilise": int(mem.group(2))} if mem else None,
            "horloge": r.get("show clock", "").strip(),
            "non_enregistre": bool(modif and (not sauve or modif > sauve)),
            "derniere_modif": modif, "derniere_sauvegarde": sauve,
            "port_admin": self.port_admin(),
            "historique": self.historique[-10:],
        }

    def config_texte(self):
        return masquer(self.commandes(["show running-config"]).get("show running-config", ""))

    def journal_switch(self):
        t = self.commandes(["show logging"]).get("show logging", "")
        lignes = t.split("\n")
        i = next((k for k, l in enumerate(lignes) if l.startswith("Log Buffer")), -1)
        return "\n".join(lignes[i + 1:] if i >= 0 else lignes).strip()

    # ---- réglages d'un port
    @staticmethod
    def normaliser_port(port, v):
        """Valeurs validées et normalisées d'un réglage de port."""
        mode = v.get("mode", "auto")
        if mode not in ("access", "trunk", "auto"):
            raise ValueError("mode inconnu")
        vit = str(v.get("vitesse", "auto"))
        if vit not in ("auto", "10", "100", "1000") or (vit == "1000" and not port.startswith("Gi")):
            raise ValueError("vitesse impossible sur ce port")
        dup = v.get("duplex", "auto")
        if dup not in ("auto", "full", "half"):
            raise ValueError("duplex inconnu")
        return {"description": ascii_propre(v.get("description"), 60), "mode": mode,
                "vlan": vlan_num(v.get("vlan", 1)), "natif": vlan_num(v.get("natif", 1)),
                "autorises": liste_vlans(v.get("autorises")), "vitesse": vit, "duplex": dup,
                "portfast": bool(v.get("portfast")), "bpduguard": bool(v.get("bpduguard")),
                "actif": bool(v.get("actif", True))}

    def lignes_port(self, port, v, avant):
        """Commandes IOS pour passer le port de l'état « avant » à l'état v : seulement ce qui change."""
        M = self.modele()
        v, a = self.normaliser_port(port, v), self.normaliser_port(port, avant)
        if port in M["routes"]:                 # port de routeur : ni VLAN ni spanning-tree
            v = dict(a, **{k: v[k] for k in ("description", "vitesse", "duplex", "actif")})
        if not M["bpduguard"]:
            v["bpduguard"] = a["bpduguard"]
        L = []
        if v["description"] != a["description"]:
            L.append(f" description {v['description']}" if v["description"] else " no description")
        if v["mode"] != a["mode"]:
            L.append(" switchport mode dynamic auto" if v["mode"] == "auto" else f" switchport mode {v['mode']}")
        if v["mode"] == "access" and (v["vlan"] != a["vlan"] or v["mode"] != a["mode"]):
            L.append(f" switchport access vlan {v['vlan']}")
        if v["mode"] == "trunk":
            if v["natif"] != a["natif"] or v["mode"] != a["mode"]:
                L.append(f" switchport trunk native vlan {v['natif']}")
            if v["autorises"] != a["autorises"] or v["mode"] != a["mode"]:
                L.append(f" switchport trunk allowed vlan {v['autorises']}")
        if v["vitesse"] != a["vitesse"]:
            L.append(f" speed {v['vitesse']}")
        if v["duplex"] != a["duplex"]:
            L.append(f" duplex {v['duplex']}")
        if v["portfast"] != a["portfast"] or (v["portfast"] and v["mode"] != a["mode"]):
            L.append(" spanning-tree portfast" + M["portfast"] + (" trunk" if v["mode"] == "trunk" else "")
                     if v["portfast"] else " no spanning-tree portfast")
        if v["bpduguard"] != a["bpduguard"]:
            L.append(" spanning-tree bpduguard enable" if v["bpduguard"] else " no spanning-tree bpduguard")
        if v["actif"] != a["actif"]:
            L.append(" no shutdown" if v["actif"] else " shutdown")
        return [f"interface {nom_long(port)}"] + L if L else []

    def regler_port(self, port, v):
        if port not in self.modele()["ports"]:
            raise ValueError("port inconnu")
        actuel = lire_running(self.commandes([f"show running-config interface {nom_long(port)}"])
                              .get(f"show running-config interface {nom_long(port)}", ""), self.modele()["mode"])["ports"].get(port)
        if actuel is None:
            raise RuntimeError("configuration actuelle du port illisible")
        if port == self.port_admin():
            # port du mini-PC : seule la description peut changer
            v = dict(actuel, description=v.get("description", actuel["description"]))
        nouvelles = self.lignes_port(port, v, actuel)
        if not nouvelles:
            return [], None
        retour = self.lignes_port(port, actuel, v)
        erreurs = self.configurer(nouvelles, f"port {port}")
        return erreurs, self._attendre(retour, f"port {port}")

    # ---- VLAN
    def regler_vlan(self, action, vid, nom=""):
        vid = vlan_num(vid)
        if vid >= 1002:
            raise ValueError("VLAN réservé")
        nom = re.sub(r"[^A-Za-z0-9_-]", "", ascii_propre(nom, 32).replace(" ", "_"))
        voir = self.modele()["vlans"]
        vlans = {v["id"]: v for v in lire_vlans(self.commandes([voir]).get(voir, ""))}
        if action in ("creer", "renommer"):
            if action == "creer" and vid in vlans:
                raise ValueError("ce VLAN existe déjà")
            if action == "renommer" and vid not in vlans:
                raise ValueError("VLAN inconnu")
            if vid == 1:
                raise ValueError("le VLAN 1 ne peut pas être renommé")
            lignes = [f"vlan {vid}", f" name {nom}" if nom else " no name", " exit"]
            ancien = vlans.get(vid)
            retour = ([f"vlan {vid}", f" name {ancien['nom']}", " exit"] if ancien else [f"no vlan {vid}"])
        elif action == "supprimer":
            if vid in VLANS_PROTEGES:
                raise ValueError("VLAN protégé (défaut ou administration)")
            if vid not in vlans:
                raise ValueError("VLAN inconnu")
            lignes = [f"no vlan {vid}"]
            retour = [f"vlan {vid}", f" name {vlans[vid]['nom']}", " exit"]
        else:
            raise ValueError("action inconnue")
        erreurs = self.configurer(lignes, f"VLAN {vid} : {action}")
        return erreurs, self._attendre(retour, f"VLAN {vid}")

    # ---- système
    def regler_systeme(self, corps):
        lignes = []
        if corps.get("hostname"):
            h = corps["hostname"].strip()
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9-]{0,30}", h):
                raise ValueError("nom d'hôte : lettres, chiffres et tirets, commence par une lettre")
            lignes.append(f"hostname {h}")
        if "contact" in corps:
            c = ascii_propre(corps["contact"], 60)
            lignes.append(f"snmp-server contact {c}" if c else "no snmp-server contact")
        if "emplacement" in corps:
            c = ascii_propre(corps["emplacement"], 60)
            lignes.append(f"snmp-server location {c}" if c else "no snmp-server location")
        if not lignes:
            return []
        return self.configurer(lignes, "système")

    def mettre_a_l_heure(self):
        t = time.localtime()
        mois = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.tm_mon - 1]
        cmd = f"clock set {t.tm_hour:02d}:{t.tm_min:02d}:{t.tm_sec:02d} {t.tm_mday} {mois} {t.tm_year}"
        return self.commandes([cmd, "show clock"]).get("show clock", "")

    def enregistrer(self):
        sortie = self.session(["write memory"], delai=60)
        if "[OK]" not in sortie:
            raise RuntimeError("write memory n'a pas répondu [OK]")
        self.journal("cisco: configuration enregistrée")
        return True

    def console(self, texte):
        lignes = [l.rstrip() for l in str(texte).replace("\r", "").split("\n") if l.strip()]
        if not lignes or len(lignes) > 60:
            raise ValueError("entre 1 et 60 lignes")
        if any("?" in l for l in lignes):
            raise ValueError("« ? » (aide IOS) n'est pas utilisable ici : tape la commande complète")
        self.journal("cisco console:", " | ".join(lignes)[:200])
        sortie = self.session(lignes, delai=120)
        return masquer("\n".join(sortie.replace("\r", "").split("\n")[2:]).strip())

    # ---- confirmation / annulation automatique
    def _attendre(self, retour, libelle):
        jeton = os.urandom(8).hex()
        with self.attente_v:
            self.attente[jeton] = (time.time() + DELAI_CONFIRMATION, retour, libelle)
        return jeton

    def confirmer(self, jeton):
        with self.attente_v:
            return self.attente.pop(jeton, None) is not None

    def _boucle_annulation(self):
        while True:
            time.sleep(2)
            with self.attente_v:
                echus = [(j, a) for j, a in self.attente.items() if a[0] < time.time()]
                for j, _ in echus:
                    del self.attente[j]
            for _, (_, retour, libelle) in echus:
                try:
                    self.configurer(retour, f"ANNULATION automatique ({libelle} non confirmé)")
                except Exception as e:
                    self.journal("cisco: annulation impossible :", e)

    def _boucle_heure(self):
        """Le switch n'a pas d'accès NTP : le mini-PC lui donne l'heure au démarrage puis toutes les 6 h."""
        time.sleep(20)
        while True:
            sw = self.cfg.cisco()
            if sw.get("snmp", {}).get("hote"):
                try:
                    self.mettre_a_l_heure()
                except Exception as e:
                    self.journal("cisco heure:", e)
            time.sleep(6 * 3600)
