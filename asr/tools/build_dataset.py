#!/usr/bin/env python3
"""Build a Hugging Face audiofolder Whisper set from the latest clip revisions."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import wave
from pathlib import Path

from dataset_lib import ASR_ROOT, dump_json, latest_revision, load_json, next_release_name, now_iso

MAX_BOX_SEC = 30.0


def parse_args():
    parser = argparse.ArgumentParser(description="Build a Whisper fine-tune audiofolder from dataset revisions.")
    parser.add_argument("--audio", help="Original video audio file")
    parser.add_argument("--out", required=True, help="Output directory for ds-vNNN/")
    parser.add_argument("--video-code", default="20261229-05")
    parser.add_argument("--val-ratio", type=float, default=0.1)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--pad", type=float, default=0.2, help="Padding seconds on each side, clamped to audio bounds")
    parser.add_argument("--dry-run", action="store_true", help="Print and write only the manifest plan")
    parser.add_argument("--asr-root", default=str(ASR_ROOT))
    return parser.parse_args()


def audio_duration(path: Path) -> float:
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float(probe.stdout.strip())


def split_for_clip(clip_id: str, seed: int, val_ratio: float) -> str:
    digest = hashlib.sha256(f"{seed}:{clip_id}".encode("utf-8")).hexdigest()
    value = int(digest[:8], 16) / 0xFFFFFFFF
    return "validation" if value < val_ratio else "train"


def collect_plan(asr_root: Path, video_code: str, seed: int, val_ratio: float) -> dict:
    clips_doc = load_json(asr_root / "data" / "clips.json")
    dataset_root = asr_root / "dataset"
    items = []
    clip_revisions = {}
    for clip in clips_doc.get("clips") or []:
        if clip.get("video_code") != video_code:
            continue
        latest = latest_revision(dataset_root, video_code, clip["id"])
        if latest is None:
            continue
        clip_revisions[clip["id"]] = int(latest.get("revision") or 0)
        split = split_for_clip(clip["id"], seed, val_ratio)
        for box in latest.get("boxes") or []:
            duration = float(box["abs_end"]) - float(box["abs_start"])
            if duration > MAX_BOX_SEC:
                raise ValueError(f"{box['id']}: box duration {duration:.3f}s exceeds {MAX_BOX_SEC:.0f}s")
            items.append(
                {
                    "box_id": box["id"],
                    "clip_id": clip["id"],
                    "revision": int(latest.get("revision") or 0),
                    "split": split,
                    "sentence": box.get("text") or "",
                    "speaker": box.get("speaker") or "",
                    "abs_start": float(box["abs_start"]),
                    "abs_end": float(box["abs_end"]),
                    "duration": duration,
                }
            )
    items.sort(key=lambda item: (item["split"], item["clip_id"], item["abs_start"], item["box_id"]))
    train = [item for item in items if item["split"] == "train"]
    validation = [item for item in items if item["split"] == "validation"]
    speaker_counts = {}
    for item in items:
        key = item["speaker"] or "（未標）"
        speaker_counts[key] = speaker_counts.get(key, 0) + 1
    return {
        "video_code": video_code,
        "seed": seed,
        "val_ratio": val_ratio,
        "clips": clip_revisions,
        "items": items,
        "counts": {
            "clips": len(clip_revisions),
            "boxes": len(items),
            "train": len(train),
            "validation": len(validation),
            "speakers": speaker_counts,
        },
        "total_seconds": round(sum(item["duration"] for item in items), 3),
    }


def cut_wav(audio_path: Path, dest: Path, start: float, end: float) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{start:.3f}",
            "-to",
            f"{end:.3f}",
            "-i",
            str(audio_path),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-sample_fmt",
            "s16",
            str(dest),
        ],
        check=True,
    )
    with wave.open(str(dest), "rb") as handle:
        if handle.getnchannels() != 1 or handle.getframerate() != 16000 or handle.getsampwidth() != 2:
            raise RuntimeError(f"{dest} is not 16 kHz mono 16-bit wav")


def write_split(out_dir: Path, split: str, rows: list[dict]) -> None:
    split_dir = out_dir / split
    split_dir.mkdir(parents=True, exist_ok=True)
    lines = []
    for row in rows:
        lines.append(
            json.dumps(
                {
                    "file_name": f"{row['box_id']}.wav",
                    "sentence": row["sentence"],
                    "box_id": row["box_id"],
                    "clip_id": row["clip_id"],
                    "revision": row["revision"],
                    "speaker": row.get("speaker") or "",
                    "abs_start": row["abs_start"],
                    "abs_end": row["abs_end"],
                },
                ensure_ascii=False,
            )
        )
    (split_dir / "metadata.jsonl").write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def build(args) -> dict:
    asr_root = Path(args.asr_root)
    dataset_root = asr_root / "dataset"
    plan = collect_plan(asr_root, args.video_code, args.seed, args.val_ratio)
    release = next_release_name(dataset_root)
    manifest = {
        "release": release,
        "video_code": args.video_code,
        "created_at": now_iso(),
        "val_ratio": args.val_ratio,
        "seed": args.seed,
        "pad_sec": args.pad,
        "dry_run": bool(args.dry_run),
        "clips": plan["clips"],
        "counts": plan["counts"],
        "total_seconds": plan["total_seconds"],
        "items": [
            {
                "box_id": item["box_id"],
                "clip_id": item["clip_id"],
                "revision": item["revision"],
                "split": item["split"],
                "speaker": item.get("speaker") or "",
                "abs_start": item["abs_start"],
                "abs_end": item["abs_end"],
            }
            for item in plan["items"]
        ],
    }
    if args.dry_run:
        return manifest

    if not args.audio:
        raise ValueError("--audio is required unless --dry-run")
    audio_path = Path(args.audio)
    if not audio_path.is_file():
        raise ValueError(f"audio file not found: {audio_path}")
    duration = audio_duration(audio_path)
    out_dir = Path(args.out) / release
    if out_dir.exists():
        raise RuntimeError(f"refusing to overwrite {out_dir}")

    split_rows = {"train": [], "validation": []}
    for item in plan["items"]:
        start = max(0.0, item["abs_start"] - args.pad)
        end = min(duration, item["abs_end"] + args.pad)
        if end - start > MAX_BOX_SEC:
            raise ValueError(f"{item['box_id']}: padded duration {end - start:.3f}s exceeds {MAX_BOX_SEC:.0f}s")
        dest = out_dir / item["split"] / f"{item['box_id']}.wav"
        cut_wav(audio_path, dest, start, end)
        split_rows[item["split"]].append(item)

    write_split(out_dir, "train", split_rows["train"])
    write_split(out_dir, "validation", split_rows["validation"])
    manifest["dry_run"] = False
    dump_json(dataset_root / "releases" / f"{release}.json", manifest)
    return manifest


def main() -> int:
    args = parse_args()
    try:
        manifest = build(args)
    except Exception as exc:  # noqa: BLE001
        print(f"建置失敗：{exc}", file=sys.stderr)
        return 1
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    if args.dry_run:
        print("dry-run：只輸出清單計畫，沒有切音檔，也沒有寫入 releases。")
    else:
        print(f"已寫入 {Path(args.out) / manifest['release']} 與 asr/dataset/releases/{manifest['release']}.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())
