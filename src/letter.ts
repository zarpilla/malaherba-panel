// How every email of the studio looks, whatever the game: its name and its colour on top (games.ts), what it says, and who
// sends it. What it says is written once, as plain text with blank lines between paragraphs, and both parts of the email come
// from it; a code alone in its paragraph is shown big. Nothing is loaded from outside: no images, no fonts, nothing that
// tells who opened it.

export interface Sender {
  name: string;
  color: string;
}

const SITE = "malaherbasoft.cat";
const escaped = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const FONT = "font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif";

export const textOf = (body: string) => `${body}\n\n-- \nMala Herba Soft · https://${SITE}\n`;

export function htmlOf(game: Sender, subject: string, body: string, lang: string): string {
  const paragraphs = body.split(/\n{2,}/).map((p) =>
    /^\d{6}$/.test(p)
      ? `<p style="margin:0 0 16px;padding:14px 8px;background:#f3f1ec;border-radius:8px;text-align:center;font:700 32px/1.2 Menlo,Consolas,monospace;letter-spacing:6px;color:#15131f">${p}</p>`
      : `<p style="margin:0 0 16px">${escaped(p).replace(/\n/g, "<br>")}</p>`,
  );
  return `<!DOCTYPE html>
<html lang="${escaped(lang)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escaped(subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f1ec">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f1ec"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-top:6px solid ${escaped(game.color)};${FONT};font-size:16px;line-height:1.5;color:#2b2838">
<tr><td style="padding:24px 24px 0;font-size:20px;font-weight:700;color:#15131f">${escaped(game.name)}</td></tr>
<tr><td style="padding:16px 24px 8px">
${paragraphs.join("\n")}
</td></tr>
<tr><td style="padding:14px 24px 18px;border-top:1px solid #e4e0d8;font-size:13px;color:#68637a">Mala Herba Soft · <a href="https://${SITE}" style="color:#68637a">${SITE}</a></td></tr>
</table>
</td></tr></table>
</body>
</html>
`;
}
