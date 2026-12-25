# Architecture

```
browser ──HTTP / SSE──> serveur.py ──SNMP──────> manageable switches
                            │ ├──SSH (cisco.py)─> Cisco CLI
                            │ ├──serial─────────> Cisco console
                            │ ├──gRPC-web───────> Starlink dish
                            │ └──ARP, nmap──────> LAN
                            └──<── UDP 8099 ──── agent.py on other machines
```

| File | Role |
|---|---|
| `serveur.py` | collectors, topology, history, HTTP server |
| `cisco.py` | IOS sessions, parsing, settings with automatic rollback |
| `agent.py` | broadcasts one machine's counters, its disks with `--disques`, its load with `--systeme` |
| `statique/app.js` | bay, wiring, left panel |
| `statique/reglages.js` | Cisco page and terminal |

Names in the code are French: `equipement` = rack unit, `appareil` = end device, `branche` = plugged into,
`gere` = manageable, `vers` / `depuis` = leaving / entering a port.

Each collector runs in its own thread. Once a second the server builds a single snapshot and sends it to every open
page. History is kept in memory (900 points per series) and is lost on restart.

## Data model (`config.json`)

```json
{
  "version": 2,
  "equipements": [{"id": "desk", "nom": "Desk switch", "genre": "switch", "style": "generique", "ports": 8, "gere": false}],
  "cables": [{"id": "c1a2b3", "a": ["desk", "8"], "b": ["core", "Gi0/2"], "couleur": "#3399ff"}],
  "appareils": {"02:00:00:00:00:0a": {"nom": "PC", "type": "pc", "branche": ["desk", "1"]}}
}
```

Rack faces (`style`): `generique`, `cisco2960`, `cisco891`, `starlink`, `nas2u`, `pc2u`, `minipc`. What differs between the Cisco models
(ports, commands, options) is in `MODELES`, in `cisco.py`. A `nas2u` unit has `baies` (tray count) and a `mac`, which
links it to the agent running on the NAS; its live disks are in the snapshot under `nas`. `pc2u` and `minipc` work the
same way, under `systeme`. The machine running the server measures itself and needs no agent.

A port holds one cable or one device. When no device is assigned to a managed port and at most three MAC addresses are
seen there, those devices are placed on it automatically (`"auto": true` in the snapshot; never saved). Version 1
files are migrated on start-up and the original is kept as `config.json.v1`.

## HTTP API

POST bodies must be sent as `application/json`; anything else is refused, which stops other websites from posting to
the dashboard through your browser.

| Route | Purpose |
|---|---|
| `GET /api/flux[?demo=1]` | live snapshots, SSE, one per second |
| `GET /api/etat` | current snapshot |
| `GET /api/historique?cle=` | `eq/<id>`, `eq/<id>/<port>`, `cable/<id>`, `app/<mac>`, `disque/<id>/<disk>` or `internet` |
| `POST /api/equipement` | `creer`, `modifier`, `supprimer`, `monter`, `descendre`, `ordonner` (`ordre`: every id, top to bottom) |
| `POST /api/cable` | `creer`, `modifier`, `supprimer` |
| `POST /api/appareil` | name, type, plug, unplug, forget |
| `POST /api/connexion`, `/api/deconnexion` | open or close a session (12 h) |
| `/api/cisco/*` | Cisco settings, session required |
| `/api/serie/*` | serial console, session required |

If a socket is taken, the answer has `"occupe": true` and nothing changes; repeat with `"remplacer": true` to
replace what is there. Changing how a unit is reached (SNMP address, community, locked port) requires a session once a
password is set.
