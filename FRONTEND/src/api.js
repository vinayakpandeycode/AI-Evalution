import axios from "axios";

const configuredBackendUrl = import.meta.env.VITE_BACKEND_URL?.trim();

const BACKEND_URL = configuredBackendUrl
  ? configuredBackendUrl.replace(/\/+$/, "")
  : "https://ai-evaluaite-backend2.vercel.app";

export const API_BASE_URL = (
  configuredBackendUrl || defaultBackendUrl
).replace(/\/+$/, "");

export function getAuthHeaders(extraHeaders = {}) {
  const token = localStorage.getItem("token");
  return {
    ...extraHeaders,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export function getUsableStoredToken() {
  const token = localStorage.getItem("token");
  if (!token) return null;

  try {
    const payloadPart = token.split(".")[1];
    if (!payloadPart) throw new Error("Invalid token");
    const payload = JSON.parse(atob(payloadPart.replace(/-/g, "+").replace(/_/g, "/")));
    if (payload.exp && payload.exp * 1000 <= Date.now()) {
      localStorage.removeItem("token");
      return null;
    }
    return token;
  } catch {
    localStorage.removeItem("token");
    return null;
  }
}

export function clearAuthAndRedirect() {
  localStorage.removeItem("token");
  window.location.hash = "#/login";
}

export function handleUnauthorized(error) {
  if (error?.response?.status === 401) {
    clearAuthAndRedirect();
  }
  return error;
}

axios.interceptors.response.use(
  (response) => response,
  (error) => {
    handleUnauthorized(error);
    return Promise.reject(error);
  }
);
