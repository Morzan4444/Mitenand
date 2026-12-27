# Mitenand

> **English summary:** Mitenand is a self-hosted web app for shared flats (German user interface, installable as a PWA). It keeps track of shared expenses and guarantees that balances always add up, also when people move in or out. It also has a shared shopping list that works without a connection, and a task list. Stage 2 of 4: accounts, households, money and lists. It runs as one container next to PostgreSQL, with Docker or Podman: copy `.env.example` to `.env`, fill in the four required values and run `docker compose up -d`. Licence: AGPL-3.0. The rest of this page is in German.

Mitenand ist eine App für WGs, die du auf einem eigenen Server betreibst.

## Was die App kann

- **Konten und WGs:** Anmeldung mit E-Mail und Passwort, Beitritt über einen Einladungslink. Eine Person kann in mehreren WGs sein, und keine WG sieht Daten einer anderen.
- **Ausgaben und Zahlungen:** gleichmässig, nach Anteilen oder nach festen Beträgen geteilt, auf den Rappen genau. Die App schlägt möglichst wenige Ausgleichszahlungen vor. Sie löst selbst keine Zahlungen aus.
- **Ein- und Auszug:** Offene Schulden bleiben nach einem Auszug bestehen, und alte Ausgaben bleiben unverändert. Schulden abschreiben, auf ein Guthaben verzichten und eine Schlussabrechnung abschliessen geht nur, solange noch jemand in der WG wohnt. Zahlungen lassen sich auch danach noch erfassen.
- **Wiederkehrende Ausgaben** wie Miete oder Internet.
- **Belegfotos** zu Ausgaben. Standortdaten und andere Metadaten der Fotos werden entfernt.
- **Einkaufsliste:** gemeinsam mit der ganzen WG, auch im Laden ohne Empfang. Aus abgehakten Einträgen wird auf Wunsch gleich eine Ausgabe.
- **Aufgaben** mit Notiz, zuständiger Person und Datum. Änderungen an den Listen erscheinen bei allen, die sie offen haben, von selbst.
- **Eigene Daten** exportieren und das Konto selbst löschen.

**Stand: Etappe 2 von 4.** Geplant sind danach Ämtli (Etappe 3) sowie Kalender und Erinnerungen (Etappe 4).

## Schnellstart

Nötig sind:

- ein Server mit amd64- oder arm64-Prozessor und mindestens 2 GB RAM,
- Docker mit dem Compose-Plugin oder Podman (siehe [Podman](#podman)),
- ein SMTP-Zugang. Ohne E-Mails kann sich niemand registrieren, denn jede Adresse wird bestätigt,
- eine Domain, die auf den Server zeigt.

```sh
git clone https://github.com/Morzan4444/Mitenand.git
cd Mitenand
cp .env.example .env
chmod 600 .env
openssl rand -hex 32    # ergibt ein Passwort für POSTGRES_PASSWORD
```

In `.env` die vier Werte unter «Nötig» ausfüllen, dann starten:

```sh
docker compose up -d --wait
```

Das baut das Image aus dem Quellcode. Für ein fertiges Image vorher in `.env` die Zeile `COMPOSE_FILE` löschen und `APP_IMAGE` setzen, zum Beispiel auf `ghcr.io/morzan4444/mitenand:<version>`. Dann wird nie selbst gebaut: Lässt sich das Image nicht laden, bricht der Start ab.

Die App läuft jetzt auf `http://127.0.0.1:3000` und ist nur vom Server selbst erreichbar. Es fehlt noch [HTTPS](#https). Die Datenbank wird beim ersten Start eingerichtet und ist von aussen nie erreichbar.

Wer eine WG erstellt, ist deren Admin. Ein eigenes Betreiberkonto gibt es nicht: Die Adressen in `OPERATOR_EMAILS` registrieren sich wie alle anderen.

Startet die App nicht, nennt `docker compose logs app db` den Grund, zum Beispiel eine fehlende Einstellung. Steht dort, dass `create-user.sh` nicht gelesen werden kann, hilft `chmod -R a+rX database`. Steht dort `role "wgapp" does not exist`, wurde der erste Start unterbrochen. In beiden Fällen ist die Datenbank nur halb eingerichtet: mit `docker compose down --volumes` löschen und neu starten. Das **löscht alle Daten**, also nur auf einem neuen Server, auf dem noch niemand die App benutzt hat.

Fehlt in `.env` sowohl `APP_IMAGE` als auch `COMPOSE_FILE`, sucht Compose vergeblich ein Image namens `set-app_image-or-compose_file-in-env-file`.

### Podman

Die App läuft auch mit Podman ohne Root-Rechte. `podman compose` braucht dafür zusätzlich ein aktuelles `docker-compose` und den Dienst `podman.socket`; dann gelten alle Befehle hier mit `podman` statt `docker`. `podman-compose` ist nicht getestet und kennt in älteren Versionen `--wait` nicht.

```sh
systemctl --user enable --now podman.socket
```

Damit die Container nach einem Neustart des Servers wieder laufen:

```sh
loginctl enable-linger
systemctl --user enable podman-restart.service
```

## Einstellungen

Alle Einstellungen stehen in `.env`. Leer bedeutet, dass der Standard gilt; nur `COMPOSE_FILE` darf nicht leer sein. Nach einer Änderung `docker compose up -d` ausführen.

| Variable | Standard | Bedeutung |
|---|---|---|
| `PUBLIC_URL` | **nötig** | Adresse der App im Browser, zum Beispiel `https://wg.example.com`. Weicht sie von der wirklichen Adresse ab, funktionieren Anmeldung und Links nicht. Die App braucht eine eigene Domain oder Subdomain: Mit einem Pfad wie `https://example.com/wg` startet sie nicht. |
| `POSTGRES_PASSWORD` | **nötig** | Passwort der Datenbank, nur Buchstaben und Ziffern. Es gilt ab dem ersten Start; später in `.env` geändert, passt es nicht mehr zur Datenbank. |
| `SMTP_URL` | **nötig** | `smtps://benutzer:passwort@host:465` oder `smtp://benutzer:passwort@host:587`. Sonderzeichen als `%XX`, zum Beispiel `%40` für `@`. |
| `MAIL_FROM` | **nötig** | Absender der E-Mails, zum Beispiel `'Mitenand <wg@example.com>'` |
| `TRUST_PROXY` | `0`, in der Vorlage `1` | Anzahl Reverse Proxys vor der App, siehe [HTTPS](#https) |
| `REGISTRATION_ENABLED` | `true` | `false` schliesst die Registrierung |
| `OPERATOR_EMAILS` | niemand | Konten, die unter «Konto» die Auslastung des Servers sehen und bei 80 Prozent einer Grenze eine E-Mail erhalten, durch Komma getrennt |
| `IMPRINT_URL` | kein Link | Adresse deines Impressums, siehe [Impressum, Datenschutz und Quellcode](#impressum-datenschutz-und-quellcode) |
| `PRIVACY_URL` | kein Link | Adresse deiner Datenschutzerklärung |
| `SOURCE_URL` | `https://github.com/Morzan4444/Mitenand` | Quellcode der Version, die auf deinem Server läuft |
| `LIMIT_RECEIPT_MB_PER_HOUSEHOLD` | `250` | Speicherplatz für Belegfotos pro WG in MB |
| `LIMIT_RECEIPT_GB_TOTAL` | `20` | Speicherplatz für alle Belegfotos des Servers zusammen in GB |
| `LIMIT_MEMBERS` | `15` | Aktive Mitglieder pro WG |
| `LIMIT_HOUSEHOLDS_PER_USER` | `5` | WGs pro Konto |
| `LIMIT_HOUSEHOLDS_TOTAL` | `500` | WGs auf dem ganzen Server |
| `LIMIT_HOUSEHOLD_CREATIONS_PER_DAY` | `5` | Neue WGs pro Konto innert 24 Stunden |
| `LIMIT_ENTRIES_PER_HOUSEHOLD` | `20000` | Buchungen pro WG. Danach gibt es keine neuen Ausgaben mehr, und wiederkehrende pausieren. Zahlungen bleiben möglich, damit die WG abrechnen kann. |
| `LIMIT_TEMPLATES_PER_HOUSEHOLD` | `100` | Wiederkehrende Ausgaben pro WG, auch beendete |
| `LIMIT_SHOPPING_ITEMS` | `300` | Einträge auf der Einkaufsliste pro WG, auch abgehakte. Entfernte zählen nicht dazu. Die App merkt sie sich 60 Tage lang, höchstens bis zum Zehnfachen dieser Grenze, damit sie nicht wieder auftauchen, wenn ein Handy erst später wieder Empfang hat. Mit `0` fehlt auch diese Obergrenze. |
| `LIMIT_TASKS_PER_HOUSEHOLD` | `1000` | Aufgaben pro WG, offene und erledigte. Danach müssen zuerst erledigte gelöscht werden. Offen sind höchstens 200 davon, auch mit `0`. |
| `LIMIT_EMAILS_PER_DAY` | `200` | E-Mails pro Tag, ab Mitternacht UTC. Weitere warten, solange ihr Link gilt. Registrierungen dürfen höchstens die Hälfte brauchen, danach sind neue erst später wieder möglich. Ein Fünftel ist für bestätigte Konten reserviert. Setze nicht weniger als 25, sonst kann eine einzelne Person die Registrierung für alle blockieren. |
| `LIMIT_REQUESTS_PER_MINUTE` | `300` | Anfragen pro Minute und Konto oder IP-Adresse |
| `COMPOSE_FILE` | in der Vorlage `compose.yaml:compose.build.yaml` | Mit `compose.build.yaml` wird das Image selbst gebaut und `APP_IMAGE` nicht beachtet |
| `APP_IMAGE` | **nötig** ohne `COMPOSE_FILE` | Fertiges Image, zum Beispiel `ghcr.io/morzan4444/mitenand:<version>` |
| `APP_BIND` | `127.0.0.1` | Adresse, an der die App auf dem Server lauscht. Mit `0.0.0.0` ist sie von aussen ohne HTTPS erreichbar, und Passwörter gehen unverschlüsselt durchs Netz. Eine Firewall wie ufw schützt davor nicht unbedingt, weil Docker veröffentlichte Ports an ihr vorbei öffnen kann. |
| `APP_PORT` | `3000` | Port auf dem Server |

Bei allen `LIMIT_`-Variablen schaltet `0` die Grenze aus. Einige Grenzen sind fest, damit keine Antwort des Servers zu gross wird: 200 offene Aufgaben pro WG und 200 Änderungen pro Buchung.

`compose.yaml` setzt die folgenden Werte selbst. Sie sind nur wichtig, wenn du das Image anders startest:

| Variable | Standard im Image | Bedeutung |
|---|---|---|
| `DATABASE_URL` | **nötig** | `postgres://benutzer:passwort@host:5432/datenbank` |
| `NODE_ENV` | `production` | Betriebsart |
| `PORT` | `3000` | Port im Container |
| `UPLOAD_DIR` | `/data/uploads` | Belegfotos. Hier gehört ein Volume hin, das der Benutzer 1000 beschreiben darf. |
| `WEB_DIR` | `/app/apps/web/dist` | Gebaute Weboberfläche |

Starte das Image dann auch mit `--memory 1g --memory-swap 1g` und `--sysctl net.ipv4.tcp_wmem="4096 16384 262144"`, wie es `compose.yaml` tut. Die zweite Angabe begrenzt, was das Betriebssystem pro Verbindung für die App aufbewahrt.

**Wenn der Container wegen `net.ipv4.tcp_wmem` nicht startet:** Mit dem Netzwerk des Hosts (`network_mode: host`) und in manchen LXC-Containern ist diese Einstellung nicht erlaubt. Dann startet die App gar nicht. Lösche in `compose.yaml` die Zeile `sysctls:` und die Zeile darunter, oder lass `--sysctl` weg. Alles funktioniert wie sonst, aber ein Schutz fehlt: Schon rund 300 Verbindungen, auf denen niemand die Antworten liest, bringen die App dann zum Absturz. Sie startet danach neu.

**Andere Datenbank:** Getestet ist PostgreSQL 17. Die App braucht eine eigene Datenbank und einen eigenen Benutzer mit `BYPASSRLS`, dem sie gehört. `SUPERUSER` geht auch, ist aber gefährlicher: Eine Lücke in der App könnte dann Programme auf dem Datenbankserver starten. So richtest du beides als Superuser ein:

```sql
create role wgapp_app nologin;
create role wgapp login bypassrls password '...';
grant wgapp_app to wgapp;
create database wgapp owner wgapp;
```

Viele verwaltete Datenbanken erlauben `BYPASSRLS` nicht. Ohne dieses Recht bricht der Start mit einer Meldung ab. Kläre es, bevor du eine mietest.

Die App braucht bis zu 21 Verbindungen zur Datenbank gleichzeitig. Eine davon bleibt für die [Meldungen an offene Seiten](#https) dauernd offen und braucht `LISTEN`: Ein Verbindungsverteiler wie PgBouncer im Modus «transaction» geht deshalb nicht.

**Nur ein App-Container:** Das Anfragelimit zählt im Arbeitsspeicher. Mehrere Container gleichzeitig sind nicht vorgesehen.

### Impressum, Datenschutz und Quellcode

Die App zeigt die drei Links auf allen Seiten ohne Anmeldung, bei der Registrierung und unter «Konto». Ohne `IMPRINT_URL` und `PRIVACY_URL` fehlen die entsprechenden Links. Die Texte selbst stellst du an einem anderen Ort bereit; erlaubt sind nur Adressen mit `http://` oder `https://`.

- **Welche Texte nötig sind, musst du selbst abklären.** Das hängt davon ab, wo du wohnst und für wen du die App anbietest. Sie speichert Namen, E-Mail-Adressen, Buchungen, Fotos, Einkaufslisten, Aufgaben und in den Protokollen IP-Adressen. Was auf den Geräten liegt, steht unter [Daten auf dem Gerät](#daten-auf-dem-gerät).
- **Veränderst du die App,** verlangt Abschnitt 13 der [AGPL-3.0](LICENSE), dass du allen, die sie über das Netz nutzen, den Quellcode deiner Version anbietest. Trag dessen Adresse in `SOURCE_URL` ein.

### Daten auf dem Gerät

Damit die Einkaufsliste ohne Verbindung geht, liegen im Browser jeder angemeldeten Person:

- die Einkaufslisten ihrer WGs, wie sie zuletzt zu sehen waren, dazu die Namen dieser WGs,
- eigene Änderungen an diesen Listen, die der Server noch nicht hat. Das Gerät reicht sie bis zu 30 Tage lang nach,
- die interne Nummer der Person, zu der das gehört,
- unter dem Schlüssel `session` eine zufällige Nummer. An ihr merken andere Fenster, dass sich jemand an- oder abgemeldet hat. Sie sagt nichts über die Person und taugt nicht zum Anmelden.

Dazu merkt sich der Browser die interne Nummer der WG, die zuletzt offen war, damit die App beim nächsten Mal dort startet.

Passwörter, E-Mail-Adressen, Namen von Personen, Buchungen, Belegfotos und Aufgaben sind nicht dabei. Die Daten sind nicht verschlüsselt: Wer das entsperrte Gerät in der Hand hat, kann sie lesen.

Abmelden entfernt all das, auch noch nicht gesendete Änderungen. Nur die Nummer der zuletzt geöffneten WG bleibt; sie verschwindet erst, wenn das Konto auf diesem Gerät gelöscht wird. Endet die Anmeldung von selbst oder durch ein neues Passwort, verschwinden die Listen, sobald das Gerät wieder Verbindung hat. Nicht gesendete Änderungen bleiben dann liegen, bis sich dieselbe Person wieder anmeldet. Meldet sich auf dem Gerät jemand anderes an, werden sie gelöscht.

## HTTPS

Die App spricht nur HTTP und gehört hinter einen Reverse Proxy. Mit [Caddy](https://caddyserver.com) auf demselben Server genügt dieses `Caddyfile`; Caddy holt und erneuert das Zertifikat selbst:

```
wg.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Dazu in `.env`: `PUBLIC_URL=https://wg.example.com` und `TRUST_PROXY=1`.

`TRUST_PROXY` ist die Anzahl Proxys, die eine Anfrage vor der App durchläuft. Jeder muss die Adresse, von der er die Anfrage erhält, an `X-Forwarded-For` anhängen oder den Header damit ersetzen. Caddy tut das. Ein CDN vor Caddy zählt als zweiter Proxy; Caddy muss es dann als vertrauenswürdig kennen (`trusted_proxies`). Ein falscher Wert fällt nicht sofort auf:

- **Zu klein:** Alle Besucher scheinen dieselbe IP-Adresse zu haben und teilen sich deren Grenzen. Dann sperrt eine Person mit vielen Anfragen, Fehlversuchen oder Registrierungen alle anderen aus.
- **Zu gross:** Besucher können ihre IP-Adresse selbst erfinden und so die Grenzen gegen Passwortraten und Massenregistrierung umgehen. Dasselbe gilt, wenn die App am Proxy vorbei erreichbar ist. Lass `APP_BIND` deshalb auf `127.0.0.1`.

Mit HTTPS merken sich Browser ein Jahr lang, dass diese Adresse nur verschlüsselt erreichbar ist. Zurück zu HTTP geht es unter derselben Adresse also nicht so leicht.

Offene Seiten erfahren über eine dauerhaft offene Verbindung (Server-Sent Events), dass sich etwas geändert hat. Caddy braucht dafür nichts. Andere Proxys dürfen Antworten von `/api/v1/households/*/events` nicht puffern, und ihr Zeitlimit für stille Verbindungen muss über 60 Sekunden liegen. Pro Konto sind höchstens 5 solche Verbindungen offen, auf dem ganzen Server 1000. Wer keine bekommt, kann alles benutzen und sieht Änderungen der anderen erst beim nächsten Laden.

Schreibt der Proxy ein Zugriffslog, stehen darin auch Einladungslinks. Wer einen gültigen Link kennt, kann der WG beitreten.

## Backup und Wiederherstellung

Ein Backup besteht aus der Datenbank und den Belegfotos. Beide müssen zusammenpassen, deshalb steht die App währenddessen still, meist nur einige Sekunden.

### Backup

<!-- backup -->
```sh
target="backup/$(date +%Y-%m-%d-%H%M%S)"
mkdir -p -m 700 "$target" &&
  docker compose stop app &&
  docker compose exec -T db pg_dump -U wgapp -d wgapp --format=custom > "$target/db.dump" &&
  docker compose run --rm --no-deps -T app tar -C /data/uploads -cf - . > "$target/uploads.tar" &&
  echo "Fertig: $target"
docker compose start app
```

Nur wenn die Zeile «Fertig» erscheint, ist das Backup vollständig. Kopiere es danach auf einen anderen Rechner, zusammen mit der Datei `.env`. Es enthält persönliche Daten und allenfalls noch gültige Links aus E-Mails, die auf den Versand warten, zum Beispiel zum Zurücksetzen eines Passworts. Bewahre es verschlüsselt auf. Alte Backups löscht niemand für dich.

### Wiederherstellung auf einem neuen Server

Nötig sind dieses Repo in derselben oder einer neueren Version, die Datei `.env` und die beiden Dateien des Backups. Die Reihenfolge ist wichtig:

- Die App darf erst am Schluss starten. Sie richtet sonst eine leere Datenbank ein und löscht Fotos, die in der Datenbank nicht vorkommen.
- Benutzer und Passwort der Datenbank sind nicht im Backup. `compose.yaml` legt sie in einem leeren Volume selbst an. Mit einer anderen Datenbank musst du sie zuerst wie [oben](#einstellungen) einrichten.

<!-- restore -->
```sh
backup=backup/2027-01-31-030000    # Ordner des Backups
test -s "$backup/db.dump" && test -s "$backup/uploads.tar" &&
  docker compose up -d --wait db &&
  docker compose exec -T db pg_restore -U wgapp -d wgapp --single-transaction --exit-on-error < "$backup/db.dump" &&
  docker compose run --rm --no-deps -T app tar -C /data/uploads -xf - < "$backup/uploads.tar" &&
  docker compose up -d --wait &&
  echo "Wiederhergestellt: $backup"
```

Nur wenn die Zeile «Wiederhergestellt» erscheint, hat alles geklappt. Passiert gar nichts, stimmt der Ordner in der ersten Zeile nicht. Melde dich danach an und öffne eine Ausgabe mit Belegfoto.

**«already exists»** heisst: Hier lief die App schon, oder ein früherer Versuch brach ab. Die Befehle hören dann auf, ohne etwas zu überschreiben. Nur auf einem neuen Server, auf dem noch niemand die App benutzt hat, räumst du den abgebrochenen Versuch mit `docker compose down --volumes` weg und beginnst von vorne. Dieser Befehl **löscht Datenbank und Fotos endgültig**.

### Wiederherstellung ausprobieren

Probiere die Wiederherstellung einmal aus, bevor du sie brauchst. Das geht auf demselben Server neben der laufenden App, aber nur mit einem eigenen Projektnamen. **Ein anderer Ordner trennt nichts:** Ohne eigenen Namen meint jeder Befehl die echte App, und `down --volumes` löscht deren Daten.

1. Im Ordner der App ein neues Terminal öffnen und dort die Probe einstellen. Diese Werte gehen denen in `.env` vor, aber nur in diesem Terminal. Der tote Mailserver verhindert, dass die Probe echten Mitgliedern E-Mails schickt.

   <!-- trial -->
   ```sh
   export COMPOSE_PROJECT_NAME=mitenand-probe
   export APP_BIND=127.0.0.1 APP_PORT=3999 PUBLIC_URL=http://localhost:3999
   export SMTP_URL=smtp://127.0.0.1:1
   docker compose config | grep -E '^name:|published|SMTP_URL'
   ```

   Weiter geht es nur, wenn hier `name: mitenand-probe`, der Port `3999` und `smtp://127.0.0.1:1` stehen.
2. Im selben Terminal die Befehle der [Wiederherstellung](#wiederherstellung-auf-einem-neuen-server) ausführen.
3. Auf `http://localhost:3999` anmelden und eine Ausgabe mit Belegfoto öffnen. Vom eigenen Rechner aus geht das mit `ssh -L 3999:127.0.0.1:3999 <server>`.
4. Die Probe löschen. Der Name steht hier ausdrücklich, damit der Befehl auch in einem falschen Terminal nur die Probe trifft:

   <!-- trial-end -->
   ```sh
   docker compose --project-name mitenand-probe down --volumes
   ```

   Danach das Terminal schliessen.

## Update

1. [Backup](#backup) machen und auf einen anderen Rechner kopieren.
2. Das Repo auf die neue Version bringen, auch wenn du das fertige Image nutzt: `compose.yaml` gehört zur Version. Lies nach, ob `.env.example` neue Einstellungen enthält.

   ```sh
   git fetch --tags && git checkout v1.2.3
   ```
3. Die App erneuern:
   - **Selbst gebaut:** `docker compose build --pull && docker compose up -d --wait`
   - **Fertiges Image:** in `.env` die Version in `APP_IMAGE` anpassen, dann `docker compose pull && docker compose up -d --wait`

Die App passt die Datenbank beim Start selbst an.

**Von 0.1.1 auf 0.2.0:** Neu sind die Einstellungen `LIMIT_SHOPPING_ITEMS` und `LIMIT_TASKS_PER_HOUSEHOLD`; ohne sie gilt der Standard. Mit einem anderen Proxy als Caddy lies vorher unter [HTTPS](#https), was er für offene Verbindungen braucht. Buchungen und Salden bleiben unverändert. Auch wenn 0.1.1 danach noch startet, geh nur mit dem Backup dorthin [zurück](#zurück-nach-einem-missglückten-update): Auf der angepassten Datenbank lassen sich mit 0.1.1 keine wiederkehrenden Ausgaben mehr erstellen, und eine WG, die nur Listen hat, löscht es beim Auszug der letzten Person sofort.

**PostgreSQL:** `docker compose pull db && docker compose up -d --wait` holt Sicherheitsupdates von PostgreSQL 17. Eine neue Hauptversion wie 18 kann die vorhandenen Daten nicht lesen. Sie braucht ein Backup, leere Volumes und die Wiederherstellung.

Wer ein Image ganz genau festlegen will, hängt seinen Digest an: `ghcr.io/morzan4444/mitenand@sha256:...`. Das geht ebenso für das Node-Image im `Dockerfile` und für PostgreSQL in `compose.yaml`. Sicherheitsupdates kommen dann nur noch, wenn du den Digest anpasst.

### Zurück nach einem missglückten Update

1. Grund suchen: `docker compose logs --tail 50 app`. Oft fehlt nur eine Einstellung. Dann genügt es, `.env` zu korrigieren und `docker compose up -d --wait` auszuführen.
2. Sonst das Repo auf die alte Version zurückstellen, hier `v1.2.2`:
   - **Selbst gebaut:** `git checkout v1.2.2 && docker compose build`
   - **Fertiges Image:** `git checkout v1.2.2`, in `.env` die alte Version in `APP_IMAGE` eintragen, dann `docker compose pull app`

   Noch nicht starten: Die neue Version kann die Datenbank schon verändert haben, und die alte kommt damit eventuell nicht zurecht.
3. Prüfen, ob das Backup von vor dem Update vollständig lesbar ist und ob eine Kopie auf einem anderen Rechner liegt:

   <!-- check -->
   ```sh
   backup=backup/2027-01-31-030000    # Ordner des Backups
   docker compose exec -T db pg_restore --file=/dev/null < "$backup/db.dump" &&
     tar -tf "$backup/uploads.tar" > /dev/null &&
     echo "Lesbar: $backup"
   ```
4. Nur wenn die Zeile «Lesbar» erscheint: Die heutigen Daten löschen, **endgültig** und mit allem, was seit dem Backup dazukam.

   <!-- wipe -->
   ```sh
   docker compose down --volumes
   ```
5. Die Befehle der [Wiederherstellung](#wiederherstellung-auf-einem-neuen-server) ausführen. Sie starten am Schluss die alte Version.

## Kosten im Griff

Die App nutzt keine Dienste, die nach Verbrauch abrechnen, und wächst nicht von selbst auf mehr Server. Auf einem Server zum Fixpreis bleibt der Preis deshalb gleich. Prüfe bei deinem Anbieter, was Datenverkehr über dem Inbegriffenen und E-Mails kosten.

- **Speicherplatz:** Alle Belegfotos zusammen belegen höchstens `LIMIT_RECEIPT_GB_TOTAL`, mit dem Standardwert **20 GB**. Danach nimmt die App keine neuen Fotos mehr an. Die Platte braucht zusätzlich Platz für Datenbank, Protokolle, Images, laufende Uploads und Backups. Jedes Backup, das auf dem Server bleibt, ist noch einmal so gross wie alle Fotos zusammen. Mit 20 GB Fotos und einem Backup auf dem Server sind 60 GB Platte ein vernünftiger Anfang.
- **Arbeitsspeicher:** `compose.yaml` begrenzt die App auf 1 GB. Gemessen sind höchstens rund 770 MB, wenn viele Leute gleichzeitig die grössten erlaubten Fotos (51 Megapixel) hochladen, im Leerlauf rund 280 MB. Ein tieferer Wert führt dazu, dass grosse Fotos die App abstürzen lassen; sie startet dann neu. Für PostgreSQL gilt eine Grenze von 512 MB. Mit dem Betriebssystem ergibt das die 2 GB für den Server.
- **Datenverkehr:** Ohne den Cache des Browsers lädt die App beim Öffnen rund 0,5 MB, danach pro Seite meist einige kB und pro Foto höchstens rund 1,6 MB. Eine Grenze für die Menge gibt es nicht, nur für die Anzahl Anfragen. Wer es darauf anlegt, kann mit einem einzigen Konto in jeder Minute 300 grosse Fotos laden, also rund 0,5 GB pro Minute oder 700 GB pro Tag. Ein tieferer Wert für `LIMIT_REQUESTS_PER_MINUTE` senkt das im gleichen Verhältnis. Für die Dateien der App selbst, zusammen rund 0,5 MB, gilt auch diese Grenze nicht. Kostet Datenverkehr bei deinem Anbieter extra, richte dort eine Warnung oder eine Obergrenze ein.
- **E-Mails:** Setze `LIMIT_EMAILS_PER_DAY` unter die Grenze deines Mailanbieters.
- **Protokolle:** `compose.yaml` begrenzt sie auf 10 MB pro Container.
- **Alte WGs:** WGs ohne Aktivität werden nach 12 Monaten gelöscht, nach mehreren Warnungen per E-Mail. Auch offene Beträge gehen dabei verloren. Darum wird zusätzlich gewarnt, wer noch Geld bekommt oder schuldet, auch nach dem Auszug, und jede dieser Personen hat ab ihrer letzten Warnung 14 Tage Zeit. Kommt bei jemandem 60 Tage lang keine E-Mail an, wartet die Löschung nicht mehr auf diese Person. Ist der Server regelmässig länger als 3 Tage am Stück aus, werden sie nie gelöscht, weil die letzte Frist nach jedem solchen Unterbruch neu beginnt.
- **Warnung:** Wer in `OPERATOR_EMAILS` steht, erhält bei 80 Prozent einer Grenze eine E-Mail.

Ist eine Grenze erreicht, geht nur das nicht mehr, was sie betrifft. Alles andere läuft weiter.

## Schutz und verbleibende Risiken

Die Grenzen schützen davor, dass einzelne Personen den Server für alle füllen oder verlangsamen, Passwörter durchprobieren oder über deinen Mailzugang massenhaft E-Mails verschicken. Ganz verhindern lässt sich das nicht:

- **Viele Adressen:** Wer viele IP-Adressen hat, kann die Registrierungen eines Tages für alle aufbrauchen. Für bestätigte Konten ist ein Teil der E-Mails reserviert. Wer viele Netze hat und viele Adressen mit Konto kennt, kann mit Anfragen für neue Passwörter aber auch diesen Teil aufbrauchen. Dann kommen bis Mitternacht UTC keine E-Mails mehr an. `REGISTRATION_ENABLED=false` hilft, sobald alle ein Konto haben.
- **Aussperren:** Mit vielen falschen Passwörtern aus vielen Netzen lässt sich ein Konto für kurze Zeit sperren. Ein neues Passwort hebt die Sperre auf, ausser jemand hat auch die Links dafür aufgebraucht (nächster Punkt).
- **Passwort zurücksetzen:** Pro Adresse verschickt die App in 24 Stunden höchstens 5 Links an Anfragen aus demselben Netz und 10 insgesamt. Wer eine Adresse kennt, kann diese Links von mehreren Netzen aus aufbrauchen. Dann kann die Person ihr Passwort bis zu 24 Stunden lang nicht zurücksetzen. Ist gleichzeitig ihr Konto gesperrt, kommt sie erst wieder hinein, wenn die Sperre endet.
- **Plätze für WGs:** Ein einzelnes Konto kann jeden Tag 5 der `LIMIT_HOUSEHOLDS_TOTAL` Plätze belegen, indem es WGs erstellt, etwas bucht oder auf eine Liste setzt und wieder auszieht. Solche WGs verschwinden erst nach 12 Monaten ohne Aktivität. `LIMIT_HOUSEHOLD_CREATIONS_PER_DAY` bestimmt, wie viele es sind.
- **Antworten, die niemand abholt:** Wer Daten verlangt und sie nicht liest, belegt Arbeitsspeicher. Pro Konto warten deshalb höchstens rund 8 MB, ohne Anmeldung rund 32 MB pro IP-Adresse; danach lehnt die App weitere Anfragen ab. Verbindungen, auf denen nichts mehr vorwärtsgeht, trennt sie nach ein bis zwei Minuten, und solche, die viele Anfragen schicken, ohne auf Antworten zu warten, sofort.
- **Sehr viele Verbindungen:** Die Anzahl Verbindungen ist nicht begrenzt. Gemessen hält die App 4000 aus, die eine einzelne Adresse absichtlich offen hält; mit 8000 kann ihr der Arbeitsspeicher ausgehen, auch hinter Caddy. Sie startet dann neu, und gespeicherte Daten bleiben erhalten. Dagegen hilft eine Grenze für Verbindungen pro IP-Adresse in der Firewall des Servers oder bei deinem Anbieter.
- **Viele Konten:** Die meisten Grenzen gelten pro Konto oder WG. Viele bestätigte Konten zusammen können den Server trotzdem belasten, auch seinen Arbeitsspeicher. Rund 200 genügen, um alle offenen Verbindungen zu belegen; bei den anderen erscheinen Änderungen dann nicht mehr von selbst.
- **Einladungslinks:** Wer einen offenen Link kennt, kann beitreten. Ein Link gilt 7 Tage, Admins können ihn vorher widerrufen. Wenn ein Admin jemanden austrägt oder selbst geht, verfallen alle offenen Links der WG.
- **Protokolle:** Die App schreibt die IP-Adresse jeder Anfrage ins Protokoll. Das sind persönliche Daten, ebenso in den Protokollen deines Reverse Proxys.

## Entwicklung

Nötig ist nur Podman. Node, PostgreSQL und Browser laufen in Containern.

```sh
./dev npm ci
./dev serve              # App auf http://localhost:5173, E-Mails erscheinen im Terminal
./dev npm test           # Tests
./dev npm run typecheck  # Typprüfung
./dev e2e                # Browsertests
./dev stop               # Container beenden
./scripts/smoke.sh       # baut das Image und testet es, mit Docker oder Podman
```

| Ordner | Inhalt |
|---|---|
| `database` | Einrichtung der Datenbank beim ersten Start |
| `packages/money` | Geldberechnung, ohne Datenbank und Netzwerk |
| `apps/server` | Server (Fastify, PostgreSQL) |
| `apps/web` | Weboberfläche (React) |
| `e2e` | Browsertests |

Die Schnittstelle beschreibt sich selbst unter `/api/v1/openapi.json`.

GitHub Actions prüft jeden Push. Ein Tag wie `v1.2.3` baut das Image für amd64 und arm64, testet es und veröffentlicht es als `ghcr.io/morzan4444/mitenand`. Nach der ersten Veröffentlichung ist das Paket auf GitHub eventuell noch privat und muss dort öffentlich gestellt werden.

## Sicherheit

Wie du eine Lücke vertraulich meldest, steht in [SECURITY.md](SECURITY.md).

## Lizenz

[AGPL-3.0](LICENSE). Du darfst die App nutzen, ändern und weitergeben. Bietest du eine geänderte Version über das Internet an, musst du deren Nutzerinnen und Nutzern den geänderten Quellcode zugänglich machen.
