const crypto = require('node:crypto');
const express = require('express');

const VALID_VEHICLE_TYPES = new Set(['standard', 'electric', 'disabled']);
const VALID_ALERT_CHANNELS = new Set(['all', 'teams', 'email']);

function cleanEnvSecret(val) {
  const s = (val || '').trim();
  return !s || s.startsWith('REPLACE_WITH_') ? '' : s;
}

function defaultRequireAuth(req, res, next) {
  if (!req.authUser) {
    return res.status(401).json({
      error: 'Authentication required. Please sign in.',
      code: 'UNAUTHORIZED',
    });
  }
  return next();
}

function redactStatusForUser(status) {
  if (!status || typeof status !== 'object') return status;
  const {
    portalAccount,
    accessesToday,
    incidentsToday,
    totalPasses,
    ...safe
  } = status;
  return safe;
}

function sanitizeSlotForPublic(slot) {
  return {
    id: slot.id,
    code: slot.code,
    floor: slot.floor,
    type: slot.type || 'standard',
    status: slot.status,
  };
}

function sanitizeArgsForAudit(args) {
  if (!args || typeof args !== 'object') return {};
  const clone = { ...args };
  if (typeof clone.guestEmail === 'string') {
    const parts = clone.guestEmail.split('@');
    clone.guestEmail = parts.length === 2 ? `***@${parts[1]}` : '***';
  }
  return clone;
}

function buildToolDefinitions() {
  return [
    {
      name: 'get_parking_status',
      description:
        'Get current REWE Málaga TechPark PTA parking occupancy, capacity, and availability counts.',
      access: 'read',
      allowedRoles: ['user', 'admin'],
      inputSchema: {
        type: 'object',
        properties: {
          refresh: {
            type: 'boolean',
            description: 'Force a live refresh from the Equinsa parking reader.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'list_available_slots',
      description:
        'List currently available parking bays (standard, electric EV, or disabled PMR) without PII.',
      access: 'read',
      allowedRoles: ['user', 'admin'],
      inputSchema: {
        type: 'object',
        properties: {
          vehicleType: {
            type: 'string',
            enum: ['standard', 'electric', 'disabled'],
            description: 'Optional slot type filter: standard, electric, or disabled.',
          },
          refresh: {
            type: 'boolean',
            description: 'Force a live refresh of slot inventory.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'create_visitor_invite',
      description:
        'Admin-only: Create a shareable visitor self-service parking invite link for 1 to 30 days.',
      access: 'write',
      allowedRoles: ['admin'],
      inputSchema: {
        type: 'object',
        properties: {
          hostName: { type: 'string', description: 'REWE host employee name.' },
          visitorName: { type: 'string', description: 'Visitor full name.' },
          startDate: { type: 'string', description: 'Start date (YYYY-MM-DD).' },
          durationDays: {
            type: 'number',
            minimum: 1,
            maximum: 30,
            description: 'Validity duration in days (1-30).',
          },
          notes: { type: 'string', description: 'Optional visit context or notes.' },
        },
        required: ['visitorName'],
        additionalProperties: false,
      },
    },
    {
      name: 'plan_and_commit_reservation',
      description:
        'Admin-only: Plan or commit a visitor parking reservation with strict EV/PMR slot-type protection and Plan-Commit confirmation guardrail.',
      access: 'write',
      allowedRoles: ['admin'],
      inputSchema: {
        type: 'object',
        properties: {
          guestName: { type: 'string', description: 'Visitor full name.' },
          guestEmail: { type: 'string', description: 'Visitor contact email.' },
          licensePlate: { type: 'string', description: 'Vehicle license plate.' },
          vehicleType: {
            type: 'string',
            enum: ['standard', 'electric', 'disabled'],
            description: 'Vehicle slot type (standard, electric, or disabled).',
          },
          startTime: { type: 'string', description: 'ISO8601 reservation start time.' },
          endTime: { type: 'string', description: 'ISO8601 reservation end time.' },
          notes: { type: 'string', description: 'Optional reservation notes.' },
          confirm: {
            type: 'boolean',
            description:
              'Must be true to commit the reservation. When false/omitted, returns a non-mutating Plan.',
          },
        },
        required: ['guestName'],
        additionalProperties: false,
      },
    },
    {
      name: 'trigger_capacity_alert',
      description:
        'Admin-only: Trigger a parking capacity notification test via Microsoft Teams and/or Email.',
      access: 'write',
      allowedRoles: ['admin'],
      inputSchema: {
        type: 'object',
        properties: {
          channel: {
            type: 'string',
            enum: ['all', 'teams', 'email'],
            description: 'Target alert channel (all, teams, or email).',
          },
          simulateFull: {
            type: 'boolean',
            description: 'Simulate a 100% garage-full alert payload.',
          },
        },
        additionalProperties: false,
      },
    },
  ];
}

function makeMcpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function normalizeSlotsResult(getSlotsFn, options) {
  if (typeof getSlotsFn !== 'function') return [];
  const raw = await getSlotsFn(options);
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.slots)) return raw.slots;
  return [];
}

function buildDefaultWindow(baseDate) {
  const start = baseDate ? new Date(baseDate) : new Date();
  if (Number.isNaN(start.getTime())) {
    const now = new Date();
    return {
      startTime: now.toISOString(),
      endTime: new Date(now.getTime() + 8 * 3600_000).toISOString(),
    };
  }
  const end = new Date(start.getTime() + 8 * 3600_000);
  return {
    startTime: start.toISOString(),
    endTime: end.toISOString(),
  };
}

function capitalizeWords(str) {
  return String(str || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function extractTimeWindowFromPrompt(prompt) {
  const lower = prompt.toLowerCase();
  const isTomorrow = /\b(tomorrow|mañana)\b/i.test(lower);
  const base = new Date();
  if (isTomorrow) {
    base.setUTCDate(base.getUTCDate() + 1);
  }
  const dayIso = base.toISOString().slice(0, 10);

  const rangeMatch = prompt.match(/\b(\d{1,2}):(\d{2})\s*[-–to]+\s*(\d{1,2}):(\d{2})\b/i);
  if (rangeMatch) {
    const sh = String(Math.min(23, Number(rangeMatch[1]))).padStart(2, '0');
    const sm = String(Math.min(59, Number(rangeMatch[2]))).padStart(2, '0');
    const eh = String(Math.min(23, Number(rangeMatch[3]))).padStart(2, '0');
    const em = String(Math.min(59, Number(rangeMatch[4]))).padStart(2, '0');
    const startIso = `${dayIso}T${sh}:${sm}:00.000Z`;
    const endIso = `${dayIso}T${eh}:${em}:00.000Z`;
    if (Date.parse(endIso) > Date.parse(startIso)) {
      return { startTime: startIso, endTime: endIso };
    }
  }

  if (isTomorrow) {
    return {
      startTime: `${dayIso}T08:00:00.000Z`,
      endTime: `${dayIso}T17:00:00.000Z`,
    };
  }

  return buildDefaultWindow();
}

function extractVehicleTypeFromPrompt(prompt) {
  if (/\b(ev|electric|el[eé]ctric|charging|charger|phev)\b/i.test(prompt)) {
    return 'electric';
  }
  if (/\b(disabled|pmr|accessible|accessibility|wheelchair|movilidad)\b/i.test(prompt)) {
    return 'disabled';
  }
  if (/\b(standard|ice|combustion|regular)\b/i.test(prompt)) {
    return 'standard';
  }
  return null;
}

function extractVisitorDetailsFromPrompt(prompt) {
  const daysMatch = prompt.match(/(\d+)\s*[- ]?(?:day|days|día|días)/i);
  const durationDays = daysMatch ? Math.min(Math.max(Number(daysMatch[1]), 1), 30) : 1;

  // Match "for <Name> [from <Origin>]" stopping before known trailing keywords
  const forMatch = prompt.match(
    /\bfor\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*(?:\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*){0,2}?)(?=\s+(?:from|tomorrow|today|on|at|plate|matr[ií]cula|with|for|\d{1,2}:\d{2})|[,.!?]|$)/i
  );
  const rawName = forMatch ? forMatch[1].trim() : '';
  const stopWords = new Set(['tomorrow', 'today', 'guest', 'visitor', 'someone', 'a', 'an', 'the']);
  const visitorName =
    rawName && !stopWords.has(rawName.toLowerCase())
      ? capitalizeWords(rawName)
      : 'Visitor Guest';

  const fromMatch = prompt.match(
    /\bfrom\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*(?:\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*)?)(?=\s+(?:tomorrow|today|on|at|plate|with|for)|[,.!?]|$)/i
  );
  const origin = fromMatch ? capitalizeWords(fromMatch[1]) : '';

  const plateMatch = prompt.match(
    /(?:plate|matr[ií]cula)\s*[:#]?\s*([A-Z0-9-]{4,12})/i
  );
  const licensePlate = plateMatch ? plateMatch[1].trim().toUpperCase() : undefined;

  return { durationDays, visitorName, origin, licensePlate };
}

function planDeterministicToolCalls(prompt, authUser) {
  const text = String(prompt || '').trim();
  const calls = [];
  const detectedVehicleType = extractVehicleTypeFromPrompt(text);

  const wantsInvite =
    /\b(visitor\s+link|invite|invitaci[oó]n|shareable\s+link|visit\s+link|visitor\s+pass)\b/i.test(
      text
    ) || /\b\d+\s*[- ]?(?:day|days)\s+(?:visitor\s+)?link\b/i.test(text);

  const wantsReservation =
    !wantsInvite &&
    /\b(reserve|book|create\s+(?:a\s+)?reservation|plan\s+(?:a\s+)?reservation|reserva)\b/i.test(
      text
    );

  const wantsAlert =
    /\b(alert|notify|notification|teams\s+alert|garage\s+full|capacity\s+alert|simulate\s+full|alerta)\b/i.test(
      text
    );

  const wantsSlotCheck =
    /\b(check|list|show|available|free|slots?|spots?|bays?|plazas?|status|occupancy|how\s+many)\b/i.test(
      text
    );

  if (wantsSlotCheck || (!wantsInvite && !wantsReservation && !wantsAlert)) {
    if (detectedVehicleType) {
      calls.push({
        tool: 'list_available_slots',
        args: { vehicleType: detectedVehicleType },
      });
    } else {
      calls.push({
        tool: 'get_parking_status',
        args: {},
      });
      calls.push({
        tool: 'list_available_slots',
        args: {},
      });
    }
  }

  if (wantsInvite) {
    const { durationDays, visitorName, origin } = extractVisitorDetailsFromPrompt(text);
    const todayIso = new Date().toISOString().slice(0, 10);
    calls.push({
      tool: 'create_visitor_invite',
      args: {
        hostName: authUser?.name || 'Youssef Ayad',
        visitorName,
        startDate: todayIso,
        durationDays,
        notes: origin
          ? `Visiting from ${origin} · Generated by REWE Ops Copilot`
          : 'Generated by REWE Ops Copilot',
      },
    });
  }

  if (wantsReservation) {
    const { visitorName, origin, licensePlate } = extractVisitorDetailsFromPrompt(text);
    const vehicleType = detectedVehicleType || 'standard';
    if (!calls.some((c) => c.tool === 'list_available_slots')) {
      calls.push({
        tool: 'list_available_slots',
        args: { vehicleType },
      });
    }
    const window = extractTimeWindowFromPrompt(text);
    const slug = visitorName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') || 'visitor';
    calls.push({
      tool: 'plan_and_commit_reservation',
      args: {
        guestName: visitorName,
        guestEmail: `${slug}@visitor.rewe-digital.local`,
        ...(licensePlate ? { licensePlate } : {}),
        vehicleType,
        startTime: window.startTime,
        endTime: window.endTime,
        notes: origin
          ? `Visiting from ${origin} · Planned via Ops Copilot`
          : 'Planned via REWE Ops Copilot',
        confirm: false,
      },
    });
  }

  if (wantsAlert) {
    if (!calls.some((c) => c.tool === 'get_parking_status')) {
      calls.push({ tool: 'get_parking_status', args: {} });
    }
    const channel = /\bteams\b/i.test(text)
      ? 'teams'
      : /\b(email|mail|smtp)\b/i.test(text)
        ? 'email'
        : 'all';
    const simulateFull = /\b(full|simulate|test|lleno|capacity)\b/i.test(text);
    calls.push({
      tool: 'trigger_capacity_alert',
      args: { channel, simulateFull },
    });
  }

  return calls;
}

async function tryPlanWithGemini(prompt, history, tools) {
  const apiKey = cleanEnvSecret(process.env.GEMINI_API_KEY);
  if (!apiKey) return null;

  const model = (process.env.GEMINI_MODEL || 'gemini-2.0-flash').trim();
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const toolDescriptions = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
  }));

  const recentHistory = Array.isArray(history)
    ? history
        .slice(-4)
        .map((h) => `${h?.role || 'user'}: ${String(h?.content || h?.text || '').slice(0, 300)}`)
        .join('\n')
    : '';

  const systemInstruction = [
    'You are the REWE Digital Spain Ops Copilot for Málaga TechPark PTA parking.',
    'Select an ordered JSON array of MCP tool calls to satisfy the admin request.',
    'CRITICAL SAFETY RULE: Never set confirm=true on plan_and_commit_reservation; always set confirm=false so the human admin reviews the Plan-Commit Guardrail first.',
    `Available tools:\n${JSON.stringify(toolDescriptions, null, 2)}`,
    'Respond ONLY with valid JSON: {"toolCalls":[{"tool":"...","args":{...}}],"replyHint":"..."}',
  ].join('\n');

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(7000),
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `${systemInstruction}\n\n${
                  recentHistory ? `Recent conversation:\n${recentHistory}\n\n` : ''
                }Admin request: ${prompt}`,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) return null;
    const payload = await res.json();
    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    const cleaned = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.toolCalls) || parsed.toolCalls.length === 0) {
      return null;
    }

    const validNames = new Set(tools.map((t) => t.name));
    const sanitizedCalls = parsed.toolCalls
      .filter((c) => c && typeof c.tool === 'string' && validNames.has(c.tool))
      .slice(0, 5)
      .map((c) => {
        const args = c.args && typeof c.args === 'object' ? { ...c.args } : {};
        if (c.tool === 'plan_and_commit_reservation') {
          args.confirm = false;
        }
        return { tool: c.tool, args };
      });

    if (sanitizedCalls.length === 0) return null;
    return {
      toolCalls: sanitizedCalls,
      replyHint: typeof parsed.replyHint === 'string' ? parsed.replyHint : '',
    };
  } catch {
    return null;
  }
}

function summarizeCopilotReply(steps, pendingPlan) {
  const parts = [];

  for (const step of steps) {
    if (step.error) {
      parts.push(`Tool \`${step.tool}\` reported: ${step.error}`);
      continue;
    }

    if (step.tool === 'list_available_slots' && step.result) {
      const { slots = [], summary } = step.result;
      const codes = slots.slice(0, 8).map((s) => `${s.code} (${s.type})`);
      if (summary?.filterVehicleType) {
        parts.push(
          `Found ${slots.length} available ${summary.filterVehicleType} bay(s)${
            codes.length ? `: ${codes.join(', ')}` : '.'
          }`
        );
      } else {
        parts.push(
          `Available bays right now: ${summary?.totalAvailable ?? slots.length} total` +
            (summary?.byType
              ? ` (Standard: ${summary.byType.standard}, EV: ${summary.byType.electric}, PMR: ${summary.byType.disabled}).`
              : '.')
        );
      }
    } else if (step.tool === 'get_parking_status' && step.result) {
      const s = step.result;
      parts.push(
        `Garage status: ${s.availableSpots}/${s.totalSpots} spots available (${s.occupancyPercent}% occupied).`
      );
    } else if (step.tool === 'create_visitor_invite' && step.result?.invite) {
      const inv = step.result.invite;
      parts.push(
        `Created ${inv.durationDays}-day visitor invite for ${inv.visitorName || 'guest'} (${inv.startDate} → ${inv.endDate}): ${inv.inviteUrl}`
      );
    } else if (step.tool === 'plan_and_commit_reservation' && step.result) {
      if (step.result.phase === 'plan' && pendingPlan) {
        const bp = pendingPlan.bookingPlan;
        parts.push(
          `Prepared reservation plan ${pendingPlan.planId} for ${bp.guestName} on ${bp.vehicleType.toUpperCase()} bay ${bp.targetSlot} (${bp.policy}). Review and click "Confirm & Commit Reservation" to execute.`
        );
      } else if (step.result.phase === 'committed') {
        const r = step.result.reservation;
        parts.push(
          `Committed reservation ${r?.localizador || r?.id || ''} on bay ${r?.plazaAsignada || r?.slotCode || ''}.`
        );
      }
    } else if (step.tool === 'trigger_capacity_alert' && step.result) {
      const count = Array.isArray(step.result.results) ? step.result.results.length : 0;
      parts.push(
        `Triggered capacity alert test on channel "${step.result.channel}" (${count} delivery log entry/entries recorded).`
      );
    }
  }

  return parts.length > 0
    ? parts.join('\n')
    : 'Completed MCP tool execution.';
}

/**
 * Creates an Express Router exposing the REWE Digital Parking MCP server endpoints:
 * - GET  /api/mcp/tools
 * - POST /api/mcp (supports JSON-RPC 2.0 and { tool, args })
 * - POST /api/mcp/copilot (admin-only natural-language ops assistant)
 */
function createMcpRouter(deps = {}) {
  const {
    fetchCurrentStatus,
    getSlots,
    createInvite,
    createReservation,
    triggerAlert,
    auditService,
    requireAuth = defaultRequireAuth,
  } = deps;

  const router = express.Router();
  const toolDefinitions = buildToolDefinitions();
  const toolByName = new Map(toolDefinitions.map((t) => [t.name, t]));

  function formatToolsForRole(role) {
    return toolDefinitions.map((t) => ({
      name: t.name,
      description: t.description,
      access: t.access,
      allowedRoles: t.allowedRoles,
      permitted: t.allowedRoles.includes(role),
      inputSchema: t.inputSchema,
    }));
  }

  async function recordAudit(req, toolName, args, outcome, statusCode, durationMs, errorMessage) {
    if (!auditService || typeof auditService.log !== 'function') return;
    try {
      await auditService.log('MCP_TOOL_CALLED', {
        actor: req.authUser
          ? { id: req.authUser.id, email: req.authUser.email, role: req.authUser.role }
          : null,
        tool: toolName,
        args: sanitizeArgsForAudit(args),
        outcome,
        statusCode,
        durationMs,
        ...(errorMessage ? { error: errorMessage } : {}),
      });
    } catch {
      // Audit logging must never break MCP tool execution
    }
  }

  async function executeTool(toolName, rawArgs, req) {
    const startMs = Date.now();
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const tool = toolByName.get(toolName);

    if (!tool) {
      await recordAudit(req, toolName, args, 'unknown_tool', 400, Date.now() - startMs);
      throw makeMcpError(400, 'UNKNOWN_TOOL', `Unknown MCP tool '${toolName}'.`);
    }

    const role = req.authUser?.role || 'user';
    if (!tool.allowedRoles.includes(role)) {
      await recordAudit(req, toolName, args, 'forbidden', 403, Date.now() - startMs);
      throw makeMcpError(
        403,
        'FORBIDDEN',
        `Role '${role}' is not permitted to invoke admin MCP tool '${toolName}'.`
      );
    }

    try {
      let result;

      if (toolName === 'get_parking_status') {
        if (typeof fetchCurrentStatus !== 'function') {
          throw makeMcpError(500, 'DEPENDENCY_MISSING', 'fetchCurrentStatus is not configured.');
        }
        const status = await fetchCurrentStatus(Boolean(args.refresh));
        result = role === 'user' ? redactStatusForUser(status) : status;
      } else if (toolName === 'list_available_slots') {
        const vehicleType = args.vehicleType ? String(args.vehicleType).trim().toLowerCase() : undefined;
        if (vehicleType && !VALID_VEHICLE_TYPES.has(vehicleType)) {
          throw makeMcpError(
            400,
            'INVALID_VEHICLE_TYPE',
            `Invalid vehicleType '${vehicleType}'. Expected: standard, electric, or disabled.`
          );
        }
        const allSlots = await normalizeSlotsResult(getSlots, {
          status: 'available',
          refresh: Boolean(args.refresh),
        });
        const availableAll = allSlots
          .filter((s) => s && s.status === 'available')
          .map(sanitizeSlotForPublic);
        const filtered = vehicleType
          ? availableAll.filter((s) => s.type === vehicleType)
          : availableAll;

        result = {
          slots: filtered,
          summary: {
            totalAvailable: availableAll.length,
            matchingCount: filtered.length,
            ...(vehicleType ? { filterVehicleType: vehicleType } : {}),
            byType: {
              standard: availableAll.filter((s) => s.type === 'standard').length,
              electric: availableAll.filter((s) => s.type === 'electric').length,
              disabled: availableAll.filter((s) => s.type === 'disabled').length,
            },
            site: 'REWE Málaga TechPark PTA',
          },
        };
      } else if (toolName === 'create_visitor_invite') {
        if (typeof createInvite !== 'function') {
          throw makeMcpError(500, 'DEPENDENCY_MISSING', 'createInvite is not configured.');
        }
        const visitorName = typeof args.visitorName === 'string' ? args.visitorName.trim() : '';
        if (!visitorName) {
          throw makeMcpError(400, 'INVALID_INPUT', 'visitorName is required.');
        }
        const hostName =
          (typeof args.hostName === 'string' && args.hostName.trim()) ||
          req.authUser?.name ||
          'REWE Admin';
        const durationRaw = Number(args.durationDays ?? 1);
        const durationDays = Number.isFinite(durationRaw)
          ? Math.min(Math.max(Math.round(durationRaw), 1), 30)
          : 1;
        const startDate =
          typeof args.startDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(args.startDate.trim())
            ? args.startDate.trim().slice(0, 10)
            : new Date().toISOString().slice(0, 10);
        const notes = typeof args.notes === 'string' ? args.notes.trim() : '';

        const invite = await createInvite(
          { hostName, visitorName, startDate, durationDays, notes },
          req.authUser
        );
        result = { invite };
      } else if (toolName === 'plan_and_commit_reservation') {
        const guestName = typeof args.guestName === 'string' ? args.guestName.trim() : '';
        if (!guestName) {
          throw makeMcpError(400, 'INVALID_INPUT', 'guestName is required.');
        }

        const vehicleType = args.vehicleType
          ? String(args.vehicleType).trim().toLowerCase()
          : 'standard';
        if (!VALID_VEHICLE_TYPES.has(vehicleType)) {
          throw makeMcpError(
            400,
            'INVALID_VEHICLE_TYPE',
            `Invalid vehicleType '${vehicleType}'. Expected: standard, electric, or disabled.`
          );
        }

        const defaults = buildDefaultWindow();
        const startTime =
          typeof args.startTime === 'string' && !Number.isNaN(Date.parse(args.startTime))
            ? new Date(args.startTime).toISOString()
            : defaults.startTime;
        const endTime =
          typeof args.endTime === 'string' && !Number.isNaN(Date.parse(args.endTime))
            ? new Date(args.endTime).toISOString()
            : defaults.endTime;

        if (Date.parse(endTime) <= Date.parse(startTime)) {
          throw makeMcpError(400, 'INVALID_TIME_WINDOW', 'endTime must be after startTime.');
        }

        const slug =
          guestName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') ||
          'guest';
        const guestEmail =
          typeof args.guestEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.guestEmail.trim())
            ? args.guestEmail.trim()
            : `${slug}@visitor.rewe-digital.local`;
        const licensePlate =
          typeof args.licensePlate === 'string' && args.licensePlate.trim()
            ? args.licensePlate.trim().toUpperCase()
            : undefined;
        const notes = typeof args.notes === 'string' ? args.notes.trim() : undefined;

        const allSlots = await normalizeSlotsResult(getSlots, { refresh: false });
        const availableAll = allSlots.filter((s) => s && s.status === 'available');
        const matchingSlots = availableAll.filter((s) => (s.type || 'standard') === vehicleType);

        if (allSlots.length > 0 && matchingSlots.length === 0) {
          const label =
            vehicleType === 'electric'
              ? 'electric (EV)'
              : vehicleType === 'disabled'
                ? 'accessible (PMR)'
                : 'standard';
          throw makeMcpError(
            409,
            'PARKING_FULL',
            `No available ${label} parking slots at REWE Málaga TechPark PTA.`
          );
        }

        if (allSlots.length === 0 && typeof fetchCurrentStatus === 'function') {
          const status = await fetchCurrentStatus(false);
          if (status && status.availableSpots <= 0) {
            throw makeMcpError(
              409,
              'PARKING_FULL',
              'No available parking slots at REWE Málaga TechPark PTA.'
            );
          }
        }

        const targetSlot =
          matchingSlots[0]?.code ||
          (vehicleType === 'electric'
            ? 'PTA-01'
            : vehicleType === 'disabled'
              ? 'PTA-03'
              : 'PTA-AUTO');

        const spotChecks = {
          requestedVehicleType: vehicleType,
          matchingAvailableCount: allSlots.length > 0 ? matchingSlots.length : null,
          totalAvailableCount: allSlots.length > 0 ? availableAll.length : null,
          strictTypeIsolation: true,
          standardBlockedFromEvAndPmr: true,
        };

        if (args.confirm !== true) {
          const planId = `PLAN-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          result = {
            phase: 'plan',
            requiresConfirmation: true,
            planId,
            bookingPlan: {
              guestName,
              guestEmail,
              ...(licensePlate ? { licensePlate } : {}),
              targetSlot,
              vehicleType,
              startTime,
              endTime,
              ...(notes ? { notes } : {}),
              spotChecks,
              policy: 'REWE-EV-ACCESS-GUARDRAIL',
            },
          };
        } else {
          if (typeof createReservation !== 'function') {
            throw makeMcpError(500, 'DEPENDENCY_MISSING', 'createReservation is not configured.');
          }
          const reservation = await createReservation(
            {
              guestName,
              guestEmail,
              licensePlate,
              vehicleType,
              startTime,
              endTime,
              notes,
              requestedBy: req.authUser?.name || req.authUser?.email,
            },
            req.authUser
          );
          result = {
            phase: 'committed',
            reservation,
          };
        }
      } else if (toolName === 'trigger_capacity_alert') {
        if (typeof triggerAlert !== 'function') {
          throw makeMcpError(500, 'DEPENDENCY_MISSING', 'triggerAlert is not configured.');
        }
        const rawChannel = args.channel ? String(args.channel).trim().toLowerCase() : 'all';
        const channel = VALID_ALERT_CHANNELS.has(rawChannel) ? rawChannel : 'all';
        const simulateFull = Boolean(args.simulateFull);
        const results = await triggerAlert({ channel, simulateFull }, req.authUser);
        result = {
          channel,
          simulateFull,
          results,
        };
      }

      const durationMs = Date.now() - startMs;
      await recordAudit(req, toolName, args, 'success', 200, durationMs);
      return { result, durationMs };
    } catch (err) {
      const statusCode = err?.status || 500;
      await recordAudit(req, toolName, args, 'error', statusCode, Date.now() - startMs, err?.message);
      throw err;
    }
  }

  router.get('/api/mcp/tools', requireAuth, (req, res) => {
    const role = req.authUser?.role || 'user';
    res.json({
      server: {
        name: 'rewe-parking-mcp',
        version: '1.0.0',
      },
      role,
      tools: formatToolsForRole(role),
    });
  });

  router.post('/api/mcp', requireAuth, async (req, res) => {
    const body = req.body || {};
    const isJsonRpc = body.jsonrpc === '2.0' || typeof body.method === 'string';

    if (isJsonRpc) {
      const id = body.id ?? null;
      if (body.method === 'tools/list') {
        const role = req.authUser?.role || 'user';
        return res.json({
          jsonrpc: '2.0',
          id,
          result: {
            server: { name: 'rewe-parking-mcp', version: '1.0.0' },
            tools: formatToolsForRole(role),
          },
        });
      }

      if (body.method === 'tools/call') {
        const toolName = body.params?.name;
        const toolArgs = body.params?.arguments || {};
        if (!toolName || typeof toolName !== 'string') {
          return res.status(400).json({
            jsonrpc: '2.0',
            id,
            error: {
              code: -32602,
              message: 'params.name is required for tools/call',
            },
          });
        }
        try {
          const { result } = await executeTool(toolName, toolArgs, req);
          return res.json({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
              structuredContent: result,
            },
          });
        } catch (err) {
          const status = err?.status || 500;
          return res.status(status).json({
            jsonrpc: '2.0',
            id,
            error: {
              code: status === 403 ? 403 : status === 400 ? -32602 : -32000,
              message: err?.message || 'MCP tool execution failed',
              data: { code: err?.code || 'MCP_ERROR' },
            },
          });
        }
      }

      return res.status(400).json({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Unsupported MCP JSON-RPC method '${String(body.method)}'`,
        },
      });
    }

    const toolName = body.tool;
    const toolArgs = body.args || {};
    if (!toolName || typeof toolName !== 'string') {
      return res.status(400).json({
        error: "Request body must specify 'tool' or JSON-RPC 2.0 'method'.",
        code: 'INVALID_REQUEST',
      });
    }

    try {
      const { result, durationMs } = await executeTool(toolName, toolArgs, req);
      return res.json({
        ok: true,
        tool: toolName,
        durationMs,
        result,
      });
    } catch (err) {
      const status = err?.status || 500;
      return res.status(status).json({
        error: err?.message || 'MCP tool execution failed',
        code: err?.code || 'MCP_ERROR',
      });
    }
  });

  router.post('/api/mcp/copilot', requireAuth, async (req, res) => {
    if (req.authUser?.role !== 'admin') {
      return res.status(403).json({
        error: 'Admin privileges required for Ops Copilot.',
        code: 'FORBIDDEN',
      });
    }

    const { prompt, history } = req.body || {};
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({
        error: 'prompt is required.',
        code: 'INVALID_INPUT',
      });
    }

    const geminiPlan = await tryPlanWithGemini(prompt.trim(), history, toolDefinitions);
    const plannedCalls = geminiPlan
      ? geminiPlan.toolCalls
      : planDeterministicToolCalls(prompt.trim(), req.authUser);

    const steps = [];
    let pendingPlan = null;

    for (const call of plannedCalls) {
      const stepStart = Date.now();
      try {
        const { result, durationMs } = await executeTool(call.tool, call.args, req);
        steps.push({
          tool: call.tool,
          args: call.args,
          result,
          durationMs,
        });
        if (call.tool === 'plan_and_commit_reservation' && result?.phase === 'plan') {
          pendingPlan = result;
        }
      } catch (err) {
        steps.push({
          tool: call.tool,
          args: call.args,
          result: { error: err?.message || 'Tool execution failed', code: err?.code || 'MCP_ERROR' },
          error: err?.message || 'Tool execution failed',
          durationMs: Date.now() - stepStart,
        });
      }
    }

    const reply = summarizeCopilotReply(steps, pendingPlan);
    return res.json({
      reply,
      steps,
      pendingPlan,
      engine: geminiPlan ? 'gemini+mcp' : 'deterministic+mcp',
    });
  });

  return router;
}

module.exports = {
  createMcpRouter,
};
