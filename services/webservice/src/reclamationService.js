const crypto = require('node:crypto');
const express = require('express');
const { AUDIT_EVENTS } = require('./auditService');

const EQUINSA_AUTO_EXPIRY_MINUTES = 120;
const EXPIRING_SOON_THRESHOLD_MINUTES = 90;
const PEAK_CUTOFF_HOUR_CET = 10;
const NUDGE_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function cleanSecretValue(val) {
  const s = String(val || '').trim();
  return !s || s.startsWith('REPLACE_WITH_') ? '' : s;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf-8');
}

function safeStringEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf-8');
  const bufB = Buffer.from(String(b), 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getMadridHour(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Madrid',
      hour: 'numeric',
      hour12: false,
    }).formatToParts(date);
    const hourPart = parts.find((p) => p.type === 'hour');
    const parsed = Number(hourPart?.value);
    return Number.isFinite(parsed) ? parsed : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

function getMadridDateString(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Madrid',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().split('T')[0];
  }
}

function normalizeCandidateId(kind, id) {
  const raw = String(id || '').trim();
  if (raw.startsWith('res:') || raw.startsWith('pass:')) return raw;
  return `${kind === 'pass' ? 'pass' : 'res'}:${raw}`;
}

function extractRawId(candidateId, kind) {
  const str = String(candidateId || '').trim();
  if (str.startsWith('res:')) return { kind: 'reservation', rawId: str.slice(4) };
  if (str.startsWith('pass:')) return { kind: 'pass', rawId: str.slice(5) };
  return { kind: kind === 'pass' ? 'pass' : 'reservation', rawId: str };
}

class ReclamationManager {
  constructor(deps = {}) {
    this.deps = deps;
    this.hmacSecret =
      cleanSecretValue(process.env.RECLAMATION_SECRET) ||
      cleanSecretValue(process.env.SESSION_SECRET) ||
      crypto.randomBytes(32).toString('hex');

    this.pendingNudges = new Map(); // jti -> nudge record
    this.activeNudgeByCandidate = new Map(); // candidateId -> jti
    this.keptCandidates = new Map(); // candidateId -> { keptAt, ownerName, slotCode }
    this.releasedCandidates = new Set(); // candidateId & rawId

    this.metrics = {
      reclaimedCount: 0,
      keptCount: 0,
      nudgedCount: 0,
    };
  }

  signConsentToken(payload) {
    const encoded = base64UrlEncode(JSON.stringify(payload));
    const sig = base64UrlEncode(
      crypto.createHmac('sha256', this.hmacSecret).update(encoded).digest()
    );
    return `${encoded}.${sig}`;
  }

  verifyConsentToken(token) {
    if (!token || typeof token !== 'string') {
      return { valid: false, reason: 'Missing consent token' };
    }
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) {
      return { valid: false, reason: 'Malformed consent token' };
    }
    const encoded = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    if (!encoded || !sig) {
      return { valid: false, reason: 'Malformed consent token' };
    }

    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', this.hmacSecret).update(encoded).digest()
    );
    if (!safeStringEqual(sig, expectedSig)) {
      return { valid: false, reason: 'Invalid consent token signature' };
    }

    let payload;
    try {
      payload = JSON.parse(base64UrlDecode(encoded));
    } catch {
      return { valid: false, reason: 'Unreadable consent token payload' };
    }

    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return { valid: false, reason: 'Consent token has expired' };
    }

    const record = this.pendingNudges.get(payload.jti);
    if (!record) {
      return { valid: false, reason: 'Consent token is no longer active' };
    }
    if (record.used) {
      return { valid: false, reason: 'Consent token has already been used', alreadyUsed: true };
    }

    return { valid: true, payload, record };
  }

  async detectCandidates(options = {}) {
    const includeDemoCandidate = options.includeDemoCandidate === true;
    const nowMs = Date.now();
    const nowDate = new Date(nowMs);
    const madridHour = getMadridHour(nowDate);
    const todayMadrid = getMadridDateString(nowDate);
    const todayUtc = nowDate.toISOString().split('T')[0];

    const [reservations, passes] = await Promise.all([
      typeof this.deps.getReservations === 'function'
        ? Promise.resolve(this.deps.getReservations()).catch(() => [])
        : Promise.resolve([]),
      typeof this.deps.getPasses === 'function'
        ? Promise.resolve(this.deps.getPasses()).catch(() => [])
        : Promise.resolve([]),
    ]);

    const candidates = [];

    for (const res of Array.isArray(reservations) ? reservations : []) {
      if (!res || !res.id) continue;
      if (res.fechaUso !== null && res.fechaUso !== undefined && res.fechaUso !== '') continue;
      if (res.status && res.status !== 'active') continue;

      const candidateId = normalizeCandidateId('reservation', res.id);
      if (this.releasedCandidates.has(candidateId) || this.releasedCandidates.has(res.id)) {
        continue;
      }

      const startStr = String(res.fechaInicio || '');
      const startMs = Date.parse(startStr);
      const isToday =
        res.status === 'active' ||
        startStr.startsWith(todayUtc) ||
        startStr.startsWith(todayMadrid);
      if (!isToday) continue;

      const elapsedMinutes = Number.isFinite(startMs)
        ? Math.max(0, Math.round((nowMs - startMs) / 60000))
        : 0;
      const minutesToEquinsaExpiry = Math.max(0, EQUINSA_AUTO_EXPIRY_MINUTES - elapsedMinutes);

      const keptInfo = this.keptCandidates.get(candidateId);
      let status;
      let reason;
      if (keptInfo) {
        status = 'KEPT';
        reason = 'Owner confirmed keeping reservation';
      } else if (elapsedMinutes >= EXPIRING_SOON_THRESHOLD_MINUTES) {
        status = 'EXPIRING_SOON';
        reason = `Unused for ${elapsedMinutes}m — approaching Equinsa ${EQUINSA_AUTO_EXPIRY_MINUTES}m auto-expiry (id_estres=4)`;
      } else {
        status = 'MONITORED';
        reason = `Active unused reservation (${minutesToEquinsaExpiry}m left before Equinsa ${EQUINSA_AUTO_EXPIRY_MINUTES}m expiry)`;
      }

      const activeJti = this.activeNudgeByCandidate.get(candidateId);
      const activeNudge = activeJti ? this.pendingNudges.get(activeJti) : null;

      candidates.push({
        candidateId,
        id: res.id,
        kind: 'reservation',
        label: res.localizador || res.id,
        ownerName: res.titular || 'Visitor',
        slotCode: res.plazaAsignada || 'PB-VIS',
        plates: Array.isArray(res.matriculas) ? res.matriculas : [],
        startTime: res.fechaInicio || null,
        elapsedMinutes,
        minutesToEquinsaExpiry,
        equinsaIdEstresTarget: 4,
        status,
        reason,
        pendingNudge:
          activeNudge && !activeNudge.used
            ? {
                token: activeNudge.token,
                sentAt: activeNudge.sentAt,
                respondUrl: activeNudge.respondUrl,
              }
            : null,
      });
    }

    for (const pass of Array.isArray(passes) ? passes : []) {
      if (!pass || !pass.id) continue;
      if (pass.estadoPresencia !== 'Indefinido') continue;

      const candidateId = normalizeCandidateId('pass', pass.id);
      if (this.releasedCandidates.has(candidateId) || this.releasedCandidates.has(pass.id)) {
        continue;
      }

      const afterPeakCutoff = madridHour >= PEAK_CUTOFF_HOUR_CET || includeDemoCandidate;
      if (!afterPeakCutoff) continue;

      const keptInfo = this.keptCandidates.get(candidateId);
      const status = keptInfo ? 'KEPT' : 'FIXED_PASS_IDLE';
      const reason = keptInfo
        ? 'Owner confirmed keeping fixed spot for today'
        : `Fixed employee pass still Indefinido after ${PEAK_CUTOFF_HOUR_CET}:00 CET peak cutoff`;

      const activeJti = this.activeNudgeByCandidate.get(candidateId);
      const activeNudge = activeJti ? this.pendingNudges.get(activeJti) : null;

      candidates.push({
        candidateId,
        id: pass.id,
        kind: 'pass',
        label: pass.tipoDePase || 'Aparcamiento REWE PTA',
        ownerName: pass.nombre || 'Employee',
        slotCode: pass.numeroPlaza || 'PA-FIXED',
        plates: Array.isArray(pass.matriculas) ? pass.matriculas : [],
        startTime: null,
        elapsedMinutes: null,
        minutesToEquinsaExpiry: null,
        equinsaIdEstresTarget: null,
        status,
        reason,
        pendingNudge:
          activeNudge && !activeNudge.used
            ? {
                token: activeNudge.token,
                sentAt: activeNudge.sentAt,
                respondUrl: activeNudge.respondUrl,
              }
            : null,
      });
    }

    const priority = { EXPIRING_SOON: 0, FIXED_PASS_IDLE: 1, MONITORED: 2, KEPT: 3 };
    candidates.sort((a, b) => (priority[a.status] ?? 9) - (priority[b.status] ?? 9));

    return candidates;
  }

  async buildMetrics(candidates) {
    let totalSpots = 20;
    try {
      if (typeof this.deps.fetchCurrentStatus === 'function') {
        const status = await this.deps.fetchCurrentStatus(false);
        if (status && typeof status.totalSpots === 'number' && status.totalSpots > 0) {
          totalSpots = status.totalSpots;
        }
      }
    } catch {
      // Default to 20 spots if status fetch is unavailable
    }

    const activeCandidates = candidates.filter((c) => c.status !== 'KEPT');
    const estimatedCapacityLiftPct =
      totalSpots > 0 && this.metrics.reclaimedCount > 0
        ? Math.round((this.metrics.reclaimedCount / totalSpots) * 100)
        : 0;

    return {
      reclaimedCount: this.metrics.reclaimedCount,
      keptCount: this.metrics.keptCount,
      nudgedCount: this.metrics.nudgedCount,
      activeCandidatesCount: activeCandidates.length,
      estimatedCapacityLiftPct,
    };
  }

  buildConsentAdaptiveCard({ candidateId, kind, label, ownerName, slotCode, respondUrl }) {
    const title = `REWE ParkingTA · Spot Consent Check (${slotCode})`;
    const subtitle =
      kind === 'pass'
        ? `Hi ${ownerName}, your fixed pass (${label}) has not entered Málaga PTA today. Do you still need spot ${slotCode}?`
        : `Hi ${ownerName}, reservation ${label} for spot ${slotCode} is approaching the Equinsa 120m no-show expiry (id_estres=4). Do you still need it?`;

    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [
              {
                type: 'TextBlock',
                text: title,
                weight: 'Bolder',
                size: 'Medium',
                color: 'attention',
                wrap: true,
              },
              {
                type: 'TextBlock',
                text: subtitle,
                wrap: true,
                spacing: 'Small',
              },
              {
                type: 'FactSet',
                facts: [
                  { title: 'Owner', value: ownerName },
                  { title: 'Slot', value: slotCode },
                  { title: 'Reference', value: label },
                  { title: 'Guardrail', value: 'No unilateral revocation — owner consent required' },
                ],
              },
            ],
            actions: [
              {
                type: 'Action.Submit',
                title: 'Release Spot for Colleagues',
                style: 'positive',
                data: { action: 'release', candidateId, respondUrl },
              },
              {
                type: 'Action.Submit',
                title: 'Keep My Spot',
                data: { action: 'keep', candidateId, respondUrl },
              },
            ],
          },
        },
      ],
    };
  }

  async dispatchTeamsCard(adaptiveCard, summaryTitle, slotCode) {
    const notificationService = this.deps.notificationService;
    const loaded = typeof notificationService?.load === 'function' ? notificationService.load() : null;
    const webhookUrl = loaded?.config?.teams?.webhookUrl?.trim() || '';
    const timestamp = new Date().toISOString();
    const id = `notif-${crypto.randomBytes(5).toString('hex')}`;

    let result;
    if (!webhookUrl) {
      result = {
        id,
        timestamp,
        event: 'reclamation_consent_nudge',
        channel: 'teams',
        status: 'dry-run',
        summary: `${summaryTitle} (dry-run: Teams webhook not configured)`,
        details: JSON.stringify(adaptiveCard).slice(0, 500),
      };
    } else {
      try {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(adaptiveCard),
        });
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          result = {
            id,
            timestamp,
            event: 'reclamation_consent_nudge',
            channel: 'teams',
            status: 'failed',
            summary: `${summaryTitle} (HTTP ${res.status})`,
            details: bodyText.slice(0, 300) || `Teams webhook returned ${res.status}`,
          };
        } else {
          result = {
            id,
            timestamp,
            event: 'reclamation_consent_nudge',
            channel: 'teams',
            status: 'sent',
            summary: summaryTitle,
            details: `Delivered Adaptive Card for slot ${slotCode} (HTTP ${res.status})`,
          };
        }
      } catch (err) {
        result = {
          id,
          timestamp,
          event: 'reclamation_consent_nudge',
          channel: 'teams',
          status: 'failed',
          summary: `${summaryTitle} (network error)`,
          details: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (typeof notificationService?.appendHistory === 'function') {
      notificationService.appendHistory([result]);
    }

    if (result.status === 'sent' && typeof this.deps.auditService?.log === 'function') {
      this.deps.auditService.log(
        AUDIT_EVENTS.TEAMS_ALERT_DISPATCHED,
        {
          channel: 'teams',
          event: 'reclamation_consent_nudge',
          slotCode,
          status: result.status,
          summary: result.summary,
        },
        { actor: 'reclamation-shield', route: '/api/reclamation/nudge' }
      );
    }

    return result;
  }

  async sendConsentNudge(input, reqMeta = {}) {
    const { kind, rawId } = extractRawId(input.candidateId, input.kind);
    const candidateId = normalizeCandidateId(kind, rawId);
    const label = String(input.label || rawId);
    const ownerName = String(input.ownerName || 'Spot Owner');
    const slotCode = String(input.slotCode || 'PB-VIS');

    const jti = crypto.randomBytes(12).toString('hex');
    const payload = {
      jti,
      candidateId,
      rawId,
      kind,
      label,
      ownerName,
      slotCode,
      iat: Date.now(),
      exp: Date.now() + NUDGE_TOKEN_TTL_MS,
    };
    const token = this.signConsentToken(payload);

    const baseUrl = reqMeta.baseUrl || '';
    const respondPath = `/api/reclamation/respond/${encodeURIComponent(token)}`;
    const respondUrl = baseUrl ? `${baseUrl}${respondPath}` : respondPath;

    const adaptiveCard = this.buildConsentAdaptiveCard({
      candidateId,
      kind,
      label,
      ownerName,
      slotCode,
      respondUrl,
    });

    const delivery = await this.dispatchTeamsCard(
      adaptiveCard,
      `Consent Nudge: ${ownerName} (${slotCode})`,
      slotCode
    );

    const sentAt = new Date().toISOString();
    const record = {
      jti,
      token,
      candidateId,
      rawId,
      kind,
      label,
      ownerName,
      slotCode,
      sentAt,
      respondUrl,
      used: false,
      deliveryStatus: delivery.status,
    };

    this.pendingNudges.set(jti, record);
    this.activeNudgeByCandidate.set(candidateId, jti);
    this.metrics.nudgedCount += 1;

    if (typeof this.deps.auditService?.log === 'function') {
      this.deps.auditService.log(
        AUDIT_EVENTS.RECLAMATION_NUDGE_SENT,
        {
          candidateId,
          kind,
          label,
          slotCode,
          ownerName,
          deliveryStatus: delivery.status,
          guardrail: 'NO_UNILATERAL_REVOCATION',
        },
        {
          actor: reqMeta.actor || 'admin',
          role: reqMeta.role || 'admin',
          route: reqMeta.route || '/api/reclamation/nudge',
        }
      );
    }

    return {
      token,
      candidateId,
      slotCode,
      adaptiveCard,
      respondUrl,
      deliveryStatus: delivery.status,
      sentAt,
    };
  }
}

function createReclamationRouter(deps = {}) {
  const manager = new ReclamationManager(deps);
  const router = express.Router();

  const adminGuard =
    typeof deps.requireAdmin === 'function'
      ? deps.requireAdmin
      : (_req, res) =>
          res.status(403).json({
            error: 'Admin privileges required for this operation.',
            code: 'FORBIDDEN',
          });

  router.get('/api/reclamation/candidates', adminGuard, async (req, res) => {
    try {
      const includeDemoCandidate = req.query.includeDemoCandidate === 'true';
      const candidates = await manager.detectCandidates({ includeDemoCandidate });
      const metrics = await manager.buildMetrics(candidates);
      res.json({
        candidates,
        metrics,
        guardrail: 'NO_UNILATERAL_REVOCATION',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to evaluate reclamation candidates',
        code: 'RECLAMATION_CANDIDATES_FAILED',
      });
    }
  });

  router.post('/api/reclamation/nudge', adminGuard, async (req, res) => {
    try {
      const { candidateId, kind, label, ownerName, slotCode } = req.body || {};
      if (!candidateId || typeof candidateId !== 'string') {
        return res.status(400).json({
          error: 'candidateId is required to send a consent nudge',
          code: 'INVALID_INPUT',
        });
      }

      const baseUrl =
        process.env.APP_BASE_URL ||
        (req.get('host') ? `${req.protocol}://${req.get('host')}` : '');

      const nudge = await manager.sendConsentNudge(
        { candidateId, kind, label, ownerName, slotCode },
        {
          baseUrl,
          actor: req.authUser?.email || 'admin',
          role: req.authUser?.role || 'admin',
          route: '/api/reclamation/nudge',
        }
      );

      const candidates = await manager.detectCandidates();
      const metrics = await manager.buildMetrics(candidates);
      res.json({ nudge, metrics });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to send consent nudge',
        code: 'NUDGE_FAILED',
      });
    }
  });

  router.post('/api/reclamation/sweep', adminGuard, async (req, res) => {
    try {
      const includeDemoCandidate = req.body?.includeDemoCandidate === true;
      const candidates = await manager.detectCandidates({ includeDemoCandidate });
      const eligible = candidates.filter(
        (c) =>
          (c.status === 'EXPIRING_SOON' || c.status === 'FIXED_PASS_IDLE') &&
          !c.pendingNudge
      );

      const baseUrl =
        process.env.APP_BASE_URL ||
        (req.get('host') ? `${req.protocol}://${req.get('host')}` : '');

      const nudged = [];
      for (const candidate of eligible) {
        // Guardrail: sweep ONLY dispatches consent nudges — never revokes spots unilaterally.
        const nudge = await manager.sendConsentNudge(candidate, {
          baseUrl,
          actor: req.authUser?.email || 'admin',
          role: req.authUser?.role || 'admin',
          route: '/api/reclamation/sweep',
        });
        nudged.push(nudge);
      }

      const updatedCandidates = await manager.detectCandidates({ includeDemoCandidate });
      const metrics = await manager.buildMetrics(updatedCandidates);
      res.json({ nudged, metrics });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Reclamation sweep failed',
        code: 'SWEEP_FAILED',
      });
    }
  });

  // Publicly accessible when carrying a valid HMAC-SHA256 single-use consent token
  router.post('/api/reclamation/respond/:token', async (req, res) => {
    const token = req.params.token;
    const verification = manager.verifyConsentToken(token);
    if (!verification.valid) {
      return res.status(verification.alreadyUsed ? 409 : 401).json({
        error: verification.reason || 'Invalid or expired consent token',
        code: verification.alreadyUsed ? 'CONSENT_TOKEN_USED' : 'INVALID_CONSENT_TOKEN',
      });
    }

    const action = req.body?.action;
    if (action !== 'release' && action !== 'keep') {
      return res.status(400).json({
        error: "action must be 'release' or 'keep'",
        code: 'INVALID_ACTION',
      });
    }

    const { payload, record } = verification;
    const { candidateId, rawId, kind, label, ownerName, slotCode } = payload;

    if (action === 'keep') {
      record.used = true;
      record.resolvedAction = 'keep';
      record.resolvedAt = new Date().toISOString();
      manager.activeNudgeByCandidate.delete(candidateId);

      manager.keptCandidates.set(candidateId, {
        keptAt: record.resolvedAt,
        ownerName,
        slotCode,
      });
      manager.metrics.keptCount += 1;

      if (typeof deps.auditService?.log === 'function') {
        deps.auditService.log(
          AUDIT_EVENTS.RECLAMATION_KEPT,
          { candidateId, kind, label, slotCode, ownerName },
          {
            actor: req.authUser?.email || ownerName || 'consent-token-owner',
            role: req.authUser?.role || 'owner',
            route: '/api/reclamation/respond/:token',
          }
        );
      }

      const candidates = await manager.detectCandidates();
      const metrics = await manager.buildMetrics(candidates);
      return res.json({
        ok: true,
        action: 'keep',
        candidateId,
        slotCode,
        metrics,
      });
    }

    // action === 'release'
    try {
      if (kind === 'reservation') {
        if (typeof deps.releaseReservation !== 'function') {
          throw new Error('releaseReservation handler is not configured');
        }
        await deps.releaseReservation(rawId);
      } else {
        if (typeof deps.releasePass !== 'function') {
          throw new Error('releasePass handler is not configured');
        }
        await deps.releasePass(rawId);
      }
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to release parking spot',
        code: 'RELEASE_FAILED',
      });
    }

    record.used = true;
    record.resolvedAction = 'release';
    record.resolvedAt = new Date().toISOString();
    manager.activeNudgeByCandidate.delete(candidateId);
    manager.releasedCandidates.add(candidateId);
    manager.releasedCandidates.add(rawId);
    manager.metrics.reclaimedCount += 1;

    let status = null;
    try {
      if (typeof deps.fetchCurrentStatus === 'function') {
        status = await deps.fetchCurrentStatus(true);
        if (typeof deps.notificationService?.evaluateOccupancy === 'function' && status) {
          await deps.notificationService.evaluateOccupancy(status);
        }
      }
    } catch {
      // Status refresh errors must not fail an already completed spot release
    }

    if (typeof deps.auditService?.log === 'function') {
      deps.auditService.log(
        AUDIT_EVENTS.SPOT_RECLAIMED,
        {
          candidateId,
          kind,
          label,
          slotCode,
          ownerName,
          availableSpots: status?.availableSpots ?? null,
        },
        {
          actor: req.authUser?.email || ownerName || 'consent-token-owner',
          role: req.authUser?.role || 'owner',
          route: '/api/reclamation/respond/:token',
        }
      );
    }

    const candidates = await manager.detectCandidates();
    const metrics = await manager.buildMetrics(candidates);
    return res.json({
      ok: true,
      action: 'release',
      candidateId,
      slotCode,
      status,
      metrics,
    });
  });

  return router;
}

module.exports = {
  EQUINSA_AUTO_EXPIRY_MINUTES,
  EXPIRING_SOON_THRESHOLD_MINUTES,
  PEAK_CUTOFF_HOUR_CET,
  ReclamationManager,
  createReclamationRouter,
};
