#!/usr/bin/env bash
set -euo pipefail

CERT_DIR="$(cd "$(dirname "$0")/.." && pwd)/certs"
mkdir -p "$CERT_DIR"

# Detect local LAN IPv4 address (macOS / Linux)
LAN_IP=""
if command -v ipconfig >/dev/null 2>&1; then
  LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)
fi
if [ -z "$LAN_IP" ] && command -v hostname >/dev/null 2>&1; then
  LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
fi
LAN_IP="${LAN_IP:-127.0.0.1}"

SAN="DNS:localhost,IP:127.0.0.1"
if [ "$LAN_IP" != "127.0.0.1" ]; then
  SAN="${SAN},IP:${LAN_IP}"
fi

echo "Generating local HTTPS certificate for: ${SAN}"

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$CERT_DIR/key.pem" \
  -out "$CERT_DIR/cert.pem" \
  -days 825 \
  -subj "/CN=LabSync-LAN" \
  -addext "subjectAltName=${SAN}"

echo "Certificates created:"
echo "  Key : $CERT_DIR/key.pem"
echo "  Cert: $CERT_DIR/cert.pem"
echo ""
echo "Note: Because this is a self-signed certificate for your local network,"
echo "browsers will show a one-time 'Proceed to site' warning on first visit."
