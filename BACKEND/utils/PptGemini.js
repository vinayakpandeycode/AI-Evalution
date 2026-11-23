const PptxGenJS = require("pptxgenjs");
const { requestJson } = require("./openRouterClient");

const generateSlides = async (topic) => {
  if (typeof topic !== "string" || !topic.trim() || topic.trim().length > 200) {
    throw new Error("Enter a topic of 200 characters or fewer.");
  }

  const parsed = await requestJson({
    model: process.env.OPENROUTER_MODEL || "openrouter/free",
    temperature: 0.4,
    maxTokens: 3000,
    messages: [
      {
        role: "system",
        content:
          "Create educational PowerPoint slide content and return only valid JSON.",
      },
      {
        role: "user",
        content: `Create exactly 5 educational slides about "${topic.trim()}". Return {"slides":[{"subheading":"...","content":["bullet 1","bullet 2","bullet 3","bullet 4","bullet 5"]}]}. Every slide must have exactly 5 clear bullets, each no more than 20 words.`,
      },
    ],
  });

  if (!Array.isArray(parsed.slides) || parsed.slides.length !== 5) {
    throw new Error("OpenRouter did not return exactly 5 slides.");
  }
  return parsed.slides.map((slide, index) => {
    const points = Array.isArray(slide.content)
      ? slide.content.map((point) => String(point).trim())
      : [];
    if (
      !String(slide.subheading || "").trim() ||
      points.length !== 5 ||
      points.some((point) => !point || point.split(/\s+/).length > 20)
    ) {
      throw new Error(`OpenRouter returned invalid content for slide ${index + 1}.`);
    }
    return {
      title: `Slide ${index + 1}`,
      subheading: String(slide.subheading).trim(),
      content: points.join("\n"),
    };
  });
};


const generatePPT = async (topic, slidesData) => {
  try {
    console.log("📊 Creating PowerPoint file...");
    console.log("📌 Topic:", topic);

    const ppt = new PptxGenJS();

    ppt.layout = "LAYOUT_WIDE";
    ppt.author = "AI-EvaluAIte";
    ppt.subject = topic;
    ppt.title = topic;
    ppt.company = "AI-EvaluAIte";
    ppt.lang = "en-US";

    slidesData.forEach((slideData, index) => {
      const { subheading, content } = slideData;

      const slide = ppt.addSlide();

      slide.background = {
        color: "FFA500",
      };

      slide.addText(`Slide ${index + 1}: ${subheading}`, {
        x: "10%",
        y: "10%",
        w: "80%",
        h: "15%",
        fontSize: 28,
        bold: true,
        color: "000000",
        align: "center",
        valign: "mid",
      });

      const bulletPoints = content
        .split("\n")
        .map((point) => point.trim())
        .filter(Boolean)
        .map((point) => ({
          text: point,
          options: {
            bullet: {
              indent: 18,
            },
            hanging: 3,
            fontSize: 20,
            color: "FFFFFF",
          },
        }));

      slide.addText(bulletPoints, {
        x: "10%",
        y: "30%",
        w: "80%",
        h: "60%",
        fontSize: 20,
        color: "FFFFFF",
        align: "left",
        valign: "top",
        breakLine: true,
        margin: 0.08,
      });
    });

    const fileName = `lecture_${Date.now()}.pptx`;

    const filePath = require("path").join(
      process.cwd(),
      fileName
    );

    await ppt.writeFile({
      fileName: filePath,
    });

    console.log("✅ PPT generated successfully:");
    console.log(filePath);

    return fileName;
  } catch (error) {
    console.error(
      "❌ generatePPT error:",
      error.message || error
    );

    throw error;
  }
};


module.exports = {
  generateSlides,
  generatePPT,
};