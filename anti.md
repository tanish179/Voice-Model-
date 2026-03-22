PRD — Voice Chatbot (Anigrativity)
Version: 1.0 | Stack: Whisper.cpp · Ollama qwen2.5 · Kokoro TTS

Overview
A real-time voice chatbot with a dark glassmorphic UI. User speaks → Whisper transcribes → Ollama responds → Kokoro speaks back. Designed to feel like a living interface — waveforms pulse, orbs breathe, responses stream character by character.

Architecture
Mic input → Whisper.cpp (STT) → Ollama qwen2.5:7b → Kokoro TTS → Speaker
                                       ↑
                               Node.js API server (Express)

Screens & Components
1. Central Orb (idle / listening / thinking / speaking states)

Idle: slow pulse, dim glow, teal ring
Listening: bright waveform ring animates around orb, mic icon inside
Thinking: spinning arc segments, amber glow
Speaking: concentric ripples emit outward, coral glow

2. Waveform Visualizer

Live mic input bar visualizer (Web Audio API, AnalyserNode)
32–64 bars, height driven by frequency data
Color shifts teal → amber as volume increases

3. Transcript Panel

Floating card, frosted glass (backdrop-filter: blur)
User speech appears on right (teal pill), bot response streams on left (coral pill)
Auto-scroll, max 6 messages visible, fade-out at top

4. Model Status Bar

Bottom strip: STT ping, LLM ping, TTS ping (color coded green/amber/red)
Shows current model name: whisper:small · qwen2.5:7b · kokoro


Backend (Node.js / Express)
EndpointMethodAction/transcribePOSTAccepts .wav blob → calls Whisper.cpp → returns text/chatPOSTAccepts transcript → streams Ollama response via SSE/speakPOSTAccepts text → calls Kokoro → returns audio stream
Whisper call:
jsexecSync(`./whisper.cpp/main -m models/ggml-small.bin -f input.wav --output-txt`)
Ollama call:
jsfetch('http://localhost:11434/api/generate', {
  method: 'POST',
  body: JSON.stringify({ model: 'qwen2.5:7b', prompt, stream: true })
})
Kokoro call:
python# kokoro_server.py (FastAPI)
from kokoro import KPipeline
pipeline = KPipeline(lang_code='a')
# POST /speak → returns audio bytes
```

---

### Frontend (HTML + Vanilla JS)
```
index.html
  └── orb.js          — state machine (idle/listen/think/speak)
  └── waveform.js     — Web Audio API visualizer
  └── chat.js         — SSE consumer, message renderer
  └── recorder.js     — MediaRecorder → WAV blob → POST /transcribe
  └── style.css       — dark theme, glassmorphic cards, neon accents
Color tokens:
css--bg: #080c12;
--surface: rgba(255,255,255,0.04);
--teal: #00e5c3;
--amber: #f5a623;
--coral: #ff5f5f;
--text: #d4e0f0;
```

---

### User Flow
```
1. Page loads → orb idle pulse
2. User taps orb → MediaRecorder starts, waveform activates (LISTENING)
3. User taps again or 2s silence → recording stops, blob sent to /transcribe
4. Transcript appears in panel → POST to /chat (THINKING, amber glow)
5. SSE streams tokens → text streams into chat bubble (SPEAKING, coral ripple)
6. /speak fires with full response → Kokoro audio plays via <audio>
7. Orb returns to idle
```

---

### State Machine
```
IDLE → [tap] → LISTENING → [stop/silence] → TRANSCRIBING
     → THINKING → SPEAKING → IDLE

Key Technical Notes

Use MediaRecorder with audio/webm, convert to WAV via ffmpeg before Whisper
Whisper small model for speed; swap to medium for Hindi/multilingual
Kokoro runs as a separate FastAPI microservice on port 8001
Ollama must have qwen2.5:7b pulled: ollama pull qwen2.5:7b
Frontend polls /health every 5s to update status bar pings
All three services (Express, Ollama, Kokoro) run concurrently via concurrently in package.json


Milestones
#TaskEst.1Backend: /transcribe endpoint + Whisper integration2h2Backend: /chat SSE + Ollama streaming1h3Backend: /speak + Kokoro FastAPI server2h4Frontend: orb + state machine + waveform3h5Frontend: chat panel + SSE consumer1h6End-to-end test + silence detection1h
Total: ~10h
