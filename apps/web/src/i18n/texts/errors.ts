export const errorsTexts = {
  // By error.code of the server, see errorText.
  'error.fallback': 'Das hat leider nicht geklappt. Bitte versuche es später nochmals.',
  'error.NETWORK_ERROR': 'Keine Verbindung. Prüfe dein Internet und versuche es nochmals.',
  'error.VALIDATION_ERROR': 'Etwas stimmt mit deinen Eingaben noch nicht. Bitte prüfe sie.',
  'error.UNREADABLE_TEXT':
    'Ein Text enthält unsichtbare Zeichen oder sonst nichts, was man sieht. Tippe ihn neu ein, statt ihn einzufügen.',
  'error.OTHER_USER': 'Hier hat sich inzwischen jemand anderes angemeldet. Deine Änderung wurde nicht gespeichert.',
  'error.INVALID_CREDENTIALS':
    'E-Mail oder Passwort stimmt nicht. Hast du dein Konto neu erstellt? Dann öffne zuerst den Link in der E-Mail.',
  'error.INVALID_TOKEN': 'Dieser Link ist abgelaufen oder wurde schon benutzt.',
  'error.TOO_MANY_REQUESTS': 'Das war zu viel auf einmal. Bitte warte eine Weile und versuche es dann nochmals.',
  'error.REGISTRATIONS_PAUSED': 'Heute haben sich schon zu viele neu registriert. Versuche es bitte morgen nochmals.',
  'error.REGISTRATION_DISABLED': 'Hier kannst du nur mit einer gültigen Einladung ein Konto erstellen.',
  'error.UNAUTHENTICATED': 'Bitte melde dich neu an.',
  'error.FOREIGN_ORIGIN':
    'Der Server hat die Anfrage abgelehnt, weil sie von einer anderen Adresse kommt. Öffne die App über ihre richtige Adresse.',
  'error.PAYLOAD_TOO_LARGE': 'Das ist zu gross. Versuche es mit einer kleineren Datei.',
  'error.NOT_FOUND': 'Das gibt es nicht oder nicht mehr.',
  'error.MOVED_OUT': 'Du bist aus dieser WG ausgezogen und siehst sie darum nicht mehr.',
  'error.EXIT_SET_BY_ADMIN': 'Diesen Auszug hat eine Admin-Person eingetragen. Nur Admins können ihn zurücknehmen oder verschieben.',
  'error.ADMIN_REQUIRED': 'Das dürfen nur Admins.',
  'error.INVITE_INVALID': 'Diese Einladung ist abgelaufen oder wurde zurückgezogen.',
  'error.INVITE_BEFORE_EXIT': 'Dieser Link stammt aus der Zeit vor deinem Auszug. Bitte in der WG um einen neuen, dann kannst du zurückkommen.',
  'error.ALREADY_MEMBER': 'Du bist schon in dieser WG.',
  'error.HOUSEHOLD_WITHOUT_ADMIN':
    'Gerade kann niemand beitreten, weil in dieser WG keine Admin-Person bleibt. Bitte jemanden aus der WG, eine andere Person zum Admin zu machen oder den Auszug der Admin-Person zurückzunehmen.',
  'error.LIMIT_REACHED': 'Hier ist eine Obergrenze erreicht.',
  'error.LAST_ADMIN': 'Es braucht mindestens eine Admin-Person. Bestimme zuerst jemand anderen.',
  'error.JOINED_AFTER_LEFT': 'Das Einzugsdatum liegt nach dem Auszug.',
  'error.EXPENSES_AFTER_EXIT':
    'Es gibt Ausgaben mit dieser Person vor dem Einzug oder nach dem Auszug. Ändere zuerst diese Ausgaben oder das Datum.',
  'error.MEMBERSHIPS_OVERLAP': 'In dieser Zeit wohnte die Person schon einmal hier. Wähle ein anderes Datum.',
  'error.MEMBERSHIP_CLOSED': 'Die Schlussabrechnung mit dieser Person ist schon abgeschlossen.',
  'error.ALREADY_MOVED_OUT':
    'Diese Person ist schon ausgezogen. Trag stattdessen einen späteren letzten Tag ein, wenn das nicht stimmt.',
  'error.NOT_MOVED_OUT': 'Das geht erst nach dem Auszug.',
  'error.BALANCE_NOT_ZERO': 'Abschliessen geht erst, wenn alles ausgeglichen ist. Du siehst jetzt den neuen Stand.',
  'error.RECURRING_OPEN':
    'Es gibt pausierte wiederkehrende Ausgaben mit Terminen, an denen diese Person noch hier wohnte. Trag sie zuerst nach oder lass sie aus.',
  'error.ACCOUNT_DELETED':
    'Diese Person hat ihr Konto gelöscht. Ihr Auszug lässt sich nicht zurücknehmen oder verschieben, nur vorverlegen.',
  'error.OWN_DEBT': 'Die eigenen Schulden kannst du nicht abschreiben. Das muss eine andere Admin-Person tun.',
  'error.NOT_YOUR_CREDIT': 'Auf ein Guthaben kann nur die Person selbst verzichten.',
  'error.NOT_ACTIVE_MEMBER': 'Jemand davon wohnt nicht mehr hier. Nimm die Person heraus und versuche es nochmals.',
  'error.SAME_PERSON':
    'Eine der gewählten Personen ist dieselbe, um deren Geld es geht: Sie ist wieder eingezogen. Nimm sie heraus und versuche es nochmals.',
  'error.AMOUNT_TOO_HIGH': 'So viel ist nicht mehr offen. Gib höchstens den offenen Betrag ein.',
  'error.UNKNOWN_MEMBER': 'Jemand davon gehört nicht zu dieser WG. Lade die Seite neu.',
  'error.NOT_MEMBER_ON_DATE': 'Nicht alle Beteiligten wohnten an diesem Tag hier. Prüfe das Datum und wer dabei ist.',
  'error.SAME_MEMBER': 'Eine Zahlung braucht zwei verschiedene Personen.',
  'error.NO_PAYMENT_PARTNER': 'Wähle, wer bezahlt hat und wer das Geld bekommen hat.',
  'error.NO_PAYER': 'Wähle, wer bezahlt.',
  'error.NO_PARTICIPANTS': 'Wähle mindestens eine Person, die dabei ist.',
  'error.DUPLICATE_MEMBER': 'Jede Person darf nur einmal vorkommen.',
  'error.INVALID_AMOUNT': 'Der Betrag muss zwischen 0.01 und einer Million liegen.',
  'error.INVALID_WEIGHT': 'Anteile müssen ganze Zahlen sein.',
  'error.INVALID_SHARE': 'Einer der Beträge stimmt nicht. Bitte prüfe sie.',
  'error.INVALID_INTERVAL': 'Der Abstand muss zwischen 1 und 120 liegen.',
  'error.SHARE_SUM_MISMATCH': 'Die Beträge ergeben zusammen noch nicht das Ganze.',
  'error.DATE_IN_FUTURE': 'Eine Zahlung kann nicht in der Zukunft liegen.',
  'error.DATE_TOO_FAR_AHEAD': 'Das Datum darf höchstens ein Jahr in der Zukunft liegen.',
  'error.START_TOO_FAR_BACK': 'Die erste Buchung darf höchstens ein Jahr zurückliegen.',
  'error.END_BEFORE_START': 'Das Ende liegt vor der ersten Buchung.',
  'error.PAYER_LEFT': 'Am nächsten Termin wohnt die zahlende Person nicht hier. Wähle jemand anderen.',
  'error.SPLIT_INVALID': 'Am nächsten Termin wohnen nicht alle Beteiligten hier. Ändere die Aufteilung.',
  'error.ENTRY_LIMIT':
    'Die WG hat so viele Buchungen, wie dieser Server erlaubt. Auch gelöschte und geänderte brauchen Platz. Zahlungen gehen weiterhin. Für neue Ausgaben muss die Person, die den Server betreibt, die Grenze erhöhen.',
  'error.TOO_MANY_ENTRIES':
    'Der Platz für Buchungen ist ganz aufgebraucht, auch für Zahlungen und Änderungen. Gelöschte Buchungen und frühere Fassungen zählen mit. Löschen geht weiterhin. Die Person, die den Server betreibt, muss die Grenze erhöhen.',
  'error.LIST_FULL': 'Die Liste ist voll. Entferne zuerst abgehakte Einträge.',
  'error.ENTRY_CHANGED': 'Jemand anderes hat die Buchung inzwischen geändert.',
  'error.ENTRY_LOCKED':
    'Die Schlussabrechnung einer beteiligten Person ist abgeschlossen. Darum geht das hier nicht mehr.',
  'error.KIND_FIXED': 'Die Art einer Buchung lässt sich nicht ändern. Lösche sie und erfasse sie neu.',
  'error.CURRENCY_FIXED': 'Die Währung lässt sich nicht mehr ändern, sobald etwas gebucht ist.',
  'error.ID_IN_USE': 'Das ist schon gespeichert, aber mit anderen Angaben. Lade die Seite neu.',
  'error.NOT_ALLOWED': 'Löschen können ein Foto nur Admins und wer es hochgeladen hat.',
  'error.NOT_AN_EXPENSE': 'Fotos gibt es nur bei Ausgaben.',
  'error.TOO_MANY_RECEIPTS': 'Mehr als 10 Fotos pro Ausgabe gehen nicht.',
  'error.SERVER_BUSY': 'Der Server ist gerade ausgelastet. Versuche es gleich nochmals.',
  'error.SERVER_STORAGE_FULL': 'Auf diesem Server ist kein Platz mehr für Fotos.',
  'error.FILE_MISSING': 'Das Foto ist nicht angekommen. Versuche es nochmals.',
  'error.UNSUPPORTED_IMAGE': 'Das lässt sich nicht als Foto lesen. Möglich sind JPEG, PNG oder WebP.',
  'error.UNSUPPORTED_MEDIA_TYPE': 'Dieses Format geht nicht. Möglich sind JPEG, PNG oder WebP.',
  'error.IMAGE_TOO_LARGE': 'Dieses Bild hat zu viele Pixel. Mach es kleiner oder nimm einen Screenshot davon.',
  'error.HEIC':
    'Dein Browser kann dieses iPhone-Foto (HEIC) nicht umwandeln. Mach einen Screenshot davon und lade den hoch. Für neue Fotos hilft am iPhone: Einstellungen, Kamera, Formate, «Maximale Kompatibilität».',
  'error.UPLOAD_TIMEOUT':
    'Das Hochladen hat zu lange gedauert. Versuche es nochmals, am besten mit besserem Empfang oder im WLAN.',
  'error.CONVERSION_TIMEOUT':
    'Der Server ist gerade überlastet und konnte das Foto nicht verarbeiten. Versuche es in ein paar Minuten nochmals.',
  'error.DATABASE_UNAVAILABLE': 'Der Server ist gerade nicht bereit. Bitte versuche es gleich nochmals.',
} as const
