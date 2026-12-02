const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const nodemailer = require('nodemailer');

const MAX_HISTORY_ENTRIES = 50;

function parseRecipients(input) {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : String(input).split(/[,;\n]/);
  return rawList.map((s) => s.trim()).filter(Boolean);
}

function cleanEnvSecret(val) {
  const s = (val || '').trim();
  return !s || s.startsWith('REPLACE_WITH_') ? '' : s;
}

function buildSeedNotificationData() {
  const teamsWebhookUrl = cleanEnvSecret(process.env.TEAMS_WEBHOOK_URL);
  const smtpHost = cleanEnvSecret(process.env.SMTP_HOST);
  const smtpPort = Number(process.env.SMTP_PORT) || 587;
  const smtpSecure = process.env.SMTP_SECURE === 'true';
  const smtpUser = cleanEnvSecret(process.env.SMTP_USER);
  const smtpPass = cleanEnvSecret(process.env.SMTP_PASS);
  const smtpFrom = (process.env.SMTP_FROM || '').trim() || smtpUser || 'parking-alerts@rewe-group.com';
  const recipients = parseRecipients(process.env.ALERT_EMAIL_TO);
  const cooldownRaw = Number(process.env.ALERT_COOLDOWN_MINUTES);
  const cooldownMinutes = Number.isFinite(cooldownRaw) && cooldownRaw >= 0 ? cooldownRaw : 30;

  const teamsEnabled = Boolean(teamsWebhookUrl);
  const emailEnabled = Boolean(smtpHost && recipients.length > 0);

  return {
    config: {
      enabled: teamsEnabled || emailEnabled,
      notifyOnFull: true,
      notifyOnAvailableAgain: true,
      cooldownMinutes,
      teams: {
        enabled: teamsEnabled,
        webhookUrl: teamsWebhookUrl,
      },
      email: {
        enabled: emailEnabled,
        recipients,
        smtpHost,
        smtpPort,
        smtpSecure,
        smtpUser,
        smtpPassword: smtpPass,
        fromAddress: smtpFrom,
      },
    },
    state: {
      wasFull: null,
      lastFullAlertAt: null,
      lastReopenedAlertAt: null,
    },
    history: [],
  };
}

class NotificationService {
  constructor(options = {}) {
    this.filePath = options.storePath || path.resolve(__dirname, '../data/notifications.json');
    this.data = null;
    this.evalChain = Promise.resolve([]);
  }

  load() {
    if (this.data) return this.data;

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        const fallback = buildSeedNotificationData();
        this.data = {
          config: {
            ...fallback.config,
            ...(parsed.config || {}),
            teams: { ...fallback.config.teams, ...(parsed.config?.teams || {}) },
            email: { ...fallback.config.email, ...(parsed.config?.email || {}) },
          },
          state: { ...fallback.state, ...(parsed.state || {}) },
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY_ENTRIES) : [],
        };
        return this.data;
      } catch {
        // Fall through to seeded defaults if JSON is malformed
      }
    }

    this.data = buildSeedNotificationData();
    this.save(this.data);
    return this.data;
  }

  save(nextData) {
    const target = nextData || this.load();
    target.history = target.history.slice(0, MAX_HISTORY_ENTRIES);
    this.data = target;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(target, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch {
      // Ignore write failures on read-only filesystems
    }
    return target;
  }

  getMaskedConfig() {
    const { config } = this.load();
    return {
      enabled: config.enabled,
      notifyOnFull: config.notifyOnFull,
      notifyOnAvailableAgain: config.notifyOnAvailableAgain,
      cooldownMinutes: config.cooldownMinutes,
      teams: {
        enabled: config.teams.enabled,
        webhookUrl: config.teams.webhookUrl,
      },
      email: {
        enabled: config.email.enabled,
        recipients: [...config.email.recipients],
        smtpHost: config.email.smtpHost,
        smtpPort: config.email.smtpPort,
        smtpSecure: config.email.smtpSecure,
        smtpUser: config.email.smtpUser,
        hasSmtpPassword: Boolean(config.email.smtpPassword),
        fromAddress: config.email.fromAddress,
      },
    };
  }

  updateConfig(update = {}) {
    const data = this.load();
    const current = data.config;

    if (typeof update.enabled === 'boolean') current.enabled = update.enabled;
    if (typeof update.notifyOnFull === 'boolean') current.notifyOnFull = update.notifyOnFull;
    if (typeof update.notifyOnAvailableAgain === 'boolean') {
      current.notifyOnAvailableAgain = update.notifyOnAvailableAgain;
    }
    if (typeof update.cooldownMinutes === 'number' && Number.isFinite(update.cooldownMinutes) && update.cooldownMinutes >= 0) {
      current.cooldownMinutes = Math.round(update.cooldownMinutes);
    }

    if (update.teams) {
      if (typeof update.teams.enabled === 'boolean') current.teams.enabled = update.teams.enabled;
      if (typeof update.teams.webhookUrl === 'string') current.teams.webhookUrl = update.teams.webhookUrl.trim();
    }

    if (update.email) {
      if (typeof update.email.enabled === 'boolean') current.email.enabled = update.email.enabled;
      if (update.email.recipients !== undefined) current.email.recipients = parseRecipients(update.email.recipients);
      if (typeof update.email.smtpHost === 'string') current.email.smtpHost = update.email.smtpHost.trim();
      if (typeof update.email.smtpPort === 'number' && Number.isInteger(update.email.smtpPort) && update.email.smtpPort >= 1 && update.email.smtpPort <= 65535) {
        current.email.smtpPort = update.email.smtpPort;
      }
      if (typeof update.email.smtpSecure === 'boolean') current.email.smtpSecure = update.email.smtpSecure;
      if (typeof update.email.smtpUser === 'string') current.email.smtpUser = update.email.smtpUser.trim();
      if (typeof update.email.smtpPassword === 'string' && update.email.smtpPassword.length > 0) {
        current.email.smtpPassword = update.email.smtpPassword;
      }
      if (typeof update.email.fromAddress === 'string') current.email.fromAddress = update.email.fromAddress.trim();
    }

    this.save(data);
    return this.getMaskedConfig();
  }

  getHistory() {
    return [...this.load().history];
  }

  appendHistory(entries) {
    if (!entries || entries.length === 0) return;
    const data = this.load();
    data.history = [...entries, ...data.history].slice(0, MAX_HISTORY_ENTRIES);
    this.save(data);
  }

  buildAlertContent(event, status, simulateFull) {
    const effectiveFull = event === 'garage_full' || (event === 'test' && simulateFull);
    const available = effectiveFull ? 0 : status.availableSpots;
    const occupied = effectiveFull ? status.totalSpots : status.occupiedByEmployees;
    const reserved = effectiveFull ? 0 : status.reservedForVisitorsToday;
    const occupancyPct = effectiveFull ? 100 : status.occupancyPercent;

    let title;
    let subtitle;
    let accentColor;

    if (event === 'garage_full') {
      title = 'REWE ParkingTA Alert: Garage Full (0 spots available)';
      subtitle = `All ${status.totalSpots} spots at ${status.tenant} are currently occupied.`;
      accentColor = 'attention';
    } else if (event === 'spots_reopened') {
      title = `REWE ParkingTA Update: ${available} Spot(s) Available Again`;
      subtitle = `Parking capacity has reopened at ${status.tenant}.`;
      accentColor = 'good';
    } else if (simulateFull) {
      title = '[TEST] REWE ParkingTA Alert: Garage Full (Simulated)';
      subtitle = `Simulated full-garage notification for ${status.tenant}.`;
      accentColor = 'attention';
    } else {
      title = '[TEST] REWE ParkingTA Notification Check';
      subtitle = `Test alert for ${status.tenant} (${available}/${status.totalSpots} spots free).`;
      accentColor = 'accent';
    }

    const facts = [
      { title: 'Tenant', value: status.tenant },
      { title: 'Total Spots', value: String(status.totalSpots) },
      { title: 'Available Spots', value: String(available) },
      { title: 'Employees Inside', value: String(occupied) },
      { title: 'Visitor Reservations', value: String(reserved) },
      { title: 'Occupancy', value: `${occupancyPct}%` },
      { title: 'Mode', value: status.mode },
    ];

    const adaptiveCard = {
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
              { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', color: accentColor, wrap: true },
              { type: 'TextBlock', text: subtitle, wrap: true, spacing: 'Small' },
              { type: 'FactSet', facts },
            ],
          },
        },
      ],
    };

    const text = [title, subtitle, '', ...facts.map((f) => `- ${f.title}: ${f.value}`)].join('\n');
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 560px; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden;">
        <div style="background: #00195A; color: #D2EB23; padding: 14px 18px;">
          <strong style="font-size: 16px;">${title}</strong>
        </div>
        <div style="padding: 16px 18px; color: #000F36;">
          <p style="margin: 0 0 12px 0;">${subtitle}</p>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            ${facts.map((f) => `<tr><td style="padding: 6px 0; color: #64748b;">${f.title}</td><td style="padding: 6px 0; font-weight: 600; text-align: right;">${f.value}</td></tr>`).join('')}
          </table>
        </div>
      </div>
    `.trim();

    return { title, subtitle, adaptiveCard, text, html };
  }

  async deliverTeams(event, status, simulateFull) {
    const { config } = this.load();
    const content = this.buildAlertContent(event, status, simulateFull);
    const timestamp = new Date().toISOString();
    const id = `notif-${crypto.randomBytes(5).toString('hex')}`;

    if (!config.teams.webhookUrl) {
      return {
        id,
        timestamp,
        event,
        channel: 'teams',
        status: 'dry-run',
        summary: `${content.title} (dry-run: webhook URL not configured)`,
        details: JSON.stringify(content.adaptiveCard).slice(0, 500),
      };
    }

    try {
      const response = await fetch(config.teams.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(content.adaptiveCard),
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        return {
          id,
          timestamp,
          event,
          channel: 'teams',
          status: 'failed',
          summary: `${content.title} (HTTP ${response.status})`,
          details: bodyText.slice(0, 300) || `Teams webhook returned ${response.status}`,
        };
      }

      return {
        id,
        timestamp,
        event,
        channel: 'teams',
        status: 'sent',
        summary: content.title,
        details: `Delivered Adaptive Card to Teams webhook (HTTP ${response.status})`,
      };
    } catch (err) {
      return {
        id,
        timestamp,
        event,
        channel: 'teams',
        status: 'failed',
        summary: `${content.title} (network error)`,
        details: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async deliverEmail(event, status, simulateFull) {
    const { config } = this.load();
    const content = this.buildAlertContent(event, status, simulateFull);
    const timestamp = new Date().toISOString();
    const id = `notif-${crypto.randomBytes(5).toString('hex')}`;

    if (!config.email.smtpHost || config.email.recipients.length === 0) {
      return {
        id,
        timestamp,
        event,
        channel: 'email',
        status: 'dry-run',
        summary: `${content.title} (dry-run: SMTP host or recipients not configured)`,
        details: `Recipients: ${config.email.recipients.join(', ') || 'none'}`,
      };
    }

    try {
      const transporter = nodemailer.createTransport({
        host: config.email.smtpHost,
        port: config.email.smtpPort,
        secure: config.email.smtpSecure,
        auth: config.email.smtpUser
          ? { user: config.email.smtpUser, pass: config.email.smtpPassword }
          : undefined,
      });

      const to = config.email.recipients.join(', ');
      await transporter.sendMail({
        from: config.email.fromAddress || config.email.smtpUser || 'parking-alerts@rewe-group.com',
        to,
        subject: content.title,
        text: content.text,
        html: content.html,
      });

      return {
        id,
        timestamp,
        event,
        channel: 'email',
        status: 'sent',
        summary: content.title,
        details: `Sent email to ${to}`,
      };
    } catch (err) {
      return {
        id,
        timestamp,
        event,
        channel: 'email',
        status: 'failed',
        summary: `${content.title} (SMTP error)`,
        details: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async evaluateOccupancy(status) {
    const run = async () => {
      const data = this.load();
      const { config, state } = data;
      const isFull = status.availableSpots === 0;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (!config.enabled) {
        if (state.wasFull !== isFull) {
          state.wasFull = isFull;
          this.save(data);
        }
        return [];
      }

      let eventToFire = null;

      if (isFull && state.wasFull !== true && config.notifyOnFull) {
        const cooldownMs = Math.max(0, config.cooldownMinutes) * 60_000;
        const lastFullMs = state.lastFullAlertAt ? Date.parse(state.lastFullAlertAt) : NaN;
        const withinCooldown = Number.isFinite(lastFullMs) && nowMs - lastFullMs < cooldownMs;

        state.wasFull = true;
        if (!withinCooldown) {
          state.lastFullAlertAt = nowIso;
          eventToFire = 'garage_full';
        }
        this.save(data);
      } else if (!isFull && state.wasFull === true) {
        state.wasFull = false;
        if (config.notifyOnAvailableAgain) {
          state.lastReopenedAlertAt = nowIso;
          eventToFire = 'spots_reopened';
        }
        this.save(data);
      } else if (state.wasFull === null) {
        state.wasFull = isFull;
        this.save(data);
      }

      if (!eventToFire) return [];

      const deliveries = [];
      if (config.teams.enabled) deliveries.push(this.deliverTeams(eventToFire, status, false));
      if (config.email.enabled) deliveries.push(this.deliverEmail(eventToFire, status, false));

      const results = await Promise.all(deliveries);
      this.appendHistory(results);
      return results;
    };

    const next = this.evalChain.then(run, run);
    this.evalChain = next.catch(() => []);
    return next;
  }

  async sendTestAlert(options = {}, currentStatus) {
    const channel = options.channel || 'all';
    const simulateFull = Boolean(options.simulateFull);

    const deliveries = [];
    if (channel === 'all' || channel === 'teams') {
      deliveries.push(this.deliverTeams('test', currentStatus, simulateFull));
    }
    if (channel === 'all' || channel === 'email') {
      deliveries.push(this.deliverEmail('test', currentStatus, simulateFull));
    }

    const results = await Promise.all(deliveries);
    this.appendHistory(results);
    return results;
  }
}

module.exports = new NotificationService();
