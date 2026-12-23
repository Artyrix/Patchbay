# Installation and configuration

## Requirements

Linux, Python 3.11 or later, and these commands: `ip` (iproute2), `nmap`, `ping`, `snmpbulkwalk` (package `snmp`),
`ssh`. Each one is only needed for its own feature.

## Install as a service

```sh
./installer.sh my-host
```

The script copies the code to `/opt/tableau-reseau`, creates `/var/lib/tableau-reseau`, and enables the
`tableau-reseau` systemd service under the SSH account you used. Run it again to update; your data is kept.

## Set the password

The Cisco page and the serial console stay closed until a password exists. On the host:

```sh
cd /opt/tableau-reseau
RESEAU_DONNEES=/var/lib/tableau-reseau python3 serveur.py --mot-de-passe
sudo systemctl restart tableau-reseau
```

Only a salted PBKDF2-SHA256 hash is stored.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `RESEAU_PORT` | `8080` | HTTP port |
| `RESEAU_DONNEES` | `./donnees` | data folder |
| `RESEAU_SERIE` | `/dev/ttyS2` | serial port wired to the switch console (9600 8N1) |
| `RESEAU_SSH_UTILISATEUR` | `netadm` | account used on the switch |

Set them with `sudo systemctl edit tableau-reseau`. The service account must belong to the `dialout` group to open the
serial port.

## Data folder

| File | Content |
|---|---|
| `config.json` | bay, cables, devices, SNMP community, password hash (mode 600) |
| `cle_cisco` | SSH private key for the switch (you create it, see [Cisco setup](cisco.md)) |
| `console.log` | everything the serial console printed, rotated at 5 MB |

Edit `config.json` only while the service is stopped. Three keys have no form in the page: `titre` (page title),
`interface` (network card) and `lan` (range to sweep). The last two are detected when left empty.

## Traffic of other machines

`agent.py` broadcasts the counters of one network card over UDP port 8099 every second. It needs no configuration and
opens no port. As a user service:

```sh
mkdir -p ~/.local/share/tableau-reseau ~/.config/systemd/user
cp agent.py ~/.local/share/tableau-reseau/
cp agent-utilisateur.service ~/.config/systemd/user/tableau-agent.service
systemctl --user enable --now tableau-agent
```

`agent-systeme.service` is the system-wide version; it expects the script in `/opt/tableau-reseau-agent/`.
