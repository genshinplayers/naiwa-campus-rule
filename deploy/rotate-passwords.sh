#!/bin/bash
set -e
cd /opt/naiwa-campus-rule

ADMIN_PW=$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | head -c 18)
STU_PW=$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | head -c 18)

sudo sed -i '/^ADMIN_USERNAME=/d;/^ADMIN_PASSWORD=/d;/^STUDENT_USERNAME=/d;/^STUDENT_PASSWORD=/d' .env
printf 'ADMIN_USERNAME=admin\nADMIN_PASSWORD=%s\nSTUDENT_USERNAME=student\nSTUDENT_PASSWORD=%s\n' "$ADMIN_PW" "$STU_PW" | sudo tee -a .env >/dev/null
sudo rm -f data/users.json
sudo chmod 600 .env
sudo systemctl restart naiwa-campus-rule
sleep 1

PW=$(sudo grep '^ADMIN_PASSWORD=' .env | cut -d= -f2-)
CODE=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "{\"username\":\"admin\",\"password\":\"$PW\"}" http://127.0.0.1:8787/api/auth/login)
echo ADMIN_LOGIN=$CODE

SPW=$(sudo grep '^STUDENT_PASSWORD=' .env | cut -d= -f2-)
SCODE=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "{\"username\":\"student\",\"password\":\"$SPW\"}" http://127.0.0.1:8787/api/auth/login)
echo STUDENT_LOGIN=$SCODE
echo SERVICE=$(sudo systemctl is-active naiwa-campus-rule)
echo READ_PASSWORDS_WITH:
echo "sudo grep -E '^(ADMIN|STUDENT)_(USERNAME|PASSWORD)=' /opt/naiwa-campus-rule/.env"