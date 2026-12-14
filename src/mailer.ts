import { createTransport, type Transporter } from "nodemailer";
import { htmlOf, textOf, type Sender } from "./letter.ts";

// The emails the server sends, through any service that speaks SMTP: SMTP_URL ("smtps://user:key@host:465") and
// MAIL_FROM. Without it, in development the email is written on the console; in production there is no email at all.

const smtp = () => process.env.SMTP_URL?.trim();
const production = () => process.env.NODE_ENV === "production";
export const mailEnabled = () => (smtp() ? Boolean(process.env.MAIL_FROM?.trim()) : !production());

let transport: Transporter | null = null;

/** An email from a game, with the studio's looks (letter.ts). `body`: plain text, with blank lines between paragraphs. */
export async function sendMail(to: string, game: Sender, subject: string, body: string, lang: string) {
  const text = textOf(body);
  if (!smtp()) {
    if (production()) throw new Error("no SMTP_URL");
    console.log(`[mail] to ${to}: ${subject}\n${text}`);
    return;
  }
  transport ??= createTransport(smtp());
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text, html: htmlOf(game, subject, body, lang) });
}

const ENDS = {
  en: "It works for 10 minutes.\n\nIf you did not ask for it, ",
  ca: "Val durant 10 minuts.\n\nSi no l'has demanat, ",
  es: "Vale durante 10 minutos.\n\nSi no lo has pedido, ",
};
/** For a game whose players and cities are its server's; and for one whose saved games are here (saves.ts). */
const TEXTS = {
  en: {
    signin: ["Your {game} code: {code}", `This is your code to enter {game}:\n\n{code}\n\n${ENDS.en}you can ignore this email.`],
    delete: ["Delete your {game} account: {code}", `This code deletes your {game} account and its cities for good:\n\n{code}\n\n${ENDS.en}do not give it to anyone.`],
  },
  ca: {
    signin: ["El teu codi de {game}: {code}", `Aquest és el teu codi per entrar a {game}:\n\n{code}\n\n${ENDS.ca}pots ignorar aquest correu.`],
    delete: ["Esborrar el compte de {game}: {code}", `Aquest codi esborra per sempre el teu compte de {game} i les seves ciutats:\n\n{code}\n\n${ENDS.ca}no el donis a ningú.`],
  },
  es: {
    signin: ["Tu código de {game}: {code}", `Este es tu código para entrar en {game}:\n\n{code}\n\n${ENDS.es}puedes ignorar este correo.`],
    delete: ["Borrar la cuenta de {game}: {code}", `Este código borra para siempre tu cuenta de {game} y sus ciudades:\n\n{code}\n\n${ENDS.es}no se lo des a nadie.`],
  },
};
const SAVES: typeof TEXTS = {
  en: {
    signin: ["Your {game} code: {code}", `This is your code to keep your {game} save in your Mala Herba Soft account:\n\n{code}\n\n${ENDS.en}you can ignore this email.`],
    delete: ["Delete your Mala Herba Soft account: {code}", `This code deletes your Mala Herba Soft account for good, with what it has in every game: the {game} save and, if you play it, your VERBA cities.\n\n{code}\n\n${ENDS.en}do not give it to anyone.`],
  },
  ca: {
    signin: ["El teu codi de {game}: {code}", `Aquest és el teu codi per desar la partida de {game} al teu compte de Mala Herba Soft:\n\n{code}\n\n${ENDS.ca}pots ignorar aquest correu.`],
    delete: ["Esborrar el compte de Mala Herba Soft: {code}", `Aquest codi esborra per sempre el teu compte de Mala Herba Soft, amb el que hi tens de cada joc: la partida de {game} i, si hi jugues, les ciutats de VERBA.\n\n{code}\n\n${ENDS.ca}no el donis a ningú.`],
  },
  es: {
    signin: ["Tu código de {game}: {code}", `Este es tu código para guardar la partida de {game} en tu cuenta de Mala Herba Soft:\n\n{code}\n\n${ENDS.es}puedes ignorar este correo.`],
    delete: ["Borrar la cuenta de Mala Herba Soft: {code}", `Este código borra para siempre tu cuenta de Mala Herba Soft, con lo que tienes en cada juego: la partida de {game} y, si juegas, las ciudades de VERBA.\n\n{code}\n\n${ENDS.es}no se lo des a nadie.`],
  },
};

export function sendCode(to: string, purpose: "signin" | "delete", code: string, locale: string, game: Sender & { saves?: boolean }) {
  const asked = locale.split("-")[0];
  const lang = Object.hasOwn(TEXTS, asked) ? (asked as keyof typeof TEXTS) : "en";
  const [subject, body] = (game.saves ? SAVES : TEXTS)[lang][purpose].map((s) => s.replaceAll("{game}", game.name).replaceAll("{code}", code));
  return sendMail(to, game, subject, body, lang);
}
