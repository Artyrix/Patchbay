#!/bin/sh
# À lancer depuis le PC : copie le tableau sur la machine de gestion et (re)démarre le service.
# Usage : ./installer.sh [hôte ssh]     (par défaut : switch-admin ; le compte doit avoir sudo)
set -e
cd "$(dirname "$0")"
H=${1:-switch-admin}
U=$(ssh "$H" id -un)
ssh "$H" "sudo mkdir -p /opt/tableau-reseau /var/lib/tableau-reseau && sudo chown $U: /var/lib/tableau-reseau"
tar czf - serveur.py cisco.py agent.py agent-*.service statique tableau-reseau.service | ssh "$H" 'sudo tar xzf - -C /opt/tableau-reseau && sudo chown -R root:root /opt/tableau-reseau'
ssh "$H" "sed 's/@UTILISATEUR@/$U/' /opt/tableau-reseau/tableau-reseau.service | sudo tee /etc/systemd/system/tableau-reseau.service >/dev/null && sudo systemctl daemon-reload && sudo systemctl enable tableau-reseau >/dev/null 2>&1 && sudo systemctl restart tableau-reseau && sleep 2 && systemctl is-active tableau-reseau"
