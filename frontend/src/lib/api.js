import axios from "axios";

// Dev: Vite proxy. Single-service prod: same-origin "/api".
// Split deploy (frontend on Vercel, backend on Render): set VITE_API_URL to the
// backend's API base, e.g. https://mailflow-api.onrender.com/api
export const API_BASE = import.meta.env.VITE_API_URL || "/api";
export const api = axios.create({ baseURL: API_BASE });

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
