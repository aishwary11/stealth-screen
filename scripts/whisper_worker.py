"""
Persistent Whisper transcription worker.

Communicates with the parent Node.js process over stdin/stdout using
newline-delimited JSON.  The parent writes one JSON request per line;
this process writes one JSON response per line.

Supported actions
-----------------
transcribe  – transcribe an audio file and return the text
detect      – detect the spoken language without running a full transcription
warmup      – pre-load the model into memory (and onto the GPU if available)
unload      – release the model from memory / VRAM
shutdown    – gracefully unload the model and exit the process

Startup event
-------------
On startup, before entering the request loop, the worker emits a single
"ready" JSON event that carries runtime diagnostics (PID, torch version,
CUDA availability, GPU name).  The parent should queue requests until it
receives this event to avoid a race on slow torch/CUDA imports.

Progress events (transcribe only)
----------------------------------
When transcribing, the worker emits zero or more intermediate
{"event": "progress", "id": <req_id>, "ratio": 0..1} lines so the
parent can show a progress indicator while a long audio file is being
processed.  The final {"id": ..., "ok": true, ...} response is always
sent even if no progress events were emitted.
"""



import gc
import json
import os
import sys
import traceback
import wave
from typing import Any

import numpy as np
import torch
import whisper

# ---------------------------------------------------------------------------
# Global model state
# ---------------------------------------------------------------------------

model: Any | None = None
model_name: str | None = None
model_dir: str | None = None
_progress_supported: bool | None = None
model_device: str | None = None


# ---------------------------------------------------------------------------
# I/O helpers
# ---------------------------------------------------------------------------

def send(payload: dict[str, Any]) -> None:
    """Write a single JSON line to stdout and flush immediately."""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def _cuda_info() -> dict[str, Any]:
    """Return a dict with CUDA/GPU diagnostics (safe to call any time)."""
    available = torch.cuda.is_available()
    return {
        'cuda_available': available,
        'gpu': torch.cuda.get_device_name(0) if available else None,
    }


# ---------------------------------------------------------------------------
# Model lifecycle
# ---------------------------------------------------------------------------

def unload_model() -> None:
    """Release the loaded model from memory and clear CUDA cache."""
    global model, model_name, model_dir, model_device
    model = None
    model_name = None
    model_dir = None
    model_device = None
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def ensure_model(request: dict[str, Any]) -> tuple[Any, str]:
    """
    Load (or reuse) the Whisper model described by *request*.

    Returns ``(model_instance, effective_device)``.
    """
    global model, model_name, model_dir, model_device

    requested_name: str = request.get('model') or 'small'
    requested_dir: str | None = request.get('model_dir') or None
    requested_device: str = request.get('device') or 'auto'

    # Resolve 'auto' → actual device
    if requested_device == 'auto':
        requested_device = 'cuda' if torch.cuda.is_available() else 'cpu'

    if requested_device == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError(
            'CUDA was requested but this Python environment has no '
            'CUDA-enabled PyTorch build'
        )

    need_reload = (
        model is None
        or model_name != requested_name
        or model_dir != requested_dir
        or model_device != requested_device
    )

    if need_reload:
        unload_model()
        model = whisper.load_model(
            requested_name,
            device=requested_device,
            download_root=requested_dir or '',
        )
        model_name = requested_name
        model_dir = requested_dir
        model_device = requested_device

    return model, requested_device


# ---------------------------------------------------------------------------
# Audio loading
# ---------------------------------------------------------------------------

def load_audio_input(audio_path: str) -> str | np.ndarray:
    """
    Read the app's PCM WAV directly so ffmpeg is not required for recording.

    Returns a float32 numpy array normalised to [-1, 1] and resampled to
    ``whisper.audio.SAMPLE_RATE`` when the file is a 16-bit PCM WAV.
    Falls back to returning the path string for Whisper to decode via
    ffmpeg for any other format or if the WAV is malformed.
    """
    if not str(audio_path).lower().endswith('.wav'):
        return audio_path

    try:
        with wave.open(audio_path, 'rb') as wav_file:
            channels: int = wav_file.getnchannels()
            sample_width: int = wav_file.getsampwidth()
            sample_rate: int = wav_file.getframerate()
            frames: bytes = wav_file.readframes(wav_file.getnframes())

        # Only handle 16-bit PCM; everything else goes to ffmpeg
        if sample_width != 2:
            return audio_path

        samples = np.frombuffer(frames, dtype='<i2').astype(np.float32)

        # Mix down to mono
        if channels > 1:
            samples = samples.reshape(-1, channels).mean(axis=1)

        # Normalise to [-1, 1]
        samples /= 32768.0

        # Resample to Whisper's expected rate using linear interpolation when
        # necessary (avoids a scipy/librosa dependency for the common case)
        target_rate: int = whisper.audio.SAMPLE_RATE
        if sample_rate != target_rate and samples.size:
            output_size = max(1, round(samples.size * target_rate / sample_rate))
            src_pos = np.arange(samples.size, dtype=np.float64)
            tgt_pos = np.linspace(0, samples.size - 1, output_size)
            samples = np.interp(tgt_pos, src_pos, samples).astype(np.float32)

        return samples

    except (OSError, EOFError, wave.Error, ValueError):
        # Non-PCM or malformed WAV — let Whisper's own loader handle it
        # if ffmpeg is available on the host.
        return audio_path


# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------

def action_transcribe(request: dict) -> dict:
    """
    Transcribe *audio_path* and return a result dict.

    Emits ``{"event": "progress", "id": <id>, "ratio": 0..1}`` lines
    during transcription so the caller can track long files.
    """
    loaded_model, device = ensure_model(request)
    request_id = request.get('id')

    audio_path = request.get('audio_path')
    if not audio_path or not isinstance(audio_path, str):
        raise ValueError('Missing or invalid audio_path in transcribe request')

    language: str | None = request.get('language') or None
    if language in ('auto', 'detect'):
        language = None

    # --- progress callback ---------------------------------------------------
    # Whisper processes audio in 30-second chunks.  We hook into the
    # verbose-mode progress by using a custom callback via the
    # ``progress_callback`` kwarg introduced in openai-whisper ≥ 20231117.
    # Older builds don't support it; we detect this gracefully.
    def _progress_callback(current: int, total: int) -> None:
        if total and total > 0:
            ratio = round(min(current / total, 1.0), 3)
            send({'event': 'progress', 'id': request_id, 'ratio': ratio})

    transcribe_kwargs: dict[str, Any] = {
        'language': language,
        'task': 'transcribe',
        'fp16': device == 'cuda',
        'verbose': None,
        'temperature': 0,
        'condition_on_previous_text': False,
    }

    # Add progress_callback only if supported by this whisper build
    global _progress_supported
    if _progress_supported is None:
        import inspect as _inspect
        _progress_supported = (
            'progress_callback' in _inspect.signature(loaded_model.transcribe).parameters
        )
    if _progress_supported:
        transcribe_kwargs['progress_callback'] = _progress_callback

    result = loaded_model.transcribe(
        load_audio_input(request['audio_path']),
        **transcribe_kwargs,
    )

    return {
        'text': str((result.get('text') or '')).strip(),
        'language': str(result.get('language') or ''),
        'segments': [
            {
                'id': seg.get('id'),
                'start': seg.get('start'),
                'end': seg.get('end'),
                'text': str((seg.get('text') or '')).strip(),
            }
            for seg in (result.get('segments') or [])
        ],
        'device': device,
        'model': model_name,
        **_cuda_info(),
    }


def action_detect_language(request: dict) -> dict:
    """
    Detect the spoken language in *audio_path* without running a full
    transcription.  Much faster than ``transcribe`` for language-identification
    use-cases.

    Returns ``{'language': '<code>', 'probabilities': {<code>: <prob>, ...}}``.
    """
    loaded_model, device = ensure_model(request)

    audio_path_raw = request.get('audio_path')
    if not audio_path_raw or not isinstance(audio_path_raw, str):
        raise ValueError('Missing or invalid audio_path in detect request')
    audio_path: str = audio_path_raw

    audio = load_audio_input(audio_path)

    # Whisper's detect_language works on a mel spectrogram of the first 30 s
    audio_tensor = whisper.load_audio(audio) if isinstance(audio, str) else audio
    audio_tensor = whisper.pad_or_trim(audio_tensor)
    mel = whisper.log_mel_spectrogram(audio_tensor).to(loaded_model.device)

    _, probs = loaded_model.detect_language(mel)
    if not probs:
        return {
            'language': 'unknown',
            'probabilities': {},
            'device': device,
            'model': model_name,
            **_cuda_info(),
        }
    detected = max(probs, key=probs.get)

    # Return the top-10 probabilities for diagnostics
    top_probs = dict(
        sorted(probs.items(), key=lambda kv: kv[1], reverse=True)[:10]
    )

    return {
        'language': detected,
        'probabilities': top_probs,
        'device': device,
        'model': model_name,
        **_cuda_info(),
    }


def action_warmup(request: dict) -> dict:
    """Pre-load the model so the first transcription is not slow."""
    _, device = ensure_model(request)
    return {
        'warmed': True,
        'device': device,
        'model': model_name,
        **_cuda_info(),
    }


def action_unload() -> dict:
    """Release the model from memory / VRAM."""
    unload_model()
    return {'unloaded': True}


# ---------------------------------------------------------------------------
# Startup — emit 'ready' before entering the request loop
# ---------------------------------------------------------------------------

# torch.version.cuda is None when CUDA is not compiled in; cast to str for JSON
_torch_cuda_version: str | None = (
    str(torch.version.cuda) if torch.version.cuda is not None else None
)

send({
    'event': 'ready',
    'pid': os.getpid(),
    'torch': torch.__version__,
    'cuda_available': torch.cuda.is_available(),
    'torch_cuda': _torch_cuda_version,
    'gpu': torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
})

# ---------------------------------------------------------------------------
# Main request loop
# ---------------------------------------------------------------------------

for raw_line in sys.stdin:
    raw_line = raw_line.strip()
    if not raw_line:
        continue

    request_id = None
    try:
        request = json.loads(raw_line)
        request_id = request.get('id')
        action = request.get('action')

        if action == 'transcribe':
            send({'id': request_id, 'ok': True, **action_transcribe(request)})

        elif action == 'detect':
            send({'id': request_id, 'ok': True, **action_detect_language(request)})

        elif action == 'warmup':
            send({'id': request_id, 'ok': True, **action_warmup(request)})

        elif action == 'unload':
            send({'id': request_id, 'ok': True, **action_unload()})

        elif action == 'shutdown':
            unload_model()
            send({'id': request_id, 'ok': True, 'shutdown': True})
            break

        else:
            raise ValueError(f'Unsupported worker action: {action!r}')

    except Exception as error:  # noqa: BLE001
        send({
            'id': request_id,
            'ok': False,
            'error': str(error),
            'traceback': traceback.format_exc(),
        })
