import { buildAppUrl } from "@/lib/shared/app-url";
import {
  escapeEmailHtml as escapeHtml,
  renderBrandedEmail,
  type BrandedEmailInput,
} from "@/lib/shared/email-design";
import type { InvitationDesign } from "./types";
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,'Courier New',monospace";
export const SERIF = "Georgia,'Times New Roman',serif";

export type Look = {
  page: string;
  text: string;
  quiet: string;
  button: string;
  buttonText: string;
  ink: string;
  font: string;
};

/** Each email wears the colours of the invitation the guest actually opened. */
export const LOOKS: Record<InvitationDesign, Look> = {
  letter: look("#150c07", "#f3e6d2", "#c9b295", "#e0a63c", "#1a0f06", "#f0b94a", SERIF),
  film: look("#1a0505", "#ffffff", "#e2b8b4", "#ffffff", "#1a0505", "#ffffff", MONO),
  player: look("#ff9ccb", "#17131a", "#4d2740", "#17131a", "#ff9ccb", "#17131a", MONO),
  ring: look("#b9b41c", "#3a0610", "#4d1a14", "#3a0610", "#dcd62e", "#3a0610", MONO),
  cloth: look("#f4f4f2", "#15130f", "#57534a", "#15130f", "#f4f4f2", "#0f7a4c", MONO),
};

function look(
  page: string,
  text: string,
  quiet: string,
  button: string,
  buttonText: string,
  ink: string,
  font: string,
): Look {
  return { page, text, quiet, button, buttonText, ink, font };
}

export const row = (html: string, padding = "0 28px") =>
  `<tr><td align="center" style="padding:${padding}">${html}</td></tr>`;

export function button(l: Look, label: string, url: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="${l.button}" style="background:${l.button}"><a href="${escapeHtml(url)}" style="display:block;padding:17px 12px;font-size:17px;font-weight:700;color:${l.buttonText};text-decoration:none">${label}</a></td></tr></table>`;
}

export function heading(l: Look, text: string): string {
  const font = l.font === SERIF ? "400 38px/1.1" : "700 32px/1.15";
  return `<h1 style="margin:0;font:${font} ${l.font};letter-spacing:-.03em">${escapeHtml(text)}</h1>`;
}

export function shell(l: Look, title: string, preheader: string, rows: string[]): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="only light"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:${l.page}"><div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${l.page}" style="background:${l.page}"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;font-family:${l.font};color:${l.text}">
<tr><td align="center" style="font:700 15px ${MONO};padding:22px 28px 16px">milk &amp; henny</td></tr>
${rows.join("\n")}
${row(`<p style="margin:0;font:italic 24px/1.3 ${SERIF};color:${l.ink}">Abel</p>`, "24px 28px 40px")}
</table></td></tr></table></body></html>`;
}

export const picture = (origin: string, design: InvitationDesign) =>
  `<tr><td><img src="${escapeHtml(buildAppUrl(origin, `/media/email/shiny-shokoto/${design}.jpg`))}" width="480" alt="A pair of trousers, mid dance" style="display:block;width:100%;height:auto;border:0"></td></tr>`;

/** Keep the action and safety copy intact when the recipient has an invitation. */
export function renderEventFrame(input: BrandedEmailInput, design?: InvitationDesign) {
  if (!design) return renderBrandedEmail(input);
  const l = LOOKS[design];
  return shell(l, input.title, input.preheader ?? input.label, [
    picture(input.origin, design),
    row(heading(l, input.title), "30px 28px 6px"),
    row(
      `<div style="font-size:17px;line-height:1.55">${input.contentHtml}${input.alternativeHtml ?? ""}</div>`,
      "16px 28px 0",
    ),
    input.action
      ? row(button(l, escapeHtml(input.action.label), input.action.url), "22px 28px 0")
      : "",
    input.note
      ? row(
          `<p style="font-size:15px;line-height:1.55;color:${l.quiet}">${escapeHtml(input.note)}</p>`,
          "14px 28px 0",
        )
      : "",
    input.mediaHtml ? row(input.mediaHtml) : "",
    input.footerLink
      ? row(
          `<a style="color:${l.quiet}" href="${escapeHtml(input.footerLink.url)}">${escapeHtml(input.footerLink.label)}</a>`,
        )
      : "",
  ]);
}
