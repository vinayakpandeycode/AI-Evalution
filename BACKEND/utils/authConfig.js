const DEFAULT_APP_SECRET = "temporary-development-secret";

const getJwtSecret = () => {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET is required in production");
  }
  return DEFAULT_APP_SECRET;
};
const getClientUrl = () =>
  process.env.CLIENT_URL ||
  (process.env.NODE_ENV === "production"
    ? "https://ai-evuation.vercel.app"
    : "http://localhost:5173");
const getGoogleCallbackUrl = () =>
  process.env.GOOGLE_CALLBACK_URL ||
  (process.env.NODE_ENV === "production"
    ? "https://ai-evaluaite-backend.onrender.com/api/auth/google/callback"
    : "http://localhost:5000/api/auth/google/callback");
const getAuthCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  path: "/",
});

module.exports = {
  DEFAULT_APP_SECRET,
  getJwtSecret,
  getClientUrl,
  getGoogleCallbackUrl,
  getAuthCookieOptions,
};
