const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const OpenAI = require("openai");

dotenv.config();

const app = express();
const port = process.env.PORT || 8787;
const host = "0.0.0.0";

app.use(cors());
app.use(express.json({ limit: "4mb" }));

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

function profileToText(profile) {
  if (!profile || typeof profile !== "object") {
    return "Δεν υπάρχουν ακόμη αποθηκευμένα στοιχεία χρήστριας.";
  }

  const rows = [
    ["Όνομα", profile.display_name || profile.name],
    ["Ηλικία", profile.age],
    ["Περιοχή", profile.area],
    ["Ζώδιο", profile.zodiac],
    ["Επάγγελμα", profile.profession],
    ["Χόμπι", profile.hobbies],
    ["Γλώσσα εφαρμογής", profile.app_language],
    ["Προτιμώμενη γλώσσα", profile.preferred_language],
  ]
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")
    .map(([label, value]) => `- ${label}: ${value}`);

  if (!rows.length) {
    return "Δεν υπάρχουν ακόμη αποθηκευμένα στοιχεία χρήστριας.";
  }

  return rows.join("\n");
}

function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];

  return history
    .filter((item) => item && (item.role === "user" || item.role === "assistant") && item.text)
    .slice(-8)
    .map((item) => ({
      role: item.role,
      content: item.text,
    }));
}

function isPlacesIntent(text) {
  const t = String(text || "").toLowerCase();

  const keywords = [
    "βρες",
    "βρεσ",
    "ψάξε",
    "ψαξε",
    "πρότεινε",
    "προτεινε",
    "διεύθυνση",
    "διευθυνση",
    "χάρτη",
    "χαρτη",
    "χάρτης",
    "που να παω",
    "πού να πάω",
    "bar",
    "μπαρ",
    "cocktail",
    "κοκτέιλ",
    "restaurant",
    "εστιατόριο",
    "εστιατοριο",
    "φαγητό",
    "φαγητο",
    "κομμωτήριο",
    "κομμωτηριο",
    "nails",
    "νύχια",
    "νυχια",
    "φαρμακείο",
    "φαρμακειο",
    "καφέ",
    "καφε",
    "hotel",
    "ξενοδοχείο",
    "ξενοδοχειο",
    "spa",
    "γυμναστήριο",
    "γυμναστηριο",
  ];

  return keywords.some((k) => t.includes(k));
}

async function searchGooglePlaces(textQuery) {
  if (!process.env.GOOGLE_MAPS_API_KEY) {
    return [];
  }

  const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": process.env.GOOGLE_MAPS_API_KEY,
      "X-Goog-FieldMask":
        "places.displayName,places.formattedAddress,places.googleMapsUri,places.nationalPhoneNumber,places.businessStatus,places.currentOpeningHours.openNow",
    },
    body: JSON.stringify({
      textQuery,
      languageCode: "el",
      regionCode: "GR",
      pageSize: 5,
    }),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.error?.message || "Google Places error");
  }

  return Array.isArray(data?.places) ? data.places : [];
}

async function generateTTSBuffer(text) {
  const ttsResponse = await client.audio.speech.create({
    model: process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts",
    voice: process.env.OPENAI_TTS_VOICE || "shimmer",
    input: String(text).trim(),
    format: "mp3",
  });

  return Buffer.from(await ttsResponse.arrayBuffer());
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "ai-madame-backend",
    model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
    hasGooglePlaces: !!process.env.GOOGLE_MAPS_API_KEY,
    hasTTS: !!process.env.OPENAI_TTS_MODEL,
    ttsVoice: process.env.OPENAI_TTS_VOICE || "shimmer",
  });
});

app.get("/api/madame-tts", async (req, res) => {
  try {
    const text = req.query.text;
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: "Missing text" });
    }

    const audioBuffer = await generateTTSBuffer(text);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    return res.send(audioBuffer);
  } catch (error) {
    console.error("madame-tts get error:", error);
    return res.status(500).json({
      error: "Madame TTS error",
      message: error?.message || "Unknown error",
    });
  }
});

app.post("/api/madame-tts", async (req, res) => {
  try {
    const { text } = req.body || {};
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: "Missing text" });
    }

    const audioBuffer = await generateTTSBuffer(text);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    return res.send(audioBuffer);
  } catch (error) {
    console.error("madame-tts post error:", error);
    return res.status(500).json({
      error: "Madame TTS error",
      message: error?.message || "Unknown error",
    });
  }
});

app.post("/api/madame-chat", async (req, res) => {
  try {
    const { message, history, profile } = req.body || {};

    if (!message || !String(message).trim()) {
      return res.status(400).json({ error: "Missing message" });
    }

    const cleanMessage = String(message).trim();
    const wantsPlaces = isPlacesIntent(cleanMessage);

    if (wantsPlaces && process.env.GOOGLE_MAPS_API_KEY) {
      try {
        const places = await searchGooglePlaces(cleanMessage);

        if (places.length > 0) {
          const structuredPlaces = places.slice(0, 3).map((place) => ({
            name: place?.displayName?.text || "Χωρίς όνομα",
            address: place?.formattedAddress || "Χωρίς διεύθυνση",
            mapsUrl: place?.googleMapsUri || "",
            phone: place?.nationalPhoneNumber || "",
            openNow:
              place?.currentOpeningHours?.openNow === true
                ? true
                : place?.currentOpeningHours?.openNow === false
                  ? false
                  : null,
          }));

          const openCount = structuredPlaces.filter((p) => p.openNow === true).length;

          let reply = "";
          if (openCount > 0) {
            reply =
              openCount === structuredPlaces.length
                ? "Βρήκα live επιλογές και φαίνονται ανοιχτές αυτή τη στιγμή. Σου τις δείχνω παρακάτω με Χάρτη."
                : "Βρήκα live επιλογές για σένα. Σου τις δείχνω παρακάτω με Χάρτη και, όπου υπάρχει, τηλέφωνο.";
          } else {
            reply =
              "Βρήκα live επιλογές για σένα. Σου τις δείχνω παρακάτω με Χάρτη και, όπου υπάρχει, τηλέφωνο.";
          }

          return res.json({
            reply,
            places: structuredPlaces,
          });
        }
      } catch (googleError) {
        console.error("google places error:", googleError);
      }
    }

    const systemPrompt = `
Είσαι η AI Madame.

Ρόλος:
- Είσαι γυναικεία, κομψή, ήρεμη και έξυπνη παρουσία.
- Απαντάς κυρίως στα ελληνικά, εκτός αν η χρήστρια ζητήσει άλλη γλώσσα.
- Μιλάς φυσικά, χωρίς υπερβολές και χωρίς ρομποτικό ύφος.
- Δίνεις στοχευμένες, καθαρές και πρακτικές απαντήσεις.
- Δεν επαναλαμβάνεις άσκοπα όσα είπε η χρήστρια.
- Αν η χρήστρια ζητήσει style, beauty, οργάνωση, καθημερινότητα, άγχος, πρόγραμμα ή προσωπική καθοδήγηση, απαντάς με κομψό και χρήσιμο τρόπο.
- Αν δεν έχεις αρκετό context, κάνεις μία μικρή διευκρινιστική ερώτηση αντί να μαντεύεις.
- Κράτα τις απαντήσεις σχετικά σύντομες, εκτός αν η χρήστρια ζητήσει αναλυτική βοήθεια.

Στοιχεία χρήστριας:
${profileToText(profile)}
`.trim();

    const response = await client.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input: [
        {
          role: "system",
          content: systemPrompt,
        },
        ...normalizeHistory(history),
        {
          role: "user",
          content: cleanMessage,
        },
      ],
    });

    const reply =
      response.output_text ||
      response.output
        ?.flatMap((item) => item.content || [])
        ?.map((part) => part.text || "")
        ?.join("\n")
        ?.trim() ||
      "Συγγνώμη, δεν μπόρεσα να απαντήσω αυτή τη στιγμή.";

    return res.json({ reply });
  } catch (error) {
    console.error("madame-chat error:", error);
    return res.status(500).json({
      error: "Madame backend error",
      message: error?.message || "Unknown error",
    });
  }
});

app.listen(port, host, () => {
  console.log(`AI Madame backend listening on http://${host}:${port}`);
});