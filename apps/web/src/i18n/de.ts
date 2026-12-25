import { formatAmount } from '@wg-app/money'

/** All texts of the app. Swiss spelling: never "ß". Placeholders are written as {name}. */
const de = {
  'app.name': 'Mitenand',

  'common.back': 'Zurück',
  'common.cancel': 'Abbrechen',
  'common.close': 'Schliessen',
  'common.delete': 'Löschen',
  'common.deleteConfirm': 'Wirklich löschen?',
  'common.edit': 'Bearbeiten',
  'common.failed': 'Das hat nicht geklappt',
  'common.loading': 'Einen Moment …',
  'common.outdated': 'Du siehst den letzten bekannten Stand.',
  'common.retry': 'Nochmals versuchen',
  'common.save': 'Speichern',
  'common.saved': 'Gespeichert',
  'common.toStart': 'Zur Startseite',

  'field.name': 'Name',
  'field.nameHint': 'So sehen dich deine Mitbewohnenden.',
  'field.email': 'E-Mail',
  'field.password': 'Passwort',
  'field.newPassword': 'Neues Passwort',
  'field.passwordHint': 'Mindestens 10 Zeichen.',
  'field.show': 'Zeigen',
  'field.hide': 'Verbergen',
  'field.showPassword': 'Passwort zeigen',
  'field.hidePassword': 'Passwort verbergen',
  'field.invalid.missing': 'Bitte ausfüllen.',
  'field.invalid.email': 'Das ist keine vollständige E-Mail-Adresse.',
  'field.invalid.tooShort': 'Mindestens {min} Zeichen, bitte.',
  'field.invalid.date': 'Bitte gib ein gültiges Datum ein.',

  'login.title': 'Willkommen zurück',
  'login.submit': 'Anmelden',
  'login.forgot': 'Passwort vergessen?',
  'login.noAccount': 'Noch kein Konto?',
  'login.invited': 'Melde dich an, um deine Einladung anzunehmen.',

  'register.title': 'Konto erstellen',
  'register.submit': 'Konto erstellen',
  'register.haveAccount': 'Du hast schon ein Konto?',
  'register.invited': 'Danach bist du direkt in der WG.',

  'mailSent.title': 'Schau in dein Postfach',
  'mailSent.register':
    'Wir haben eine E-Mail an {email} geschickt. Öffne den Link darin. Er gilt 24 Stunden.',
  'mailSent.forgot':
    'Falls es zu {email} ein Konto gibt, ist jetzt eine E-Mail unterwegs. Der Link darin gilt 1 Stunde.',
  'mailSent.nothing': 'Nichts angekommen? Schau auch im Spam-Ordner nach.',
  'mailSent.again': 'Adresse ändern oder nochmals senden',

  'forgot.title': 'Passwort vergessen',
  'forgot.lead': 'Gib deine E-Mail-Adresse ein. Du bekommst einen Link, mit dem du ein neues Passwort setzt.',
  'forgot.submit': 'Link anfordern',
  'forgot.backToLogin': 'Zurück zur Anmeldung',

  'verify.title': 'Fast geschafft',
  'verify.lead': 'Gib das Passwort ein, das du bei der Registrierung gewählt hast. Damit wissen wir, dass du es bist.',
  'verify.submit': 'Bestätigen',
  'verify.wrongPassword':
    'Dieses Passwort passt nicht zu deiner Registrierung. Der Link gilt weiterhin, versuche es nochmals.',
  'verify.startOver': 'Passwort nicht mehr da? Dann registriere dich einfach nochmals.',
  'verify.registerAgain': 'Nochmals registrieren',
  'verify.tooMany':
    'Das waren zu viele Versuche. Warte eine Viertelstunde und gib dein Passwort dann nochmals ein.',
  'verify.confirmed': 'Deine E-Mail-Adresse ist bestätigt.',

  'link.title': 'Dieser Link geht nicht mehr',
  'link.verify': 'Er ist abgelaufen, wurde schon benutzt oder ist unvollständig. Hast du dein Konto schon bestätigt? Dann melde dich an.',
  'link.reset': 'Er ist abgelaufen, wurde schon benutzt oder ist unvollständig. Fordere einfach einen neuen an.',

  'reset.title': 'Neues Passwort setzen',
  'reset.lead': 'Danach meldest du dich auf allen Geräten neu an.',
  'reset.submit': 'Passwort setzen',
  'reset.done': 'Dein neues Passwort ist gesetzt. Melde dich damit an.',

  'site.imprint': 'Impressum',
  'site.privacy': 'Datenschutz',
  'site.source': 'Quellcode',

  'account.title': 'Dein Konto',
  'account.email': 'E-Mail',
  'account.logout': 'Abmelden',

  'export.title': 'Deine Daten',
  'export.lead':
    'Lade alles herunter, was die App über dich weiss: dein Profil, deine WGs und alle Buchungen, an denen du beteiligt bist.',
  'export.submit': 'Daten herunterladen',
  'export.done': 'Die Datei ist bei deinen Downloads.',
  'export.tooMany': 'Du hast deine Daten gerade mehrmals heruntergeladen. In einer Stunde geht es wieder.',

  'deleteAccount.title': 'Konto löschen',
  'deleteAccount.hint': 'Zuerst siehst du, was dabei passiert.',
  'deleteAccount.link': 'Konto löschen …',
  'deleteAccount.memberships': 'Du ziehst heute aus allen WGs aus, in denen du noch wohnst.',
  'deleteAccount.name': 'Dein Name und deine E-Mail-Adresse werden gelöscht. Die anderen sehen nur noch «Ehemaliges Mitglied».',
  'deleteAccount.balances': 'Deine Salden bleiben für die anderen bestehen. Schulden sind damit nicht bezahlt.',
  'deleteAccount.credit':
    'Bekommst du noch Geld, bleibt dieses Guthaben offen, bis die anderen es bezahlt haben. Niemand kann nach dem Löschen darauf verzichten, und so lange lässt sich deine Schlussabrechnung nicht abschliessen.',
  'deleteAccount.access': 'Du kommst nicht mehr an offene Schlussabrechnungen heran. Kläre vorher, was noch offen ist.',
  'deleteAccount.content':
    'Beschreibungen, die du geschrieben hast, und deine Fotos von Belegen bleiben in der WG, weil die anderen sie für die Abrechnung brauchen.',
  'deleteAccount.exportFirst': 'Lade deine Daten am besten zuerst herunter. Nach dem Löschen geht das nicht mehr.',
  'deleteAccount.open': 'Das ist bei dir noch offen',
  'deleteAccount.noHouseholds': 'Du bist in keiner WG, also ist nichts offen.',
  'deleteAccount.balance': 'Du {balance}',
  'deleteAccount.earlier': 'Frühere Schlussabrechnung: {balance}',
  'deleteAccount.next': 'Weiter',
  'deleteAccount.ask': 'Konto wirklich löschen?',
  'deleteAccount.askLead': 'Das lässt sich nicht rückgängig machen.',
  'deleteAccount.confirm': 'Konto endgültig löschen',
  'deleteAccount.wrongPassword': 'Das Passwort stimmt nicht. Es wurde nichts gelöscht.',
  'deleteAccount.lastAdmin':
    'Es wurde nichts gelöscht: In «{name}» bist du die letzte Admin-Person. Mach zuerst jemand anderen zum Admin.',
  'deleteAccount.expensesAfter':
    'Es wurde nichts gelöscht: In «{name}» gibt es Ausgaben mit dir, die nach dem heutigen Tag liegen. Ändere oder lösche sie zuerst.',
  'deleteAccount.toMembers': 'Zu den Mitgliedern von «{name}»',
  'accountDeleted.title': 'Dein Konto ist gelöscht',
  'accountDeleted.lead': 'Du bist abgemeldet, und dein Name und deine E-Mail-Adresse sind weg. Mach es gut!',
  'accountDeleted.toLogin': 'Zur Anmeldung',

  'operator.title': 'Betrieb',
  'operator.link': 'Auslastung ansehen',
  'operator.lead': 'Nur Zahlen, nichts aus den WGs.',
  'operator.households': 'WGs',
  'operator.photos': 'Fotos der grössten WG',
  'operator.photosTotal': 'Fotos aller WGs',
  'operator.photosNear': 'WGs ab 80 Prozent ihrer Grenze: {count}',
  'operator.emails': 'E-Mails heute',
  'operator.emailsWaiting': 'Noch nicht verschickt: {count}',
  'operator.accounts': 'Konten',
  'operator.accountsCount': '{count} mit bestätigter Adresse',
  'operator.ofLimit': '{used} von {limit} ({percent} Prozent)',
  'operator.noLimit': '{used}, ohne Grenze',
  'operator.nearlyReached': 'Achtung: Mindestens 80 Prozent sind erreicht.',
  'operator.reached': 'Achtung: Die Grenze ist erreicht.',

  'invite.invitedTo': 'Du bist eingeladen',
  'invite.lead': 'Mach mit und teile dir mit den anderen, was in der WG anfällt.',
  'invite.join': 'Beitreten',
  'invite.signedInAs': 'Du trittst als {name} bei.',
  'invite.haveAccount': 'Ich habe schon ein Konto',
  'invite.invalid.title': 'Diese Einladung gilt nicht mehr',
  'invite.invalid.lead': 'Sie ist abgelaufen oder wurde zurückgezogen. Bitte in der WG um einen neuen Link.',
  'invite.limit':
    'Der Beitritt geht gerade nicht: Entweder ist die WG voll, oder du bist schon in zu vielen WGs.',

  'households.title': 'Deine WGs',
  'households.create': 'WG erstellen',
  'households.switch': 'WG wechseln',
  'households.movedOut': 'Ausgezogen',
  'households.limit':
    'Es geht gerade keine weitere WG: Entweder bist du schon in zu vielen, oder dieser Server ist voll.',

  'welcome.title': 'Hallo {name}',
  'welcome.lead': 'Du bist noch in keiner WG. Gründe eine, oder bitte jemanden aus deiner WG um einen Einladungslink.',

  'create.title': 'WG erstellen',
  'create.name': 'Name der WG',
  'create.nameHint': 'Zum Beispiel die Strasse, in der ihr wohnt.',
  'create.submit': 'WG erstellen',

  'nav.label': 'Hauptnavigation',
  'nav.home': 'Start',
  'nav.money': 'Geld',
  'nav.household': 'WG',
  'nav.settlement': 'Abrechnung',
  'nav.account': 'Dein Konto',

  'home.residents': 'Wer hier wohnt',
  'home.invite': 'Einladen',
  'home.next': 'Als Nächstes',
  'home.pay': 'Schon bezahlt? Dann markiere es unter Geld.',
  'home.expect': 'Schon bekommen? Dann markiere es unter Geld.',
  'home.booked': 'Wird am {date} automatisch gebucht',
  'home.alone': 'Noch wohnst du hier allein. Schick den anderen einen Einladungslink.',

  'money.title': 'Geld',
  'money.empty.title': 'Noch keine Buchungen',
  'money.empty.lead': 'Hast du etwas für alle bezahlt? Erfasse es, und die App rechnet aus, wer wem wie viel schuldet.',

  'people.unknown': 'Unbekannt',
  'name.since': 'seit {date}',
  'name.until': 'bis {date}',
  'name.number': 'Nr. {number}',

  'balance.own': 'Dein Saldo',
  'balance.own.gets': 'Du bekommst',
  'balance.own.owes': 'Du schuldest',
  'balance.own.even': 'Alles ausgeglichen',
  'balance.gets.you': 'bekommst {amount}',
  'balance.gets.other': 'bekommt {amount}',
  'balance.owes.you': 'schuldest {amount}',
  'balance.owes.other': 'schuldet {amount}',
  'balance.even': 'ausgeglichen',
  'balances.title': 'Salden',
  'balances.settlement': 'Schlussabrechnung',

  'transfer.title': 'So gleicht ihr aus',
  'transfer.byMe': 'Du zahlst {to} {amount}',
  'transfer.toMe': '{from} zahlt dir {amount}',
  'transfer.others': '{from} zahlt {to} {amount}',
  'transfer.markPaid': 'Als bezahlt markieren',
  'transfer.markPaidNamed': '{transfer}: als bezahlt markieren',
  'transfer.part': 'Teilbetrag',
  'transfer.partNamed': '{transfer}: nur einen Teilbetrag melden',
  'transfer.partSave': 'Teilbetrag speichern',

  'bookings.title': 'Buchungen',
  'bookings.more': 'Ältere zeigen',
  'bookings.deleted': 'Gelöschte Buchungen',
  'deleted.lead': 'Sie zählen nicht mehr zu den Salden, bleiben aber für alle sichtbar.',
  'deleted.empty': 'Bis jetzt wurde nichts gelöscht.',

  'entry.expense': 'Ausgabe',
  'entry.payment': 'Zahlung',
  'entry.writeOff': 'Abschreibung',
  'entry.paid.you': 'Du hast bezahlt',
  'entry.paid.other': '{name} hat bezahlt',
  'entry.deletedBy.you': 'Gelöscht von dir am {at}',
  'entry.deletedBy.other': 'Gelöscht von {name} am {at}',
  'entry.locked':
    'Die Schlussabrechnung mit {name} ist abgeschlossen. Darum lässt sich diese Buchung nicht mehr ändern.',
  'entry.changed':
    'Jemand anderes hat die Buchung inzwischen geändert. Lade den neuen Stand. Was du hier eingegeben hast, bleibt erhalten.',
  'entry.loadCurrent': 'Neuen Stand laden',
  'entry.merged':
    'Der neue Stand ist geladen, und deine Eingaben sind noch da. Prüfe alles und speichere nochmals. Das ist inzwischen passiert:',
  'entry.changedBeforeDelete':
    'Jemand anderes hat die Buchung inzwischen geändert. Du siehst jetzt den neuen Stand. Willst du sie immer noch löschen?',
  'entry.deletedMeanwhile': 'Jemand hat diese Buchung inzwischen gelöscht. Darum lässt sie sich nicht mehr ändern.',

  'expense.new': 'Ausgabe erfassen',
  'expense.edit': 'Ausgabe bearbeiten',
  'expense.description': 'Wofür?',
  'expense.payer': 'Bezahlt von',
  'expense.date': 'Datum',
  'expense.absent.past': '{name} wohnte an diesem Tag nicht hier und ist darum nicht dabei.',
  'expense.absent.future': '{name} wohnt an diesem Tag nicht mehr hier und ist darum nicht dabei.',
  'expense.absent.closed': 'Die Schlussabrechnung mit {name} ist abgeschlossen. {name} kann nicht mehr dabei sein.',
  'expense.saved': 'Die Ausgabe ist gespeichert.',
  'expense.saved.uploading': 'Jetzt werden noch die Fotos hochgeladen.',
  'expense.saved.failed': 'Nicht alle Fotos sind angekommen. Du kannst sie auch später noch hinzufügen.',

  'split.title': 'Aufteilung',
  'split.equal': 'Gleichmässig',
  'split.weights': 'Nach Anteilen',
  'split.exact': 'Feste Beträge',
  'split.forWhom': 'Für wen?',
  'split.everybody': 'Alle, die dann hier wohnen',
  'split.some': 'Bestimmte Personen',
  'split.who': 'Wer ist dabei?',
  'split.each': '{amount} pro Person',
  'split.eachAbout': '{least} oder {most} pro Person',
  'split.weightsLegend': 'Anteile',
  'split.weightsHint': 'Wer 2 Anteile hat, zahlt doppelt so viel wie jemand mit 1. Mit 0 ist jemand nicht dabei.',
  'split.exactLegend': 'Beträge',
  'split.exactHint': 'Wer nicht dabei ist, bleibt leer.',
  'split.amountFirst': 'Gib zuerst oben den ganzen Betrag ein.',
  'split.missing': 'Noch {amount} zu verteilen',
  'split.tooMuch': '{amount} zu viel verteilt',
  'split.fits': 'Geht genau auf',

  'shares.title': 'Aufgeteilt auf',
  'shares.takenOver': 'Übernommen von',
  'shares.given': 'Zugunsten von',
  'shares.weight': '{weight} Anteile',
  'shares.weight.one': '1 Anteil',

  'photos.title': 'Fotos',
  'photos.none': 'Noch kein Beleg.',
  'photos.camera': 'Foto aufnehmen',
  'photos.gallery': 'Aus Galerie wählen',
  'photos.uploading': '{name} wird hochgeladen',
  'photos.waiting': 'Kommt gleich dran',
  'photos.done': 'Hochgeladen',
  'photos.retry': 'Nochmals',
  'photos.retryNamed': '{name} nochmals hochladen',
  'photos.remove': 'Entfernen',
  'photos.removeNamed': '{name} entfernen',
  'photos.running': 'Fotos werden hochgeladen. Lass die App so lange offen.',
  'photos.lost.one': 'Foto nicht angekommen',
  'photos.lost': 'Fotos nicht angekommen',
  'photos.of': 'zu «{title}»',
  'photos.full':
    'Der Speicherplatz für Fotos dieser WG ist voll. Lösche alte Fotos, um Platz zu schaffen. Alles andere geht weiterhin.',
  'photos.tooLarge': 'Das Foto ist grösser als 10 MB. Mach einen Screenshot davon und lade den hoch.',
  'photos.enlarge': 'Beleg {number} vergrössern',
  'photos.alt': 'Beleg {number} zu «{title}»',
  'photos.delete': 'Foto löschen',

  'history.title': 'Verlauf',
  'history.created.you': 'Du hast das am {at} erfasst.',
  'history.created.other': '{name} hat das am {at} erfasst.',
  'history.automatic': 'Am {at} automatisch gebucht.',
  'history.changed.you': 'Du hast am {at} geändert:',
  'history.changed.other': '{name} hat am {at} geändert:',
  'history.deleted.you': 'Du hast das am {at} gelöscht.',
  'history.deleted.other': '{name} hat das am {at} gelöscht.',
  'history.replaced': '{what}: {now} statt {before}',
  'history.nothing': 'nichts',
  'history.amount': 'Betrag',
  'history.description': 'Beschreibung',
  'history.date': 'Datum',
  'history.payer': 'Bezahlt von',
  'history.recipient': 'Bezahlt an',
  'history.share': 'Anteil von {name}',
  'history.added.you': 'Du bist neu dabei mit {amount}',
  'history.added.other': '{name} ist neu dabei mit {amount}',
  'history.left.you': 'Du bist nicht mehr dabei, vorher {amount}',
  'history.left.other': '{name} ist nicht mehr dabei, vorher {amount}',

  'payment.new': 'Zahlung erfassen',
  'payment.edit': 'Zahlung bearbeiten',
  'payment.lead': 'Für Geld, das jemand schon bezahlt hat. Die App überweist nichts.',
  'payment.from': 'Wer hat bezahlt?',
  'payment.to': 'An wen?',
  'payment.note': 'Notiz',
  'payment.noteHint': 'Freiwillig',
  'payment.byMe': 'Du an {to}',
  'payment.toMe': '{from} an dich',
  'payment.others': '{from} an {to}',

  'recurring.title': 'Wiederkehrende Ausgaben',
  'recurring.lead': 'Für Miete, Internet und alles, was regelmässig kommt. Am Stichtag bucht die App die Ausgabe selbst.',
  'recurring.empty.title': 'Noch nichts Wiederkehrendes',
  'recurring.empty.lead': 'Leg zum Beispiel die Miete einmal an, dann denkt die App daran.',
  'recurring.new': 'Wiederkehrende Ausgabe anlegen',
  'recurring.edit': 'Wiederkehrende Ausgabe bearbeiten',
  'recurring.editNamed': '{description} bearbeiten',
  'recurring.pays.you': 'du bezahlst',
  'recurring.pays.other': '{name} bezahlt',
  'recurring.next': 'Nächste Buchung: {date}',
  'recurring.ended': 'Beendet',
  'recurring.isPaused': 'Pausiert, es wird nichts gebucht',
  'recurring.paused': '«{description}» ist pausiert',
  'recurring.payerLeft': '{name} wohnt nicht mehr hier und kann darum nicht mehr bezahlen.',
  'recurring.splitInvalid': 'Nicht alle, auf die aufgeteilt wird, wohnen noch hier.',
  'recurring.pausedSince': 'Nicht gebucht seit dem {date}.',
  'recurring.correct': '{description} korrigieren',
  'recurring.howToResume': 'Korrigiere unten die Angaben. Danach läuft es weiter.',
  'recurring.howToResumeLimit': 'Sobald wieder Platz ist, kannst du sie unten fortsetzen. Auslassen geht auch ohne Platz.',
  'recurring.limit': 'Ihr habt so viele wiederkehrende Ausgaben, wie dieser Server erlaubt. Lösche zuerst eine alte.',
  'recurring.absent': '{name} wohnt nicht mehr hier und ist darum nicht mehr dabei.',
  'recurring.startOn': 'Erste Buchung am',
  'recurring.endOn': 'Endet am',
  'recurring.endOnHint': 'Leer heisst: bis auf Weiteres.',
  'recurring.summary': 'Wird {rhythm} gebucht.',
  'recurring.bookedNow.one': 'Beim Speichern wird sofort eine Ausgabe gebucht, weil der erste Termin schon da ist.',
  'recurring.bookedNow': 'Beim Speichern werden sofort {count} Ausgaben gebucht, weil diese Termine schon vorbei sind.',
  'recurring.stored.changed':
    'Diese wiederkehrende Ausgabe war schon gespeichert. Jemand anderes hat sie inzwischen geändert. Der neue Stand ist geladen, und deine Eingaben sind noch da. Prüfe alles und speichere nochmals.',
  'recurring.stored.booked':
    'Die Angaben von vorhin waren schon gespeichert, und die fälligen Ausgaben sind damit gebucht. Ändere diese einzeln. Speicherst du nochmals, gilt deine Korrektur ab heute.',
  'recurring.missed.one': 'Ein Termin ist ausgefallen, am {date}. Was soll damit passieren?',
  'recurring.missed': '{count} Termine sind ausgefallen, der erste am {date}. Was soll damit passieren?',
  'recurring.missed.book': 'Nachtragen',
  'recurring.missed.skip': 'Auslassen',
  'recurring.payerMissing':
    'An einem ausgefallenen Termin wohnte die zahlende Person nicht hier. Wähle jemand anderen, oder lass die ausgefallenen Termine aus.',
  'recurring.participantMissing':
    'An einem ausgefallenen Termin wohnten nicht alle Beteiligten hier. Ändere die Aufteilung, oder lass die ausgefallenen Termine aus.',
  'recurring.editHint':
    'Änderungen gelten ab heute. Was schon gebucht oder fällig ist, bleibt bei den alten Angaben. Ein neuer Rhythmus zählt ab heute und trägt nichts nach.',
  'recurring.editHintPaused':
    'Nachgetragene Termine werden mit den neuen Angaben gebucht. Was vor der Pause gebucht wurde, bleibt, wie es ist.',
  'recurring.saveAndResume': 'Speichern und fortsetzen',
  'recurring.deleteHint': 'Nach dem Löschen wird nichts mehr gebucht. Bereits gebuchte Ausgaben bleiben.',

  'rhythm.every': 'Alle',
  'rhythm.unit': 'Zeitraum',
  'rhythm.week.singular': 'Woche',
  'rhythm.week.plural': 'Wochen',
  'rhythm.week.one': 'jede Woche am {on}',
  'rhythm.week.many': 'alle {interval} Wochen am {on}',
  'rhythm.month.singular': 'Monat',
  'rhythm.month.plural': 'Monate',
  'rhythm.month.one': 'jeden Monat am {on}',
  'rhythm.month.many': 'alle {interval} Monate am {on}',
  'rhythm.year.singular': 'Jahr',
  'rhythm.year.plural': 'Jahre',
  'rhythm.year.one': 'jedes Jahr am {on}',
  'rhythm.year.many': 'alle {interval} Jahre am {on}',
  'rhythm.lastDay': '(in kürzeren Monaten am letzten Tag)',

  'exit.link': 'Auszug',
  'exit.title.you': 'Dein Auszug',
  'exit.title.other': 'Auszug von {name}',
  'exit.explain.you':
    'Dein Saldo bleibt bestehen. Nach dem Auszug siehst du nur noch deine Schlussabrechnung und gleichst dort aus, was offen ist.',
  'exit.explain.other':
    'Der Saldo von {name} bleibt bestehen. Die Schlussabrechnung zeigt danach, wer wem noch wie viel zahlt.',
  'exit.setByAdmin.other': 'Eine Admin-Person hat diesen Auszug eingetragen. Zurücknehmen oder verschieben können ihn nur Admins.',
  'exit.setByAdmin.youAsAdmin':
    'Eine andere Admin-Person hat deinen Auszug eingetragen. Als Admin kannst du ihn trotzdem ändern oder zurücknehmen.',
  'exit.setByAdmin.you':
    'Eine Admin-Person hat deinen Auszug eingetragen. Zurücknehmen oder verschieben können ihn nur Admins. Früher ausziehen kannst du selbst eintragen.',
  'exit.leftOn': 'Letzter Tag in der WG',
  'exit.leftOnHint': 'Ausgaben bis und mit diesem Tag können weiterhin geteilt werden.',
  'exit.leftOnHintMovedOut': 'War das Datum falsch? Mit einem Tag ab heute gilt die Person wieder als hier wohnhaft.',
  'exit.last.title': 'Danach wohnt niemand mehr hier.',
  'exit.last.text':
    'Nach diesem Tag kann niemand mehr Ausgaben erfassen, Leute einladen, Schulden abschreiben, auf ein Guthaben verzichten oder eine Abrechnung abschliessen. Erledige das vorher. Zahlungen könnt ihr auch danach noch als bezahlt markieren. Eine WG, in der nie etwas gebucht wurde, wird dann gelöscht.',
  'exit.lastAdmin.you':
    'Du bist die letzte Admin-Person. Mach zuerst jemand anderen zum Admin, der länger bleibt, und trag dann deinen Auszug ein.',
  'exit.lastAdmin.other':
    'Das ist die letzte Admin-Person. Mach zuerst jemand anderen zum Admin, der länger bleibt, und trag dann den Auszug ein.',
  'exit.toMembers': 'Zu den Mitgliedern',
  'exit.expenses': 'Ausgaben nach dem Auszug',
  'exit.moreExpenses': 'Das sind die neuesten. Es gibt noch weitere.',
  'exit.withdraw': 'Auszug zurücknehmen',
  'exit.withdrawConfirm': 'Wirklich zurücknehmen?',
  'exit.correct': 'Datum des Auszugs korrigieren',
  'exit.notAllowed': 'Den Auszug eintragen können nur Admins und die Person selbst.',

  'settlement.title.you': 'Deine Schlussabrechnung',
  'settlement.title.other': 'Schlussabrechnung von {name}',
  'settlement.balance': 'Offener Saldo',
  'settlement.owes.you': 'Du schuldest der WG noch Geld',
  'settlement.owes.other': '{name} schuldet der WG noch Geld',
  'settlement.gets.you': 'Du bekommst noch Geld',
  'settlement.gets.other': '{name} bekommt noch Geld',
  'settlement.stillHere': 'Das ist ein Zwischenstand, denn die Person wohnt noch hier.',
  'settlement.closed': 'Die Abrechnung ist abgeschlossen. Buchungen mit dieser Person lassen sich nicht mehr ändern.',
  'settlement.transfers': 'Noch zu zahlen',
  'settlement.transfersHint.you': 'Markiere eine Zahlung, sobald das Geld übergeben oder überwiesen ist.',
  'settlement.transfersHint.other': 'Ist das Geld da? Dann markiert die Zahlung hier.',
  'settlement.effects.you':
    'Rechts steht, wie jede Buchung deinen Saldo verändert. Minus heisst: Das schuldest du. Alle zusammen ergeben deinen offenen Saldo.',
  'settlement.effects.other':
    'Rechts steht, wie jede Buchung den Saldo von {name} verändert. Minus heisst: Das schuldet {name}. Alle zusammen ergeben den offenen Saldo.',
  'settlement.noEntries': 'Es gibt keine Buchungen mit dieser Person.',
  'settlement.credit': 'Die anderen schulden {name} noch Geld. Nur {name} selbst kann auf das Guthaben verzichten.',

  'effect.share.you': 'Dein Anteil {share} von {amount}',
  'effect.share.other': 'Anteil von {name} {share} von {amount}',
  'effect.paidWithShare.you': 'Du hast {amount} bezahlt, dein Anteil ist {share}',
  'effect.paidWithShare.other': '{name} hat {amount} bezahlt, der eigene Anteil ist {share}',
  'effect.paidForOthers.you': 'Du hast alles für andere bezahlt',
  'effect.paidForOthers.other': '{name} hat alles für andere bezahlt',
  'effect.received.you': 'Du hast das Geld bekommen',
  'effect.received.other': '{name} hat das Geld bekommen',
  'effect.remitted.you': 'So viel musst du nicht mehr zahlen',
  'effect.remitted.other': 'So viel muss {name} nicht mehr zahlen',
  'effect.takenOver.you': 'Diesen Teil der Schulden hast du übernommen',
  'effect.takenOver.other': 'Diesen Teil der Schulden hat {name} übernommen',
  'effect.waived.you': 'Auf so viel hast du verzichtet',
  'effect.waived.other': 'Auf so viel hat {name} verzichtet',
  'effect.relieved.you': 'So viel musst du dadurch weniger zahlen',
  'effect.relieved.other': 'So viel muss {name} dadurch weniger zahlen',

  'writeOff.title': 'Schulden abschreiben',
  'writeOff.debt.you': 'Deine Schulden abgeschrieben',
  'writeOff.debt.other': 'Schulden von {name} abgeschrieben',
  'writeOff.credit.you': 'Du hast auf Guthaben verzichtet',
  'writeOff.credit.other': '{name} hat auf Guthaben verzichtet',
  'writeOff.of': 'Saldo von',
  'writeOff.offer': 'Kommt das Geld nicht mehr? Dann könnt ihr die Schulden von {name} unter euch aufteilen.',
  'writeOff.adminsOnly': 'Kommt das Geld nicht mehr? Admins können die Schulden abschreiben und auf euch aufteilen.',
  'writeOff.adminsDelete': 'Löschen können eine Abschreibung nur Admins.',
  'writeOff.own': 'Das sind deine eigenen Schulden von früher. Abschreiben kann sie nur eine andere Admin-Person.',
  'writeOff.lead': 'Ihr übernehmt, was {name} nicht mehr zahlt. Wähle, wie viel und wer sich beteiligt.',
  'writeOff.check': 'Stimmt das so?',
  'writeOff.checkLead': 'So verändern sich die Salden. Die Abschreibung ist danach für alle sichtbar.',
  'writeOff.submit': '{amount} abschreiben',

  'waive.title': 'Auf Guthaben verzichten',
  'waive.offer': 'Du kannst auf dein Guthaben verzichten. Dann zahlen die anderen entsprechend weniger.',
  'waive.lead': 'Wähle, auf wie viel du verzichtest und wem das zugutekommt.',
  'waive.check': 'Willst du wirklich verzichten?',
  'waive.checkLead': 'Das Geld bekommst du dann nicht mehr. Der Verzicht ist für alle sichtbar.',
  'waive.submit': 'Auf {amount} verzichten',
  'waive.own': 'Guthaben vorher {before}, nachher {after}',
  'waive.relief': 'Wird um {amount} entlastet',

  'settle.max': 'Offen sind {amount}.',
  'settle.nothingOpen': 'Hier ist nichts mehr offen.',
  'settle.toSettlement': 'Zur Schlussabrechnung',
  'settle.preview': 'Vorschau ansehen',
  'settle.change': 'Nochmals ändern',
  'settle.person': 'Person',
  'settle.before': 'Vorher',
  'settle.after': 'Nachher',
  'settle.alreadyBooked': 'Das ist schon gebucht, aber mit den Angaben von vorhin. Schau in der Schlussabrechnung nach.',

  'close.title': 'Abrechnung abschliessen',
  'close.explain':
    'Alles ist ausgeglichen. Nach dem Abschliessen lassen sich Buchungen mit {name} nicht mehr ändern oder löschen, und {name} hat keinen Zugang mehr. Das lässt sich nicht rückgängig machen.',
  'close.submit': 'Abrechnung abschliessen',
  'close.confirm': 'Endgültig abschliessen?',
  'close.adminsOnly': 'Alles ist ausgeglichen. Admins können die Abrechnung jetzt abschliessen.',
  'close.recurringOpenNamed':
    'Pausiert ist noch: {list}. Dabei sind Termine offen, an denen {name} noch hier wohnte. Trag sie zuerst nach oder lass sie aus.',
  'close.toRecurring': 'Zu den wiederkehrenden Ausgaben',

  'household.title': 'WG',

  'members.title': 'Mitglieder',
  'members.former': 'Ausgezogen',
  'members.you': 'Du',
  'members.since': 'Seit {date}',
  'members.until': 'Bis {date}',
  'members.leaves': 'Zieht aus am {date}',
  'members.role': 'Rolle',
  'members.role.admin': 'Admin',
  'members.role.member': 'Mitglied',
  'members.roleHint': 'Admins verwalten Einladungen, Mitglieder und Einstellungen.',
  'members.joinedOn': 'Eingezogen am',
  'members.edit': '{name} bearbeiten',

  'invites.title': 'Einladungen',
  'invites.lead': 'Wer den Link hat, kann der WG beitreten. Er gilt 7 Tage.',
  'invites.create': 'Einladungslink erstellen',
  'invites.limit': 'Mehr als 10 offene Einladungen gehen nicht. Nimm einen der Links oben oder zieh zuerst einen zurück.',
  'invites.allRevoked': 'Alle bisherigen Einladungslinks gelten nicht mehr. Wer noch einziehen soll, braucht einen neuen.',
  'invites.makeNew': 'Neue Einladung',
  'invites.link': 'Einladungslink',
  'invites.copy': 'Link kopieren',
  'invites.copied': 'Link kopiert',
  'invites.copyFailed': 'Das Kopieren hat nicht geklappt. Der Link ist markiert, kopiere ihn von Hand.',
  'invites.share': 'Teilen',
  'invites.shareText': 'Komm in unsere WG «{household}»',
  'invites.validUntil': 'Gültig bis {date}',
  'invites.revoke': 'Zurückziehen',
  'invites.revokeConfirm': 'Wirklich zurückziehen?',

  'settings.title': 'Einstellungen',
  'settings.name': 'Name der WG',
  'settings.currency': 'Währung',
  'settings.timezone': 'Zeitzone',
  'settings.adminsOnly': 'Ändern können das nur Admins.',

  'amount.label': 'Betrag',
  'amount.invalid': 'Bitte gib einen Betrag wie 12.50 ein, höchstens eine Million.',

  'notFound.title': 'Hier wohnt niemand',
  'notFound.lead': 'Diese Seite gibt es nicht, oder du hast keinen Zugang dazu.',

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

export type TextKey = keyof typeof de

export function t(key: TextKey, values: Record<string, string> = {}): string {
  return de[key].replace(/\{(\w+)\}/g, (placeholder, name: string) => values[name] ?? placeholder)
}

/** "CHF 1’234.50", never broken after the currency. */
export const formatMoney = (cents: number, currency: string) => formatAmount(cents, currency).replace(' ', '\u00a0')

const number = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 })
export const formatNumber = (value: number) => number.format(value).replaceAll("'", '’')
export function formatBytes(bytes: number): string {
  const megabytes = bytes / 1024 / 1024
  return megabytes < 1024 ? `${formatNumber(megabytes)}\u00a0MB` : `${formatNumber(megabytes / 1024)}\u00a0GB`
}

export const hasErrorText = (code: string) => Object.hasOwn(de, `error.${code}`)

/** The text for an error code of the server. Codes without a text get a general one. */
export function errorText(code: string): string {
  return hasErrorText(code) ? t(`error.${code}` as TextKey) : t('error.fallback')
}

const longDate = new Intl.DateTimeFormat('de-CH', { dateStyle: 'long', timeZone: 'UTC' })

/** "2026-12-24" as "24. Dezember 2026". */
export const formatDay = (day: string) => longDate.format(new Date(`${day}T00:00:00Z`))

/** A moment in the time zone of the household, as "24. Dezember 2026 um 09:45". */
export const formatMoment = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('de-CH', { dateStyle: 'long', timeStyle: 'short', timeZone }).format(new Date(iso))
