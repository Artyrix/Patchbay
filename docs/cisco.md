# Cisco Catalyst setup

Written for a Catalyst 2960-Plus 48TC-L (48 FastEthernet + 2 Gigabit, IOS 15.2). The rack face and port names are
fixed to that layout. The dashboard manages one Cisco: the first unit in the bay with the Cisco face.

Keep management traffic in its own VLAN. The examples use VLAN 99, with `10.99.99.1` for the switch, `10.99.99.2` for
the dashboard, and `Fa0/48` for the dashboard's port.

## 1. Management VLAN

On the switch, preferably from the serial console:

```
vlan 99
 name ADMIN
interface Vlan99
 ip address 10.99.99.1 255.255.255.252
 no shutdown
interface FastEthernet0/48
 description Dashboard
 switchport mode trunk
 switchport trunk allowed vlan 1,99
```

On the dashboard host, add a tagged interface (this form does not survive a reboot; make it permanent with your
distribution's network tool):

```sh
sudo ip link add link enp1s0 name enp1s0.99 type vlan id 99
sudo ip addr add 10.99.99.2/30 dev enp1s0.99
sudo ip link set enp1s0.99 up
```

## 2. SNMP, read-only

```
ip access-list standard SNMP-TABLEAU
 permit host 10.99.99.2
snmp-server community <community> RO SNMP-TABLEAU
snmp-server ifindex persist
```

## 3. SSH key

SSH must already be enabled on the switch, with a level 15 account (`netadm` by default). On the dashboard host, as the service account:

```sh
ssh-keygen -t rsa -b 2048 -m PEM -N '' -f /var/lib/tableau-reseau/cle_cisco
awk '{print $2}' /var/lib/tableau-reseau/cle_cisco.pub | fold -w 64
```

IOS limits line length, so only the base64 part is kept and it is cut into short lines. Paste them between `key-string` and the first `exit`:

```
ip ssh pubkey-chain
 username netadm
  key-string
   <folded lines>
  exit
 exit
no ip domain-lookup
```

`no ip domain-lookup` avoids a long wait whenever IOS mistakes a word for a host name.

## 4. In the page

**+ Équipement**, face **Cisco Catalyst 2960**, tick **Administrable**, then enter the SNMP address, the community and
the dashboard's own port. That port is then locked. Double-click the unit to open its page.

## Notes

- VLANs 1, 99 and 1002–1005 cannot be deleted from the VLAN tab.
- The switch clock is set from the host at start-up, then every 6 hours.
- **Commandes IOS** and **Console série** have no safety net: they are full access to the switch.
- If someone leaves the serial console logged in, whoever opens that tab next gets the session. Type `exit` when done.
- **BREAK** does nothing in normal use. During switch start-up it can stop the boot for recovery.
