const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../utils/authConfig");

function requireAuth(req, res, next) {
  const authorization = req.get("authorization") || "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : req.cookies?.token;

  if (!token) {
    return res.status(401).json({ message: "Authentication is required" });
  }

  try {
    const payload = jwt.verify(token, getJwtSecret());
    if (!payload.id) {
      return res.status(401).json({ message: "Invalid authentication token" });
    }

    req.userId = payload.id;
    return next();
  } catch (error) {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}

module.exports = requireAuth;
