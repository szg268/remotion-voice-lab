import os, argparse
import datetime
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
DEFAULT_MODEL = str(HERE / "models" / "Qwen3-TTS-12Hz-1.7B-CustomVoice")
DEFAULT_BASE_MODEL = str(HERE / "models" / "Qwen3-TTS-12Hz-1.7B-Base")
DEFAULT_INSTRUCT = "像B站资深动画考据UP主跟朋友聊剧情一样自然娓娓道来，语速适中偏轻快，有好奇、停顿和轻微感慨的真实活人感，不要播音朗读腔"
VOICE_PROMPT_FORMAT = "qwen3_tts_voice_prompt_v1"
PAGE_GAP = 0.2
HARD_LIMIT = 900.0
WARN_LIMIT = 895.0


def parse_pages(spec):
    pages = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            pages.update(range(int(a), int(b) + 1))
        else:
            pages.add(int(part))
    return pages


def load_rules(path):
    p = Path(path)
    if not p.exists():
        return []
    data = json.loads(p.read_text(encoding="utf-8-sig"))
    return [(a, b) for a, b in data.get("replacements", [])]


SUPPORTED_LANGUAGES = {
    "auto": "Auto",
    "chinese": "Chinese",
    "english": "English",
    "japanese": "Japanese",
    "korean": "Korean",
    "french": "French",
    "german": "German",
    "italian": "Italian",
    "portuguese": "Portuguese",
    "russian": "Russian",
    "spanish": "Spanish",
}
CJK_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")


def normalize_language(lang):
    if lang is None:
        return None
    s = str(lang).strip()
    if not s:
        return None
    return SUPPORTED_LANGUAGES.get(s.lower(), s)


def prepare_text(text, rules, language="Chinese"):
    for a, b in rules:
        text = text.replace(a, b)
    lang = (language or "Chinese").lower()
    if lang == "japanese":
        text = re.sub(r"[—―─]{2,}|—", "、", text)
        text = re.sub(r"\s*[\r\n]+\s*", "、", text.strip())
        text = re.sub(r"[、,]{2,}", "、", text)
        text = re.sub(r"([。！？!?；;])、", r"\1", text)
        return text.strip("、, ")
    is_auto_non_cjk = (lang == "auto") and not CJK_RE.search(text)
    if lang not in ("chinese", "auto") or is_auto_non_cjk:
        text = re.sub(r"[—―─]{2,}|—", ", ", text)
        text = re.sub(r"\s*[\r\n]+\s*", ", ", text.strip())
        text = re.sub(r",\s*,+", ", ", text)
        text = re.sub(r"([.!?;:])\s*,", r"\1", text)
        return text.strip(", ")
    text = re.sub(r"[—―─]{2,}|—", "，", text)
    text = re.sub(r"\s*[\r\n]+\s*", "，", text.strip())
    text = re.sub(r"[，,]{2,}", "，", text)
    text = re.sub(r"([。！？!?；;])，", r"\1", text)
    return text.strip("，, ")


def resolve_rel_path(base_dir, val):
    if not val:
        return None
    p = Path(val)
    if p.is_absolute():
        return str(p)
    return str((Path(base_dir) / p).resolve())


def load_character(char_arg):
    if not char_arg:
        return {}
    p = Path(char_arg).resolve()
    cfg_path = p / "character.json" if p.is_dir() else p
    if not cfg_path.exists():
        sys.exit(f"character config not found: {cfg_path}")
    data = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
    base_dir = cfg_path.parent
    return {
        "config_path": str(cfg_path),
        "id": data.get("id") or data.get("name"),
        "name": data.get("name") or data.get("id"),
        "voice_prompt": resolve_rel_path(base_dir, data.get("voice_prompt")),
        "ref_audio": resolve_rel_path(base_dir, data.get("ref_audio")),
        "ref_text": data.get("ref_text"),
        "ref_text_file": resolve_rel_path(base_dir, data.get("ref_text_file")),
        "ref_language": normalize_language(data.get("ref_language")),
        "x_vector_only": bool(data.get("x_vector_only", False)),
        "keep_icl": bool(data.get("keep_icl", False)),
        "non_streaming": data.get("non_streaming") if isinstance(data.get("non_streaming"), bool) else None,
        "language": normalize_language(data.get("language") or data.get("default_language")),
    }


def read_ref_text(ref_text, ref_text_file):
    if ref_text_file:
        tp = Path(ref_text_file).resolve()
        if not tp.exists():
            sys.exit(f"ref text file not found: {tp}")
        return tp.read_text(encoding="utf-8-sig").strip()
    if ref_text is not None:
        return ref_text.strip()
    return None


def save_voice_prompt(out_path, item, meta):
    import torch
    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "format": VOICE_PROMPT_FORMAT,
        "ref_code": item.ref_code.detach().cpu() if item.ref_code is not None else None,
        "ref_spk_embedding": item.ref_spk_embedding.detach().cpu(),
        "x_vector_only_mode": bool(item.x_vector_only_mode),
        "icl_mode": bool(item.icl_mode),
        "ref_text": item.ref_text,
        **meta,
    }
    tmp_path = out_path.with_name(out_path.name + ".tmp.pt")
    if tmp_path.exists():
        tmp_path.unlink()
    try:
        torch.save(payload, str(tmp_path))
        os.replace(str(tmp_path), str(out_path))
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def load_voice_prompt(prompt_path, model, force_x_vector_only=False, target_language=None, ref_language=None, keep_icl=False):
    import torch
    from qwen_tts.inference.qwen3_tts_model import VoiceClonePromptItem
    p = Path(prompt_path).resolve()
    if not p.exists():
        sys.exit(f"voice prompt not found: {p}")
    payload = torch.load(str(p), map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("format") != VOICE_PROMPT_FORMAT:
        sys.exit(f"invalid voice prompt format in {p} (expected {VOICE_PROMPT_FORMAT})")
    ref_lang = normalize_language(ref_language or payload.get("ref_language"))
    raw_code = payload.get("ref_code")
    use_xvec = bool(force_x_vector_only or payload.get("x_vector_only_mode", False) or raw_code is None)
    auto_xvec = False
    if not use_xvec and ref_lang and target_language and target_language.lower() != "auto" and ref_lang.lower() != target_language.lower():
        if keep_icl:
            print(f"[info] cross-lingual synthesis ({ref_lang} -> {target_language}): keeping ICL mode (--keep-icl)", file=sys.stderr, flush=True)
        else:
            use_xvec = True
            auto_xvec = True
            print(f"[info] cross-lingual synthesis ({ref_lang} -> {target_language}): auto-enabling x_vector_only_mode", file=sys.stderr, flush=True)
    ref_spk_embedding = payload["ref_spk_embedding"].to(device=model.device, dtype=model.model.dtype)
    ref_code = None if (use_xvec or raw_code is None) else raw_code.to(device=model.device)
    ref_text = None if use_xvec else payload.get("ref_text")
    item = VoiceClonePromptItem(
        ref_code=ref_code,
        ref_spk_embedding=ref_spk_embedding,
        x_vector_only_mode=use_xvec,
        icl_mode=not use_xvec,
        ref_text=ref_text,
    )
    return [item], payload, ref_lang, auto_xvec


def require_base_model(model, model_dir):
    mtype = getattr(getattr(model, "model", None), "tts_model_type", None)
    if mtype != "base":
        sys.exit(
            f"Voice clone / extract requires Qwen3-TTS Base model (tts_model_type='base'), "
            f"got '{mtype}' from {model_dir}"
        )


def write_report(report_path, report):
    if not report_path:
        return
    rp = Path(report_path).resolve()
    rp.parent.mkdir(parents=True, exist_ok=True)
    rp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


def to_mono(w):
    w = np.asarray(w, dtype=np.float32)
    if w.ndim > 1:
        w = w.mean(axis=-1 if w.shape[-1] <= 2 else 0)
    return w


def postprocess(wav, sr):
    wav = to_mono(wav)
    thr = 10 ** (-48 / 20)
    idx = np.where(np.abs(wav) > thr)[0]
    if len(idx) == 0:
        return wav
    start = max(0, idx[0] - int(0.040 * sr))
    end = min(len(wav), idx[-1] + 1 + int(0.080 * sr))
    wav = wav[start:end].copy()
    fi = min(int(0.015 * sr), len(wav))
    fo = min(int(0.025 * sr), len(wav))
    if fi > 0:
        wav[:fi] *= np.linspace(0, 1, fi, dtype=np.float32)
    if fo > 0:
        wav[-fo:] *= np.linspace(1, 0, fo, dtype=np.float32)
    active = wav[np.abs(wav) > thr]
    rms = float(np.sqrt(np.mean(active ** 2))) if len(active) else 0.0
    if rms > 1e-6:
        gain = 10 ** (-18 / 20) / rms
        peak = float(np.max(np.abs(wav))) * gain
        peak_lim = 10 ** (-1.2 / 20)
        if peak > peak_lim:
            gain *= peak_lim / peak
        wav = wav * gain
    return np.clip(wav, -1.0, 1.0)


def resample_or_atempo(wav, sr, tempo=1.0, target_sr=None):
    need_tempo = abs(tempo - 1.0) > 0.005
    need_sr = bool(target_sr and int(target_sr) != int(sr))
    if not need_tempo and not need_sr:
        return wav, sr
    with tempfile.TemporaryDirectory() as td:
        a, b = Path(td) / "a.wav", Path(td) / "b.wav"
        sf.write(str(a), wav, sr, subtype="PCM_16")
        cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(a)]
        if need_tempo:
            cmd += ["-af", f"atempo={tempo}"]
        if need_sr:
            cmd += ["-ar", str(int(target_sr))]
        cmd += ["-ac", "1", "-c:a", "pcm_s16le", str(b)]
        subprocess.run(cmd, check=True)
        out, sr2 = sf.read(str(b), dtype="float32")
    return to_mono(out), sr2


def apply_atempo(wav, sr, tempo):
    return resample_or_atempo(wav, sr, tempo=tempo, target_sr=None)


def load_model(model_dir):
    import torch
    from qwen_tts import Qwen3TTSModel
    kw = dict(device_map="cuda:0", dtype=torch.bfloat16)
    try:
        return Qwen3TTSModel.from_pretrained(model_dir, attn_implementation="sdpa", **kw)
    except Exception as e:
        print(f"[warn] sdpa load failed ({e}); retry without attn_implementation", file=sys.stderr)
        return Qwen3TTSModel.from_pretrained(model_dir, **kw)


def resolve_speaker(model, name):
    try:
        sup = model.get_supported_speakers()
    except Exception:
        return name
    for s in sup or []:
        if str(s).lower() == name.lower():
            return s
    print(f"[warn] speaker {name} not in supported list: {sup}", file=sys.stderr)
    return name


def write_wav_atomic(out_path, wav, sr):
    out_path = Path(out_path).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_name(out_path.name + ".tmp.wav")
    if tmp_path.exists():
        tmp_path.unlink()
    try:
        sf.write(str(tmp_path), wav, sr, subtype="PCM_16")
        os.replace(str(tmp_path), str(out_path))
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", default=None)
    ap.add_argument("--input-dir", default=str(HERE / "build" / "text"))
    ap.add_argument("--out-dir", default=str(HERE / "build" / "audio"))
    ap.add_argument("--text", default=None, help="Single-shot text synthesis")
    ap.add_argument("--out", default=None, help="Target WAV path for --text mode")
    ap.add_argument("--extract-voice", action="store_true", help="Extract reusable Base voice clone prompt (.pt)")
    ap.add_argument("--voice-prompt", default=None, help="Voice clone prompt .pt path (output for --extract-voice, input for synthesis)")
    ap.add_argument("--ref-audio", default=None, help="Reference audio path for Base voice cloning or extraction")
    ap.add_argument("--ref-text", default=None, help="Reference transcript text for ICL voice cloning")
    ap.add_argument("--ref-text-file", default=None, help="UTF-8 file containing reference transcript text")
    ap.add_argument("--ref-language", default=None, help="Reference audio language (e.g. Japanese, Chinese); auto-enables x_vector_only on cross-lingual synthesis unless --language Auto or --keep-icl")
    ap.add_argument("--x-vector-only", action="store_true", help="Use speaker embedding only (skip ref_text/ref_code)")
    ap.add_argument("--keep-icl", action="store_true", help="Keep ICL mode (do not auto-fallback to x_vector_only) on cross-lingual synthesis")
    ap.add_argument("--non-streaming", dest="non_streaming", action="store_true", default=None, help="Enable full-sentence lookahead (non_streaming_mode=True) for smoother prosody and code-switching; default ON")
    ap.add_argument("--streaming", dest="non_streaming", action="store_false", help="Disable non_streaming_mode and simulate streaming text input")
    ap.add_argument("--character", default=None, help="Character directory (containing character.json) or character.json path")
    ap.add_argument("--speaker", default=os.getenv("VOICE_SPEAKER", "Serena"))
    ap.add_argument("--language", default=None)
    ap.add_argument("--instruct", default=DEFAULT_INSTRUCT)
    ap.add_argument("--pages", default=None)
    ap.add_argument("--batch-size", type=int, default=4)
    ap.add_argument("--atempo", type=float, default=1.0)
    ap.add_argument("--sample-rate", type=int, default=None, help="Optional output WAV sample rate in Hz (e.g. 48000); default uses model native rate")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--report", default=None)
    ap.add_argument("--pronounce", default=str(HERE / "pronounce.json"))
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    real_stdout = sys.stdout
    if args.json:
        sys.stdout = sys.stderr

    if args.sample_rate is not None and args.sample_rate < 8000:
        sys.exit(f"invalid --sample-rate: {args.sample_rate} (expected >= 8000)")

    # Mode 0: Extract reusable Base voice clone prompt (.pt)
    if args.extract_voice:
        if not args.ref_audio:
            sys.exit("--ref-audio is required when using --extract-voice")
        if not args.voice_prompt:
            sys.exit("--voice-prompt is required when using --extract-voice")
        ref_audio_path = Path(args.ref_audio).resolve()
        if not ref_audio_path.exists():
            sys.exit(f"ref audio not found: {ref_audio_path}")
        out_prompt_path = Path(args.voice_prompt).resolve()
        use_xvec = bool(args.x_vector_only)
        ref_text = None if use_xvec else read_ref_text(args.ref_text, args.ref_text_file)
        if not use_xvec and not ref_text:
            sys.exit("--ref-text or --ref-text-file is required unless --x-vector-only is set")

        model_dir = args.model_dir or DEFAULT_BASE_MODEL
        model = load_model(model_dir)
        require_base_model(model, model_dir)
        t0 = time.time()
        items = model.create_voice_clone_prompt(
            ref_audio=str(ref_audio_path),
            ref_text=ref_text,
            x_vector_only_mode=use_xvec,
        )
        item = items[0]
        ref_lang_norm = normalize_language(args.ref_language)
        meta = {
            "model_name": Path(model_dir).name,
            "tokenizer_type": getattr(model.model, "tokenizer_type", None),
            "tts_model_size": getattr(model.model, "tts_model_size", None),
            "ref_audio": str(ref_audio_path),
            "ref_language": ref_lang_norm,
            "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
        save_voice_prompt(out_prompt_path, item, meta)
        report = {
            "mode": "extract_voice",
            "voice_prompt": str(out_prompt_path),
            "ref_audio": str(ref_audio_path),
            "ref_text": item.ref_text,
            "ref_language": ref_lang_norm,
            "x_vector_only_mode": bool(item.x_vector_only_mode),
            "icl_mode": bool(item.icl_mode),
            "model_dir": str(Path(model_dir).resolve()),
            "spk_embedding_shape": list(item.ref_spk_embedding.shape),
            "ref_code_shape": list(item.ref_code.shape) if item.ref_code is not None else None,
            "elapsed_sec": round(time.time() - t0, 3),
        }
        print(
            f"{out_prompt_path.name}  xvec={report['x_vector_only_mode']}  "
            f"spk={report['spk_embedding_shape']}  code={report['ref_code_shape']}  "
            f"({report['elapsed_sec']:.1f}s)",
            flush=True,
        )
        write_report(args.report, report)
        if args.json:
            real_stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
            real_stdout.flush()
        return

    rules = load_rules(args.pronounce)
    char_cfg = load_character(args.character) if args.character else {}
    voice_prompt_path = args.voice_prompt or char_cfg.get("voice_prompt")
    ref_audio_path = args.ref_audio or char_cfg.get("ref_audio")
    ref_text_val = args.ref_text if args.ref_text is not None else char_cfg.get("ref_text")
    ref_text_file_val = args.ref_text_file or char_cfg.get("ref_text_file")
    ref_language_val = normalize_language(args.ref_language or char_cfg.get("ref_language"))
    use_xvec = bool(args.x_vector_only or char_cfg.get("x_vector_only", False))
    keep_icl = bool(args.keep_icl or char_cfg.get("keep_icl", False))
    non_streaming = args.non_streaming if args.non_streaming is not None else (
        char_cfg.get("non_streaming") if isinstance(char_cfg.get("non_streaming"), bool) else True
    )
    language = normalize_language(args.language or char_cfg.get("language") or "Chinese")
    is_clone = bool(voice_prompt_path or ref_audio_path or args.character)
    if is_clone and not voice_prompt_path and not ref_audio_path:
        sys.exit(f"character config missing voice_prompt and ref_audio: {char_cfg.get('config_path')}")

    model_dir = args.model_dir or (DEFAULT_BASE_MODEL if is_clone else DEFAULT_MODEL)

    def prepare_clone_prompt(model):
        require_base_model(model, model_dir)
        if voice_prompt_path:
            prompt_items, payload, ref_lang, auto_xvec = load_voice_prompt(
                voice_prompt_path,
                model,
                force_x_vector_only=use_xvec,
                target_language=language,
                ref_language=ref_language_val,
                keep_icl=keep_icl,
            )
            return prompt_items, {
                "voice_mode": "voice_clone",
                "voice_prompt": str(Path(voice_prompt_path).resolve()),
                "character": char_cfg.get("id") if char_cfg else None,
                "ref_language": ref_lang,
                "x_vector_only_mode": bool(prompt_items[0].x_vector_only_mode),
                "auto_x_vector_only": bool(auto_xvec),
                "keep_icl": bool(keep_icl),
                "icl_mode": bool(prompt_items[0].icl_mode),
                "prompt_model": payload.get("model_name"),
            }
        ra = Path(ref_audio_path).resolve()
        if not ra.exists():
            sys.exit(f"ref audio not found: {ra}")
        local_xvec = use_xvec
        auto_xvec = False
        if not local_xvec and ref_language_val and language.lower() != "auto" and ref_language_val.lower() != language.lower():
            if keep_icl:
                print(f"[info] cross-lingual synthesis ({ref_language_val} -> {language}): keeping ICL mode (--keep-icl)", file=sys.stderr, flush=True)
            else:
                local_xvec = True
                auto_xvec = True
                print(f"[info] cross-lingual synthesis ({ref_language_val} -> {language}): auto-enabling x_vector_only_mode", file=sys.stderr, flush=True)
        rt = None if local_xvec else read_ref_text(ref_text_val, ref_text_file_val)
        if not local_xvec and not rt:
            sys.exit("--ref-text or --ref-text-file is required unless --x-vector-only is set")
        prompt_items = model.create_voice_clone_prompt(
            ref_audio=str(ra),
            ref_text=rt,
            x_vector_only_mode=local_xvec,
        )
        return prompt_items, {
            "voice_mode": "voice_clone",
            "ref_audio": str(ra),
            "character": char_cfg.get("id") if char_cfg else None,
            "ref_language": ref_language_val,
            "x_vector_only_mode": bool(prompt_items[0].x_vector_only_mode),
            "auto_x_vector_only": bool(auto_xvec),
            "keep_icl": bool(keep_icl),
            "icl_mode": bool(prompt_items[0].icl_mode),
        }

    # Single-shot mode
    if args.text is not None:
        if not args.out:
            sys.exit("--out is required when using --text")
        out_path = Path(args.out).resolve()
        prepared = prepare_text(args.text, rules, language=language)
        if not prepared:
            sys.exit("--text is empty after normalization")
        model = load_model(model_dir)
        t0 = time.time()
        if is_clone:
            prompt_items, voice_meta = prepare_clone_prompt(model)
            wavs, sr = model.generate_voice_clone(
                text=[prepared],
                language=language,
                voice_clone_prompt=prompt_items,
                non_streaming_mode=non_streaming,
            )
            speaker_out = char_cfg.get("id") or (Path(voice_prompt_path).stem if voice_prompt_path else Path(ref_audio_path).stem)
        else:
            speaker = resolve_speaker(model, args.speaker)
            wavs, sr = model.generate_custom_voice(
                text=[prepared],
                language=language,
                speaker=speaker,
                instruct=args.instruct,
                non_streaming_mode=non_streaming,
            )
            speaker_out = str(speaker)
            voice_meta = {"voice_mode": "custom_voice"}
        wav = postprocess(wavs[0], sr)
        wav, sr = resample_or_atempo(wav, sr, tempo=args.atempo, target_sr=args.sample_rate)
        write_wav_atomic(out_path, wav, sr)
        dur = len(wav) / sr
        report = {
            "mode": "single",
            "output": str(out_path),
            "duration_sec": round(dur, 3),
            "sample_rate": int(sr),
            "speaker": speaker_out,
            "language": language,
            "non_streaming_mode": bool(non_streaming),
            "text": args.text,
            "prepared_text": prepared,
            "atempo": args.atempo,
            "elapsed_sec": round(time.time() - t0, 3),
            **voice_meta,
        }
        print(f"{out_path.name}  {dur:.2f}s  sr={sr}  ({report['elapsed_sec']:.1f}s)", flush=True)
        write_report(args.report, report)
        if args.json:
            real_stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
            real_stdout.flush()
        return

    in_dir = Path(args.input_dir).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    files = sorted(p for p in in_dir.glob("*.txt") if re.fullmatch(r"\d{4}", p.stem))
    if args.pages:
        want = parse_pages(args.pages)
        files = [p for p in files if int(p.stem) in want]
    if not files:
        sys.exit("no input pages found")

    overwrite = args.force or bool(args.pages)
    todo, durations = [], {}
    for p in files:
        wp = out_dir / f"{p.stem}.wav"
        if not overwrite and wp.exists():
            info = sf.info(str(wp))
            if info.duration > 0.2:
                durations[p.stem] = info.duration
                continue
        todo.append(p)

    voice_meta = {"voice_mode": "voice_clone" if is_clone else "custom_voice"}
    if is_clone and voice_prompt_path:
        voice_meta["voice_prompt"] = str(Path(voice_prompt_path).resolve())
    if char_cfg:
        voice_meta["character"] = char_cfg.get("id")

    if todo:
        model = load_model(model_dir)
        if is_clone:
            prompt_items, voice_meta = prepare_clone_prompt(model)

            def gen(texts):
                wavs, sr = model.generate_voice_clone(
                    text=texts,
                    language=language,
                    voice_clone_prompt=prompt_items,
                    non_streaming_mode=non_streaming,
                )
                return wavs, sr
        else:
            speaker = resolve_speaker(model, args.speaker)

            def gen(texts):
                wavs, sr = model.generate_custom_voice(
                    text=texts,
                    language=language,
                    speaker=speaker,
                    instruct=args.instruct,
                    non_streaming_mode=non_streaming,
                )
                return wavs, sr

        def save(p, wav, sr):
            wav = postprocess(wav, sr)
            wav, sr = resample_or_atempo(wav, sr, tempo=args.atempo, target_sr=args.sample_rate)
            sf.write(str(out_dir / f"{p.stem}.wav"), wav, sr, subtype="PCM_16")
            durations[p.stem] = len(wav) / sr
            print(f"{p.stem}.wav  {durations[p.stem]:.2f}s  sr={sr}", flush=True)

        bs = max(1, args.batch_size)
        for i in range(0, len(todo), bs):
            batch = todo[i:i + bs]
            texts = [prepare_text(p.read_text(encoding="utf-8-sig"), rules, language=language) for p in batch]
            t0 = time.time()
            try:
                wavs, sr = gen(texts)
                for p, w in zip(batch, wavs):
                    save(p, w, sr)
            except Exception as e:
                print(f"[warn] batch failed ({e}); fallback to single", file=sys.stderr)
                for p, t in zip(batch, texts):
                    wavs, sr = gen([t])
                    save(p, wavs[0], sr)
            print(f"batch {i // bs + 1} done in {time.time() - t0:.1f}s", flush=True)

    total = sum(durations.values())
    est = total + PAGE_GAP * len(durations)
    report = {
        "mode": "batch",
        "out_dir": str(out_dir),
        "pages": {k: round(v, 3) for k, v in sorted(durations.items())},
        "speech_total_sec": round(total, 3),
        "gap_sec": round(PAGE_GAP * len(durations), 3),
        "estimated_total_sec": round(est, 3),
        "limit_sec": HARD_LIMIT,
        "within_limit": est <= HARD_LIMIT,
        "language": language,
        "non_streaming_mode": bool(non_streaming),
        "sample_rate": int(args.sample_rate) if args.sample_rate else None,
        "atempo": args.atempo,
        **voice_meta,
    }
    if est > WARN_LIMIT:
        speech_target = WARN_LIMIT - PAGE_GAP * len(durations)
        report["recommended_atempo"] = round(args.atempo * total / max(speech_target, 1), 3)
        print(f"[warn] estimated {est:.1f}s > {WARN_LIMIT}s; suggest --atempo {report['recommended_atempo']}")
    print(f"total speech {total:.1f}s, estimated {est:.1f}s, within 900s: {report['within_limit']}")
    write_report(args.report, report)
    if args.json:
        real_stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
        real_stdout.flush()


if __name__ == "__main__":
    main()
