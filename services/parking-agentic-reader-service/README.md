# parking-agentic-reader-service

Internal Node.js + TypeScript + Express + Playwright-core microservice acting as an agentic browser reader across REWE parking portals (starting with Equinsa Parking at Málaga TechPark PTA and extensible via site configuration).

## Architecture

- **OpenAPI 3.0.3 REST API** (`openapi.yaml`, served as JSON at `GET /api/v1/openapi.json`) on `PORT=4001`
- **Multi-Location Site Registry (`src/sites/`)**: Built-in `malaga-equinsa` profile plus JSON-configurable REWE office sites via `SITES_CONFIG_PATH`, selectable via `PARKING_SITE_ID` or `?site=<siteId>`
- **Agentic Browser Reader (`src/agent/`)**:
  - `BrowserManager`: `playwright-core` headless Chrome/Chromium lifecycle, login + session reuse, and an async `Mutex` serializing mutating reservation writes
  - `EquinsaReader`: deterministic scraping of Equinsa `Pases` (`Presente`/`Indefinido`, `Nº de plaza`, `Matrícula(s)`) and `Reservas -> PARA HOY` (`Localizador`, `Plaza asignada`), plus modal booking and cancellation
  - `AgenticExtractor`: compact sanitized DOM snapshot extractor with Gemini REST API (`gemini-2.5-flash`) structured JSON fallback when `GEMINI_API_KEY` is configured and deterministic heuristic table/text extraction when absent
  - `TtlCache`: configurable `CACHE_TTL_MS` (default `15000` ms), bypassed via `?refresh=true` or `POST /api/v1/parking/refresh`
- **Built-in Equinsa HTML Simulator (`src/simulator/mockEquinsaPortal.ts`)**: Interactive HTML replica of Equinsa Parking (`READER_MODE=simulator`) so the real Playwright browser executes login, scraping, modal reservation, and cancellation end-to-end

## Quick Start

```bash
npm install
npm run build
npm test
```

Run in different modes:

```bash
# In-memory mock mode (default)
READER_MODE=mock npm run dev

# Real Playwright browser against the built-in Equinsa HTML simulator
READER_MODE=simulator npm run dev

# Live portal mode
READER_MODE=live PORTAL_URL=https://... PORTAL_USERNAME=... PORTAL_PASSWORD=... npm start
```

## Endpoints

- `GET /api/v1/health`
- `GET /api/v1/sites`
- `GET /api/v1/openapi.json`
- `GET /api/v1/parking/status?site=malaga-equinsa&refresh=true`
- `POST /api/v1/parking/refresh`
- `GET /api/v1/parking/slots?status=available|occupied|reserved|maintenance`
- `POST /api/v1/parking/reservations`
- `GET /api/v1/parking/reservations/:id`
- `DELETE /api/v1/parking/reservations/:id`

## Cloud Run Deployment

```bash
docker build -t parking-agentic-reader-service .
docker run -p 4001:4001 -e READER_MODE=simulator parking-agentic-reader-service
```
