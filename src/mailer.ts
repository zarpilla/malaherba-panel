import { createTransport, type Transporter } from "nodemailer";

// The emails the server sends, through any service that speaks SMTP: SMTP_URL ("smtps://user:key@host:465") and
// MAIL_FROM. Without it, in development the email is written on the console; in production there is no email at all.

const smtp = () => process.env.SMTP_URL?.trim();
const production = () => process.env.NODE_ENV === "production";
export const mailEnabled = () => (smtp() ? Boolean(process.env.MAIL_FROM?.trim()) : !production());

let transport: Transporter | null = null;

export async function sendMail(to: string, subject: string, text: string) {
  if (!smtp()) {
    if (production()) throw new Error("no SMTP_URL");
    console.log(`[mail] to ${to}: ${subject}\n${text}`);
    return;
  }
  transport ??= createTransport(smtp());
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text });
}

const TEXTS = {
  en: { signin: ["Your VERBA code: {code}", "{code} is your code to enter VERBA. It works for 10 minutes.\n\nIf you did not ask for it, you can ignore this email."], delete: ["Delete your VERBA account: {code}", "{code} is the code that deletes your VERBA account and its cities for good. It works for 10 minutes.\n\nIf you did not ask for it, do not give it to anyone."] },
  ca: { signin: ["El teu codi de VERBA: {code}", "{code} és el teu codi per entrar a VERBA. Val durant 10 minuts.\n\nSi no l'has demanat, pots ignorar aquest correu."], delete: ["Esborrar el compte de VERBA: {code}", "{code} és el codi que esborra per sempre el teu compte de VERBA i les seves ciutats. Val durant 10 minuts.\n\nSi no l'has demanat, no el donis a ningú."] },
  es: { signin: ["Tu código de VERBA: {code}", "{code} es tu código para entrar en VERBA. Vale durante 10 minutos.\n\nSi no lo has pedido, puedes ignorar este correo."], delete: ["Borrar la cuenta de VERBA: {code}", "{code} es el código que borra para siempre tu cuenta de VERBA y sus ciudades. Vale durante 10 minutos.\n\nSi no lo has pedido, no se lo des a nadie."] },
} as const;

/** The same, from a game whose saved games are here (saves.ts): the account is the studio's. */
const SAVES = {
  en: { signin: ["Your {game} code: {code}", "{code} is your code to keep your {game} save in your Mala Herba Soft account. It works for 10 minutes.\n\nIf you did not ask for it, you can ignore this email."], delete: ["Delete your Mala Herba Soft account: {code}", "{code} is the code that deletes your Mala Herba Soft account for good, with what it has in every game: the {game} save and, if you play it, your VERBA cities. It works for 10 minutes.\n\nIf you did not ask for it, do not give it to anyone."] },
  ca: { signin: ["El teu codi de {game}: {code}", "{code} és el teu codi per desar la partida de {game} al teu compte de Mala Herba Soft. Val durant 10 minuts.\n\nSi no l'has demanat, pots ignorar aquest correu."], delete: ["Esborrar el compte de Mala Herba Soft: {code}", "{code} és el codi que esborra per sempre el teu compte de Mala Herba Soft, amb el que hi tens de cada joc: la partida de {game} i, si hi jugues, les ciutats de VERBA. Val durant 10 minuts.\n\nSi no l'has demanat, no el donis a ningú."] },
} as const;

export function sendCode(to: string, purpose: "signin" | "delete", code: string, locale: string, savesOf?: string) {
  const lang = locale.split("-")[0];
  const [subject, text] = savesOf ? (SAVES[lang as keyof typeof SAVES] ?? SAVES.en)[purpose] : (TEXTS[lang as keyof typeof TEXTS] ?? TEXTS.en)[purpose];
  const put = (s: string) => s.replace("{code}", code).replace("{game}", savesOf ?? "");
  return sendMail(to, put(subject), put(text));
}
