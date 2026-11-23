const express = require("express");
const requireAuth = require("../middleware/requireAuth");
const { requestChat, getTextModel } = require("../utils/openRouterClient");

const router = express.Router();

router.post("/generate-answer", requireAuth, async (req, res) => {
  try {
    const question = req.body?.question;

    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.trim().length > 12000
    ) {
      return res.status(400).json({
        error: "Enter a question of 12,000 characters or fewer.",
      });
    }

    const text = await requestChat({
      model: getTextModel(),
      temperature: 0.4,
      maxTokens: 2000,
      messages: [
        {
          role: "system",
          content:
            "Answer the academic question clearly and accurately. State uncertainty rather than inventing unsupported facts.",
        },
        { role: "user", content: question.trim() },
      ],
    });

    return res.json({
      text,
    });
  } catch (error) {
    console.error("Generate-answer request failed:", error.message);
    return res.status(error.status || 502).json({
      error: error.message || "Failed to generate answer.",
    });
  }
});

module.exports = router;