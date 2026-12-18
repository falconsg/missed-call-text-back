/** The page frame and its style. Everything dynamic is escaped, and no page runs scripts. */

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const STYLE = `
  :root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--ink:#17212b;--soft:#5a6672;--line:#d9dee4;--go:#1b5e8c;--go-ink:#fff;--ours:#e4eff7;
    --warn-bg:#fff6dd;--warn-line:#e0b64a;--bad:#a32920;--bad-bg:#fbe6e3;--good:#1d6b3f;--good-bg:#e0f2e7;--tag:#e9ecf0}
  @media (prefers-color-scheme:dark){:root{--bg:#11171d;--card:#1a222a;--ink:#e7ecf1;--soft:#9ba8b4;--line:#313c47;--go:#5aa5d6;--go-ink:#0c1a24;--ours:#1d3443;
    --warn-bg:#332a12;--warn-line:#8f7326;--bad:#f5a59d;--bad-bg:#4a201c;--good:#8fd3ac;--good-bg:#1b3d2a;--tag:#2a343e}}
  *{box-sizing:border-box}
  body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);margin:0}
  main{max-width:720px;margin:0 auto;padding:32px 20px 64px}
  main.narrow{max-width:500px;padding-top:12vh}
  h1{font-size:1.5rem;line-height:1.25;margin:0} h2{font-size:1.05rem;margin:32px 0 10px}
  p{margin:8px 0} a{color:var(--go)} .soft{color:var(--soft)} .small{font-size:.875rem}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:0 0 16px} .card>:last-child{margin-bottom:0} .call-back{margin:8px 0 16px}
  .top{display:flex;justify-content:space-between;gap:4px 16px;align-items:center} .top p{margin:4px 0 0;overflow-wrap:anywhere} .top button{white-space:nowrap}
  .note{background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:8px;padding:10px 14px;margin:12px 0} .note p{margin:4px 0}
  .done{border:1px solid var(--line);border-left:4px solid var(--go);background:var(--card);border-radius:8px;padding:6px 14px;margin:16px 0}
  .rows{padding:0;overflow:hidden} .rows a{display:block;padding:14px 20px;color:inherit;text-decoration:none;border-top:1px solid var(--line)}
  .rows a:first-child{border-top:0} .rows a:hover{background:var(--bg)} .rows p{margin:2px 0 0;overflow-wrap:anywhere}
  .who{font-weight:600} .when{color:var(--soft);font-size:.875rem;margin-left:auto;white-space:nowrap}
  .row{display:flex;gap:4px 10px;align-items:center;flex-wrap:wrap}
  .tag{font-size:.8125rem;font-weight:600;border-radius:99px;padding:2px 10px;background:var(--tag);white-space:nowrap}
  .tag.urgent{background:var(--bad-bg);color:var(--bad)} .tag.new_job{background:var(--good-bg);color:var(--good)}
  dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:0} dt{color:var(--soft)} dd{margin:0;overflow-wrap:anywhere}
  .thread{list-style:none;margin:20px 0;padding:0;display:flex;flex-direction:column;gap:12px}
  .thread li{max-width:85%;align-self:flex-start} .thread li.out{align-self:flex-end} .thread li.call{align-self:center;text-align:center;max-width:100%}
  .bubble{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:9px 14px;white-space:pre-wrap;overflow-wrap:anywhere}
  .out .bubble{background:var(--ours);border-color:transparent} .meta{font-size:.8125rem;color:var(--soft);margin:3px 4px 0} .out .meta{text-align:right}
  .meta.bad{color:var(--bad)}
  label{font-weight:600;display:block;margin-bottom:6px}
  textarea{font:inherit;color:inherit;background:var(--bg);width:100%;min-height:120px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;resize:vertical;display:block}
  .actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px} form{margin:0}
  button{font:inherit;min-height:44px;padding:8px 18px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}
  button.primary{background:var(--go);border-color:var(--go);color:var(--go-ink);font-weight:600}
  button:focus-visible,a:focus-visible,textarea:focus-visible,summary:focus-visible{outline:3px solid var(--go);outline-offset:2px} .rows a:focus-visible{outline-offset:-3px}
  details{margin-top:32px} summary{cursor:pointer} .log{margin-top:12px} .log p{overflow-wrap:anywhere}
  @media (max-width:600px){main{padding:20px 14px 48px} .card{padding:16px} .rows{padding:0} .rows a{padding:13px 16px} .rows .row{display:grid;grid-template-columns:1fr auto} .rows .tag{grid-row:2;justify-self:start} .reply button{flex:1 1 auto}}`;

export function page(title: string, body: string, options: { narrow?: boolean; refresh?: string } = {}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">${options.refresh ? `<meta http-equiv="refresh" content="60;url=${options.refresh}">` : ''}
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main${options.narrow ? ' class="narrow"' : ''}>${body}</main></body></html>`;
}

/** Send a page that can't be framed, cached, or run scripts. */
export function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}

export function messagePage(title: string, message: string, status: number, link?: { href: string; label: string }): Response {
  const more = link ? `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>` : '';
  return htmlResponse(page(title, `<div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${more}</div>`, { narrow: true }), status);
}
