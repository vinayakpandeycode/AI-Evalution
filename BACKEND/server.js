
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const session = require("express-session");
const passport = require("passport");
const cookieParser = require("cookie-parser");

const { getJwtSecret } = require("./utils/authConfig");
const { getTextModel, getVisionModel } = require("./utils/openRouterClient");

require("./utils/passport");

const evaluationRoutes = require("./routes/EvaluationRoute");
const marksRoutes = require("./routes/MarksRoute");
const authRoutes = require("./routes/authRoutes");
const pptRoutes = require("./routes/pptRoutes");
const aiRoutes = require("./routes/AIRoute");
const studyRoutes = require("./routes/studyRoutes");

const app = express();

// CORS CONFIGURATION

const allowedOrigins = [
  process.env.CLIENT_URL,
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "https://ai-evuation.vercel.app",
  "https://ai-evalution-jade.vercel.app",
  "https://ai-evalution-qhwf.vercel.app",
  "https://ai-evalution-f3jxwqv6p-vinayak-bd9a.vercel.app",
].filter(Boolean);


console.log("Allowed CORS origins:");
console.log(allowedOrigins);

app.use(
  cors({
    origin: (origin, callback) => {
      const isAllowedVercelPreview =
  /^https:\/\/ai-evalution-[a-z0-9-]+-vinayak-bd9a\.vercel\.app$/.test(
    origin || ""
  );

if (
  !origin ||
  allowedOrigins.includes(origin) ||
  isAllowedVercelPreview
) {
  return callback(null, true);
}

      console.error("CORS blocked origin:", origin);
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    preflightContinue: false,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    optionsSuccessStatus: 204,
  })
);

// BODY PARSING
app.use(express.json({ limit: "1mb" }));

// COOKIE PARSER
app.use(cookieParser());

// SESSION
app.use(
  session({
    secret: getJwtSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === "production",
      sameSite:
        process.env.NODE_ENV === "production" ? "none" : "lax",
      httpOnly: true,
    },
  })
);

// PASSPORT
app.use(passport.initialize());
app.use(passport.session());

// MONGODB CONNECTION
if (!process.env.MONGO_URI) {
  console.error("[MongoDB] MONGO_URI is not configured.");
} else {
  mongoose
    .connect(process.env.MONGO_URI)
    .then(() => {
      console.log("[MongoDB] Connected successfully.");
    })
    .catch((err) => {
      console.error("[MongoDB] Connection failed:", {
        name: err.name,
        message: err.message,
        code: err.code,
        cause: err.cause
          ? {
              name: err.cause.name,
              message: err.cause.message,
              code: err.cause.code,
            }
          : undefined,
      });

      // Individual MongoDB server diagnostics
      const servers = err.reason?.servers;

      if (servers instanceof Map) {
        for (const [address, server] of servers.entries()) {
          console.error("[MongoDB] Server detail:", {
            address,
            errorName: server.error?.name,
            errorMessage: server.error?.message,
            errorCode: server.error?.code,
          });
        }
      }
    });
}

// API ROUTES
app.use("/api/evaluations", evaluationRoutes);
app.use("/api/data", marksRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/ppt", pptRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/study", studyRoutes);

// HEALTH CHECK
app.get("/api/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    message: "AI-EvaluAIte backend is running",
    database:
      mongoose.connection.readyState === 1
        ? "connected"
        : "disconnected",
    openRouter: {
      configured: Boolean(process.env.OPENROUTER_API_KEY),
      textModel: getTextModel(),
      visionModel: getVisionModel(),
      visionModelExplicitlyConfigured: Boolean(
        process.env.OPENROUTER_VISION_MODEL
      ),
    },
  });
});

// ROOT ROUTE
app.get("/", (req, res) => {
  res.status(200).json({
    message: "AI-EvaluAIte backend is running",
  });
});

// 404 ROUTE
app.use((req, res) => {
  res.status(404).json({
    message: "Route not found",
  });
});

// GLOBAL ERROR HANDLER
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  console.error("Unhandled API error:", error.message);

  const status =
    error.status ||
    error.statusCode ||
    (error instanceof SyntaxError ? 400 : 500);

  return res.status(status).json({
    message:
      status >= 500
        ? "An unexpected server error occurred."
        : error.message || "The request could not be completed.",
  });
});

// LOCAL SERVER
const PORT = process.env.PORT || 5000;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

// VERCEL EXPORT
module.exports = app;

// PROCESS ERROR HANDLERS
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
});
