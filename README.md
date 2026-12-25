# Patchbay

**Your home network as a live rack.** Patchbay is a small web dashboard that draws your switches, router and
internet box as rack units. You wire them by dragging from one socket to another, and real traffic
moves along the cables.

![The bay, in demo mode](docs/images/bay.png)

It runs on a small Linux machine on your network (mini-PC, Raspberry Pi…). The server uses the Python standard
library only, and the page is plain JavaScript: no framework, no build step, no cloud.

> The interface is in French.

## What it does

- **Build your bay**: add rack units (switch, router, box, firewall…), choose name, model, port count, and whether
  the unit is manageable. Hold and drag a unit to move it up or down; it snaps into place.
- **Wire it**: drag socket to socket to lay a cable, or socket to card to plug in a device.
  Cables run through a cable duct on the right, each in its own lane.
- **See it live**: port LEDs, link speed, throughput per port, cable and device, 15 minutes of history.
- **Find devices**: ARP table and `nmap` sweep. A device behind an SNMP switch is placed on its port automatically.
- **Watch a NAS work**: a 2U face with one upright tray per disk. Write and read LEDs, speed, how full each disk is, and a
  plain sentence saying what the NAS is doing.
- **Watch your computers**: a 2U PC face with a colour screen (load of each core, graphics card, memory, temperatures) and
  fans that spin faster under load, and a 1U mini-PC face with LED meters.
- **Manage a Cisco Catalyst 2960 or C891F router** from its own page: overview and health, connected devices, ports, VLANs, IOS
  commands, running configuration, log.
- **Serial console in the browser**: works even when the switch has no network. On the C891F face, click the console socket.
- **Starlink**: throughput, latency and packet loss read from the dish's local API and shown on a small LCD on
  its rack face.
- **Demo mode**: simulated traffic on your own topology.

![Serial console, sample output](docs/images/console.png)

## What gets measured

| Source | Gives | Needs |
|---|---|---|
| SNMP v2c | ports, speed, traffic, MAC addresses | a manageable switch |
| `agent.py` | traffic of one Linux machine | the agent running on that machine |
| `agent.py --disques` | also reads, writes and free space of each disk | the same, on the NAS |
| `agent.py --systeme` | also CPU, memory, temperatures and AMD graphics card | the same, on the PC |
| Starlink dish | internet traffic, latency, loss | a Starlink connection |
| ARP + `nmap` | which devices are present | nothing |

An unmanaged switch cannot report anything. Its ports show only what the device or cable at the other end reveals;
otherwise the page says the traffic is not measured.

## Quick start

```sh
sudo apt install python3 nmap snmp openssh-client iproute2
python3 serveur.py
```

Open <http://localhost:8080>, click **+ Équipement**, and start wiring. Click **Démo** to see it move.

To install it as a service on another machine, from your PC:

```sh
./installer.sh my-host        # an SSH host whose account has sudo
```

Then follow [Installation](docs/installation.md), and [Cisco setup](docs/cisco.md) if you have a Catalyst.

## Safety

- A port or VLAN change must be confirmed by the page within 60 seconds. If the change cut you off, the server
  puts the old setting back by itself.
- The port the dashboard uses to reach the switch is locked: only its description can change.
- Nothing survives a switch reboot until you click **Enregistrer** (`write memory`).
- The Cisco page and the serial console need a password. **Viewing and editing the bay do not**, and there is no
  HTTPS. Keep Patchbay on a network you trust and never expose it to the internet.

## Documentation

- [Installation and configuration](docs/installation.md)
- [Cisco setup](docs/cisco.md)
- [Architecture and HTTP API](docs/architecture.md)

## Tests

```sh
python3 -m unittest discover tests
```

## Status

Running with one C891F-K9 router (IOS 15.6), one four-disk Debian NAS and one Starlink dish; also used with a
Catalyst 2960-Plus 48TC-L (IOS 15.2). On the C891F, trunks and VLAN changes from the page have not been tried yet. SNMP reading of
other brands is written against the standard MIBs but has not been tested on real hardware.

Not affiliated with Cisco or Starlink; their names belong to their owners.
