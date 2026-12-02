import fs from "node:fs";
import { ApiError } from "../types.js";
import { MALAGA_EQUINSA_SITE } from "./malagaEquinsa.js";
import type { PublicSiteInfo, SiteProfile } from "./types.js";

export class SiteRegistry {
  private readonly sites = new Map<string, SiteProfile>();
  private readonly defaultSiteId: string;

  constructor(options?: {
    defaultSiteId?: string;
    sitesConfigPath?: string;
    portalUrlOverride?: string;
    extraSites?: SiteProfile[];
  }) {
    const defaultSite: SiteProfile = {
      ...MALAGA_EQUINSA_SITE,
      selectors: { ...MALAGA_EQUINSA_SITE.selectors },
      portalUrl: options?.portalUrlOverride || MALAGA_EQUINSA_SITE.portalUrl,
    };
    this.sites.set(defaultSite.id, defaultSite);

    if (options?.sitesConfigPath) {
      this.loadFromJsonFile(options.sitesConfigPath);
    }

    if (options?.extraSites) {
      for (const site of options.extraSites) {
        this.registerSite(site);
      }
    }

    const requestedDefault = options?.defaultSiteId?.trim() || "malaga-equinsa";
    this.defaultSiteId = this.sites.has(requestedDefault)
      ? requestedDefault
      : "malaga-equinsa";
  }

  private loadFromJsonFile(configPath: string): void {
    if (!fs.existsSync(configPath)) {
      return;
    }

    const raw = fs.readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw) as SiteProfile[] | { sites?: SiteProfile[] };
    const entries = Array.isArray(parsed) ? parsed : parsed.sites ?? [];

    for (const entry of entries) {
      if (entry && typeof entry.id === "string" && entry.id.trim().length > 0) {
        this.registerSite(entry);
      }
    }
  }

  registerSite(site: SiteProfile): void {
    const existing = this.sites.get(site.id);
    this.sites.set(site.id, {
      ...existing,
      ...site,
      floors: site.floors?.length ? site.floors : existing?.floors ?? [-1],
      slotPrefix: site.slotPrefix || existing?.slotPrefix || "P-",
      totalSlots:
        typeof site.totalSlots === "number" && site.totalSlots > 0
          ? site.totalSlots
          : existing?.totalSlots ?? 20,
      selectors: {
        ...(existing?.selectors ?? {}),
        ...(site.selectors ?? {}),
      },
    });
  }

  getDefaultSiteId(): string {
    return this.defaultSiteId;
  }

  getSite(siteId?: string): SiteProfile {
    const targetId = siteId?.trim() || this.defaultSiteId;
    const site = this.sites.get(targetId);
    if (!site) {
      throw new ApiError(
        404,
        "SITE_NOT_FOUND",
        `Unknown parking site '${targetId}'. Available sites: ${Array.from(
          this.sites.keys()
        ).join(", ")}`
      );
    }
    return site;
  }

  listSites(): PublicSiteInfo[] {
    return Array.from(this.sites.values()).map((site) => ({
      id: site.id,
      name: site.name,
      location: site.location,
      tenant: site.tenant,
      passType: site.passType,
      portalType: site.portalType,
      totalSlots: site.totalSlots,
      slotPrefix: site.slotPrefix,
      floors: site.floors,
      isDefault: site.id === this.defaultSiteId,
    }));
  }
}
