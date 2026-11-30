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

export function sendCode(to: string, purpose: "signin" | "delete", code: string, locale: string) {
  const [subject, text] = (TEXTS[locale.split("-")[0] as keyof typeof TEXTS] ?? TEXTS.en)[purpose];
  return sendMail(to, subject.replace("{code}", code), text.replace("{code}", code));
}
