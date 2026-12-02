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
const REPORT_PATH = path.join(OUTPUT_DIR, "write-flow-inspection.json");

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
    return value.length > 200 ? `${value.slice(0, 200)}...` : value;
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

async function inspectModalDom(page: Page) {
  return page.evaluate(() => {
    const modalRoot =
      document.querySelector(
        ".v-dialog--active, .v-dialog, dialog[open], [role='dialog']"
      ) ?? document.body;

    const tabs = Array.from(
      modalRoot.querySelectorAll("[role='tab'], .v-tab")
    ).map((el) => ({
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
      ariaSelected: el.getAttribute("aria-selected"),
      className: (el.className?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
    }));

    const fields = Array.from(
      modalRoot.querySelectorAll(
        "input, select, textarea, .v-select, .v-autocomplete, [role='combobox'], [role='switch']"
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
      .slice(0, 30);

    return {
      modalFound: modalRoot !== document.body,
      modalText: ((modalRoot as HTMLElement).innerText ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 2500),
      tabs,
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
      // Try next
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
    bodySample?: unknown;
  }> = [];

  let currentSection = "login";

  const report: Record<string, unknown> = {
    inspectedAt: new Date().toISOString(),
    portalUrl,
    blockedByCaptcha: false,
    loginSucceeded: false,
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
        const url = res.url();
        const ct = res.headers()["content-type"] ?? "";
        if (!ct.includes("application/json") && !url.includes("/api/")) return;
        if (capturedApiCalls.length >= 60) return;

        let bodySample: unknown;
        if (ct.includes("application/json")) {
          const text = await res.text().catch(() => "");
          if (text) {
            try {
              bodySample = redactAndCompact(JSON.parse(text));
            } catch {
              bodySample = "[NON_JSON]";
            }
          }
        }
        capturedApiCalls.push({
          section: currentSection,
          method: res.request().method(),
          url,
          status: res.status(),
          bodySample,
        });
      } catch {
        // Ignore
      }
    });

    await page.goto(portalUrl, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);

    const captcha = await page.evaluate(() => {
      const sels = [
        'iframe[src*="recaptcha"]',
        'iframe[src*="hcaptcha"]',
        'iframe[src*="turnstile"]',
        ".g-recaptcha",
        ".h-captcha",
        ".cf-turnstile",
      ];
      for (const s of sels) {
        if (document.querySelector(s)) return s;
      }
      return null;
    });

    if (captcha) {
      report.blockedByCaptcha = true;
      report.captchaReason = captcha;
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
      return;
    }

    await page.locator('input[type="email"]').first().fill(username);
    await page.locator('input[type="password"]').first().fill(password);

    const loginBtn = page
      .getByRole("button", { name: /ingresar|entrar|iniciar|login/i })
      .first();
    await loginBtn.click();

    await Promise.race([
      page
        .locator('input[type="password"]')
        .first()
        .waitFor({ state: "hidden", timeout: 15000 }),
      page
        .locator(".v-navigation-drawer")
        .first()
        .waitFor({ state: "visible", timeout: 15000 }),
    ]).catch(() => undefined);
    await page.waitForTimeout(2000);

    const stillPassword = await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (stillPassword) {
      report.loginSucceeded = false;
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
      return;
    }
    report.loginSucceeded = true;

    // 1. Navigate to Pases -> click '+' (Añadir pase) read-only
    currentSection = "pases";
    const pasesNav = await clickFirstVisible(page, [
      '.v-navigation-drawer .v-list-item:has-text("Pases")',
      'a.v-list-item:has-text("Pases")',
      'a:has-text("Pases")',
    ]);
    await page.waitForTimeout(2200);

    currentSection = "pases:add-modal";
    const addPaseBtn = await clickFirstVisible(page, [
      'button:has(.mdi-plus)',
      'button.v-btn--fab',
      'button:has-text("Añadir pase")',
      'button:has-text("+")',
    ]);

    const addPaseModal: Record<string, unknown> = {
      pasesNavSelector: pasesNav,
      triggerSelector: addPaseBtn,
    };

    if (addPaseBtn) {
      await page.waitForTimeout(1500);
      addPaseModal.initialDom = await inspectModalDom(page);

      await page.screenshot({
        path: path.join(OUTPUT_DIR, "07-add-pase-modal.png"),
        fullPage: true,
      });

      // Inspect modal tabs if any (e.g. Datos / Matrículas / Validez)
      const modalTabTexts = await page
        .locator(".v-dialog--active .v-tab, .v-dialog--active [role='tab']")
        .allTextContents()
        .catch(() => []);
      const tabSnapshots: Record<string, unknown> = {};
      for (let t = 0; t < modalTabTexts.length; t++) {
        const label = modalTabTexts[t].replace(/\s+/g, " ").trim();
        await page
          .locator(".v-dialog--active .v-tab, .v-dialog--active [role='tab']")
          .nth(t)
          .click({ timeout: 3000 })
          .catch(() => undefined);
        await page.waitForTimeout(500);
        tabSnapshots[label || `tab-${t}`] = await inspectModalDom(page);
      }
      addPaseModal.modalTabs = tabSnapshots;

      // Switch back to first tab and inspect .v-select options inside modal
      if (modalTabTexts.length > 0) {
        await page
          .locator(".v-dialog--active .v-tab, .v-dialog--active [role='tab']")
          .first()
          .click({ timeout: 3000 })
          .catch(() => undefined);
        await page.waitForTimeout(400);
      }

      const vSelectMenus: Array<{ label: string; options: string[] }> = [];
      const vSelects = page.locator(
        ".v-dialog--active .v-select, [role='dialog'] .v-select"
      );
      const vSelectCount = await vSelects.count().catch(() => 0);
      for (let i = 0; i < Math.min(vSelectCount, 8); i++) {
        const vs = vSelects.nth(i);
        const label =
          (
            await vs
              .locator("label")
              .first()
              .textContent()
              .catch(() => "")
          )?.trim() || `select-${i}`;
        await vs.click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(450);
        const opts = await page
          .locator(
            ".menuable__content__active .v-list-item__title, .v-menu__content.menuable__content__active .v-list-item"
          )
          .allTextContents()
          .catch(() => []);
        vSelectMenus.push({
          label,
          options: opts
            .map((s) => s.replace(/\s+/g, " ").trim())
            .filter(Boolean)
            .slice(0, 40),
        });
        await page.keyboard.press("Escape").catch(() => undefined);
        await page.waitForTimeout(250);
      }
      addPaseModal.vSelectMenus = vSelectMenus;

      // STRICTLY CANCEL — DO NOT SUBMIT
      const cancelled = await clickFirstVisible(page, [
        '.v-dialog--active button:has-text("CANCELAR")',
        '.v-dialog--active button:has-text("Cancelar")',
        'button:has-text("CANCELAR")',
        'button:has-text("Cancelar")',
      ]);
      if (!cancelled) {
        await page.keyboard.press("Escape").catch(() => undefined);
      }
      await page.waitForTimeout(600);
    }

    report.addPaseModal = addPaseModal;

    // 2. Inspect loaded Vue SPA JS bundle(s) for exact API endpoints & payload formats (100% read-only)
    currentSection = "bundle-inspect";
    const bundleInspection = await page.evaluate(async () => {
      const keywords = [
        "base_datos/res",
        "base_datos/pas",
        "gestion_reservas",
        "insertar",
        "eliminar",
        "anular",
        "cancelar",
        "matriculas",
        "lismat",
        "id_tippas",
        "plaasi",
        "fechorini",
        "fechorfin",
        "id_estres",
      ];

      const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
      const scriptUrls: string[] = [];
      for (const e of entries) {
        if (
          (e.initiatorType === "script" || /\.js(\?|$)/i.test(e.name)) &&
          e.name.startsWith(window.location.origin) &&
          !scriptUrls.includes(e.name)
        ) {
          scriptUrls.push(e.name);
        }
      }
      for (const s of Array.from(document.querySelectorAll("script[src]"))) {
        const src = (s as HTMLScriptElement).src;
        if (src && src.startsWith(window.location.origin) && !scriptUrls.includes(src)) {
          scriptUrls.push(src);
        }
      }

      const bundleSummaries: Array<{
        url: string;
        size: number;
        matches: Record<string, string[]>;
      }> = [];

      for (const scriptUrl of scriptUrls.slice(0, 15)) {
        try {
          const resp = await fetch(scriptUrl);
          if (!resp.ok) continue;
          const code = await resp.text();
          const matches: Record<string, string[]> = {};
          for (const kw of keywords) {
            const snippets: string[] = [];
            let idx = 0;
            while (snippets.length < 6) {
              const found = code.indexOf(kw, idx);
              if (found === -1) break;
              const start = Math.max(0, found - 140);
              const end = Math.min(code.length, found + kw.length + 220);
              const snippet = code.slice(start, end).replace(/\s+/g, " ");
              if (!snippets.includes(snippet)) {
                snippets.push(snippet);
              }
              idx = found + kw.length;
            }
            if (snippets.length > 0) {
              matches[kw] = snippets;
            }
          }
          if (Object.keys(matches).length > 0) {
            bundleSummaries.push({
              url: scriptUrl,
              size: code.length,
              matches,
            });
          }
        } catch {
          // Ignore unreachable script
        }
      }

      return {
        scriptUrls,
        bundleSummaries,
      };
    });

    report.bundleInspection = bundleInspection;

    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    console.log(`Write-flow inspection report written to ${REPORT_PATH}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(
    "Write-flow inspection failed:",
    err instanceof Error ? err.message : err
  );
  process.exit(1);
});
