
const $ = id => document.getElementById(id);

let history = [],
    imageData = null,
    recorder = null,
    audioChunks = [],
    cameraStream = null,
    lastAnswer = '';

const headers = () => {
    const h = {};
    const token = $('token').value.trim();
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
};

// CONVERT MARKDOWN INTO SAFE HTML
function renderMarkdown(text) {
    if (!window.marked || !window.DOMPurify) {
        return document.createTextNode(text);
    }

    return DOMPurify.sanitize(
        marked.parse(text)
    );
}

// DISPLAY CHAT MESSAGE
function bubble(text, kind = 'bot', sources = []) {
    const el = document.createElement('article');
    el.className = kind;
    el.textContent = text;

    if (sources.length) {
        const s = document.createElement('div');
        s.className = 'sources';

        s.textContent = 'Sources: ' + sources.slice(0, 8)
            .map(x => x.type === 'pdf' ? `PDF page ${x.page}` : x.url)
            .join(' | ');

        el.appendChild(s);
    }

    $('messages').appendChild(el);
    $('messages').scrollTop = $('messages').scrollHeight;

    return el;
}

// CHECK API CONNECTION
async function check() {
    try {
        const r = await fetch('/api/health');
        const d = await r.json();

        $('status').textContent = d.configured
            ? '● Connected'
            : '⚠ Configure API keys';

    } catch {
        $('status').textContent = '● Server offline';
    }
}

check();

// IMAGE UPLOAD
function setImage(file) {
    if (!file) return;

    if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
        file.size > 5e6
    ) {
        alert('Use PNG/JPEG/WebP under 5MB');
        return;
    }

    const reader = new FileReader();

    reader.onload = () => {
        imageData = reader.result;
        $('thumbnail').src = imageData;
        $('preview').hidden = false;
    };

    reader.readAsDataURL(file);
}

$('image').addEventListener('change', e => setImage(e.target.files[0]));

$('remove').onclick = () => {
    imageData = null;
    $('preview').hidden = true;
    $('image').value = '';
};

// CHAT FORM
$('chatForm').addEventListener('submit', async e => {
    e.preventDefault();

    const message = $('message').value.trim();
    if (!message) return;

    const prior = history.slice(-8);

    bubble(message, 'user');

    $('message').value = '';
    $('send').disabled = true;

    const pending = bubble('Thinking…');

    try {
        const r = await fetch('/api/chat', {
            method: 'POST',
            headers: {
                ...headers(),
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                message,
                history: prior,
                image_data: imageData
            })
        });

        const d = await r.json();

        if (!r.ok) {
            throw new Error(d.detail || 'Request failed');
        }

        // RENDER AI ANSWER AS FORMATTED MARKDOWN
        pending.innerHTML = renderMarkdown(d.answer);

        lastAnswer = d.answer;

        // DISPLAY SOURCES
        if (d.sources?.length) {
            const src = document.createElement('div');
            src.className = 'sources';

            src.textContent = 'Sources: ' + d.sources.slice(0, 8)
                .map(x => x.type === 'pdf' ? `PDF page ${x.page}` : x.url)
                .join(' | ');

            pending.appendChild(src);
        }

        history.push(
            { role: 'user', content: message },
            { role: 'assistant', content: d.answer }
        );

        $('remove').click();

    } catch (err) {
        pending.textContent = 'Error: ' + err.message;

    } finally {
        $('send').disabled = false;
        $('messages').scrollTop = $('messages').scrollHeight;
    }
});

// MICROPHONE / VOICE INPUT
$('mic').onclick = async () => {
    if (recorder && recorder.state === 'recording') {
        recorder.stop();
        $('mic').textContent = '🎤 Voice';
        return;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: true
        });

        audioChunks = [];
        recorder = new MediaRecorder(stream);

        recorder.ondataavailable = e => audioChunks.push(e.data);

        recorder.onstop = async () => {
            stream.getTracks().forEach(t => t.stop());

            const blob = new Blob(audioChunks, {
                type: recorder.mimeType
            });

            const data = new FormData();
            data.append('file', blob, 'voice.webm');

            $('mic').disabled = true;

            try {
                const r = await fetch('/api/transcribe', {
                    method: 'POST',
                    headers: headers(),
                    body: data
                });

                const out = await r.json();

                if (!r.ok) throw Error(out.detail);

                $('message').value = out.text;

            } catch (e) {
                alert(e.message);

            } finally {
                $('mic').disabled = false;
            }
        };

        recorder.start();
        $('mic').textContent = '⏹ Stop recording';

    } catch (e) {
        alert('Microphone unavailable: ' + e.message);
    }
};

// SPLIT ANSWER INTO CHUNKS
function splitTextIntoChunks(text, maxLength = 200) {
    const words = text.match(/\S+/g) || [];
    const chunks = [];
    let current = '';

    for (const word of words) {

        // Handle long words or URLs
        if (word.length > maxLength) {
            if (current) {
                chunks.push(current);
                current = '';
            }

            for (let i = 0; i < word.length; i += maxLength) {
                chunks.push(word.slice(i, i + maxLength));
            }

            continue;
        }

        const candidate = current
            ? current + ' ' + word
            : word;

        if (candidate.length > maxLength) {
            if (current) chunks.push(current);
            current = word;

        } else {
            current = candidate;
        }
    }

    if (current) chunks.push(current);

    return chunks;
}

// BROWSER SPEECH FALLBACK
async function speakWithBrowser(text) {
    if (!window.speechSynthesis) {
        throw new Error('Browser speech is not supported.');
    }

    // Split long browser speech into smaller sections
    const chunks = splitTextIntoChunks(text, 1000);

    for (const chunk of chunks) {
        await new Promise((resolve, reject) => {
            const utterance = new SpeechSynthesisUtterance(chunk);

            utterance.lang = 'en-US';
            utterance.rate = 1;

            utterance.onend = resolve;

            utterance.onerror = () => reject(
                new Error('Browser speech playback failed.')
            );

            window.speechSynthesis.speak(utterance);
        });
    }
}

// READ COMPLETE ANSWER USING GROQ WITH BROWSER FALLBACK
async function readFullAnswer(answer) {
    if (!answer || !answer.trim()) {
        alert('No answer available to read.');
        return;
    }

    // Divide answer into chunks of maximum 200 characters
    const chunks = splitTextIntoChunks(answer, 200);

    console.log('Total speech chunks:', chunks.length);
    console.log('Chunk lengths:', chunks.map(chunk => chunk.length));

    $('listen').disabled = true;

    try {
        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];

            try {
                // Send current chunk to Groq TTS
                const response = await fetch('/api/speak', {
                    method: 'POST',
                    headers: {
                        ...headers(),
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        text: chunk
                    })
                });

                if (!response.ok) {
                    throw new Error('Groq TTS unavailable');
                }

                // Receive generated audio
                const audioBlob = await response.blob();
                const audioUrl = URL.createObjectURL(audioBlob);
                const audio = new Audio(audioUrl);

                // Play current chunk and wait until finished
                try {
                    await new Promise((resolve, reject) => {
                        audio.onended = resolve;

                        audio.onerror = () => reject(
                            new Error('Audio playback failed')
                        );

                        audio.play().catch(reject);
                    });

                } finally {
                    URL.revokeObjectURL(audioUrl);
                }

            } catch (error) {

                // Groq failed: switch to browser speech
                console.warn(
                    'Groq TTS unavailable. Switching to browser speech.',
                    error
                );

                // Include failed chunk and all remaining chunks
                const remainingText = chunks.slice(i).join(' ');

                await speakWithBrowser(remainingText);

                // Stop Groq requests
                break;
            }
        }

    } catch (error) {
        console.error('Speech error:', error);
        alert(error.message);

    } finally {
        $('listen').disabled = false;
    }
}

// LISTEN BUTTON
$('listen').onclick = () => readFullAnswer(lastAnswer);

// CAMERA
$('camera').onclick = async () => {
    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' }
        });

        $('video').srcObject = cameraStream;
        $('video').hidden = false;
        $('cameraActions').hidden = false;

    } catch (e) {
        alert('Camera unavailable: ' + e.message);
    }
};

// CLOSE CAMERA
$('closeCamera').onclick = () => {
    cameraStream?.getTracks().forEach(t => t.stop());

    cameraStream = null;
    $('video').hidden = true;
    $('cameraActions').hidden = true;
};

// CAPTURE CAMERA IMAGE
$('snap').onclick = () => {
    const v = $('video');
    const c = $('canvas');

    c.width = v.videoWidth;
    c.height = v.videoHeight;

    c.getContext('2d').drawImage(v, 0, 0);

    c.toBlob(b => {
        if (b) {
            setImage(new File([b], 'camera.jpg', {
                type: 'image/jpeg'
            }));
        }
    }, 'image/jpeg', 0.85);

    $('closeCamera').click();
};
