import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page, type Response } from "playwright-core";
import { resolveChromeExecutablePath } from "../src/utils/chromePath.js";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, "..");
const ENV_PATH = path.join(PROJECT_ROOT, ".env");
const OUTPUT_DIR =
  "/Users/A1F0782/.gemini/antigravity/brain/7fb6bce4-1236-44a6-a36b-449e0a1eb02a/scratch";
const REPORT_PATH = path.join(OUTPUT_DIR, "portal-inspection.json");

const SENSITIVE_KEY_RE =
  /^(accessToken|refreshToken|idToken|access_token|refresh_token|id_token|token|jwt|password|contrasena|contraseña|secret|authorization|cookie|set-cookie|apikey|api_key)$/i;

function loadEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`.env file not found at ${filePath}`);
  }
  const result: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function redactAndCompact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[MAX_DEPTH]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 160 ? `${value.slice(0, 160)}...` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return {
      __arrayLength: value.length,
      sample: value.slice(0, 3).map((item) => redactAndCompact(item, depth + 1)),
    };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactAndCompact(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

async function checkForCaptcha(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const captchaSelectors = [
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      'iframe[src*="turnstile"]',
      ".g-recaptcha",
      ".h-captcha",
      ".cf-turnstile",
      "#captcha",
    ];
    for (const sel of captchaSelectors) {
      if (document.querySelector(sel)) {
        return `Detected selector ${sel}`;
      }
    }
    const text = (document.body?.innerText ?? "").toLowerCase();
    if (
      /verify you are human|i am not a robot|no soy un robot|cloudflare.*security/i.test(
        text
      )
    ) {
      return "Detected anti-bot/CAPTCHA challenge text";
    }
    return null;
  });
}

async function inspectDomSection(page: Page, sectionName: string) {
  return page.evaluate((sec) => {
    const headings = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, .v-toolbar__title, .title, [role='heading']")
    )
      .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 20);

    const tables = Array.from(
      document.querySelectorAll("table, [role='table'], [role='grid']")
    ).map((tbl) => {
      const headers = Array.from(
        tbl.querySelectorAll("thead th, [role='columnheader'], tr:first-child th")
      ).map((th) => (th.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80));

      const bodyRows = Array.from(
        tbl.querySelectorAll("tbody tr, [role='rowgroup'] [role='row']")
      );
      const sampleRows = bodyRows.slice(0, 5).map((row) => {
        const cells = Array.from(
          row.querySelectorAll("td, [role='cell'], [role='gridcell']")
        ).map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120));
        const rowActions = Array.from(
          row.querySelectorAll("button, a, [role='button'], i.v-icon")
        ).map((act) => ({
          tag: act.tagName.toLowerCase(),
          text: (act.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60),
          ariaLabel: act.getAttribute("aria-label"),
          title: act.getAttribute("title"),
          className: (act.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
        }));
        return { cells, rowActions };
      });

      return {
        tag: tbl.tagName.toLowerCase(),
        id: tbl.id || undefined,
        className: (tbl.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
        headers,
        totalRenderedRows: bodyRows.length,
        sampleRows,
      };
    });

    const paginators = Array.from(
      document.querySelectorAll(
        ".v-data-footer, .v-pagination, .mat-paginator, .pagination, [class*='paginat']"
      )
    ).map((el) => ({
      className: (el.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    }));

    const tabs = Array.from(
      document.querySelectorAll(
        "[role='tab'], .v-tab, .mat-tab-label, .nav-tabs a, .nav-tabs button"
      )
    ).map((el) => ({
      tag: el.tagName.toLowerCase(),
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
      className: (el.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
      ariaSelected: el.getAttribute("aria-selected"),
    }));

    const buttons = Array.from(document.querySelectorAll("button, [role='button']"))
      .map((btn) => ({
        text: (btn.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
        ariaLabel: btn.getAttribute("aria-label"),
        title: btn.getAttribute("title"),
        id: btn.id || undefined,
        className: (btn.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
        iconClasses: Array.from(btn.querySelectorAll("i")).map((i) => i.className),
      }))
      .filter((b) => b.text || b.ariaLabel || b.title || b.iconClasses.length > 0)
      .slice(0, 50);

    const textExcerpt = (document.body?.innerText ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);

    return {
      sectionName: sec,
      url: window.location.href,
      title: document.title,
      headings,
      tabs,
      tables,
      paginators,
      buttons,
      textExcerpt,
    };
  }, sectionName);
}

async function inspectFormsAndModal(page: Page) {
  return page.evaluate(() => {
    const modalRoot =
      document.querySelector(
        ".v-dialog--active, .v-dialog, dialog[open], [role='dialog'], .modal.show"
      ) ?? document.body;

    const fields = Array.from(
      modalRoot.querySelectorAll(
        "input, select, textarea, .v-select, [role='combobox'], [role='listbox']"
      )
    ).map((el) => {
      const tag = el.tagName.toLowerCase();
      const inputEl = el as HTMLInputElement;
      const id = el.id || undefined;
      const name = el.getAttribute("name") || undefined;
      const type = tag === "input" ? inputEl.type || "text" : undefined;
      const placeholder = el.getAttribute("placeholder") || undefined;
      const ariaLabel = el.getAttribute("aria-label") || undefined;
      const role = el.getAttribute("role") || undefined;
      const readonlyAttr = el.hasAttribute("readonly");

      let labelText: string | undefined;
      if (id) {
        const lbl = modalRoot.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (lbl) labelText = (lbl.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      }
      if (!labelText) {
        const parentField = el.closest(".v-input, .form-group, label, .field");
        if (parentField) {
          const lbl = parentField.querySelector("label.v-label, label");
          if (lbl) labelText = (lbl.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
        }
      }

      const options =
        tag === "select"
          ? Array.from(el.querySelectorAll("option"))
              .slice(0, 30)
              .map((o) => ({
                value: o.getAttribute("value"),
                text: (o.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
              }))
          : undefined;

      return {
        tag,
        type,
        id,
        name,
        role,
        readonlyAttr,
        placeholder,
        ariaLabel,
        labelText,
        className: (el.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
        options,
      };
    });

    const buttons = Array.from(modalRoot.querySelectorAll("button, input[type='submit']"))
      .map((btn) => ({
        tag: btn.tagName.toLowerCase(),
        type: btn.getAttribute("type"),
        text: (btn.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
        ariaLabel: btn.getAttribute("aria-label"),
        className: (btn.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
      }))
      .slice(0, 25);

    return {
      modalFound: modalRoot !== document.body,
      modalClass: ((modalRoot as HTMLElement).className?.toString() ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120),
      modalText: ((modalRoot as HTMLElement).innerText ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 2000),
      fields,
      buttons,
    };
  });
}

async function clickFirstVisible(
  page: Page,
  candidates: string[]
): Promise<string | null> {
  for (const sel of candidates) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) > 0 && (await loc.isVisible())) {
        await loc.click({ timeout: 5000 });
        return sel;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const envVars = loadEnvFile(ENV_PATH);
  const portalUrl = envVars.PORTAL_URL;
  const username = envVars.PORTAL_USERNAME;
  const password = envVars.PORTAL_PASSWORD;

  if (!portalUrl || !username || !password) {
    throw new Error(
      "Missing PORTAL_URL, PORTAL_USERNAME, or PORTAL_PASSWORD in .env"
    );
  }

  const executablePath = resolveChromeExecutablePath();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  const capturedApiCalls: Array<{
    section: string;
    method: string;
    url: string;
    status: number;
    contentType: string;
    topLevelKeys?: string[];
    arrayLength?: number;
    bodySample?: unknown;
  }> = [];

  let currentSection = "login-page";

  const report: Record<string, unknown> = {
    inspectedAt: new Date().toISOString(),
    portalUrl,
    blockedByCaptcha: false,
    loginSucceeded: false,
    sections: {},
    capturedApiCalls,
  };

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    page.on("response", async (res: Response) => {
      try {
        const req = res.request();
        const url = res.url();
        const ct = res.headers()["content-type"] ?? "";
        const isJsonOrApi =
          ct.includes("application/json") ||
          /\/api\//i.test(url);

        if (!isJsonOrApi || capturedApiCalls.length >= 120) return;

        let topLevelKeys: string[] | undefined;
        let arrayLength: number | undefined;
        let bodySample: unknown;

        if (ct.includes("application/json")) {
          const text = await res.text().catch(() => "");
          if (text) {
            try {
              const parsed = JSON.parse(text) as unknown;
              if (Array.isArray(parsed)) {
                arrayLength = parsed.length;
              } else if (parsed && typeof parsed === "object") {
                topLevelKeys = Object.keys(parsed as Record<string, unknown>);
              }
              bodySample = redactAndCompact(parsed);
            } catch {
              bodySample = "[NON_JSON_BODY]";
            }
          }
        }

        capturedApiCalls.push({
          section: currentSection,
          method: req.method(),
          url,
          status: res.status(),
          contentType: ct,
          topLevelKeys,
          arrayLength,
          bodySample,
        });
      } catch {
        // Ignore response inspection errors
      }
    });

    await page.goto(portalUrl, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);

    const captchaLogin = await checkForCaptcha(page);
    if (captchaLogin) {
      report.blockedByCaptcha = true;
      report.captchaReason = captchaLogin;
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
      return;
    }

    report.loginDom = await inspectFormsAndModal(page);
    await page.screenshot({
      path: path.join(OUTPUT_DIR, "01-login.png"),
      fullPage: true,
    });

    // Fill email & password
    const emailInput = page.locator('input[type="email"], input[name*="user" i], input[type="text"]').first();
    if ((await emailInput.count()) > 0) {
      await emailInput.fill(username);
    }

    const passInput = page.locator('input[type="password"]').first();
    if ((await passInput.count()) > 0) {
      await passInput.fill(password);
    }

    currentSection = "post-login";
    // Vuetify uses <button type="button"><span>Ingresar</span></button>
    const loginBtn = page.getByRole("button", { name: /ingresar|entrar|iniciar|login/i }).first();
    if ((await loginBtn.count()) > 0 && (await loginBtn.isVisible())) {
      await loginBtn.click();
    } else {
      await clickFirstVisible(page, [
        'button:has-text("Ingresar")',
        'button:has-text("INGRESAR")',
        'button[type="submit"]',
        'input[type="submit"]',
      ]);
    }

    // Wait up to 15s for login form to disappear or sidebar/nav to appear
    await Promise.race([
      page.locator('input[type="password"]').first().waitFor({ state: "hidden", timeout: 15000 }),
      page.locator('.v-navigation-drawer, :text("Pases"), :text("Reservas")').first().waitFor({ state: "visible", timeout: 15000 }),
    ]).catch(() => undefined);
    await page.waitForTimeout(2500);

    const stillHasPassword = await page.locator('input[type="password"]').first().isVisible().catch(() => false);
    if (stillHasPassword) {
      report.loginSucceeded = false;
      report.loginError = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('.v-snack__content, .v-alert, [role="alert"], .error--text'));
        return els.map((e) => (e.textContent ?? "").trim()).filter(Boolean).join(" | ") || (document.body?.innerText ?? "").slice(0, 500);
      });
      await page.screenshot({
        path: path.join(OUTPUT_DIR, "02-login-failed.png"),
        fullPage: true,
      });
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
      return;
    }

    report.loginSucceeded = true;

    const captchaPost = await checkForCaptcha(page);
    if (captchaPost) {
      report.blockedByCaptcha = true;
      report.captchaReason = captchaPost;
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
      return;
    }

    // Capture sidebar navigation items
    report.sidebarNav = await page.evaluate(() => {
      return Array.from(
        document.querySelectorAll(
          ".v-navigation-drawer a, .v-navigation-drawer .v-list-item, .v-list-item, nav a, nav button, aside a"
        )
      )
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
          href: el.getAttribute("href"),
          className: (el.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
        }))
        .filter((x) => x.text.length > 0);
    });

    const sectionsOut = report.sections as Record<string, unknown>;
    sectionsOut.landing = await inspectDomSection(page, "landing");
    await page.screenshot({
      path: path.join(OUTPUT_DIR, "02-landing.png"),
      fullPage: true,
    });

    const navTargets: Array<{
      key: string;
      selectors: string[];
      screenshot?: string;
    }> = [
      {
        key: "inicio",
        selectors: [
          '.v-navigation-drawer .v-list-item:has-text("Inicio")',
          'a.v-list-item:has-text("Inicio")',
          'a:has-text("Inicio")',
          ':text-is("Inicio")',
        ],
      },
      {
        key: "distribucionDePlazas",
        selectors: [
          '.v-navigation-drawer .v-list-item:has-text("Distribución de plazas")',
          'a.v-list-item:has-text("Distribución de plazas")',
          'a:has-text("Distribución de plazas")',
          ':text("Distribución de plazas")',
        ],
        screenshot: "03-distribucion.png",
      },
      {
        key: "pases",
        selectors: [
          '.v-navigation-drawer .v-list-item:has-text("Pases")',
          'a.v-list-item:has-text("Pases")',
          'a:has-text("Pases")',
          ':text-is("Pases")',
        ],
        screenshot: "04-pases.png",
      },
      {
        key: "reservas",
        selectors: [
          '.v-navigation-drawer .v-list-item:has-text("Reservas")',
          'a.v-list-item:has-text("Reservas")',
          'a:has-text("Reservas")',
          ':text-is("Reservas")',
        ],
        screenshot: "05-reservas.png",
      },
    ];

    for (const target of navTargets) {
      currentSection = target.key;
      const clicked = await clickFirstVisible(page, target.selectors);
      await page.waitForTimeout(2200);
      sectionsOut[target.key] = {
        clickedSelector: clicked,
        dom: await inspectDomSection(page, target.key),
      };
      if (target.screenshot) {
        await page.screenshot({
          path: path.join(OUTPUT_DIR, target.screenshot),
          fullPage: true,
        });
      }

      if (target.key === "reservas") {
        const subtabs: Record<string, unknown> = {};
        for (const tabLabel of ["PARA HOY", "PRÓXIMAS", "CADUCADAS", "(TODAS)"]) {
          currentSection = `reservas:${tabLabel}`;
          const subClicked = await clickFirstVisible(page, [
            `.v-tab:has-text("${tabLabel}")`,
            `[role="tab"]:has-text("${tabLabel}")`,
            `button:has-text("${tabLabel}")`,
            `a:has-text("${tabLabel}")`,
          ]);
          if (subClicked) {
            await page.waitForTimeout(1500);
            subtabs[tabLabel] = {
              clickedSelector: subClicked,
              dom: await inspectDomSection(page, `reservas:${tabLabel}`),
            };
          }
        }
        sectionsOut.reservasSubtabs = subtabs;

        // Switch back to PARA HOY then open '+' / 'Añadir reserva' modal ONLY to inspect fields
        await clickFirstVisible(page, [
          '.v-tab:has-text("PARA HOY")',
          '[role="tab"]:has-text("PARA HOY")',
        ]);
        await page.waitForTimeout(800);

        currentSection = "reservas:add-modal-inspect";
        const addBtnClicked = await clickFirstVisible(page, [
          'button:has-text("Añadir reserva")',
          'button:has(.mdi-plus)',
          'button.v-btn--fab',
          'button:has-text("+")',
          'button[aria-label*="añadir" i]',
          'button[title*="añadir" i]',
        ]);
        if (addBtnClicked) {
          await page.waitForTimeout(1500);
          const modalInfo = await inspectFormsAndModal(page);

          // Also inspect dropdown options inside any .v-select read-only by clicking v-select once if present, capturing .v-menu__content items, then closing
          const vSelectMenus: Array<{ label: string; options: string[] }> = [];
          const vSelects = page.locator(".v-dialog--active .v-select, [role='dialog'] .v-select");
          const vSelectCount = await vSelects.count().catch(() => 0);
          for (let i = 0; i < Math.min(vSelectCount, 5); i++) {
            const vs = vSelects.nth(i);
            const label =
              (await vs.locator("label").first().textContent().catch(() => ""))?.trim() ||
              `select-${i}`;
            await vs.click({ timeout: 3000 }).catch(() => undefined);
            await page.waitForTimeout(500);
            const opts = await page
              .locator(".menuable__content__active .v-list-item__title, .v-menu__content .v-list-item")
              .allTextContents()
              .catch(() => []);
            vSelectMenus.push({
              label,
              options: opts.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 30),
            });
            await page.keyboard.press("Escape").catch(() => undefined);
            await page.waitForTimeout(300);
          }

          sectionsOut.addReservationModal = {
            triggerSelector: addBtnClicked,
            modalDom: modalInfo,
            vSelectMenus,
          };
          await page.screenshot({
            path: path.join(OUTPUT_DIR, "06-reservas-modal.png"),
            fullPage: true,
          });

          // STRICTLY CANCEL — NEVER SUBMIT
          const cancelled = await clickFirstVisible(page, [
            '.v-dialog--active button:has-text("CANCELAR")',
            '.v-dialog--active button:has-text("Cancelar")',
            'button:has-text("CANCELAR")',
            'button:has-text("Cancelar")',
            'button:has-text("Cerrar")',
          ]);
          if (!cancelled) {
            await page.keyboard.press("Escape").catch(() => undefined);
          }
          await page.waitForTimeout(800);
        }
      }
    }

    for (const extra of [
      { key: "cesiones", text: "Cesiones de plazas" },
      { key: "eventos", text: "Registro de eventos" },
    ]) {
      currentSection = extra.key;
      const clicked = await clickFirstVisible(page, [
        `.v-navigation-drawer .v-list-item:has-text("${extra.text}")`,
        `a.v-list-item:has-text("${extra.text}")`,
        `a:has-text("${extra.text}")`,
        `:text("${extra.text}")`,
      ]);
      if (clicked) {
        await page.waitForTimeout(1500);
        sectionsOut[extra.key] = {
          clickedSelector: clicked,
          dom: await inspectDomSection(page, extra.key),
        };
      }
    }

    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    console.log(`Inspection report written to ${REPORT_PATH}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("Inspection failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
