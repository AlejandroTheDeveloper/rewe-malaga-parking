const crypto = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');

const SESSION_COOKIE_NAME = 'rewe_parking_session';
const ROLE_OVERRIDE_COOKIE_NAME = 'rewe_parking_role_override';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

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

function parseCookies(headerValue) {
  if (!headerValue) return {};
  const result = {};
  for (const part of headerValue.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

class AuthService {
  constructor(firebaseAuthEnabled) {
    this.firebaseAuthEnabled = Boolean(firebaseAuthEnabled);
    this.sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
    this.demoSwitchEnabled = process.env.DISABLE_DEMO_SWITCH !== 'true';
    this.adminPassword = process.env.AUTH_ADMIN_PASSWORD || 'rewe-admin-2026';
    this.userPassword = process.env.AUTH_USER_PASSWORD || 'rewe-user-2026';

    const rawAdmins = process.env.ADMIN_EMAILS
      ? process.env.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
      : [];
    this.hasExplicitAdminAllowlist = rawAdmins.length > 0;
    this.adminEmails = new Set(['youssef.ayad@rewe-group.com', ...rawAdmins]);

    this.adminUser = {
      id: 'admin-youssef',
      email: 'youssef.ayad@rewe-group.com',
      name: 'Youssef Ayad',
      role: 'admin',
    };

    this.normalUser = {
      id: 'user-employee',
      email: 'employee@rewe-group.com',
      name: 'REWE Employee',
      role: 'user',
    };
  }

  getDemoUser(role) {
    return role === 'admin' ? { ...this.adminUser } : { ...this.normalUser };
  }

  authenticateCredentials(email, password) {
    const normalized = String(email || '').trim().toLowerCase();
    if (normalized === this.adminUser.email && safeStringEqual(password, this.adminPassword)) {
      return { ...this.adminUser };
    }
    if (normalized === this.normalUser.email && safeStringEqual(password, this.userPassword)) {
      return { ...this.normalUser };
    }
    return null;
  }

  signValue(payloadObj) {
    const encoded = base64UrlEncode(JSON.stringify(payloadObj));
    const sig = base64UrlEncode(
      crypto.createHmac('sha256', this.sessionSecret).update(encoded).digest()
    );
    return `${encoded}.${sig}`;
  }

  verifySignedValue(token) {
    if (!token || typeof token !== 'string') return null;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    if (!encoded || !sig) return null;

    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', this.sessionSecret).update(encoded).digest()
    );
    if (!safeStringEqual(sig, expectedSig)) return null;

    try {
      const parsed = JSON.parse(base64UrlDecode(encoded));
      if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  setCookie(req, res, name, value) {
    const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
    res.cookie(name, value, {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(isSecure),
      maxAge: SESSION_TTL_MS,
      path: '/',
    });
  }

  setSessionCookie(req, res, user) {
    const token = this.signValue({ user, exp: Date.now() + SESSION_TTL_MS });
    this.setCookie(req, res, SESSION_COOKIE_NAME, token);
  }

  setRoleOverrideCookie(req, res, role) {
    const token = this.signValue({ role, exp: Date.now() + SESSION_TTL_MS });
    this.setCookie(req, res, ROLE_OVERRIDE_COOKIE_NAME, token);
  }

  clearCookies(res) {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.clearCookie(ROLE_OVERRIDE_COOKIE_NAME, { path: '/' });
  }

  resolveRoleForEmail(email) {
    const normalized = String(email || '').trim().toLowerCase();
    // In production or whenever ADMIN_EMAILS is configured, enforce strict allowlist
    if (this.hasExplicitAdminAllowlist || process.env.NODE_ENV === 'production') {
      return this.adminEmails.has(normalized) ? 'admin' : 'user';
    }
    return 'admin';
  }

  async resolveUserFromRequest(req) {
    const cookies = parseCookies(req.headers.cookie);

    // 1. Check Firebase Bearer token if provided & Firebase Auth is enabled
    const authHeader = req.headers.authorization || '';
    if (this.firebaseAuthEnabled && authHeader.startsWith('Bearer ')) {
      const idToken = authHeader.slice('Bearer '.length).trim();
      if (idToken) {
        try {
          const decoded = await getAuth().verifyIdToken(idToken);
          const email = decoded.email || `${decoded.uid}@firebase.user`;
          const name = decoded.name || email.split('@')[0] || 'REWE User';
          let role = this.resolveRoleForEmail(email);

          // Allow demo role switching on top of Firebase session if enabled
          if (this.demoSwitchEnabled && cookies[ROLE_OVERRIDE_COOKIE_NAME]) {
            const override = this.verifySignedValue(cookies[ROLE_OVERRIDE_COOKIE_NAME]);
            if (override && (override.role === 'admin' || override.role === 'user')) {
              role = override.role;
            }
          }

          return { id: decoded.uid, email, name, role };
        } catch {
          return null;
        }
      }
    }

    // 2. Check signed session cookie (credential login / demo switch)
    if (cookies[SESSION_COOKIE_NAME]) {
      const payload = this.verifySignedValue(cookies[SESSION_COOKIE_NAME]);
      if (
        payload?.user &&
        (payload.user.role === 'admin' || payload.user.role === 'user')
      ) {
        return payload.user;
      }
    }

    // 3. Check Cloud Run IAP header
    const rawIap = req.get('x-goog-authenticated-user-email');
    if (rawIap) {
      const email = rawIap.replace(/^accounts\.google\.com:/i, '').trim().toLowerCase();
      if (email) {
        return {
          id: `iap-${email}`,
          email,
          name: email.split('@')[0] || email,
          role: this.resolveRoleForEmail(email),
        };
      }
    }

    return null;
  }
}

module.exports = { AuthService };
