---
title: Quick Start (Docker)
description: Mit einem einzigen Docker-Befehl lokal starten — unter Linux, macOS und Windows.
---

Der schnellste Weg: ein einziger Docker-Befehl.

## Voraussetzungen

- Docker installiert (Desktop oder Engine)
- WISS-Schulaccount mit Microsoft-SSO (`name@schule.ch`)

## Container starten

:::caution
Ersetze `MS_EMAIL` und `MS_PASSWORD` durch deine echten WISS-Zugangsdaten.
:::

**Linux / macOS**

```bash
docker run -d --name wissen --restart unless-stopped -p 3000:3000 \
  -e MS_EMAIL="dein.name@schule.ch" \
  -e MS_PASSWORD="DEIN_PASSWORT" \
  -v "$(pwd)/data:/app/data" \
  ghcr.io/jokeriscrazy/wissen:latest
```

**Windows (PowerShell)**

```powershell
docker run -d --name wissen --restart unless-stopped -p 3000:3000 `
  -e MS_EMAIL="dein.name@schule.ch" `
  -e MS_PASSWORD="DEIN_PASSWORT" `
  -v "${PWD}/data:/app/data" `
  ghcr.io/jokeriscrazy/wissen:latest
```

## API-Token holen

Beim ersten Start wird automatisch ein API-Token generiert. Dieser Befehl zeigt ihn an, auch unter Windows:

```bash
docker exec wissen cat data/.api-token
```

## Dashboard öffnen

→ **<http://localhost:3000>** im Browser öffnen, mit dem Token einloggen, fertig.

## Microsoft verlangt einen 2FA-Code?

Ab v6.0.0 gibt WISSen den Code selbst ein. Ohne diese Einstellung scheitert die Abfrage beim Login.

1. In den Einstellungen unter *Anmeldung* den Schalter *2FA-Code automatisch eingeben* einschalten
2. Den Schlüssel deiner Authenticator-App eintragen und speichern

Wo du den Schlüssel findest, steht unter [2FA](/konfiguration/env-variablen/#2fa).

## Docker Compose

```bash
git clone https://github.com/JoKerIsCraZy/wissen.git
cd wissen
cp .env.example .env       # Werte eintragen
docker compose up -d
```

## Nächste Schritte

- 📱 [Mobile-App auf Handy installieren](/features/mobile-pwa/)
- 🔔 [Push-Benachrichtigungen aktivieren](/features/push/)
- 💬 [Telegram-Bot einrichten](/features/telegram/)
- 🔒 [Sicherheit: Reverse-Proxy + TLS](/konfiguration/sicherheit/)
