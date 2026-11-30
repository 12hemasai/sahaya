"""Telugu <-> English translation for SAHAYA: AI4Bharat IndicTrans2 (distilled 200M), CPU, loaded once.

The models are gated: accept their terms on Hugging Face and set HF_TOKEN. If they cannot be loaded,
/translate answers 503 and the voice keeps working.
"""

import os
import re
import threading
import time

import torch

# Exact revisions: these models come with their own Python code (trust_remote_code), so it must not change.
MODELS = {
    ("te-IN", "en-IN"): ("ai4bharat/indictrans2-indic-en-dist-200M", os.environ.get("IT2_INDIC_EN_REVISION") or "d66a2122ad6d28184f3dc3797b652bd80ae3f65f"),
    ("en-IN", "te-IN"): ("ai4bharat/indictrans2-en-indic-dist-200M", os.environ.get("IT2_EN_INDIC_REVISION") or "2cfd0a20057756d756bf3e53528f492afc52f91a"),
}
TAGS = {"te-IN": "tel_Telu", "en-IN": "eng_Latn"}
MAX_CHARS = 4000

_loaded = {}
_processor = None
_lock = threading.Lock()
state = {"status": "loading", "error": ""}


def load():
    global _processor
    try:
        from IndicTransToolkit.processor import IndicProcessor
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

        _processor = IndicProcessor(inference=True)
        for pair, (name, revision) in MODELS.items():
            tokenizer = AutoTokenizer.from_pretrained(name, revision=revision, trust_remote_code=True)
            model = AutoModelForSeq2SeqLM.from_pretrained(name, revision=revision, trust_remote_code=True, torch_dtype=torch.float32)
            model.eval()
            _loaded[pair] = (tokenizer, model)
        state.update(status="ready", error="")
    except Exception as error:  # no token, no access, no internet: the voice must still work
        state.update(status="unavailable", error=type(error).__name__)
        print(f"Translation is not available: {type(error).__name__}: {str(error)[:200]}", flush=True)


def load_in_background():
    threading.Thread(target=load, daemon=True).start()


def sentences(text):
    parts = [part.strip() for part in re.split(r"(?<=[.!?।])\s+|\n+", text) if part.strip()]
    pieces = []
    for part in parts:
        while len(part) > 400:  # far below the model's 256-token limit for one piece
            cut = max(part.rfind(", ", 0, 400), part.rfind(" ", 0, 400))
            cut = cut if cut > 100 else 400
            pieces.append(part[:cut].strip())
            part = part[cut:].strip(" ,")
        if part:
            pieces.append(part)
    return pieces


def restore_numbers(original, translated):
    """"₹13, 043.69" -> "₹13,043.69": the model sometimes puts spaces inside a number."""
    for number in re.findall(r"\d[\d,]*(?:\.\d+)?", original):
        if len(number) > 2:
            spaced = r"\s*".join(re.escape(char) for char in number)
            translated = re.sub(r"(?<!\d)" + spaced + r"(?!\d)", number, translated)
    return translated


def translate(text, source, target):
    tokenizer, model = _loaded[(source, target)]
    pieces = sentences(" ".join(text.split()) if "\n" not in text else text)
    started = time.time()
    with _lock:
        batch = _processor.preprocess_batch(pieces, src_lang=TAGS[source], tgt_lang=TAGS[target])
        inputs = tokenizer(batch, truncation=True, max_length=256, padding="longest", return_tensors="pt", return_attention_mask=True)
        with torch.inference_mode():
            tokens = model.generate(**inputs, use_cache=True, min_length=0, max_length=256, num_beams=4, num_return_sequences=1)
        if hasattr(tokenizer, "as_target_tokenizer"):
            with tokenizer.as_target_tokenizer():
                decoded = tokenizer.batch_decode(tokens.detach().cpu().tolist(), skip_special_tokens=True, clean_up_tokenization_spaces=True)
        else:
            decoded = tokenizer.batch_decode(tokens, skip_special_tokens=True, clean_up_tokenization_spaces=True)
        output = _processor.postprocess_batch(decoded, lang=TAGS[target])
    joined = " ".join(part.strip() for part in output)
    return restore_numbers(text, joined), round((time.time() - started) * 1000)
