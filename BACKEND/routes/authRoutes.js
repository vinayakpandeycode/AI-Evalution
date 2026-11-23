const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const passport = require("passport");
const User = require("../models/User.js");
const {
  getJwtSecret,
  getClientUrl,
  getAuthCookieOptions,
} = require("../utils/authConfig");
const requireAuth = require("../middleware/requireAuth");

const router = express.Router();

router.post("/signup", async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    const normalizedEmail =
      typeof email === "string" ? email.trim().toLowerCase() : "";

    if (
      typeof username !== "string" ||
      !username.trim() ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
      typeof password !== "string" ||
      password.length < 8
    ) {
      return res.status(400).json({
        msg: "Enter a name, a valid email address, and a password with at least 8 characters.",
      });
    }

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({ msg: "User already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = new User({
      name: username.trim(),
      email: normalizedEmail,
      password: hashedPassword,
    });
    await user.save();

    const token = jwt.sign({ id: user._id }, getJwtSecret(), {
      expiresIn: "1h",
    });

    res
      .cookie("token", token, getAuthCookieOptions())
      .status(201)
      .json({ token, msg: "Signup successful" });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ msg: "User already exists" });
    }
    console.error(err);
    res.status(500).json({ msg: "Server error" });
  }
});

router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const normalizedEmail =
      typeof email === "string" ? email.trim().toLowerCase() : "";

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
      typeof password !== "string" ||
      !password
    ) {
      return res.status(400).json({ msg: "Email and password are required." });
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user?.password) {
      return res.status(401).json({ msg: "Invalid credentials" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ msg: "Invalid credentials" });
    }

    const token = jwt.sign({ id: user._id }, getJwtSecret(), {
      expiresIn: "1h",
    });

    res
      .cookie("token", token, getAuthCookieOptions())
      .json({ token, msg: "Login successful" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ msg: "Server error" });
  }
});

router.post("/logout", (req, res) => {
  res.clearCookie("token", getAuthCookieOptions());
  res.status(200).json({ msg: "Logout successful" });
});

router.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.userId).select("_id name email");
    if (!user) {
      return res.status(401).json({ msg: "Authentication is required" });
    }
    return res.json({
      id: user._id,
      name: user.name,
      email: user.email,
    });
  } catch {
    return res.status(401).json({ msg: "Invalid authentication token" });
  }
});

router.post("/change-password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (
    typeof currentPassword !== "string" ||
    typeof newPassword !== "string" ||
    newPassword.length < 8
  ) {
    return res.status(400).json({
      msg: "Enter the current password and a new password with at least 8 characters.",
    });
  }

  try {
    const user = await User.findById(req.userId);
    if (!user?.password) {
      return res.status(400).json({
        msg: "This account does not use a password. Sign in with Google.",
      });
    }
    if (!(await bcrypt.compare(currentPassword, user.password))) {
      return res.status(401).json({ msg: "Current password is incorrect" });
    }

    user.password = await bcrypt.hash(newPassword, 10);
    await user.save();
    return res.json({ msg: "Password changed successfully" });
  } catch (error) {
    console.error("Could not change password:", error);
    return res.status(500).json({ msg: "Could not change password" });
  }
});

router.get(
  "/google",
  passport.authenticate("google", { scope: ["profile", "email"] })
);

router.get(
  "/google/callback",
  passport.authenticate("google", { session: false }),
  (req, res) => {
    const token = jwt.sign({ id: req.user._id }, getJwtSecret(), {
      expiresIn: "1h",
    });

    res.cookie("token", token, getAuthCookieOptions());
    res.redirect(`${getClientUrl()}?token=${token}`);
  }
);

module.exports = router;
