# WG-App: Entwurf

Stand: 24.12.2026. Status: freigegeben mit den Änderungen vom 24.12.2026.

Mit **[Vorschlag]** markierte Punkte sind Annahmen, die nicht ausdrücklich so gewünscht wurden.

## Absicht

Eine Web-App, mit der WGs Geld, Einkäufe, Aufgaben, Ämtli und Termine gemeinsam verwalten.

Auslöser:

- **Geld:** Wenn jemand auszieht, müssen offene Schulden bestehen bleiben, und die Abrechnung der übrigen muss weiterhin stimmen.
- **Ämtli:** funktionieren grundsätzlich, lassen sich aber zeitlich nicht genau genug planen.
- **Kalender:** gibt es heute nicht.

Die App soll später eventuell veröffentlicht werden und muss deshalb mehrere Benutzer und mehrere WGs unterstützen.

## Ziele

- Salden stimmen immer, auch nach Ein- und Austritten.
- Ämtli haben einen Stichtag mit Zeitfenster und erinnern die Person, die gerade dran ist.
- Einkaufsliste, Aufgabenliste und Kalender sind gemeinsam nutzbar.
- Die Daten jeder WG sind strikt getrennt.
- Betrieb als Docker-Container, Code und Image in einem Repo.
- Lokale Apps sind später ohne Umbau des Servers möglich.

## Nicht in der ersten Version

Native Apps, Auslösen von Zahlungen aus der App (TWINT, Bank), mehrere Währungen pro WG, Abgleich mit externen Kalendern, Bezahlabos.

## Was nicht passieren darf

- Schulden verschwinden ohne bewusste, sichtbare Handlung.
- Eine WG sieht Daten einer anderen.
- Eine Änderung an den Mitgliedern verändert alte Ausgaben.

## Ansätze

| Ansatz | Abwägung |
|---|---|
| **A: Eigener Server, eigene Datenbank (gewählt)** | Volle Kontrolle, keine Anbieterbindung, Geldlogik an einer Stelle. Dafür eigener Betrieb. |
| B: Fertiger Dienst wie Supabase | Schneller startklar, aber abhängig und mit nutzungsabhängigen Kosten. |
| C: Daten primär auf dem Gerät | Voll offlinefähig, aber aufwendig und bei Geld konfliktanfällig. |

## Konten und WGs

- Anmeldung mit E-Mail und Passwort, E-Mail-Bestätigung und Passwort-Reset. **[Vorschlag]**
- Eine Person kann in mehreren WGs sein und zwischen ihnen wechseln.
- Beitritt über einen Einladungslink, der abläuft und widerrufen werden kann.
- Rollen: Admin und Mitglied. Admins verwalten Einladungen, Austritte und Einstellungen. Der letzte Admin muss die Rolle vor dem Austritt übergeben. **[Vorschlag]**
- Eine Mitgliedschaft hat Eintritts- und Austrittsdatum und wird nie gelöscht.
- Wird ein Konto gelöscht, werden Name und E-Mail anonymisiert. Die Buchungen bleiben für die übrigen erhalten.
- Jede WG hat eine Währung (Standard CHF) und eine Zeitzone (Standard Europe/Zurich).

## Geld

### Buchungen

Es gibt drei Arten: **Ausgabe**, **Zahlung** und **Abschreibung**. Salden werden immer aus den Buchungen berechnet und nie separat gespeichert. Die Summe aller Salden einer WG ist immer 0.

- Beträge werden als ganze Rappen gespeichert.
- Aufteilung gleichmässig, nach Anteilen oder nach festen Beträgen.
- Der Anteil jeder Person wird in Rappen an der Ausgabe gespeichert. Restrappen werden nach fester Regel verteilt, sodass die Anteile genau den Gesamtbetrag ergeben.
- Vorausgewählt sind die Mitglieder, die am Datum der Ausgabe in der WG wohnen. Wer dann nicht dort wohnt, ist nicht wählbar.
- Änderungen und Löschungen stehen in einem Verlauf: wer, wann, vorher, nachher.
- Die App schlägt möglichst wenige Ausgleichszahlungen vor. Zahlungen werden erfasst, nicht ausgeführt.

### Wiederkehrende Ausgaben

- Vorlage mit Betrag, zahlender Person, Aufteilung, Rhythmus (wöchentlich, monatlich, jährlich), Start und optionalem Ende.
- Am Fälligkeitstag entsteht automatisch eine normale Ausgabe mit den Mitgliedern, die dann in der WG wohnen. **[Vorschlag]**
- Änderungen an der Vorlage gelten nur für künftige Ausgaben.
- Zieht die zahlende Person aus oder geht eine Aufteilung nach festen Beträgen oder Anteilen wegen eines Austritts nicht mehr auf, pausiert die Vorlage und die Admins sehen einen Hinweis.
- War der Server aus, werden verpasste Ausgaben genau einmal nachgetragen.

### Belegfotos

- Ein oder mehrere Fotos pro Ausgabe, direkt mit der Handykamera oder aus der Galerie. Maximal 10 MB pro Bild. **[Vorschlag]**
- Der Server verkleinert Bilder und entfernt Metadaten wie den Aufnahmeort.
- Abruf nur für berechtigte Mitglieder der WG. Speicherung in einem eigenen Volume, das zum Backup gehört.

### Austritt

1. Ein Admin oder die Person selbst setzt das Austrittsdatum.
2. Die Person bekommt den Status **ausgezogen**. Ihr Saldo bleibt bestehen, und die App zeigt eine Schlussabrechnung.
3. Verspätete Rechnungen mit einem Datum vor dem Austritt können sie weiterhin einschliessen.
4. Die Person kann ihre Schlussabrechnung weiterhin ansehen, aber keine anderen neuen WG-Daten.
5. Bei Saldo 0 kann ein Admin die Abrechnung **abschliessen**. Ausgaben mit dieser Person sind danach gesperrt.

Beispiel: Caro hat -45.00, Ben +30.00, Anna +15.00. Zahlt Caro 30.00 an Ben und 15.00 an Anna, stehen alle auf 0. Ohne Zahlung bleiben alle drei Salden unverändert.

### Abschreibung

Zahlt jemand nicht, kann ein Admin den Rest abschreiben und auf ausgewählte Mitglieder verteilen. Beispiel: Caros 45.00 werden je zur Hälfte auf Anna und Ben verteilt. Danach steht Caro auf 0, Ben auf +7.50 und Anna auf -7.50. Die Abschreibung ist für alle sichtbar. Steht die ausgezogene Person im Plus, müssen die übrigen zahlen; nur sie selbst kann auf ihr Guthaben verzichten.

## Einkaufsliste

- Einträge mit Name und optionaler Menge; alle können hinzufügen, abhaken und entfernen.
- Änderungen erscheinen sofort bei den anderen.
- Bei schlechtem Empfang werden Änderungen auf dem Gerät zwischengespeichert und nachgereicht. Bei Widersprüchen am selben Eintrag gilt die zuletzt beim Server eingetroffene Änderung.
- Aus abgehakten Einträgen lässt sich eine Ausgabe vorbereiten; der Betrag wird von Hand eingegeben.

## Aufgabenliste

Einmalige Aufgaben mit Titel, optionaler Notiz, Person, Frist und Erinnerung. Status offen oder erledigt.

## Ämtli

- Jedes Ämtli hat einen Rhythmus, einen Fälligkeitstag (ohne Uhrzeit) und eine Reihenfolge der Personen.
- Einfache Auswahl: täglich, alle n Wochen an bestimmten Wochentagen, monatlich.
- Aufklappbar unter «Erweitert»: Cron-Ausdruck mit fünf Feldern. Nur Tag, Monat und Wochentag zählen, Minute und Stunde werden ignoriert. Die App prüft die Eingabe und zeigt die nächsten fünf Termine.
- **Zeitfenster:** Rund um den Stichtag gilt ein Ämtli als normal erledigt, Standard 1 Tag davor bis 1 Tag danach, pro Ämtli einstellbar. Das Fenster ist höchstens so breit, dass sich zwei Termine nicht überschneiden; bei täglichen Ämtli entfällt es.
- Früher oder später erledigen verschiebt den Rhythmus und die Reihenfolge nicht.
- **Erinnerungen** gehen nur an die Person, die gerade dran ist, nach einem Tausch an die neue. Jede Person stellt für sich ein: ein oder aus, wie viele Tage vor dem Stichtag die erste kommt, alle wie viele Tage sie sich wiederholt, und die Tageszeit. Standard: am Stichtag um 18:00, dann alle 2 Tage. **[Vorschlag]** Sobald das Ämtli erledigt ist, kommt keine mehr.
- Beispiel: «Bad putzen, alle 2 Wochen, Stichtag Sonntag, Fenster Samstag bis Montag».
- Zustände: anstehend, offen, erledigt, überfällig (erst nach Ende des Zeitfensters). Überfälliges bleibt bei der zuständigen Person, und die Rotation läuft normal weiter. **[Vorschlag]**
- Zwei Personen können einen Termin tauschen, wenn beide zustimmen. **[Vorschlag]**
- Beim Austritt werden nur künftige Termine neu verteilt. Erledigtes bleibt unverändert.

## Gamification: WG-Garten und Rangliste

**Punkte**

- Je nach Aufwand gibt ein Ämtli 2, 4 oder 6 Punkte. Innerhalb des Zeitfensters zählt jeder Tag gleich.
- Nach Ende des Zeitfensters gibt es die Hälfte. Ausgelassenes gibt 0, Minuspunkte gibt es nicht.
- Wer ein Ämtli für jemand anderen übernimmt, bekommt 2 Bonuspunkte.

**WG-Garten (gemeinsam)**

- Alle Punkte der WG lassen eine gemeinsame Pflanze wachsen.
- Sind im Monat mindestens 80 Prozent der Ämtli erledigt, blüht sie und kommt in den WG-Garten. Sonst wächst sie im nächsten Monat weiter. Sie stirbt nie.
- Andere können sich für ein erledigtes Ämtli mit einem Tipp bedanken.

**Rangliste (persönlich)**

- Monatsrangliste nach Punkten, beginnt jeden Monat bei 0.
- WG-Serie: Wochen in Folge, in denen alle Ämtli im Zeitfenster erledigt wurden.
- Abzeichen, zum Beispiel «10 Ämtli im Zeitfenster» oder «Retter in der Not».

Kein Einfluss auf Geld. Garten und Rangliste sind pro WG einzeln abschaltbar.

## Kalender und Erinnerungen

- Termine mit Titel, Ort, Notiz, Beginn und Ende oder ganztägig, optionaler Wiederholung, Teilnehmenden und einer oder mehreren Erinnerungen.
- Monats- und Listenansicht. Ämtli und Aufgaben mit Frist werden ebenfalls angezeigt.
- Erinnerungen kommen als Push-Nachricht, wahlweise per E-Mail. Jede Person stellt das für sich ein.
- Auf dem iPhone funktioniert Push erst, wenn die Web-App auf dem Home-Bildschirm liegt. Die App erklärt das beim Einrichten.
- Erinnerungen überstehen einen Neustart und werden nicht doppelt verschickt. Uhrzeiten bleiben bei der Zeitumstellung lokal gleich.

## Oberfläche

Für das Handy zuerst, am Computer ebenfalls gut nutzbar. Sprache zunächst Deutsch in Schweizer Schreibweise; Texte liegen getrennt vom Code, damit weitere Sprachen möglich sind.

```
+--------------------------------+
| WG Sonnenweg                 v |
| Dein Saldo            +30.00   |
| Heute                          |
|  [ ] Bad putzen      heute     |
|  [ ] Glühbirne ersetzen        |
| Demnächst                      |
|  Sa 19:00  WG-Essen            |
|--------------------------------|
| Start  Geld  Listen Ämtli Kal. |
+--------------------------------+
```

## Technik

- TypeScript für Server und Oberfläche; Fastify, React mit Vite, PostgreSQL. Die Web-App ist installierbar (PWA).
- Dokumentierte, versionierte HTTP-Schnittstelle (`/api/v1`, OpenAPI). Die Weboberfläche nutzt dieselbe Schnittstelle wie spätere lokale Apps.
- Die Geldberechnung ist ein eigenes Modul ohne Datenbank- oder Netzwerkzugriff.
- Live-Aktualisierung über Server-Sent Events.
- **Ein Docker-Image** für Server und Oberfläche, dazu eine `compose.yaml` mit PostgreSQL. Läuft mit Docker und Podman. Einstellungen über Umgebungsvariablen, Datenbankanpassungen beim Start.
- Zum Betrieb nötig: Domain mit HTTPS (Voraussetzung für Push) und SMTP-Zugang für E-Mails.
- Das Repo enthält Code, Dockerfile, Anleitung und automatische Tests. Bei einem Release wird das Image in die GitHub Container Registry (ghcr.io) gepusht. Das Repo ist öffentlich auf GitHub, Lizenz AGPL-3.0. Zugangsdaten kommen nie ins Repo.

## Kostenloses Hosting mit Kostendeckel

- Betrieb auf einem Server zum Fixpreis, ohne automatische Skalierung und ohne nutzungsabhängige Dienste.
- Alle Grenzen sind über Umgebungsvariablen einstellbar; wer selbst hostet, kann sie abschalten. Startwerte **[Vorschlag]**:
  - 250 MB Belegfotos pro WG, danach keine neuen Fotos; alles andere läuft weiter
  - 15 aktive Mitglieder pro WG, 5 WGs pro Konto
  - Obergrenze für WGs auf dem Server; ist sie erreicht, ist die Erstellung neuer WGs geschlossen
  - Tageslimit für E-Mails; Konto-Mails haben Vorrang vor Erinnerungen
  - Anfragelimits pro Konto und IP-Adresse
- WGs ohne Aktivität werden nach 12 Monaten und mehreren Vorwarnungen per E-Mail gelöscht; vorher ist ein Export möglich.
- Betreiberansicht mit Anzahl WGs, Speicher und E-Mails, dazu eine Warnung bei 80 Prozent einer Grenze.

## Sicherheit und Datenschutz

- Jede WG-bezogene Zeile trägt die WG-ID. Der Server prüft die Mitgliedschaft bei jeder Anfrage; Row-Level Security in PostgreSQL sichert zusätzlich ab.
- Passwörter mit Argon2id, widerrufbare Sitzungen, Begrenzung von Anmeldeversuchen, HTTPS.
- Offene Registrierung ist per Einstellung abschaltbar.
- Export der eigenen Daten und Kontolöschung. Impressum, Datenschutzerklärung und rechtliche Prüfung gehören zur Veröffentlichung, nicht zur ersten Version.
- Anleitung für Backup und Wiederherstellung.

## Prüfung

- Geld: viele zufällige Abläufe mit Ausgaben, Zahlungen, Ein- und Austritten; die Summe der Salden muss immer 0 sein.
- Der Auslöser als fester Test: Ein Austritt mit offenen Schulden verändert keinen Saldo.
- WG-Trennung: Für jeden Endpunkt wird geprüft, dass Fremde keinen Zugriff haben.
- Zeit: Tests für Zeitumstellung, Monatsende und Neustart.
- Durchgehende Tests der wichtigsten Abläufe im Browser und Start des fertigen Images.

## Etappen

Jede Etappe ist für sich nutzbar und bekommt einen eigenen Umsetzungsplan.

1. Grundgerüst, Container, Konten, WGs, Kostengrenzen, Geld mit Austritt, wiederkehrenden Ausgaben und Belegfotos
2. Einkaufs- und Aufgabenliste (Fristen sichtbar, Erinnerungen folgen in Etappe 4)
3. Ämtli mit Rhythmus, Cron, Zeitfenster, WG-Garten und Rangliste (Erinnerungen folgen in Etappe 4)
4. Kalender und Erinnerungen für alle Bereiche

## Dem Umsetzenden überlassen

Bibliotheken im Detail, Tabellenstruktur, Gestaltung im Rahmen der Skizze und interne Codeaufteilung.
