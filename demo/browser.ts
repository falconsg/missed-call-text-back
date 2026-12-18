/** A minimal browser with a cookie jar, for the walkthrough and the tests. It fills in the inbox's real forms. */
import type { Demo } from './environment';

export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(private readonly demo: Demo) {}

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await this.demo.request(new Request(this.demo.origin + path, { ...init, headers }));
    response.headers.getSetCookie().forEach((cookie) => this.keep(cookie));
    return response;
  }

  keep(cookie: string): void {
    const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
    if (value) this.cookies.set(name, value);
    else this.cookies.delete(name);
  }

  async page(path: string): Promise<string> {
    return (await this.request(path)).text();
  }

  /** Send a form from the page at `from`, with that page's hidden fields. */
  async submit(from: string, action: string, fields: Record<string, string>, origin = this.demo.origin): Promise<Response> {
    const html = await this.page(from);
    const hidden = (name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1] ?? '';
    const body = new URLSearchParams({ csrf: hidden('csrf'), seen: hidden('seen'), text: hidden('text'), ...fields }).toString();
    return this.request(action, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(new TextEncoder().encode(body).length) },
      body,
    });
  }
}

/** A browser where a staff member is already signed in. */
export async function staffBrowser(demo: Demo): Promise<Browser> {
  const browser = new Browser(demo);
  browser.keep(await demo.signIn());
  return browser;
}
