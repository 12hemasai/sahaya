"""SAHAYA voice service: Indic Parler-TTS behind a tiny HTTP API.

Only server.js talks to this service. Run it bound to 127.0.0.1 (see the Dockerfile / docker-compose.yml),
never on a public address.

  GET  /health      -> {"status": "ok", "model": ..., "device": ...}
  POST /translate   {"text": "...", "source": "te-IN" | "en-IN", "target": ...} -> {"translated_text": "...", "ms": 0}
  POST /synthesize  {"text": "...", "voice": "<voice description>", "format": "mp3" | "wav"} -> audio bytes

Environment:
  TTS_MODEL_ID           Hugging Face model id (default ai4bharat/indic-parler-tts)
  TTS_DEVICE             "cpu", "cuda:0", ... (default: cuda:0 when a GPU is available, else cpu)
  TTS_VOICE_DESCRIPTION  default voice description when a request does not send one
  TTS_MAX_CHARS          longest text accepted (default 1200)
  TTS_QUANTIZE           1 (default on CPU): int8, about twice as fast; 0 = full precision
  HF_TOKEN               Hugging Face token, only if the download needs one (placeholders are ignored)
"""

import io
import os
import re
import shutil
import subprocess
import threading


def is_real_key(value):
    """Same rule as isRealKey() in integrations.js: blank or example placeholders do not count."""
    key = (value or "").strip()
    return bool(key) and not re.search(
        r"^(?:your|paste)[-_]|[-_]here$|^<.*>$|^(?:changeme|placeholder|xxx+)$", key, re.IGNORECASE
    )


# A placeholder such as PASTE_HF_TOKEN_HERE would be sent to Hugging Face as a token and make even the
# public model download fail, so drop it before huggingface_hub / transformers read the environment.
for _name in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
    if _name in os.environ and not is_real_key(os.environ[_name]):
        del os.environ[_name]

import numpy as np
import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from parler_tts import ParlerTTSForConditionalGeneration
from pydantic import BaseModel, Field
from transformers import AutoTokenizer, StoppingCriteria, StoppingCriteriaList

import translator
from telugu_numbers import speakable

# docker-compose passes unset settings as empty strings, so empty values fall back to the defaults too.
MODEL_ID = os.environ.get("TTS_MODEL_ID") or "ai4bharat/indic-parler-tts"
DEVICE = os.environ.get("TTS_DEVICE") or ("cuda:0" if torch.cuda.is_available() else "cpu")
DEFAULT_DESCRIPTION = os.environ.get("TTS_VOICE_DESCRIPTION") or (
    "Lalitha speaks in a sweet, warm and gentle voice at a slow, calm pace. "
    "The recording is very clear and close-sounding, with no background noise."
)
MAX_CHARS = int(os.environ.get("TTS_MAX_CHARS") or "1200")
CHUNK_CHARS = 220  # Parler-TTS sounds best on sentence-sized pieces
PAUSE_SECONDS = 0.18
FRAMES_PER_SECOND = 86  # Parler-TTS: decoder steps per second of audio

model = ParlerTTSForConditionalGeneration.from_pretrained(MODEL_ID).to(DEVICE)
model.eval()


def quantize(voice_model):
    """int8 makes the voice about twice as fast on a CPU. TTS_QUANTIZE=0 turns it off."""
    if not DEVICE.startswith("cpu") or (os.environ.get("TTS_QUANTIZE") or "1").strip().lower() in ("0", "false", "no", "off"):
        return False
    try:
        voice_model.decoder.model = torch.ao.quantization.quantize_dynamic(voice_model.decoder.model, {torch.nn.Linear}, dtype=torch.qint8)
        return True
    except Exception as error:  # the full-precision voice still works
        print(f"int8 is not available: {error}", flush=True)
        return False


QUANTIZED = quantize(model)
tokenizer = AutoTokenizer.from_pretrained(MODEL_ID)
description_tokenizer = AutoTokenizer.from_pretrained(model.config.text_encoder._name_or_path)
SAMPLE_RATE = model.config.sampling_rate
generation_lock = threading.Lock()  # one generation at a time keeps memory use predictable

translator.load_in_background()

app = FastAPI(title="SAHAYA voice service", docs_url=None, redoc_url=None)


# When a person asks something new, speech still being made for their previous answer is stopped:
# each page sends its own `session` and a `turn` number that grows with every reply.
newest_turn: dict[str, int] = {}


class Cancelled(Exception):
    pass


def superseded(session: str | None, turn: int) -> bool:
    return bool(session) and newest_turn.get(session, 0) > turn


class StopWhenSuperseded(StoppingCriteria):
    def __init__(self, session, turn):
        self.session, self.turn = session, turn

    def __call__(self, input_ids, scores, **kwargs):
        return torch.full((input_ids.shape[0],), superseded(self.session, self.turn), dtype=torch.bool, device=input_ids.device)


class SynthesizeRequest(BaseModel):
    session: str | None = Field(default=None, max_length=64)
    turn: int = Field(default=0, ge=0)
    text: str = Field(min_length=1, max_length=2500)
    voice: str | None = Field(default=None, max_length=500)
    format: str = Field(default="mp3", pattern="^(mp3|wav)$")


def split_text(text: str) -> list[str]:
    sentences = re.split(r"(?<=[.!?।])\s+", text)
    chunks, current = [], ""
    for sentence in sentences:
        if current and len(current) + len(sentence) + 1 > CHUNK_CHARS:
            chunks.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        chunks.append(current)
    return chunks


def generate(text: str, description: str, session: str | None = None, turn: int = 0) -> np.ndarray:
    description_inputs = description_tokenizer(description, return_tensors="pt").to(DEVICE)
    pause = np.zeros(int(SAMPLE_RATE * PAUSE_SECONDS), dtype=np.float32)
    pieces = []
    for chunk in split_text(text):
        if superseded(session, turn):
            raise Cancelled
        prompt_inputs = tokenizer(chunk, return_tensors="pt").to(DEVICE)
        # The model sometimes does not stop by itself: cap each piece at a generous length for its text,
        # and try once more if it ran into the cap.
        cap = min(2500, int(FRAMES_PER_SECOND * (len(chunk) / 7 + 2.5)))
        for attempt in range(2):
            with torch.inference_mode():
                generation = model.generate(
                    input_ids=description_inputs.input_ids,
                    attention_mask=description_inputs.attention_mask,
                    prompt_input_ids=prompt_inputs.input_ids,
                    prompt_attention_mask=prompt_inputs.attention_mask,
                    max_new_tokens=cap,
                    stopping_criteria=StoppingCriteriaList([StopWhenSuperseded(session, turn)]),
                )
            if superseded(session, turn):
                raise Cancelled
            audio = generation.cpu().numpy().squeeze().astype(np.float32)
            if audio.size < (cap - 20) / FRAMES_PER_SECOND * SAMPLE_RATE:
                break
            print(f"The voice ran past {cap} steps for {len(chunk)} characters (attempt {attempt + 1}).", flush=True)
        pieces.append(audio)
        pieces.append(pause)
    return np.concatenate(pieces[:-1]) if pieces else np.zeros(1, dtype=np.float32)


def to_wav(audio: np.ndarray) -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, audio, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def to_mp3(wav: bytes) -> bytes | None:
    if not shutil.which("ffmpeg"):
        return None
    result = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "wav", "-i", "pipe:0",
         "-codec:a", "libmp3lame", "-b:a", "64k", "-f", "mp3", "pipe:1"],
        input=wav, capture_output=True, check=False, timeout=60,
    )
    return result.stdout if result.returncode == 0 and result.stdout else None


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL_ID, "device": DEVICE, "mp3": bool(shutil.which("ffmpeg")), "translate": translator.state["status"], "int8": QUANTIZED}


class TranslateRequest(BaseModel):
    text: str = Field(min_length=1, max_length=translator.MAX_CHARS)
    source: str = Field(pattern="^(te-IN|en-IN)$")
    target: str = Field(pattern="^(te-IN|en-IN)$")


@app.post("/translate")
def translate(request: TranslateRequest):
    if request.source == request.target:
        raise HTTPException(status_code=422, detail="Source and target must differ.")
    if translator.state["status"] != "ready":
        raise HTTPException(status_code=503, detail=f"Translation is {translator.state['status']}.")
    text, milliseconds = translator.translate(request.text, request.source, request.target)
    return {"translated_text": text, "ms": milliseconds}


class CancelRequest(BaseModel):
    session: str = Field(min_length=1, max_length=64)
    turn: int = Field(ge=0)


@app.post("/cancel")
def cancel(request: CancelRequest):
    """The person asked something new: stop speech being made for this page's earlier replies."""
    newest_turn[request.session] = max(newest_turn.get(request.session, 0), request.turn)
    return {"ok": True}


@app.post("/synthesize")
def synthesize(request: SynthesizeRequest):
    text = speakable(" ".join(request.text.split()))
    if not text or len(text) > MAX_CHARS:
        raise HTTPException(status_code=413, detail=f"Text must be between 1 and {MAX_CHARS} characters.")
    description = " ".join((request.voice or DEFAULT_DESCRIPTION).split())
    if request.session:
        if len(newest_turn) > 500:
            newest_turn.clear()
        newest_turn[request.session] = max(newest_turn.get(request.session, 0), request.turn)
    try:
        with generation_lock:
            audio = generate(text, description, request.session, request.turn)
    except Cancelled:
        raise HTTPException(status_code=409, detail="A newer reply replaced this one.") from None
    wav = to_wav(audio)
    if request.format == "mp3":
        mp3 = to_mp3(wav)
        if mp3:
            return Response(content=mp3, media_type="audio/mpeg")
    return Response(content=wav, media_type="audio/wav")
