import http from "node:http";
import type { AddressInfo } from "node:net";

export interface SimPass {
  id: string;
  nombre: string;
  tipoDePase: string;
  estadoPresencia: "Presente" | "Indefinido";
  ultimoMovimiento: string;
  validez: string;
  numeroPlaza: string;
  matriculas: string[];
}

export interface SimReservation {
  localizador: string;
  titular: string;
  fechaInicio: string;
  fechaFin: string;
  plazaAsignada: string;
  matriculas: string[];
  observaciones: string;
  tab: "today" | "upcoming" | "expired";
}

export interface MockEquinsaPortalOptions {
  port?: number;
  totalSpots?: number;
  expectedUsername?: string;
  expectedPassword?: string;
}

function createSeedPasses(): SimPass[] {
  return [
    {
      id: "pass-1",
      nombre: "Ajinkya Chudiwal",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 08:42",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-04",
      matriculas: ["2706NCH"],
    },
    {
      id: "pass-2",
      nombre: "Jonas Hummel",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 09:05",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-05",
      matriculas: ["FSI727"],
    },
    {
      id: "pass-3",
      nombre: "José Antonio García Muñoz",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 09:15",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-06",
      matriculas: ["0626LTR"],
    },
    {
      id: "pass-4",
      nombre: "Christian Ramones",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      ultimoMovimiento: "30-11-2026 17:40",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-07",
      matriculas: ["5741NJM"],
    },
    {
      id: "pass-5",
      nombre: "Ronja Horns",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      ultimoMovimiento: "30-11-2026 18:10",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-08",
      matriculas: ["6950NJH"],
    },
    {
      id: "pass-6",
      nombre: "German Zambrana Ruiz",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      ultimoMovimiento: "29-11-2026 16:50",
      validez: "01-01-2026 - 31-12-2026",
      numeroPlaza: "PTA-09",
      matriculas: ["9711FYM"],
    },
  ];
}

function createSeedReservations(): SimReservation[] {
  const today = new Date().toISOString().slice(0, 10);
  return [
    {
      localizador: "REWE-1001",
      titular: "María López",
      fechaInicio: `${today}T00:00:00Z`,
      fechaFin: `${today}T23:59:59Z`,
      plazaAsignada: "PTA-10",
      matriculas: ["4821KLP"],
      observaciones: "Email: maria.lopez@partner.example | Visita REWE Digital",
      tab: "today",
    },
  ];
}

/**
 * Interactive Equinsa Parking v2024.11.14 HTML portal simulator.
 * Allows real Playwright browsers to log in, read Pases & Reservas,
 * create reservations via the Añadir reserva modal, and delete reservations.
 */
export class MockEquinsaPortal {
  private server: http.Server | null = null;
  private totalSpots: number;
  private passes: SimPass[] = createSeedPasses();
  private reservations: SimReservation[] = createSeedReservations();
  private nextSeq = 1002;
  private readonly expectedUsername?: string;
  private readonly expectedPassword?: string;
  private readonly activeTokens = new Set<string>();
  private url = "";

  constructor(options?: MockEquinsaPortalOptions) {
    this.totalSpots = options?.totalSpots ?? 23;
    this.expectedUsername = options?.expectedUsername;
    this.expectedPassword = options?.expectedPassword;
  }

  getUrl(): string {
    return this.url;
  }

  setTotalSpots(totalSpots: number): void {
    this.totalSpots = Math.max(0, totalSpots);
  }

  reset(): void {
    this.passes = createSeedPasses();
    this.reservations = createSeedReservations();
    this.nextSeq = 1002;
  }

  async start(port = 0): Promise<string> {
    if (this.server) return this.url;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve) => {
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });

    const address = this.server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server!.close((err) => (err ? reject(err) : resolve()));
    });
    this.server = null;
    this.url = "";
  }

  private isAuthed(req: http.IncomingMessage): boolean {
    const cookieHeader = req.headers.cookie ?? "";
    const match = cookieHeader.match(/equinsa_sim_session=([^;]+)/);
    return Boolean(match && this.activeTokens.has(match[1]));
  }

  private async readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf-8").trim();
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, unknown>;
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  }

  private getUsedCount(): number {
    const presentCount = this.passes.filter(
      (p) => p.estadoPresencia === "Presente"
    ).length;
    const todayResCount = this.reservations.filter((r) => r.tab === "today").length;
    return presentCount + todayResCount;
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const urlPath = (req.url ?? "/").split("?")[0];
    const method = req.method ?? "GET";

    if (method === "GET" && (urlPath === "/" || urlPath === "/app")) {
      const authed = this.isAuthed(req);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(authed ? this.renderAppHtml() : this.renderLoginHtml());
      return;
    }

    if (method === "POST" && urlPath === "/api/sim/login") {
      const body = await this.readJsonBody(req);
      const username = String(body.username ?? "").trim();
      const password = String(body.password ?? "");

      if (!username || !password) {
        this.sendJson(res, 401, { error: "Credenciales obligatorias" });
        return;
      }
      if (this.expectedUsername && username !== this.expectedUsername) {
        this.sendJson(res, 401, { error: "Usuario incorrecto" });
        return;
      }
      if (this.expectedPassword && password !== this.expectedPassword) {
        this.sendJson(res, 401, { error: "Contraseña incorrecta" });
        return;
      }

      const token = `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      this.activeTokens.add(token);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `equinsa_sim_session=${token}; Path=/; HttpOnly`,
      });
      res.end(JSON.stringify({ ok: true, username }));
      return;
    }

    if (method === "POST" && urlPath === "/api/sim/logout") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": "equinsa_sim_session=; Path=/; Max-Age=0",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (method === "POST" && urlPath === "/api/sim/set-capacity") {
      const body = await this.readJsonBody(req);
      const total = Number(body.totalSpots ?? 20);
      this.setTotalSpots(total);
      this.sendJson(res, 200, { totalSpots: this.totalSpots });
      return;
    }

    if (!this.isAuthed(req)) {
      this.sendJson(res, 401, { error: "Sesión expirada" });
      return;
    }

    if (method === "GET" && urlPath === "/api/sim/state") {
      this.sendJson(res, 200, {
        totalSpots: this.totalSpots,
        usedSpots: this.getUsedCount(),
        passes: this.passes,
        reservations: this.reservations,
      });
      return;
    }

    if (method === "POST" && urlPath === "/api/sim/reservations") {
      const body = await this.readJsonBody(req);
      if (this.getUsedCount() >= this.totalSpots) {
        this.sendJson(res, 409, {
          error: "Parking completo: no hay plazas disponibles para hoy",
        });
        return;
      }

      const titular = String(body.titular ?? "").trim();
      if (!titular) {
        this.sendJson(res, 400, { error: "Titular es obligatorio" });
        return;
      }

      const localizador = `REWE-${this.nextSeq++}`;
      const plazaAsignada =
        String(body.plazaAsignada ?? "").trim() || `PTA-${10 + (this.nextSeq % 10)}`;
      const matriculasRaw = String(body.matriculas ?? "").trim();
      const reservation: SimReservation = {
        localizador,
        titular,
        fechaInicio: String(body.fechaInicio ?? ""),
        fechaFin: String(body.fechaFin ?? ""),
        plazaAsignada,
        matriculas: matriculasRaw ? matriculasRaw.split(/[,;\s]+/).filter(Boolean) : [],
        observaciones: String(body.observaciones ?? ""),
        tab: "today",
      };
      this.reservations.push(reservation);
      this.sendJson(res, 201, { reservation });
      return;
    }

    const delMatch = urlPath.match(/^\/api\/sim\/reservations\/([^/]+)$/);
    if (method === "DELETE" && delMatch) {
      const loc = decodeURIComponent(delMatch[1]);
      const idx = this.reservations.findIndex((r) => r.localizador === loc);
      if (idx === -1) {
        this.sendJson(res, 404, { error: "Reserva no encontrada" });
        return;
      }
      this.reservations.splice(idx, 1);
      this.sendJson(res, 200, { ok: true });
      return;
    }

    this.sendJson(res, 404, { error: "Not found" });
  }

  private renderLoginHtml(): string {
    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>EQUINSA Parking - v2024.11.14 | Iniciar sesión</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f3f4f6; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .card { background: #fff; padding: 2rem; border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.08); width: 360px; }
    h1 { font-size: 1.25rem; margin: 0 0 .25rem; color: #111827; }
    p { color: #6b7280; font-size: .875rem; margin: 0 0 1.25rem; }
    label { display: block; font-size: .85rem; margin-bottom: .25rem; font-weight: 600; }
    input { width: 100%; box-sizing: border-box; padding: .55rem .75rem; margin-bottom: 1rem; border: 1px solid #d1d5db; border-radius: 6px; }
    button { width: 100%; padding: .65rem; background: #cc071e; color: #fff; border: 0; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .err { color: #b91c1c; font-size: .85rem; margin-top: .75rem; }
  </style>
</head>
<body>
  <main class="card">
    <h1>EQUINSA Parking - v2024.11.14</h1>
    <p>Tenant: REWE | Málaga TechPark PTA</p>
    <form id="login-form">
      <label for="username">Usuario</label>
      <input id="username" name="username" type="email" required placeholder="usuario@rewe-group.com" />
      <label for="password">Contraseña</label>
      <input id="password" name="password" type="password" required />
      <button type="submit">Entrar</button>
      <div id="login-error" class="err" role="alert"></div>
    </form>
  </main>
  <script>
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('username').value;
      const password = document.getElementById('password').value;
      const res = await fetch('/api/sim/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      if (res.ok) {
        window.location.href = '/';
      } else {
        const data = await res.json().catch(() => ({}));
        document.getElementById('login-error').textContent = data.error || 'Error de acceso';
      }
    });
  </script>
</body>
</html>`;
  }

  private renderAppHtml(): string {
    return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>EQUINSA Parking - v2024.11.14 | REWE PTA</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; background: #f8fafc; color: #0f172a; }
    header { background: #1e293b; color: #fff; padding: 1rem 1.5rem; display: flex; justify-content: space-between; align-items: center; }
    nav { display: flex; gap: .5rem; padding: .75rem 1.5rem; background: #e2e8f0; }
    nav button { padding: .5rem 1rem; border: 0; border-radius: 6px; cursor: pointer; background: #cbd5e1; font-weight: 600; }
    nav button.active { background: #cc071e; color: #fff; }
    main { padding: 1.5rem; }
    table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 4px rgba(0,0,0,.06); }
    th, td { text-align: left; padding: .65rem .75rem; border-bottom: 1px solid #e2e8f0; font-size: .875rem; }
    th { background: #f1f5f9; }
    .hidden { display: none !important; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; }
    .btn-primary { background: #cc071e; color: #fff; border: 0; padding: .55rem 1rem; border-radius: 6px; cursor: pointer; font-weight: 600; }
    .btn-danger { background: #ef4444; color: #fff; border: 0; padding: .35rem .65rem; border-radius: 4px; cursor: pointer; }
    .modal-backdrop { position: fixed; inset: 0; background: rgba(15,23,42,.5); display: grid; place-items: center; }
    .modal { background: #fff; padding: 1.5rem; border-radius: 10px; width: 420px; max-width: 92vw; }
    .modal label { display: block; font-size: .8rem; font-weight: 600; margin: .6rem 0 .2rem; }
    .modal input, .modal textarea { width: 100%; box-sizing: border-box; padding: .5rem; border: 1px solid #cbd5e1; border-radius: 6px; }
    .modal-error { color: #b91c1c; font-size: .85rem; margin-top: .5rem; }
  </style>
</head>
<body>
  <div id="equinsa-app" data-testid="equinsa-app">
    <header>
      <div><strong>EQUINSA Parking - v2024.11.14</strong> | REWE · Málaga TechPark PTA (I+D6 - PTA I+D6)</div>
      <div id="capacity-summary"></div>
    </header>
    <nav>
      <button type="button" data-tab="pases" class="active">Pases</button>
      <button type="button" data-tab="reservas">Reservas</button>
    </nav>
    <main>
      <section id="view-pases">
        <h2>Pases de empleados</h2>
        <table id="passes-table" data-testid="passes-table" data-view="pases">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Tipo de pase</th>
              <th>Estado presencia</th>
              <th>Último movimiento</th>
              <th>Validez</th>
              <th>Nº de plaza</th>
              <th>Matrícula(s)</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </section>

      <section id="view-reservas" class="hidden">
        <div class="toolbar">
          <div>
            <button type="button" data-subtab="today" class="btn-primary">PARA HOY</button>
            <button type="button" data-subtab="upcoming">PRÓXIMAS</button>
            <button type="button" data-subtab="expired">CADUCADAS</button>
          </div>
          <button type="button" data-testid="add-reservation-btn" class="btn-primary">Añadir reserva</button>
        </div>
        <table id="reservations-table" data-testid="reservations-table" data-view="reservas">
          <thead>
            <tr>
              <th>Localizador</th>
              <th>Titular</th>
              <th>Fecha inicio</th>
              <th>Fecha fin</th>
              <th>Plaza asignada</th>
              <th>Matrícula(s)</th>
              <th>Observaciones</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </section>
    </main>
  </div>

  <div id="reservation-modal-backdrop" class="modal-backdrop hidden">
    <div id="reservation-modal" data-testid="reservation-modal" class="modal" open>
      <h3>Añadir reserva</h3>
      <form id="reservation-form">
        <label for="field-titular">Titular</label>
        <input id="field-titular" name="titular" type="text" required />
        <label for="field-fecha-inicio">Fecha inicio</label>
        <input id="field-fecha-inicio" name="fechaInicio" type="text" required />
        <label for="field-fecha-fin">Fecha fin</label>
        <input id="field-fecha-fin" name="fechaFin" type="text" required />
        <label for="field-matriculas">Matrícula(s)</label>
        <input id="field-matriculas" name="matriculas" type="text" />
        <label for="field-plaza">Plaza asignada</label>
        <input id="field-plaza" name="plazaAsignada" type="text" />
        <label for="field-observaciones">Observaciones</label>
        <textarea id="field-observaciones" name="observaciones" rows="2"></textarea>
        <div data-testid="modal-error" class="modal-error" role="alert"></div>
        <div style="display:flex; gap:.5rem; justify-content:flex-end; margin-top:1rem;">
          <button type="button" id="close-modal-btn">Cancelar</button>
          <button type="submit" data-testid="submit-reservation-btn" class="btn-primary">Guardar reserva</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    let currentTab = 'pases';
    let currentSubtab = 'today';

    async function loadState() {
      const res = await fetch('/api/sim/state');
      if (res.status === 401) { window.location.reload(); return; }
      const state = await res.json();
      document.getElementById('capacity-summary').textContent =
        'Plazas totales: ' + state.totalSpots + ' | Ocupadas/Reservadas: ' + state.usedSpots;

      const pBody = document.querySelector('#passes-table tbody');
      pBody.innerHTML = state.passes.map((p) => \`
        <tr>
          <td>\${p.nombre}</td>
          <td>\${p.tipoDePase}</td>
          <td>\${p.estadoPresencia}</td>
          <td>\${p.ultimoMovimiento}</td>
          <td>\${p.validez}</td>
          <td>\${p.numeroPlaza}</td>
          <td>\${(p.matriculas || []).join(', ')}</td>
        </tr>\`).join('');

      const rBody = document.querySelector('#reservations-table tbody');
      const filtered = state.reservations.filter((r) => r.tab === currentSubtab);
      rBody.innerHTML = filtered.map((r) => \`
        <tr data-localizador="\${r.localizador}">
          <td>\${r.localizador}</td>
          <td>\${r.titular}</td>
          <td>\${r.fechaInicio}</td>
          <td>\${r.fechaFin}</td>
          <td>\${r.plazaAsignada}</td>
          <td>\${(r.matriculas || []).join(', ')}</td>
          <td>\${r.observaciones}</td>
          <td><button type="button" class="btn-danger" data-action="delete-reservation" data-id="\${r.localizador}">Eliminar</button></td>
        </tr>\`).join('');

      rBody.querySelectorAll('[data-action="delete-reservation"]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          await fetch('/api/sim/reservations/' + encodeURIComponent(id), { method: 'DELETE' });
          await loadState();
        });
      });
    }

    document.querySelectorAll('nav button[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentTab = btn.getAttribute('data-tab');
        document.querySelectorAll('nav button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('view-pases').classList.toggle('hidden', currentTab !== 'pases');
        document.getElementById('view-reservas').classList.toggle('hidden', currentTab !== 'reservas');
      });
    });

    document.querySelectorAll('[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentSubtab = btn.getAttribute('data-subtab');
        loadState();
      });
    });

    const backdrop = document.getElementById('reservation-modal-backdrop');
    document.querySelector('[data-testid="add-reservation-btn"]').addEventListener('click', () => {
      document.querySelector('[data-testid="modal-error"]').textContent = '';
      document.getElementById('reservation-form').reset();
      backdrop.classList.remove('hidden');
    });

    document.getElementById('close-modal-btn').addEventListener('click', () => {
      backdrop.classList.add('hidden');
    });

    document.getElementById('reservation-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.querySelector('[data-testid="modal-error"]');
      errBox.textContent = '';
      const payload = {
        titular: document.getElementById('field-titular').value,
        fechaInicio: document.getElementById('field-fecha-inicio').value,
        fechaFin: document.getElementById('field-fecha-fin').value,
        matriculas: document.getElementById('field-matriculas').value,
        plazaAsignada: document.getElementById('field-plaza').value,
        observaciones: document.getElementById('field-observaciones').value
      };
      const res = await fetch('/api/sim/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        errBox.textContent = data.error || 'Error al guardar la reserva';
        return;
      }
      backdrop.classList.add('hidden');
      await loadState();
    });

    loadState();
  </script>
</body>
</html>`;
  }
}
