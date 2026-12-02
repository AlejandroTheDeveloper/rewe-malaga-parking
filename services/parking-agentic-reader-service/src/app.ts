import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import yaml from "js-yaml";
import type { ParkingReaderProvider } from "./providers/types.js";
import type { SiteRegistry } from "./sites/registry.js";
import {
  ApiError,
  type CreateReservationRequest,
  type ReservationTabFilter,
  type SlotStatus,
  type SlotType,
} from "./types.js";

const VALID_SLOT_STATUSES = new Set<SlotStatus>([
  "available",
  "occupied",
  "reserved",
  "maintenance",
]);

const VALID_VEHICLE_TYPES = new Set<SlotType>([
  "standard",
  "electric",
  "disabled",
]);

const VALID_RESERVATION_TABS = new Set<ReservationTabFilter>([
  "today",
  "upcoming",
  "expired",
  "all",
]);

function loadOpenApiSpec(customPath?: string): Record<string, unknown> {
  const candidates = [
    customPath,
    path.resolve(process.cwd(), "openapi.yaml"),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../openapi.yaml"),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const content = fs.readFileSync(candidate, "utf-8");
      const parsed = yaml.load(content);
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, unknown>;
      }
    }
  }

  return {
    openapi: "3.0.3",
    info: { title: "REWE Parking Agentic Reader Service", version: "1.0.0" },
  };
}

function validateCreateReservation(body: unknown): CreateReservationRequest {
  if (!body || typeof body !== "object") {
    throw new ApiError(400, "INVALID_REQUEST", "JSON body is required");
  }
  const b = body as Record<string, unknown>;

  const guestName = typeof b.guestName === "string" ? b.guestName.trim() : "";
  const guestEmail = typeof b.guestEmail === "string" ? b.guestEmail.trim() : "";
  const startTime = typeof b.startTime === "string" ? b.startTime.trim() : "";
  const endTime = typeof b.endTime === "string" ? b.endTime.trim() : "";

  if (!guestName) {
    throw new ApiError(400, "INVALID_GUEST_NAME", "guestName is required");
  }
  if (!guestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
    throw new ApiError(400, "INVALID_GUEST_EMAIL", "Valid guestEmail is required");
  }
  if (!startTime || Number.isNaN(Date.parse(startTime))) {
    throw new ApiError(400, "INVALID_START_TIME", "Valid ISO8601 startTime is required");
  }
  if (!endTime || Number.isNaN(Date.parse(endTime))) {
    throw new ApiError(400, "INVALID_END_TIME", "Valid ISO8601 endTime is required");
  }
  if (Date.parse(endTime) <= Date.parse(startTime)) {
    throw new ApiError(400, "INVALID_TIME_WINDOW", "endTime must be after startTime");
  }

  const licensePlate =
    typeof b.licensePlate === "string" && b.licensePlate.trim()
      ? b.licensePlate.trim().toUpperCase()
      : undefined;
  let vehicleType: SlotType | undefined;
  if (b.vehicleType !== undefined && b.vehicleType !== null && b.vehicleType !== "") {
    if (
      typeof b.vehicleType !== "string" ||
      !VALID_VEHICLE_TYPES.has(b.vehicleType.trim().toLowerCase() as SlotType)
    ) {
      throw new ApiError(
        400,
        "INVALID_VEHICLE_TYPE",
        `Invalid vehicleType '${String(b.vehicleType)}'. Expected one of: standard, electric, disabled`
      );
    }
    vehicleType = b.vehicleType.trim().toLowerCase() as SlotType;
  }
  const requestedBy =
    typeof b.requestedBy === "string" && b.requestedBy.trim()
      ? b.requestedBy.trim()
      : undefined;
  const notes =
    typeof b.notes === "string" && b.notes.trim() ? b.notes.trim() : undefined;

  return {
    guestName,
    guestEmail,
    ...(licensePlate ? { licensePlate } : {}),
    ...(vehicleType ? { vehicleType } : {}),
    startTime,
    endTime,
    ...(requestedBy ? { requestedBy } : {}),
    ...(notes ? { notes } : {}),
  };
}

export interface CreateAppOptions {
  provider: ParkingReaderProvider;
  siteRegistry: SiteRegistry;
  openApiPath?: string;
  apiKey?: string;
}

function safeKeyEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf-8");
  const bufB = Buffer.from(b, "utf-8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createApp(options: CreateAppOptions): express.Express {
  const { provider, siteRegistry } = options;
  const openApiSpec = loadOpenApiSpec(options.openApiPath);
  const configuredApiKey = (options.apiKey ?? process.env.READER_API_KEY ?? "").trim();

  const app = express();
  app.set("trust proxy", 1);
  app.use(cors());
  app.use(express.json({ limit: "256kb" }));

  const getSiteFromQuery = (req: Request) => {
    const siteParam =
      typeof req.query.site === "string" ? req.query.site : undefined;
    return siteRegistry.getSite(siteParam);
  };

  // Basic hardening headers
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.get("/api/v1/health", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      authRequired: Boolean(configuredApiKey),
      timestamp: new Date().toISOString(),
    });
  });

  // Require internal API key on all other /api/v1 endpoints when configured
  app.use("/api/v1", (req: Request, _res: Response, next: NextFunction) => {
    if (!configuredApiKey) return next();
    const provided = req.get("x-api-key")?.trim() ?? "";
    if (!provided || !safeKeyEqual(provided, configuredApiKey)) {
      return next(new ApiError(401, "UNAUTHORIZED", "Valid X-API-Key header is required"));
    }
    return next();
  });

  app.get("/api/v1/openapi.json", (_req: Request, res: Response) => {
    res.status(200).json(openApiSpec);
  });

  app.get("/api/v1/sites", (_req: Request, res: Response) => {
    res.status(200).json({
      defaultSiteId: siteRegistry.getDefaultSiteId(),
      sites: siteRegistry.listSites(),
    });
  });

  app.get(
    "/api/v1/parking/status",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const refresh = req.query.refresh === "true";
        const status = await provider.getStatus(site, { refresh });
        res.status(200).json(status);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/v1/parking/stats",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const refresh = req.query.refresh === "true";
        const stats = await provider.getStats(site, { refresh });
        res.status(200).json(stats);
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/v1/parking/refresh",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const status = await provider.refresh(site);
        res.status(200).json(status);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/v1/parking/slots",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const refresh = req.query.refresh === "true";
        const rawStatus =
          typeof req.query.status === "string" ? req.query.status.trim() : undefined;

        if (rawStatus && !VALID_SLOT_STATUSES.has(rawStatus as SlotStatus)) {
          throw new ApiError(
            400,
            "INVALID_SLOT_STATUS",
            `Invalid status '${rawStatus}'. Expected one of: available, occupied, reserved, maintenance`
          );
        }

        const slots = await provider.getSlots(site, {
          refresh,
          status: rawStatus as SlotStatus | undefined,
        });
        res.status(200).json(slots);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/v1/parking/passes",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const refresh = req.query.refresh === "true";
        const query = typeof req.query.q === "string" ? req.query.q : undefined;
        const passes = await provider.getPasses(site, { refresh, query });
        res.status(200).json({ passes });
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/v1/parking/reservations",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const refresh = req.query.refresh === "true";
        const rawTab =
          typeof req.query.tab === "string" ? req.query.tab.trim() : undefined;

        if (
          rawTab &&
          !VALID_RESERVATION_TABS.has(rawTab as ReservationTabFilter)
        ) {
          throw new ApiError(
            400,
            "INVALID_RESERVATION_TAB",
            `Invalid tab '${rawTab}'. Expected one of: today, upcoming, expired, all`
          );
        }

        const query = typeof req.query.q === "string" ? req.query.q : undefined;
        const reservations = await provider.getDetailedReservations(site, {
          refresh,
          tab: rawTab as ReservationTabFilter | undefined,
          query,
        });
        res.status(200).json({ reservations });
      } catch (err) {
        next(err);
      }
    }
  );

  app.post(
    "/api/v1/parking/reservations",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const input = validateCreateReservation(req.body);
        const reservation = await provider.createReservation(site, input);
        res.status(201).json(reservation);
      } catch (err) {
        next(err);
      }
    }
  );

  app.get(
    "/api/v1/parking/reservations/:id",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const reservation = await provider.getReservation(site, req.params.id);
        if (!reservation) {
          throw new ApiError(
            404,
            "RESERVATION_NOT_FOUND",
            `Reservation '${req.params.id}' was not found`
          );
        }
        res.status(200).json(reservation);
      } catch (err) {
        next(err);
      }
    }
  );

  app.delete(
    "/api/v1/parking/reservations/:id",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const site = getSiteFromQuery(req);
        const reservation = await provider.cancelReservation(site, req.params.id);
        if (!reservation) {
          throw new ApiError(
            404,
            "RESERVATION_NOT_FOUND",
            `Reservation '${req.params.id}' was not found`
          );
        }
        res.status(200).json({
          status: "cancelled",
          reservation,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error: "NOT_FOUND",
      code: "NOT_FOUND",
      message: "Endpoint not found",
    });
  });

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (err instanceof ApiError) {
        res.status(err.statusCode).json({
          error: err.code,
          code: err.code,
          message: err.message,
        });
        return;
      }

      const message =
        err instanceof Error ? err.message : "Unexpected internal server error";
      res.status(500).json({
        error: "INTERNAL_ERROR",
        code: "INTERNAL_ERROR",
        message,
      });
    }
  );

  return app;
}
