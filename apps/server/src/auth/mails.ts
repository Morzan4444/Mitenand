import type { Config } from '../config.js'

// The mails never repeat what was typed into the form: anyone can enter a foreign address there.

/** The token goes into the fragment, which browsers do not send to servers. */
function link(config: Config, path: string, params: Record<string, string>): string {
  return `${config.PUBLIC_URL.replace(/\/+$/, '')}${path}#${new URLSearchParams(params)}`
}

export const verificationMail = (config: Config, token: string, inviteCode?: string) => ({
  subject: 'Bestätige deine E-Mail-Adresse',
  text: `Hallo

Jemand hat sich mit deiner E-Mail-Adresse bei der WG-App registriert. Warst du das? Dann öffne diesen Link und gib das Passwort ein, das du bei der Registrierung gewählt hast:

${link(config, '/verify', { token, ...(inviteCode && { invite: inviteCode }) })}

Der Link gilt 24 Stunden und nur einmal.
Du hast dich nicht registriert? Dann ignoriere diese E-Mail. Ohne Bestätigung wird das Konto nicht aktiviert.
`,
})

export const alreadyRegisteredMail = (config: Config) => ({
  subject: 'Du hast bereits ein Konto',
  text: `Hallo

Jemand wollte sich mit deiner E-Mail-Adresse bei der WG-App registrieren. Du hast dort bereits ein Konto, und daran hat sich nichts geändert.

Warst du das? Dann melde dich einfach an oder wähle «Passwort vergessen»:

${config.PUBLIC_URL}

Sonst kannst du diese E-Mail ignorieren.
`,
})

export const resetMail = (config: Config, token: string) => ({
  subject: 'Neues Passwort setzen',
  text: `Hallo

Mit diesem Link setzt du ein neues Passwort für die WG-App:

${link(config, '/reset', { token })}

Der Link gilt 1 Stunde und nur einmal.
Du hast das nicht angefordert? Dann ignoriere diese E-Mail; dein Passwort bleibt unverändert.
`,
})
