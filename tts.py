import os, argparse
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
DEFAULT_INSTRUCT = "像B站资深动画考据UP主跟朋友聊剧情一样自然娓娓道来，语速适中偏轻快，有好奇、停顿和轻微感慨的真实活人感，不要播音朗读腔"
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


def prepare_text(text, rules):
    for a, b in rules:
        text = text.replace(a, b)
    text = re.sub(r"[—―─]{2,}|—", "，", text)
    text = re.sub(r"\s*[\r\n]+\s*", "，", text.strip())
    text = re.sub(r"[，,]{2,}", "，", text)
    text = re.sub(r"([。！？!?；;])，", r"\1", text)
    return text.strip("，, ")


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


def apply_atempo(wav, sr, tempo):
    with tempfile.TemporaryDirectory() as td:
        a, b = Path(td) / "a.wav", Path(td) / "b.wav"
        sf.write(str(a), wav, sr, subtype="PCM_16")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(a),
                        "-af", f"atempo={tempo}", str(b)], check=True)
        out, sr2 = sf.read(str(b), dtype="float32")
    return to_mono(out), sr2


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
    ap.add_argument("--model-dir", default=DEFAULT_MODEL)
    ap.add_argument("--input-dir", default=str(HERE / "build" / "text"))
    ap.add_argument("--out-dir", default=str(HERE / "build" / "audio"))
    ap.add_argument("--text", default=None, help="Single-shot text synthesis")
    ap.add_argument("--out", default=None, help="Target WAV path for --text mode")
    ap.add_argument("--speaker", default=os.getenv("VOICE_SPEAKER", "Serena"))
    ap.add_argument("--language", default="Chinese")
    ap.add_argument("--instruct", default=DEFAULT_INSTRUCT)
    ap.add_argument("--pages", default=None)
    ap.add_argument("--batch-size", type=int, default=4)
    ap.add_argument("--atempo", type=float, default=1.0)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--report", default=None)
    ap.add_argument("--pronounce", default=str(HERE / "pronounce.json"))
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    real_stdout = sys.stdout
    if args.json:
        sys.stdout = sys.stderr

    rules = load_rules(args.pronounce)

    # Single-shot mode
    if args.text is not None:
        if not args.out:
            sys.exit("--out is required when using --text")
        out_path = Path(args.out).resolve()
        prepared = prepare_text(args.text, rules)
        if not prepared:
            sys.exit("--text is empty after normalization")
        model = load_model(args.model_dir)
        speaker = resolve_speaker(model, args.speaker)
        t0 = time.time()
        wavs, sr = model.generate_custom_voice(
            text=[prepared], language=args.language, speaker=speaker, instruct=args.instruct)
        wav = postprocess(wavs[0], sr)
        if abs(args.atempo - 1.0) > 0.005:
            wav, sr = apply_atempo(wav, sr, args.atempo)
        write_wav_atomic(out_path, wav, sr)
        dur = len(wav) / sr
        report = {
            "mode": "single",
            "output": str(out_path),
            "duration_sec": round(dur, 3),
            "sample_rate": int(sr),
            "speaker": str(speaker),
            "language": args.language,
            "text": args.text,
            "prepared_text": prepared,
            "atempo": args.atempo,
            "elapsed_sec": round(time.time() - t0, 3),
        }
        print(f"{out_path.name}  {dur:.2f}s  sr={sr}  ({report['elapsed_sec']:.1f}s)", flush=True)
        if args.report:
            rp = Path(args.report).resolve()
            rp.parent.mkdir(parents=True, exist_ok=True)
            rp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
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

    sr_out = None
    if todo:
        model = load_model(args.model_dir)
        speaker = resolve_speaker(model, args.speaker)

        def gen(texts):
            wavs, sr = model.generate_custom_voice(
                text=texts, language=args.language, speaker=speaker, instruct=args.instruct)
            return wavs, sr

        def save(p, wav, sr):
            wav = postprocess(wav, sr)
            if abs(args.atempo - 1.0) > 0.005:
                wav, sr = apply_atempo(wav, sr, args.atempo)
            sf.write(str(out_dir / f"{p.stem}.wav"), wav, sr, subtype="PCM_16")
            durations[p.stem] = len(wav) / sr
            print(f"{p.stem}.wav  {durations[p.stem]:.2f}s  sr={sr}", flush=True)

        bs = max(1, args.batch_size)
        for i in range(0, len(todo), bs):
            batch = todo[i:i + bs]
            texts = [prepare_text(p.read_text(encoding="utf-8-sig"), rules) for p in batch]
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
        "atempo": args.atempo,
    }
    if est > WARN_LIMIT:
        speech_target = WARN_LIMIT - PAGE_GAP * len(durations)
        report["recommended_atempo"] = round(args.atempo * total / max(speech_target, 1), 3)
        print(f"[warn] estimated {est:.1f}s > {WARN_LIMIT}s; suggest --atempo {report['recommended_atempo']}")
    print(f"total speech {total:.1f}s, estimated {est:.1f}s, within 900s: {report['within_limit']}")
    if args.report:
        rp = Path(args.report).resolve()
        rp.parent.mkdir(parents=True, exist_ok=True)
        rp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.json:
        real_stdout.write(json.dumps(report, ensure_ascii=False) + "\n")
        real_stdout.flush()


if __name__ == "__main__":
    main()
