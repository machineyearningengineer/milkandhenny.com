import { CONTACT_EMAIL } from "./config";

/** Email clients cannot read the site's CSS variables, so the email palette lives here. */
export const EMAIL_COLOURS = {
  paper: "#f8efe1",
  band: "#efdcc3",
  ink: "#2b2019",
  quiet: "#6b5849",
  brandy: "#a8480c",
  cream: "#fffaf0",
} as const;

/**
 * Apple devices already have the crest's own lettering, Superclarendon. Besley is the open
 * equivalent for clients that load web fonts. Gmail elsewhere falls back to a bold serif.
 */
const DISPLAY = "Superclarendon,Besley,Rockwell,Georgia,serif";
const SANS = "Geist,'Helvetica Neue',Helvetica,Arial,sans-serif";
const MONO = "'Geist Mono',ui-monospace,'SF Mono',Menlo,Consolas,monospace";
const SIGNATURE = "Lora,'Iowan Old Style',Georgia,serif";

/** Changing this gives every email asset a new address, past the caches in front of the site. */
const ASSET_VERSION = "1";

/** Editable messages may already include a closing from the original template. */
export function withoutSignoff(body: string): string {
  return body
    .trimEnd()
    .replace(/(?:^|\n)[ \t]*(?:[—-]\s*)?(?:Abel|Owen)(?: +x+)?[.!]?$/i, "")
    .trimEnd();
}

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Smaller supporting text. Takes HTML, so escape anything a person typed. */
export function emailNote(html: string, margin = "18px 0 0"): string {
  return `<p style="margin:${margin};color:${EMAIL_COLOURS.quiet};font:14px/1.6 ${SANS};text-wrap:pretty">${html}</p>`;
}

export function emailLink(label: string, url: string): string {
  return `<a href="${escapeEmailHtml(url)}" style="color:${EMAIL_COLOURS.brandy};text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere">${escapeEmailHtml(label)}</a>`;
}

export function emailButton(label: string, url: string, margin = "26px auto 0"): string {
  return `<table role="presentation" align="center" cellpadding="0" cellspacing="0" style="margin:${margin}"><tr><td align="center" bgcolor="${EMAIL_COLOURS.brandy}" style="background:${EMAIL_COLOURS.brandy};border-radius:10px"><a href="${escapeEmailHtml(url)}" style="display:block;padding:16px 30px;color:${EMAIL_COLOURS.cream};font:600 16px/1.3 ${SANS};text-decoration:none">${escapeEmailHtml(label)}</a></td></tr></table>`;
}

export function emailSubheading(html: string): string {
  return `<h2 style="margin:28px 0 8px;font:900 19px/1.3 ${DISPLAY}">${html}</h2>`;
}

/** Items a reader has to scan stay left-aligned, whatever the email around them does. */
export function emailList(items: string[]): string {
  return `<ul style="margin:0 0 20px;padding-left:22px;text-align:left">${items.map((item) => `<li style="margin:0 0 12px;padding-left:4px">${item}</li>`).join("")}</ul>`;
}

/** A code to type, large enough to read across to another screen. */
export function emailCode(code: string): string {
  return `<p style="margin:4px 0 0;padding-left:.14em;font:600 25px/1.4 ${MONO};letter-spacing:.14em">${escapeEmailHtml(code)}</p>`;
}

export type BrandedEmailInput = {
  origin: string;
  label: string;
  title: string;
  contentHtml: string;
  meta?: string;
  action?: { label: string; url: string };
  /** Another way to do the same thing, such as a code. Sits under the button. */
  alternativeHtml?: string;
  note?: string;
  /** What the inbox shows after the subject. */
  preheader?: string;
  /** Long or structured copy reads better from the left. Short copy is centred. */
  align?: "center" | "left";
  mediaHtml?: string;
  /** A drawing that stands on the footer strip. */
  scene?: { url: string; alt: string };
  footerLink?: { label: string; url: string };
};

export function renderBrandedEmail(input: BrandedEmailInput): string {
  const origin = input.origin.replace(/\/$/, "");
  const asset = (path: string) => escapeEmailHtml(`${origin}${path}?v=${ASSET_VERSION}`);
  const face = (family: string, file: string, style = "normal", weight = "100 900") =>
    `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};src:url('${asset(`/fonts/${file}.woff2`)}') format('woff2')}`;
  const { paper, band, ink, quiet } = EMAIL_COLOURS;
  const footer = `color:${quiet};text-decoration:underline`;

  // Gmail's dark mode recolours text but leaves pictures alone, so a paper texture there would put
  // pale text on pale paper. It ignores this media query, which keeps it on the flat colour.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="only light"><title>${escapeEmailHtml(input.title)}</title>
<style>${face("Besley", "besley-black-latin-v22", "normal", "900")}${face("Geist", "geist-latin-v5")}${face("Geist Mono", "geist-mono-latin-v6")}${face("Lora", "lora-italic-latin-v37", "italic", "400 700")}</style>
<style>@media (prefers-color-scheme:light){.paper{background-image:url('${asset("/media/email/paper.png")}');background-size:256px}}</style></head>
<body style="margin:0;padding:0;background:${paper}">${input.preheader ? `<div style="display:none;max-height:0;overflow:hidden">${escapeEmailHtml(input.preheader)}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${paper}" class="paper" style="border-collapse:collapse;background-color:${paper};color:${ink}">
  <tr>
    <td align="center" style="padding:36px 22px 34px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;max-width:460px">
        <tr>
          <td align="center" style="text-align:center;color:${ink};font:17px/1.6 ${SANS}">
            <a href="${escapeEmailHtml(origin)}" style="display:inline-block;text-decoration:none"><img src="${asset("/media/email/crest.png")}" width="116" height="116" alt="milk &amp; henny" style="display:block;border:0;width:116px;height:116px"></a>
            <p style="margin:24px 0 10px;color:${quiet};font:14px/1.5 ${SANS}">${escapeEmailHtml(input.label)}</p>
            <h1 style="margin:0;color:${ink};font:900 31px/1.2 ${DISPLAY};letter-spacing:-.015em;text-wrap:balance;overflow-wrap:break-word">${escapeEmailHtml(input.title)}</h1>
            ${input.meta ? `<p style="margin:12px 0 0;color:${quiet};font:15px/1.6 ${SANS};text-wrap:balance">${escapeEmailHtml(input.meta)}</p>` : ""}
            <div style="margin-top:18px;text-align:${input.align ?? "center"}">${input.contentHtml}</div>
            ${input.action ? emailButton(input.action.label, input.action.url) : ""}
            ${input.alternativeHtml ?? ""}
            ${input.note ? emailNote(escapeEmailHtml(input.note), "26px 0 0") : ""}
            ${input.mediaHtml ?? ""}
            <p style="margin:28px 0 0;color:${ink};font:italic 26px/1.3 ${SIGNATURE}">Abel</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
  ${input.scene ? `<tr><td align="center" style="padding:0 20px;line-height:0;font-size:0"><img src="${escapeEmailHtml(input.scene.url)}" width="320" alt="${escapeEmailHtml(input.scene.alt)}" style="display:block;width:100%;max-width:320px;height:auto;border:0"></td></tr>` : ""}
  <tr>
    <td align="center" bgcolor="${band}" style="background:${band};padding:18px 20px 20px;color:${quiet};font:13px/1.7 ${SANS}">
      milk &amp; henny · <a href="mailto:${CONTACT_EMAIL}" style="${footer}">${CONTACT_EMAIL}</a>${input.footerLink ? `<br><a href="${escapeEmailHtml(input.footerLink.url)}" style="${footer}">${escapeEmailHtml(input.footerLink.label)}</a>` : ""}
    </td>
  </tr>
</table></body></html>`;
}
