import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import Groq from "groq-sdk";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID;
const CF_API_TOKEN = process.env.CF_API_TOKEN;

app.get("/", (req, res) => {
    res.json({ status: "online", message: "AI Tutor backend is running!" });
});

// 1. Intent Router using active fast model: openai/gpt-oss-20b
async function detectIntent(prompt) {
    const routerResponse = await groq.chat.completions.create({
        model: "openai/gpt-oss-20b",
        messages: [
            {
                role: "system",
                content: `Classify the user's intent into strictly one word: "IMAGE" if they are asking to draw, generate, create, illustrate, or make a picture/diagram/image; otherwise "CHAT". Respond with only IMAGE or CHAT.`
            },
            { role: "user", content: prompt }
        ],
        temperature: 0,
        max_completion_tokens: 50
    });

    const intent = routerResponse.choices[0]?.message?.content?.trim().toUpperCase();
    return intent?.includes("IMAGE") ? "IMAGE" : "CHAT";
}

app.post("/ask-ai", async (req, res) => {
    const { prompt, imageBase64, mimeType } = req.body;

    if (!prompt && !imageBase64) {
        return res.status(400).json({ type: "text", answer: "Please provide a message or an image." });
    }

    try {
        // CASE A: Uploaded Photo -> Active Multimodal Model (qwen/qwen3.8-27b)
        if (imageBase64) {
            const visionResponse = await groq.chat.completions.create({
                model: "qwen/qwen3.8-27b",
                messages: [
                    {
                        role: "user",
                        content: [
                            {
                                type: "text",
                                text: prompt || "Analyze this image and explain it clearly as an academic tutor."
                            },
                            {
                                type: "image_url",
                                image_url: { url: `data:${mimeType || "image/jpeg"};base64,${imageBase64}` }
                            }
                        ]
                    }
                ],
                max_completion_tokens: 1024
            });

            return res.json({
                type: "text",
                answer: visionResponse.choices[0]?.message?.content || "Could not analyze image."
            });
        }

        // CASE B: Text Only -> Route between Cloudflare Image Generation and Chat
        const intent = await detectIntent(prompt);

        if (intent === "IMAGE") {
            if (!CF_ACCOUNT_ID || !CF_API_TOKEN) {
                return res.status(500).json({
                    type: "text",
                    answer: "Cloudflare credentials are missing on the server."
                });
            }

            const cfUrl = [
                "https://cloudflare.com",
                "client",
                "v4",
                "accounts",
                CF_ACCOUNT_ID,
                "ai",
                "run",
                "@cf",
                "black-forest-labs",
                "flux-1-schnell"
            ].join("/");

            const cfResponse = await fetch(cfUrl, {
                method: "POST",
                headers: {
                    Authorization: "Bearer " + CF_API_TOKEN,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    prompt: prompt,
                    steps: 4
                })
            });

            const cfData = await cfResponse.json();

            if (!cfResponse.ok || !cfData.result?.image) {
                console.error("Cloudflare AI Error:", cfData);
                return res.status(500).json({
                    type: "text",
                    answer: "Failed to generate image. Please try another description."
                });
            }

            return res.json({
                type: "image",
                answer: "Here is the generated image:",
                imageUrl: `data:image/jpeg;base64,${cfData.result.image}`
            });
        }

        // CASE C: Standard Chat -> Groq Tutor Agent (openai/gpt-oss-120b)
        const chatResponse = await groq.chat.completions.create({
            model: "openai/gpt-oss-120b",
            messages: [
                {
                    role: "system",
                    content: "You are a helpful, encouraging AI academic tutor assisting students with their lessons."
                },
                { role: "user", content: prompt }
            ],
            temperature: 0.7,
            max_completion_tokens: 1024
        });

        return res.json({
            type: "text",
            answer: chatResponse.choices[0]?.message?.content || "No response from Groq"
        });

    } catch (err) {
        console.error("Server Error:", err);
        return res.status(500).json({
            type: "text",
            answer: "Error connecting to AI services. Check server terminal logs."
        });
    }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, "0.0.0.0", () => {
    console.log(`Merged AI Server running on port ${PORT}`);
});
