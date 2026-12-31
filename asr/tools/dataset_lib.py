"""Shared helpers for the ASR dataset tools. Python 3 stdlib only."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

ASR_ROOT = Path(__file__).resolve().parents[1]
TIME_EPS = 0.05


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def load_json(path: Path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def dump_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=1)
    path.write_text(text, encoding="utf-8")


def clips_index(clips_doc: dict) -> dict:
    return {clip["id"]: clip for clip in clips_doc.get("clips") or []}


def clip_duration(clip: dict) -> float:
    return max(0.0, float(clip.get("end_sec") or 0) - float(clip.get("start_sec") or 0))


def revision_dir(dataset_root: Path, video_code: str, clip_id: str) -> Path:
    return dataset_root / "revisions" / video_code / clip_id


def list_revisions(dataset_root: Path, video_code: str, clip_id: str) -> list[Path]:
    folder = revision_dir(dataset_root, video_code, clip_id)
    if not folder.is_dir():
        return []
    files = sorted(folder.glob(f"{clip_id}.r*.json"))
    return files


def latest_revision(dataset_root: Path, video_code: str, clip_id: str):
    files = list_revisions(dataset_root, video_code, clip_id)
    if not files:
        return None
    return load_json(files[-1])


def next_revision_number(dataset_root: Path, video_code: str, clip_id: str) -> int:
    files = list_revisions(dataset_root, video_code, clip_id)
    if not files:
        return 1
    latest = load_json(files[-1])
    return int(latest.get("revision") or len(files)) + 1


def revision_filename(clip_id: str, revision: int) -> str:
    return f"{clip_id}.r{revision:03d}.json"


def box_key(box: dict) -> tuple:
    return (
        box.get("id"),
        box.get("source"),
        round(float(box.get("start") or 0), 3),
        round(float(box.get("end") or 0), 3),
        (box.get("text") or "").strip(),
        box.get("draft_text") or "",
        box.get("speaker") or "",
    )


def boxes_equal(left: list, right: list) -> bool:
    return sorted(box_key(item) for item in left) == sorted(box_key(item) for item in right)


def intended_boxes(clip_export: dict) -> list[dict]:
    boxes = []
    for seg in clip_export.get("segments") or []:
        if seg.get("action") == "remove":
            continue
        boxes.append(
            {
                "id": seg["id"],
                "source": seg.get("source") or "asr",
                "start": float(seg.get("start") or 0),
                "end": float(seg.get("end") or 0),
                "abs_start": float(seg.get("abs_start") or 0),
                "abs_end": float(seg.get("abs_end") or 0),
                "text": (seg.get("text") or "").strip(),
                "draft_text": seg.get("draft_text") or "",
                "speaker": (seg.get("speaker") or "").strip(),
            }
        )
    boxes.sort(key=lambda item: (item["start"], item["id"]))
    return boxes


def clip_has_changes(clip_export: dict) -> bool:
    return any((seg.get("action") or "") in {"add", "update", "remove"} for seg in clip_export.get("segments") or [])


def validate_box(clip: dict, box: dict) -> None:
    duration = clip_duration(clip)
    start = float(box["start"])
    end = float(box["end"])
    if end <= start:
        raise ValueError(f"{box['id']}: end must be after start")
    if start < -TIME_EPS or end > duration + TIME_EPS:
        raise ValueError(f"{box['id']}: times {start:.3f}-{end:.3f} are outside clip duration {duration:.3f}")
    expected_abs_start = float(clip.get("start_sec") or 0) + start
    expected_abs_end = float(clip.get("start_sec") or 0) + end
    if abs(float(box["abs_start"]) - expected_abs_start) > TIME_EPS:
        raise ValueError(f"{box['id']}: abs_start does not match clip start_sec + start")
    if abs(float(box["abs_end"]) - expected_abs_end) > TIME_EPS:
        raise ValueError(f"{box['id']}: abs_end does not match clip start_sec + end")
    if not (box.get("text") or "").strip():
        raise ValueError(f"{box['id']}: dataset text must be non-empty")


def apply_flags(clips_doc: dict, dataset_root: Path) -> int:
    changed = 0
    for clip in clips_doc.get("clips") or []:
        latest = latest_revision(dataset_root, clip["video_code"], clip["id"])
        boxes = {box["id"]: box for box in (latest or {}).get("boxes") or []}
        segments = clip.setdefault("segments", [])
        known = {seg.get("id") for seg in segments}
        for seg in segments:
            box = boxes.get(seg.get("id"))
            before = (seg.get("in_dataset"), seg.get("dataset_text"), seg.get("dataset_speaker"))
            if box:
                seg["in_dataset"] = True
                seg["dataset_text"] = box.get("text") or ""
                if box.get("speaker"):
                    seg["dataset_speaker"] = box.get("speaker")
                else:
                    seg.pop("dataset_speaker", None)
            else:
                seg.pop("in_dataset", None)
                seg.pop("dataset_text", None)
                seg.pop("dataset_speaker", None)
            after = (seg.get("in_dataset"), seg.get("dataset_text"), seg.get("dataset_speaker"))
            if before != after:
                changed += 1
        for box_id, box in boxes.items():
            if box_id in known:
                continue
            segments.append(
                {
                    "id": box_id,
                    "start": box["start"],
                    "end": box["end"],
                    "source": box.get("source") or "manual",
                    "draft_text": box.get("draft_text") or "",
                    "in_dataset": True,
                    "dataset_text": box.get("text") or "",
                    "dataset_speaker": box.get("speaker") or "",
                }
            )
            changed += 1
    return changed


def load_batches(dataset_root: Path) -> dict:
    path = dataset_root / "batches.json"
    if not path.exists():
        return {"batches": []}
    data = load_json(path)
    if "batches" not in data:
        data["batches"] = []
    return data


def next_batch_id(dataset_root: Path, when: datetime | None = None) -> str:
    stamp = (when or datetime.now()).strftime("%Y%m%d-%H%M")
    base = f"b-{stamp}"
    existing = {item.get("id") for item in load_batches(dataset_root).get("batches") or []}
    if base not in existing:
        return base
    index = 2
    while f"{base}-{index}" in existing:
        index += 1
    return f"{base}-{index}"


def next_release_name(dataset_root: Path) -> str:
    folder = dataset_root / "releases"
    highest = 0
    if folder.is_dir():
        for path in folder.glob("ds-v*.json"):
            digits = path.stem.replace("ds-v", "")
            if digits.isdigit():
                highest = max(highest, int(digits))
    return f"ds-v{highest + 1:03d}"
