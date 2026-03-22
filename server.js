import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';
import { Groq } from 'groq-sdk';
import fs from 'fs';
import path from 'path';

dotenv.config();

const app = express();
const port = process.env.PORT || 8000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public')); // Serve frontend files

// Setup Multer for audio uploads
const upload = multer({ dest: 'uploads/' });

// Initialize Groq client
const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

// 1. Transcribe Endpoint
app.post('/transcribe', upload.single('audio'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No audio file provided' });
        }

        // Rename the uploaded file to include the '.webm' extension so Groq recognizes it
        const originalPath = req.file.path;
        const newPath = `${originalPath}.webm`;
        fs.renameSync(originalPath, newPath);

        // Use Groq's whisper model for blazing fast STT instead of local whisper.cpp
        // since the user's laptop cannot run local models.
        // NOTE: No 'language' param → Whisper auto-detects Hindi, Marathi, English, etc.
        const transcription = await groq.audio.transcriptions.create({
            file: fs.createReadStream(newPath),
            model: 'whisper-large-v3',
            response_format: 'verbose_json', // Returns detected language info
        });

        // Delay cleanup specifically for Windows to prevent EBUSY locks
        // because the Groq SDK read stream might not close instantly.
        setTimeout(() => {
            try {
                if (fs.existsSync(newPath)) fs.unlinkSync(newPath);
            } catch (cleanupErr) {
                console.error('Failed to clean up file:', cleanupErr.message);
            }
        }, 2000);

        res.json({ text: transcription.text, detectedLanguage: transcription.language || 'en' });
    } catch (error) {
        console.error('Transcription error:', error);
        res.status(500).json({ error: 'Transcription failed' });
    }
});

// 2. Chat Endpoint (SSE Streaming)
app.post('/chat', async (req, res) => {
    const { message, detectedLanguage } = req.body;
    
    if (!message) {
        return res.status(400).json({ error: 'Message is required' });
    }

    try {
        // Set up Server-Sent Events (SSE) headers
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        // Build a language-aware system prompt
        const langMap = {
            'hi': 'Hindi', 'mr': 'Marathi', 'en': 'English',
            'ta': 'Tamil', 'te': 'Telugu', 'bn': 'Bengali',
            'gu': 'Gujarati', 'kn': 'Kannada', 'pa': 'Punjabi'
        };
        const langCode = (detectedLanguage || 'en').split('-')[0].toLowerCase();
        const langName = langMap[langCode] || 'the same language as the user';

        const systemPrompt = langCode === 'en'
            ? 'You are Anigrativity, a helpful, highly responsive AI voice assistant. Keep your responses conversational, concise, and natural to read aloud.'
            : `You are Anigrativity, a helpful, highly responsive AI voice assistant. The user is speaking in ${langName}. You MUST respond entirely in ${langName} using the appropriate script (Devanagari for Hindi/Marathi, etc.). Keep your responses conversational, concise, and natural to read aloud. Do NOT respond in English unless the user switches to English.`;

        // Call Groq API with the user's Qwen configuration
        const completion = await groq.chat.completions.create({
            model: 'qwen/qwen3-32b',
            messages: [
                {
                    role: 'system',
                    content: systemPrompt
                },
                {
                    role: 'user',
                    content: message
                }
            ],
            temperature: 0.6,
            max_completion_tokens: 4096,
            top_p: 0.95,
            stream: true,
            stop: null
        });

        // Stream the response back to the client
        for await (const chunk of completion) {
            const content = chunk.choices[0]?.delta?.content || "";
            if (content) {
                // SSE format requires starting with "data: " and ending with double newline
                res.write(`data: ${JSON.stringify({ text: content })}\n\n`);
            }
        }

        res.write('data: [DONE]\n\n');
        res.end();
    } catch (error) {
        console.error('Chat error:', error);
        res.write(`data: ${JSON.stringify({ error: 'Chat generation failed' })}\n\n`);
        res.end();
    }
});

// 3. Speak Endpoint (Kokoro TTS proxy)
app.post('/speak', async (req, res) => {
    const { text } = req.body;
    
    if (!text) {
        return res.status(400).json({ error: 'Text is required' });
    }

    try {
        // Since Kokoro runs on a separate FastAPI server locally according to PRD,
        // we'll attempt to proxy to it. 
        // Note: If you want to use ElevenLabs/OpenAI TTS later to offload laptop processing, change this.
        
        try {
            const response = await fetch('http://127.0.0.1:8001/speak', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text })
            });

            if (!response.ok) {
                throw new Error('Kokoro server HTTP error');
            }

            // Pipe Kokoro audio bytes directly back to the client
            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            res.set('Content-Type', 'audio/wav');
            res.send(buffer);
        } catch (localKokoroError) {
             console.log("Local Kokoro server not running at :8001, returning 503.");
             res.status(503).json({ error: 'Kokoro TTS server is not running on port 8001' });
        }
        
    } catch (error) {
        console.error('Speak error:', error);
        res.status(500).json({ error: 'TTS failed' });
    }
});

app.listen(port, () => {
    console.log(`Anigrativity server dynamically pulsing on http://localhost:${port}`);
});
