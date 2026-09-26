'use client';

/**
 * Real authentication against the cudaweb control plane.
 *
 * The previous implementation was a stub: it generated a base64 "token" from
 * the email address, ignored the password entirely, and auto-logged everyone in
 * as role "user" on first load. Nothing was ever verified, and the role it
 * reported was a constant — so an administrator and an ordinary member were
 * indistinguishable to the UI.
 *
 * This talks to POST {NEXT_PUBLIC_API_URL}/auth/login - where the base URL
 * already ends in /api/v1, so the full path is /api/v1/auth/login - returning:
 *   { access_token, token_type, user: { id, email, username, role,
 *                                       org_id, org_role, is_active } }
 * where role is the global "user" | "admin" and org_role is the per-org
 * "owner" | "admin" | "member".
 */

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

import { isOrgAdmin, isSuperAdmin, roleLabel } from '@/lib/auth/roles';

const AuthContext = createContext(null);

const TOKEN_KEY = 'auth_token';
const USER_KEY = 'auth_user';

function apiBase() {
  const raw = process.env.NEXT_PUBLIC_API_URL || '';
  return raw.replace(/\/+$/, '');
}

/** Normalise the server's user object into the shape the UI consumes. */
function shapeUser(u) {
  if (!u) return null;
  const role = (u.role || 'user').toLowerCase();
  const orgRole = (u.org_role || u.orgRole || '').toLowerCase();
  return {
    id: u.id,
    email: u.email,
    name: u.username || u.name || u.email,
    role,
    orgRole,
    orgId: u.org_id ?? u.orgId ?? null,
    isActive: u.is_active !== 0,
    // Global superadmin - controls all organizations.
    isAdmin: isSuperAdmin(u),
    // Organization admin - the parent node for this org's cudawebDC swarm.
    // Owner is treated as an admin: it is strictly more privileged.
    isOrgAdmin: isOrgAdmin(u),
    // What to CALL this account. Derived from the same rule as the flags
    // above, because a screen that grants admin powers and then labels the
    // person a user has told them something false.
    roleLabel: roleLabel(u)
  };
}

function useAuthState() {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  // Administrator access granted inside cudaweb, which the control plane knows
  // nothing about. Held apart from `user` because it comes from a different
  // service and may simply be unavailable - see the effect below.
  const [cudawebAdmin, setCudawebAdmin] = useState(false);

  /**
   * Ask cudaweb whether this account administers it.
   *
   * Two sources of the same standing, and they answer different halves. The
   * control plane knows the ORGANIZATION role - owner, admin, member - which
   * is about membership and billing. LinkdOut knows about a grant made in the
   * Organization tab, which is about what someone may do in this app and
   * touches neither.
   *
   * Additive only. If LinkdOut is not running - it is a separate service, and
   * it starts with the app - this stays false and the organization role
   * decides on its own, exactly as it did before grants existed. A failure
   * here can never take access away from somebody who has it.
   */
  useEffect(() => {
    if (!token) {
      setCudawebAdmin(false);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/linkdout/me', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        if (!res.ok) return;
        const me = await res.json();
        if (!cancelled) setCudawebAdmin(Boolean(me?.may_create_servers));
      } catch (_) {
        /* LinkdOut is not up; the organization role stands on its own. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Restore a previous session. No auto-login: absence of a token means signed
  // out, which is the whole point of having authentication.
  useEffect(() => {
    try {
      const savedToken = localStorage.getItem(TOKEN_KEY);
      const savedUser = localStorage.getItem(USER_KEY);
      if (savedToken && savedUser) {
        setToken(savedToken);
        // Re-shaped rather than used as it was stored. A session written by an
        // older build carries whatever fields THAT build derived, so trusting
        // it verbatim leaves an administrator restored as an ordinary member
        // until they happen to sign in again. shapeUser reads the raw fields
        // and the derived ones alike, so this is safe for either.
        setUser(shapeUser(JSON.parse(savedUser)));
      }
    } catch (_) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } finally {
      setLoading(false);
    }
  }, []);

  const persist = useCallback((accessToken, shaped) => {
    setToken(accessToken);
    setUser(shaped);
    try {
      localStorage.setItem(TOKEN_KEY, accessToken);
      localStorage.setItem(USER_KEY, JSON.stringify(shaped));
      // Some existing callers read these key names.
      localStorage.setItem('token', accessToken);
    } catch (_) {
      /* storage unavailable - session lasts for this window only */
    }
  }, []);

  const login = useCallback(
    async (email, password) => {
      const base = apiBase();
      if (!base) {
        throw new Error('NEXT_PUBLIC_API_URL is not configured; cannot sign in.');
      }

      let res;
      try {
        res = await fetch(`${base}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
          signal: AbortSignal.timeout(20000)
        });
      } catch (err) {
        throw new Error(
          err.name === 'TimeoutError'
            ? 'Sign-in timed out. Check your network connection.'
            : `Could not reach ${base} — ${err.message}`
        );
      }

      if (!res.ok) {
        let detail = `Sign-in failed (HTTP ${res.status})`;
        try {
          const body = await res.json();
          if (body?.detail) detail = body.detail;
        } catch (_) {
          /* non-JSON error body */
        }
        throw new Error(detail);
      }

      const data = await res.json();
      const accessToken = data.access_token || data.accessToken;
      if (!accessToken) throw new Error('Server did not return an access token.');

      const shaped = shapeUser(data.user);
      persist(accessToken, shaped);
      return { token: accessToken, user: shaped };
    },
    [persist]
  );

  const signup = useCallback(
    async (name, email, password, extra = {}) => {
      const base = apiBase();
      if (!base) throw new Error('NEXT_PUBLIC_API_URL is not configured.');

      const res = await fetch(`${base}/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: name, email, password, ...extra })
      });
      if (!res.ok) {
        let detail = `Sign-up failed (HTTP ${res.status})`;
        try {
          const body = await res.json();
          if (body?.detail) detail = body.detail;
        } catch (_) {
          /* non-JSON error body */
        }
        throw new Error(detail);
      }
      const data = await res.json();
      const accessToken = data.access_token || data.accessToken;
      const shaped = shapeUser(data.user);
      if (accessToken) persist(accessToken, shaped);
      return { token: accessToken, user: shaped };
    },
    [persist]
  );

  const logout = useCallback(() => {
    setUser(null);
    setToken(null);
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
      localStorage.removeItem('token');
    } catch (_) {
      /* nothing to clear */
    }
  }, []);

  return {
    user,
    token,
    loading,
    login,
    signup,
    logout,
    isAuthenticated: Boolean(token && user),
    // Global superadmin across all organizations.
    isAdmin: Boolean(user?.isAdmin),
    // Organization admin: owns the parent node for this org's cudawebDC swarm
    // and sees the Organization tab.
    // Either source is enough: an organization admin administers cudaweb, and
    // so does somebody granted it here.
    isOrgAdmin: Boolean(user?.isOrgAdmin) || cudawebAdmin,
    // Which of the two it came from, for screens that need to say so.
    isCudawebAdminByGrant: cudawebAdmin && !user?.isOrgAdmin,
    role: user?.role || null,
    // What this account is called on screen - see lib/auth/roles.
    roleLabel:
      cudawebAdmin && !user?.isOrgAdmin ? 'cudaweb administrator' : user?.roleLabel || null,
    orgRole: user?.orgRole || null
  };
}

/**
 * Wraps the app so every consumer shares one auth state.
 * app/layout.js mounts this at the root.
 */
export function AuthProvider({ children }) {
  const value = useAuthState();
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

export default useAuth;
