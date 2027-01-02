#!/usr/bin/env python3
"""Compare gold boxes with the overlapping ASR text of one run."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from dataset_lib import ASR_ROOT, find_clip, latest_boxes, load_json


def parse_args():
    parser = argparse.ArgumentParser(description="Compare gold boxes against one ASR run.")
    parser.add_argument("--run", default="asr-v1")
    parser.add_argument("--video-code", default="20261229-05")
    parser.add_argument("--asr-root", default=str(ASR_ROOT))
    return parser.parse_args()


def cer(reference: str, hypothesis: str) -> float:
    ref = list(reference)
    hyp = list(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    rows = len(ref) + 1
    cols = len(hyp) + 1
    dist = [[0] * cols for _ in range(rows)]
    for i in range(rows):
        dist[i][0] = i
    for j in range(cols):
        dist[0][j] = j
    for i in range(1, rows):
        for j in range(1, cols):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dist[i][j] = min(dist[i - 1][j] + 1, dist[i][j - 1] + 1, dist[i - 1][j - 1] + cost)
    return dist[-1][-1] / len(ref)


def overlapping_asr_text(clips_doc: dict, run: str, video_code: str, abs_start: float, abs_end: float) -> str:
    parts = []
    for clip in clips_doc.get("clips") or []:
        if clip.get("video_code") != video_code or clip.get("asr_run") != run:
            continue
        clip_start = float(clip.get("start_sec") or 0)
        for seg in clip.get("segments") or []:
            start = clip_start + float(seg.get("start") or 0)
            end = clip_start + float(seg.get("end") or 0)
            if end <= abs_start or start >= abs_end:
                continue
            text = (seg.get("draft_text") or "").strip()
            if text:
                parts.append(text)
    return "".join(parts)


def key_terms(box: dict) -> list[str]:
    terms = []
    text = (box.get("text") or "").strip()
    if text:
        terms.append(text)
    speaker = (box.get("speaker") or "").strip()
    if speaker and speaker not in {"未知", "多人"}:
        terms.append(speaker)
    return terms


def compare(asr_root: Path, run: str, video_code: str) -> dict:
    clips_doc = load_json(asr_root / "data" / "clips.json")
    rows = []
    for box in latest_boxes(asr_root / "dataset", video_code):
        asr_text = overlapping_asr_text(
            clips_doc, run, video_code, float(box["abs_start"]), float(box["abs_end"])
        )
        gold = box.get("text") or ""
        hits = []
        misses = []
        for term in key_terms(box):
            (hits if term in asr_text or term in gold and term == (box.get("speaker") or "") and term in asr_text else misses).append(term)
        # Speaker hit only if the ASR text contains the speaker name; gold text hit if ASR contains gold text.
        hits = []
        misses = []
        for term in key_terms(box):
            if term in asr_text:
                hits.append(term)
            else:
                misses.append(term)
        rows.append(
            {
                "box_id": box["box_id"],
                "gold_text": gold,
                "asr_text": asr_text,
                "cer": round(cer(gold, asr_text), 3),
                "hits": hits,
                "misses": misses,
            }
        )
    mean_cer = round(sum(row["cer"] for row in rows) / len(rows), 3) if rows else 0.0
    return {"run": run, "video_code": video_code, "boxes": len(rows), "mean_cer": mean_cer, "items": rows}


def main() -> int:
    args = parse_args()
    try:
        report = compare(Path(args.asr_root), args.run, args.video_code)
    except Exception as exc:  # noqa: BLE001
        print(f"比較失敗：{exc}", file=sys.stderr)
        return 1
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
