import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
  type Response,
} from "playwright-core";
import type { SiteProfile } from "../sites/types.js";
import { ApiError } from "../types.js";
import { resolveChromeExecutablePath } from "../utils/chromePath.js";
import { Mutex } from "../utils/mutex.js";
import { AgenticExtractor, captureDomSnapshot } from "./agenticExtractor.js";

export interface BrowserManagerOptions {
  username: string;
  password: string;
  chromePath?: string;
  headless?: boolean;
  extractor: AgenticExtractor;
}

export interface AuthenticatedSessionContext {
  accessToken?: string;
  authHeaders: Record<string, string>;
  reauthenticate: () => Promise<string | undefined>;
}

/**
 * Manages headless Chromium via playwright-core, authenticates against
 * REWE parking portals with session reuse/re-auth + in-memory accessToken
 * and auth header capture, and serializes page operations with an async Mutex.
 */
export class BrowserManager {
  private readonly username: string;
  private readonly password: string;
  private readonly chromePath?: string;
  private readonly headless: boolean;
  private readonly extractor: AgenticExtractor;
  private readonly mutex = new Mutex();
  private browser: Browser | null = null;
  private readonly contexts = new Map<string, BrowserContext>();
  private readonly pages = new Map<string, Page>();
  private readonly accessTokens = new Map<string, string>();
  private readonly authHeadersMap = new Map<string, Record<string, string>>();

  constructor(options: BrowserManagerOptions) {
    this.username = options.username;
    this.password = options.password;
    this.chromePath = options.chromePath;
    this.headless = options.headless ?? true;
    this.extractor = options.extractor;
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }

    const executablePath = resolveChromeExecutablePath(this.chromePath);
    this.browser = await chromium.launch({
      executablePath,
      headless: this.headless,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
      ],
    });
    return this.browser;
  }

  private async getPage(siteId: string): Promise<Page> {
    const existing = this.pages.get(siteId);
    if (existing && !existing.isClosed()) {
      return existing;
    }

    const browser = await this.ensureBrowser();
    let context = this.contexts.get(siteId);
    if (!context) {
      context = await browser.newContext({
        viewport: { width: 1366, height: 900 },
      });
      this.contexts.set(siteId, context);
    }

    const page = await context.newPage();
    page.setDefaultTimeout(12000);

    // Capture auth headers sent by the SPA itself on /api/ calls (in memory only)
    page.on("request", (req: Request) => {
      try {
        if (!req.url().includes("/api/")) return;
        const headers = req.headers();
        const captured: Record<string, string> = {};
        if (headers.authorization) {
          captured.authorization = headers.authorization;
          const m = headers.authorization.match(/^Bearer\s+(.+)$/i);
          if (m?.[1] && !this.accessTokens.has(siteId)) {
            this.accessTokens.set(siteId, m[1]);
          }
        }
        if (headers["x-access-token"]) {
          captured["x-access-token"] = headers["x-access-token"];
          if (!this.accessTokens.has(siteId)) {
            this.accessTokens.set(siteId, headers["x-access-token"]);
          }
        }
        if (Object.keys(captured).length > 0) {
          this.authHeadersMap.set(siteId, {
            ...(this.authHeadersMap.get(siteId) ?? {}),
            ...captured,
          });
        }
      } catch {
        // Ignore request inspection errors
      }
    });

    // Also capture Equinsa SPA accessToken from /api/sesion/iniciar response (in memory only)
    page.on("response", async (res: Response) => {
      try {
        if (!res.url().includes("/api/sesion/iniciar")) return;
        if (res.status() >= 200 && res.status() < 300) {
          const data = (await res.json().catch(() => null)) as
            | { accessToken?: unknown }
            | null;
          if (data && typeof data.accessToken === "string" && data.accessToken) {
            this.accessTokens.set(siteId, data.accessToken);
            this.authHeadersMap.set(siteId, {
              ...(this.authHeadersMap.get(siteId) ?? {}),
              authorization: `Bearer ${data.accessToken}`,
            });
          }
        }
      } catch {
        // Ignore parse errors
      }
    });

    this.pages.set(siteId, page);
    return page;
  }

  async runWithAuthenticatedPage<T>(
    site: SiteProfile,
    portalUrl: string,
    fn: (page: Page, session: AuthenticatedSessionContext) => Promise<T>
  ): Promise<T> {
    return this.mutex.runExclusive(async () => {
      const page = await this.getPage(site.id);
      await this.ensureAuthenticated(page, site, portalUrl, false);

      const self = this;
      const session: AuthenticatedSessionContext = {
        get accessToken() {
          return self.accessTokens.get(site.id);
        },
        get authHeaders() {
          return self.authHeadersMap.get(site.id) ?? {};
        },
        reauthenticate: async () => {
          self.accessTokens.delete(site.id);
          self.authHeadersMap.delete(site.id);
          await self.ensureAuthenticated(page, site, portalUrl, true);
          return self.accessTokens.get(site.id);
        },
      };

      return fn(page, session);
    });
  }

  private async checkCaptcha(page: Page): Promise<void> {
    const detected = await page
      .evaluate(() => {
        const selectors = [
          'iframe[src*="recaptcha"]',
          'iframe[src*="hcaptcha"]',
          'iframe[src*="turnstile"]',
          ".g-recaptcha",
          ".h-captcha",
          ".cf-turnstile",
        ];
        for (const s of selectors) {
          if (document.querySelector(s)) return s;
        }
        const txt = (document.body?.innerText ?? "").toLowerCase();
        if (/verify you are human|i am not a robot|no soy un robot/i.test(txt)) {
          return "captcha-text";
        }
        return null;
      })
      .catch(() => null);

    if (detected) {
      throw new ApiError(
        503,
        "CAPTCHA_BLOCKED",
        `Portal gated by CAPTCHA / anti-bot challenge (${detected})`
      );
    }
  }

  private async ensureAuthenticated(
    page: Page,
    site: SiteProfile,
    portalUrl: string,
    forceReload: boolean
  ): Promise<void> {
    const currentUrl = page.url();
    const targetOrigin = new URL(portalUrl).origin;

    if (
      forceReload ||
      !currentUrl ||
      currentUrl === "about:blank" ||
      !currentUrl.startsWith(targetOrigin)
    ) {
      await page.goto(portalUrl, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(800);
    }

    await this.checkCaptcha(page);

    if (!forceReload && (await this.isAuthenticated(page, site))) {
      return;
    }

    let usernameSel = site.selectors.loginUsername;
    let passwordSel = site.selectors.loginPassword;
    let submitSel = site.selectors.loginSubmit;

    const hasConfiguredInputs =
      usernameSel &&
      passwordSel &&
      (await page.locator(usernameSel).count()) > 0 &&
      (await page.locator(passwordSel).count()) > 0;

    if (!hasConfiguredInputs) {
      const snapshot = await captureDomSnapshot(page);
      const discovered = await this.extractor.identifyFormSelectors(
        snapshot,
        "login"
      );
      usernameSel = discovered.loginUsername || usernameSel;
      passwordSel = discovered.loginPassword || passwordSel;
      submitSel = discovered.loginSubmit || submitSel;
    }

    if (!usernameSel || !passwordSel) {
      throw new ApiError(
        502,
        "PORTAL_LOGIN_UNAVAILABLE",
        `Could not locate login form on portal ${portalUrl}`
      );
    }

    await page.locator(usernameSel).first().fill(this.username);
    await page.locator(passwordSel).first().fill(this.password);

    // Explicitly await /api/sesion/iniciar response so accessToken cannot race with scrapePortal
    const loginApiPromise = page
      .waitForResponse(
        (res) =>
          res.url().includes("/api/sesion/iniciar") &&
          res.request().method() === "POST",
        { timeout: 12000 }
      )
      .catch(() => null);

    // Also wait for post-login SPA API call (/api/estadisticas_empresa_inquilina) if Equinsa SPA
    const postLoginApiPromise = page
      .waitForResponse(
        (res) => res.url().includes("/api/estadisticas_empresa_inquilina"),
        { timeout: 12000 }
      )
      .catch(() => null);

    const roleLoginBtn = page
      .getByRole("button", { name: /ingresar|entrar|iniciar|login/i })
      .first();

    if ((await roleLoginBtn.count()) > 0 && (await roleLoginBtn.isVisible())) {
      await roleLoginBtn.click();
    } else if (submitSel && (await page.locator(submitSel).count()) > 0) {
      await page.locator(submitSel).first().click();
    } else {
      throw new ApiError(
        502,
        "PORTAL_LOGIN_UNAVAILABLE",
        `Could not locate login submit button on portal ${portalUrl}`
      );
    }

    const authSel = site.selectors.authenticatedIndicator;
    const [loginRes] = await Promise.all([
      loginApiPromise,
      Promise.race([
        page
          .locator(passwordSel)
          .first()
          .waitFor({ state: "hidden", timeout: 12000 }),
        authSel
          ? page
              .locator(authSel)
              .first()
              .waitFor({ state: "visible", timeout: 12000 })
          : Promise.resolve(),
      ]).catch(() => undefined),
    ]);

    if (loginRes && loginRes.status() >= 200 && loginRes.status() < 300) {
      const loginJson = (await loginRes.json().catch(() => null)) as
        | { accessToken?: unknown }
        | null;
      if (
        loginJson &&
        typeof loginJson.accessToken === "string" &&
        loginJson.accessToken
      ) {
        this.accessTokens.set(site.id, loginJson.accessToken);
        this.authHeadersMap.set(site.id, {
          ...(this.authHeadersMap.get(site.id) ?? {}),
          authorization: `Bearer ${loginJson.accessToken}`,
        });
      }
      // Let initial /api/estadisticas_empresa_inquilina settle so SPA headers are also captured
      await postLoginApiPromise;
    }

    await page.waitForTimeout(300);
    await this.checkCaptcha(page);

    if (!(await this.isAuthenticated(page, site))) {
      throw new ApiError(
        502,
        "PORTAL_AUTH_FAILED",
        `Authentication failed for site '${site.id}' at ${portalUrl}`
      );
    }
  }

  private async isAuthenticated(page: Page, site: SiteProfile): Promise<boolean> {
    const pwdSel = site.selectors.loginPassword || 'input[type="password"]';
    const loginVisible = await page
      .locator(pwdSel)
      .first()
      .isVisible()
      .catch(() => false);
    if (loginVisible) {
      return false;
    }

    const authSel = site.selectors.authenticatedIndicator;
    if (
      authSel &&
      (await page.locator(authSel).first().isVisible().catch(() => false))
    ) {
      return true;
    }

    if (page.url().includes("/panel")) {
      return true;
    }

    const tableCount = await page.locator("table").count().catch(() => 0);
    return tableCount > 0;
  }

  async close(): Promise<void> {
    this.accessTokens.clear();
    this.authHeadersMap.clear();
    for (const page of this.pages.values()) {
      await page.close().catch(() => undefined);
    }
    this.pages.clear();
    for (const ctx of this.contexts.values()) {
      await ctx.close().catch(() => undefined);
    }
    this.contexts.clear();
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}
