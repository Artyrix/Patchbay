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

## Disks of a NAS

On the NAS, install the system-wide agent, then add `--disques` with `sudo systemctl edit tableau-reseau-agent`:

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/python3 /opt/tableau-reseau-agent/agent.py --disques
```

In the page, **+ Équipement**, face **NAS 2U (disques)**, and pick the NAS in the MAC address list. Each disk is named after
the mount point of its largest file system (`/srv/disks/d1` shows as `d1`).

- The agent reads kernel counters only. It needs no rights, does not wake a sleeping disk, and never sends file names.
- Anyone on the network can receive these broadcasts: disk names, models, sizes and speeds.
- Linux keeps incoming files in memory and writes them in bursts. During a copy, a write LED can stay dark for up to about
  30 seconds; the text then reads "Reçoit des données, encore en mémoire".

## Load of a PC or mini-PC

Same method, with `--systeme` instead of `--disques` (both can be used together) and the face **PC 2U** or **Mini-PC sur
étagère**. For the user service, the command is
`ExecStart=/usr/bin/python3 %h/.local/share/tableau-reseau/agent.py --systeme`.

- The machine running Patchbay needs no agent: choose its MAC address and its figures appear.
- Only AMD graphics cards are read (through `/sys`). Without one, the PC face shows the CPU temperature instead.
- The fans on the face follow the measured load. They do not show real fan speeds.
