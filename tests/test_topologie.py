"""Tests hors réseau : python3 -m unittest discover tests"""
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

DOSSIER = tempfile.mkdtemp()
os.environ["RESEAU_DONNEES"] = DOSSIER
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent      # noqa: E402
import cisco      # noqa: E402
import serveur    # noqa: E402

V1 = {"interface": "lo", "lan": "192.0.2.0/24",
      "appareils": {"02:00:00:00:00:01": {"nom": "Box", "type": "box"}, "02:00:00:00:00:02": {"nom": "PC", "type": "pc"}},
      "switches": [{"id": "cisco", "nom": "Cisco", "genre": "cisco2960", "snmp": {"hote": "192.0.2.9", "communaute": "secrete"}},
                   {"id": "petit", "nom": "Petit", "genre": "simple", "ports": 8,
                    "affectation": {"1": "02:00:00:00:00:01", "2": "02:00:00:00:00:02"}}],
      "liens": [{"a": ["cisco", "Gi0/1"], "b": ["petit", 3]}]}


class Topologie(unittest.TestCase):
    def setUp(self):
        with open(serveur.FICHIER_CONFIG, "w") as f:
            json.dump(V1, f)
        self.cfg = serveur.Config()
        self.E = serveur.Etat(self.cfg)
        serveur.Gestionnaire.E = self.E
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), serveur.Gestionnaire)
        self.srv.daemon_threads = True
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def post(self, url, corps, ct="application/json"):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_port, timeout=5)
        c.request("POST", url, json.dumps(corps), {"Content-Type": ct})
        r = c.getresponse()
        rep = r.status, json.loads(r.read())
        c.close()
        return rep

    def test_migration(self):
        self.assertEqual([e["style"] for e in self.cfg.d["equipements"]], ["starlink", "cisco2960", "generique"])
        bouts = [(c["a"], c["b"]) for c in self.cfg.d["cables"]]
        self.assertIn((["starlink", "1"], ["petit", "1"]), bouts)
        self.assertIn((["cisco", "Gi0/1"], ["petit", "3"]), bouts)
        self.assertEqual(self.cfg.d["appareils"]["02:00:00:00:00:02"]["branche"], ["petit", "2"])
        for f in (serveur.FICHIER_CONFIG, serveur.FICHIER_CONFIG + ".v1"):
            self.assertEqual(os.stat(f).st_mode & 0o777, 0o600)

    def test_cable_cree_et_garde(self):
        n = len(self.cfg.d["cables"])
        code, r = self.post("/api/cable", {"action": "creer", "a": ["cisco", "Fa0/1"], "b": ["petit", "5"]})
        self.assertEqual((code, r["ok"], len(self.cfg.d["cables"])), (200, True, n + 1))
        with open(serveur.FICHIER_CONFIG) as f:
            self.assertEqual(len(json.load(f)["cables"]), n + 1)

    def test_prise_occupee(self):
        corps = {"action": "creer", "a": ["cisco", "Fa0/2"], "b": ["petit", "2"]}
        self.assertTrue(self.post("/api/cable", corps)[1]["occupe"])
        self.assertTrue(self.post("/api/cable", dict(corps, remplacer=True))[1]["ok"])
        self.assertNotIn("branche", self.cfg.d["appareils"]["02:00:00:00:00:02"])

    def test_requete_refusee_sans_trace(self):
        avant = json.dumps(self.cfg.d)
        self.assertEqual(self.post("/api/equipement", {"action": "creer", "nom": "X", "ports": 99})[0], 400)
        self.assertEqual(json.dumps(self.cfg.d), avant)

    def test_ordre_des_racks(self):
        self.assertTrue(self.post("/api/equipement", {"action": "ordonner", "ordre": ["petit", "starlink", "cisco"]})[1]["ok"])
        self.assertEqual([e["id"] for e in serveur.Config().d["equipements"]], ["petit", "starlink", "cisco"])
        for faux in (["petit", "cisco"], ["petit", "petit", "cisco"], ["petit", "starlink", "x"]):
            self.assertEqual(self.post("/api/equipement", {"action": "ordonner", "ordre": faux})[0], 400)
        self.assertEqual([e["id"] for e in self.cfg.d["equipements"]], ["petit", "starlink", "cisco"])

    def test_routeur_et_nas(self):
        self.cfg.d["equipements"] = [e for e in self.cfg.d["equipements"] if e["id"] != "cisco"]
        mac = "02:00:00:00:00:09"
        self.assertTrue(self.post("/api/equipement", {"action": "creer", "nom": "Routeur", "style": "cisco891", "gere": True,
                                                      "mac": "02:00:00:00:00:08", "snmp": {"hote": "192.0.2.8"}})[1]["ok"])
        self.assertEqual(self.post("/api/equipement", {"action": "creer", "nom": "N", "style": "nas2u", "ports": 9})[0], 400)
        self.assertTrue(self.post("/api/equipement", {"action": "creer", "nom": "Stock", "style": "nas2u", "ports": 1, "baies": 4, "mac": mac})[1]["ok"])
        self.assertTrue(self.post("/api/cable", {"action": "creer", "a": ["routeur", "Gi2"], "b": ["stock", "1"]})[1]["ok"])
        self.assertEqual(self.cfg.cisco()["id"], "routeur")
        disque = {"nom": "d1", "taille": 1000, "total": 900, "libre": 450, "lu": 0, "ecrit": 0}
        serveur.recevoir_agent(self.E, {"mac": mac, "rx": 0, "tx": 0, "vitesse": 1000, "disques": [disque, dict(disque, nom="d2")]}, "192.0.2.9")
        for d in self.E.disques[mac].values():       # recule l'horloge d'une seconde plutôt que d'attendre
            d["debit"].prec = (d["debit"].prec[0] - 1, 0, 0)
        self.E.debits[mac].prec = (self.E.debits[mac].prec[0] - 1, 0, 0)
        serveur.recevoir_agent(self.E, {"mac": mac, "rx": 9e7, "tx": 0, "vitesse": 1000, "disques": [dict(disque, ecrit=8e7), dict(disque, nom="d2")]}, "192.0.2.9")
        s = serveur.construire(self.E)
        self.assertNotIn(mac, s["appareils"])
        nas = next(e for e in s["equipements"] if e["id"] == "stock")
        self.assertEqual((nas["etat"], nas["nas"]["baies"], nas["nas"]["activite"]), ("en ligne", 4, "Reçoit des fichiers → d1"))
        self.assertAlmostEqual(nas["nas"]["disques"][0]["ecriture"], 8e7, delta=2e6)
        self.assertGreater(nas["ports"][0]["depuis"], 6e8)                              # entrant dans la prise du NAS
        self.assertGreater(s["cables"][-1]["ab"], 6e8)                                  # du routeur vers le NAS

    def test_activite(self):
        d = lambda nom, e, l: {"nom": nom, "ecriture": e, "lecture": l}
        A = serveur.activite_nas
        self.assertEqual(A([d("d1", 0, 0), d("d2", None, None)], 0, 0), "Au repos")
        self.assertEqual(A([d("d1", 2e5, 0), d("d4", 0, 0)], 1e8, 0), "Reçoit des données, encore en mémoire")
        self.assertEqual(A([d("d1", 2e5, 0), d("d4", 8e7, 0)], 1e8, 0), "Reçoit des fichiers → d4")
        self.assertEqual(A([d("d1", 0, 9e7)], 0, 1e8), "Envoie des fichiers ← d1")
        self.assertEqual(A([d("d1", 0, 9e7), d("d2", 9e7, 0)], 0, 0), "Travail interne : lit d1, écrit d2")

    def test_pc_et_mini_pc(self):
        mac, moi = "02:00:00:00:00:0a", "02:00:00:00:00:0b"
        self.E.moi = moi
        for nom, style, m in (("Tour", "pc2u", mac), ("Petit PC", "minipc", moi)):
            self.assertTrue(self.post("/api/equipement", {"action": "creer", "nom": nom, "style": style, "ports": 1, "mac": m})[1]["ok"])
        go = 1 << 30
        recu = {"processeur": "X", "coeurs": [100, 0, 300, 20], "temp": 60, "ram": [8 * go, 32 * go], "allume": 5,
                "carte": {"charge": 40, "temp": 999, "vram": [go, 16 * go]}}
        serveur.recevoir_agent(self.E, {"mac": mac, "rx": 0, "tx": 0, "systeme": recu}, "192.0.2.10")
        s = serveur.construire(self.E)
        tour, petit = (next(e for e in s["equipements"] if e["id"] == i) for i in ("tour", "petit-pc"))
        self.assertEqual((tour["etat"], tour["systeme"]["cpu"], tour["systeme"]["carte"]["temp"]), ("en ligne", 55, None))
        self.assertEqual((petit["etat"], petit["tableau"], petit["systeme"]), ("en ligne", True, None))
        self.assertFalse({mac, moi} & set(s["appareils"]))
        with self.assertRaises((KeyError, TypeError, ValueError)):
            serveur.lire_systeme({"coeurs": ["x"], "ram": [1, 2]})

    def test_mesures_locales(self):
        S = agent.Systeme()
        S.lire()
        m = serveur.lire_systeme(S.lire())
        self.assertTrue(m["coeurs"] and 0 < m["ram"][0] < m["ram"][1])

    def test_suivre_une_mac_demande_la_session(self):
        self.cfg.d["admin"] = {"sel": "00", "hash": "00"}
        self.assertEqual(self.post("/api/equipement", {"action": "modifier", "id": "cisco", "mac": "02:00:00:00:00:66"})[0], 401)

    def test_disques_refuses(self):
        for faux in ([{"nom": "<b>"}], [{"nom": "d1", "lu": "x"}], [{}]):
            with self.assertRaises((ValueError, KeyError)):
                serveur.lire_disques(faux)

    def test_paquet_agent(self):
        m = {"tableau": "agent", "disques": [{"nom": f"d{i}", "modele": "x" * 20, "taille": 10**13, "lu": 10**15, "ecrit": 10**15} for i in range(30)]}
        b = agent.paquet(m)
        self.assertLessEqual(len(b), agent.TAILLE_MAX)
        self.assertGreater(len(json.loads(b)["disques"]), 8)

    def test_lecture_c891f(self):
        self.assertEqual([cisco.nom_court(cisco.nom_long(p)) for p in cisco.MODELES["cisco891"]["ports"]], cisco.MODELES["cisco891"]["ports"])
        env = cisco.lire_env(" Board Temperature : normal.\n\n Internal Power Supply  Type: DC\n Internal Power Supply  12V Output Status: Normal\n"
                             "REAL TIME CLOCK BATTERY STATUS\n====\n Battery OK (checked at power up)")
        self.assertEqual(env, ["Board Temperature is OK", "Power Supply 12V is OK", "Clock battery is OK"])
        self.assertEqual(cisco.lire_env("FAN is OK\nRPS is NOT PRESENT"), ["FAN is OK", "RPS is NOT PRESENT"])

    def test_autre_site_bloque(self):
        self.assertEqual(self.post("/api/equipement", {"action": "supprimer", "id": "petit"}, "text/plain")[0], 415)
        self.assertIsNotNone(self.cfg.equipement("petit"))

    def test_acces_snmp_protege(self):
        deplacer = {"action": "modifier", "id": "cisco", "snmp": {"hote": "192.0.2.66"}}
        self.assertEqual(self.post("/api/equipement", deplacer)[0], 400)            # communauté non redonnée
        self.cfg.d["admin"] = {"sel": "00", "hash": "00"}
        deplacer["snmp"]["communaute"] = "autre"
        self.assertEqual(self.post("/api/equipement", deplacer)[0], 401)            # sans connexion
        self.assertEqual(self.cfg.cisco()["snmp"], {"hote": "192.0.2.9", "communaute": "secrete"})
        self.assertTrue(self.post("/api/equipement", {"action": "modifier", "id": "cisco", "nom": "Renommé"})[1]["ok"])

    def test_console_et_reglages_fermes(self):
        for url in ("/api/serie/envoi", "/api/cisco/console"):
            self.assertEqual(self.post(url, {"texte": "x"})[0], 401)

    def test_instantane_sans_secret(self):
        for demo in (False, True):
            self.assertNotIn("secrete", json.dumps(serveur.construire(self.E, demo)))

    def test_masquage(self):
        t = cisco.masquer("username a secret 5 $1$abc\nsnmp-server community secrete RO\nhostname S")
        self.assertNotIn("$1$abc", t)
        self.assertNotIn("secrete", t)
        self.assertIn("hostname S", t)


if __name__ == "__main__":
    unittest.main()
