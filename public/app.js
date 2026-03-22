// Initialize Lucide icons
lucide.createIcons();

// ─── STATE MACHINE ────────────────────────────────────────────────────────────
const STATES = {
    IDLE:      'idle',
    LISTENING: 'listening',
    THINKING:  'thinking',
    SPEAKING:  'speaking'
};

let currentState     = STATES.IDLE;
let isCallActive      = false;
let pipelineRunning   = false;
let mediaRecorder     = null;
let audioChunks       = [];

// ─── DOM ELEMENTS ─────────────────────────────────────────────────────────────
const orbButton       = document.getElementById('orbButton');
const transcriptPanel = document.getElementById('transcriptPanel');
const canvas          = document.getElementById('waveformCanvas');
const ctx             = canvas.getContext('2d');
const sttPing         = document.getElementById('stt-ping');
const llmPing         = document.getElementById('llm-ping');
const ttsPing         = document.getElementById('tts-ping');

// ─── AUDIO VISUALISER VARIABLES ───────────────────────────────────────────────
let audioContext, analyser, microphone, animationId = null;

// ─── AUDIO RECORDING (MediaRecorder) ──────────────────────────────────────────
async function startRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaRecorder = new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) {
                audioChunks.push(event.data);
            }
        };

        mediaRecorder.onstop = async () => {
            const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
            if (audioBlob.size > 1000) { // basic check for non-empty audio
                processAudio(audioBlob);
            } else {
                console.log('Audio too short, ignoring.');
                if (isCallActive) changeState(STATES.IDLE);
            }
            // Stop all tracks to release the microphone
            stream.getTracks().forEach(track => track.stop());
        };

        mediaRecorder.start();
        changeState(STATES.LISTENING);
    } catch (err) {
        console.error('Microphone access denied:', err);
        alert('Microphone access denied. Please allow mic access and refresh.');
        isCallActive = false;
        changeState(STATES.IDLE);
    }
}

function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop();
    }
}

async function processAudio(audioBlob) {
    if (!isCallActive) return;
    
    changeState(STATES.THINKING);
    setPing(sttPing, 'warn');

    // Create a preview pill for transcribing status
    const id = appendMessage('Transcribing...', 'user');
    const userPill = document.getElementById(id);

    try {
        const formData = new FormData();
        formData.append('audio', audioBlob, 'recording.webm');

        const response = await fetch('/transcribe', {
            method: 'POST',
            body: formData
        });

        if (!response.ok) throw new Error('Transcription failed');
        
        const data = await response.json();
        const transcript = data.text.trim();
        const detectedLanguage = data.detectedLanguage || 'en';
        console.log(`[Language] Whisper detected: ${detectedLanguage}`);

        if (transcript) {
            userPill.innerText = transcript;
            setPing(sttPing, 'idle');
            runPipeline(transcript, detectedLanguage);
        } else {
            userPill.remove();
            setPing(sttPing, 'error');
            console.log('No speech detected in audio.');
            if (isCallActive) changeState(STATES.IDLE);
        }
    } catch (err) {
        console.error('Transcription error:', err);
        userPill.innerText = '⚠️ Transcription failed.';
        setPing(sttPing, 'error');
        if (isCallActive) setTimeout(() => changeState(STATES.IDLE), 2000);
    }
}

// ─── AUDIO VISUALISER INIT ────────────────────────────────────────────────────
async function initVisualiser() {
    if (audioContext && audioContext.state !== 'closed') return;
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    analyser     = audioContext.createAnalyser();
    analyser.fftSize = 64;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        microphone   = audioContext.createMediaStreamSource(stream);
        microphone.connect(analyser);
    } catch (err) {
        console.error('Mic access denied for visualiser:', err);
    }
}

// ─── STATE TRANSITIONS ────────────────────────────────────────────────────────
function changeState(newState) {
    if (currentState === newState) return;
    orbButton.classList.remove(`state-${currentState}`);
    currentState = newState;
    console.log('[State]', currentState);
    orbButton.classList.add(`state-${currentState}`);

    if (newState === STATES.LISTENING) {
        drawWaveform();
    } else {
        if (animationId !== null) { cancelAnimationFrame(animationId); animationId = null; }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
}

// ─── ORB BUTTON ───────────────────────────────────────────────────────────────
orbButton.addEventListener('click', async () => {
    if (currentState === STATES.IDLE) {
        await initVisualiser();
        isCallActive = true;
        // transcriptPanel.innerHTML = ''; // Keep history if preferred
        startRecording();
    } else if (currentState === STATES.LISTENING) {
        stopRecording();
    } else if (currentState === STATES.SPEAKING) {
        // Stop speaking and start listening again
        window.speechSynthesis.cancel();
        if (currentAudioElement) {
            currentAudioElement.pause();
            currentAudioElement = null;
        }
        startRecording();
    }
});

// ─── CORE PIPELINE (transcript → Qwen SSE → TTS) ────────────────────────────
async function runPipeline(userText, detectedLanguage = 'en') {
    if (!isCallActive) return;
    pipelineRunning = true;
    changeState(STATES.THINKING);

    setPing(llmPing, 'warn');

    const botId   = appendMessage('', 'bot');
    const botPill = document.getElementById(botId);

    try {
        await streamChatResponse(userText, botPill, detectedLanguage);
    } catch (err) {
        console.error('Pipeline error:', err);
        botPill.innerText = '⚠️ Something went wrong.';
        setPing(llmPing, 'error');
        pipelineRunning = false;
        if (isCallActive) setTimeout(() => changeState(STATES.IDLE), 2000);
    }
}

// ─── SSE STREAMING ────────────────────────────────────────────────────────────
async function streamChatResponse(userText, botPillElement, detectedLanguage = 'en') {
    let fullResponse = '';

    const res = await fetch('/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: userText, detectedLanguage })
    });

    if (!res.ok || !res.body) throw new Error('SSE connection failed');

    const reader  = res.body.getReader();
    const decoder = new TextDecoder('utf-8');

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const lines = decoder.decode(value, { stream: true }).split('\n');
        for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const dataStr = line.slice(6).trim();

            if (dataStr === '[DONE]') {
                setPing(llmPing, 'idle');
                const cleanText = fullResponse
                    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
                    .trim();
                changeState(STATES.SPEAKING);
                await speakText(cleanText, detectedLanguage);
                return;
            }

            try {
                const parsed = JSON.parse(dataStr);
                if (parsed.error) throw new Error(parsed.error);
                fullResponse += parsed.text;
                const display = fullResponse
                    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, '')
                    .trim();
                botPillElement.innerText = display || 'Thinking…';
                transcriptPanel.scrollTop = transcriptPanel.scrollHeight;
            } catch { /* partial chunk – skip */ }
        }
    }
}

// ─── LANGUAGE DETECTION ───────────────────────────────────────────────────────
function detectLanguage(text) {
    const devanagariRegex = /[\u0900-\u097F]/;
    const marathiSpecificRegex = /[ळऱ]/; // Characters unique to Marathi

    if (marathiSpecificRegex.test(text)) {
        return 'mr-IN'; // Marathi
    } else if (devanagariRegex.test(text)) {
        return 'hi-IN'; // Hindi
    }
    return 'en-US'; // Default English
}

// ─── TEXT-TO-SPEECH ───────────────────────────────────────────────────────────
let currentAudioElement = null;

async function speakText(text, detectedLanguage = 'en') {
    if (!text) {
        afterSpeech(); return;
    }

    setPing(ttsPing, 'warn');

    // For non-English languages, skip Kokoro (it only supports English)
    // and go straight to browser TTS which has Hindi/Marathi voice support
    const langCode = (detectedLanguage || 'en').split('-')[0].toLowerCase();
    if (langCode !== 'en') {
        console.log(`[TTS] Non-English (${detectedLanguage}), using browser TTS for better Indic language support`);
        await fallbackToBrowserTTS(text, detectedLanguage);
        return;
    }

    try {
        // Try using the Kokoro TTS endpoint first (English only)
        const response = await fetch('/speak', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text })
        });

        if (response.ok) {
            const audioBlob = await response.blob();
            const audioUrl = URL.createObjectURL(audioBlob);
            const audio = new Audio(audioUrl);
            currentAudioElement = audio;
            
            audio.onended = () => {
                setPing(ttsPing, 'idle');
                afterSpeech();
            };
            
            audio.onerror = () => {
                console.error('Kokoro audio playback error');
                fallbackToBrowserTTS(text, detectedLanguage);
            };

            await audio.play();
        } else {
            console.warn('Kokoro TTS failed or not running, falling back to browser TTS');
            await fallbackToBrowserTTS(text, detectedLanguage);
        }
    } catch (err) {
        console.error('TTS Error:', err);
        await fallbackToBrowserTTS(text, detectedLanguage);
    }
}

function fallbackToBrowserTTS(text, detectedLanguage = 'en') {
    return new Promise((resolve) => {
        if (!('speechSynthesis' in window)) {
            afterSpeech(); resolve(); return;
        }

        window.speechSynthesis.cancel();
        
        // Use server-detected language (from Whisper) as primary, fall back to script detection
        const whisperLangCode = (detectedLanguage || 'en').split('-')[0].toLowerCase();
        const langCodeMap = { 'hi': 'hi-IN', 'mr': 'mr-IN', 'en': 'en-US', 'ta': 'ta-IN', 'te': 'te-IN', 'bn': 'bn-IN', 'gu': 'gu-IN', 'kn': 'kn-IN', 'pa': 'pa-IN' };
        const lang = langCodeMap[whisperLangCode] || detectLanguage(text); // Whisper detection > script detection
        
        console.log(`[TTS] Using language: ${lang} (from Whisper: ${detectedLanguage})`);
        
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang;
        utterance.rate = lang === 'en-US' ? 1.05 : 0.9; // Slower for Indic languages for clarity
        
        const voices = window.speechSynthesis.getVoices();
        
        // Strategy: 1. Try exact match  2. Try language prefix  3. Fallback to English
        let voice = voices.find(v => v.lang === lang) || 
                    voices.find(v => v.lang.startsWith(lang.split('-')[0]));
                    
        if (!voice && lang !== 'en-US') {
            console.warn(`No system voice found for ${lang}, falling back to English voice.`);
            voice = voices.find(v => v.lang.startsWith('en') && (v.name.includes('Google') || v.name.includes('Female')));
        }
        
        if (voice) {
            utterance.voice = voice;
            console.log(`[TTS] Using voice: ${voice.name} (${voice.lang}) for ${lang}`);
        }

        utterance.onend   = () => { setPing(ttsPing, 'idle'); afterSpeech(); resolve(); };
        utterance.onerror = () => { setPing(ttsPing, 'error'); afterSpeech(); resolve(); };
        window.speechSynthesis.speak(utterance);
    });
}

function afterSpeech() {
    pipelineRunning = false;
    currentAudioElement = null;
    changeState(STATES.IDLE);
}

// ─── VISUALISER ───────────────────────────────────────────────────────────────
function drawWaveform() {
    if (currentState !== STATES.LISTENING) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        animationId = null;
        return;
    }
    animationId = requestAnimationFrame(drawWaveform);

    if (!analyser) return;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray    = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const cx = canvas.width  / 2;
    const cy = canvas.height / 2;
    const r  = 70;

    for (let i = 0; i < bufferLength; i++) {
        const v         = dataArray[i];
        const barH      = (v / 255) * 60;
        const angle     = (i / (bufferLength / 2)) * Math.PI;
        const intensity = v / 255;
        const red   = Math.floor(245 * intensity);
        const green = Math.floor(229 - 63 * intensity);
        const blue  = Math.floor(195 - 160 * intensity);

        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * r,         cy + Math.sin(angle) * r);
        ctx.lineTo(cx + Math.cos(angle) * (r + barH), cy + Math.sin(angle) * (r + barH));
        ctx.strokeStyle = `rgba(${red},${green},${blue},${0.4 + intensity * 0.6})`;
        ctx.lineWidth = 4;
        ctx.lineCap   = 'round';
        ctx.stroke();
    }
}

// ─── UI HELPERS ───────────────────────────────────────────────────────────────
function appendMessage(text, role) {
    const id  = `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const div = document.createElement('div');
    div.classList.add('message-pill', `message-${role}`);
    div.id        = id;
    div.innerText = text;
    transcriptPanel.appendChild(div);
    while (transcriptPanel.children.length > 7) {
        transcriptPanel.children[0].remove();
    }
    transcriptPanel.scrollTop = transcriptPanel.scrollHeight;
    return id;
}

function setPing(el, status) {
    el.className = 'ping-dot';
    if (status === 'error') el.classList.add('status-error');
    if (status === 'warn')  el.classList.add('status-warn');
}

// ─── BOOT ─────────────────────────────────────────────────────────────────────
changeState(STATES.IDLE);

