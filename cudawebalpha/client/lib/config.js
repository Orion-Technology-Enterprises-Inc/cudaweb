// Backend API configuration
//
// Two environment variables have historically described the same thing, and
// only one of them is actually set in this app:
//
//   NEXT_PUBLIC_API_URL      = https://api.alphaweb.space/api/v1   (set, and
//                              already carrying the /api/v1 suffix)
//   NEXT_PUBLIC_BACKEND_URL  = unset
//
// This file read only the second one, so API_BASE_URL fell back to
// http://localhost:8000/api/v1 - an address nothing listens on in a packaged
// install. Every server route built on it therefore failed silently against a
// refused connection: organization files, the LinkdOut proxy, peer file
// registration, and cudawebDC coordinator discovery, which is why a member's
// machine could never find the swarm it belonged to.
//
// lib/messaging/alphaweb.js had already worked around this locally. Preferring
// the configured value here fixes it for every caller instead of one.

const configuredApi = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/+$/, '');

export const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL ||
  // Strip the version suffix back off, for the callers that want an origin.
  configuredApi.replace(/\/api\/v1$/, '') ||
  'http://localhost:8000';

export const API_BASE_URL = configuredApi || `${BACKEND_URL}/api/v1`;
