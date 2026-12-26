import axios from "axios";

// Dev: Vite proxy. Single-service prod: same-origin "/api".
// Split deploy (frontend on Vercel, backend on Render): set VITE_API_URL to the
// backend's API base, e.g. https://mailflow-api.onrender.com/api
export const API_BASE = import.meta.env.VITE_API_URL || "/api";
export const api = axios.create({ baseURL: API_BASE });

export function getRole() {
  return localStorage.getItem("mf_role") || "guest";
}
export function isOwner() {
  return getRole() === "owner";
}

// Attach the auth token on every request.
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("mf_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// On an expired/invalid session, drop the token and bounce to login.
api.interceptors.response.use(
  (r) => r,
  (err) => {
    const url = err.config?.url || "";
    if (err.response?.status === 401 && !url.includes("/login")) {
      localStorage.removeItem("mf_token");
      localStorage.removeItem("mf_role");
      if (!location.hash.includes("login")) location.reload();
    }
    return Promise.reject(err);
  }
);

export const endpoints = {
  templates: "/templates",
  settings: "/settings",
  import: "/import",
  send: "/send",
  history: "/history",
  analytics: "/analytics",
  drafts: "/drafts",
  companies: "/companies",
};
