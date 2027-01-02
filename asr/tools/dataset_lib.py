"""Shared helpers for the ASR gold-box dataset. Python 3 stdlib only."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

ASR_ROOT = Path(__file__).resolve().parents[1]
TIME_EPS = 0.05
WINDOW_SEC = 30.0


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def load_json(path: Path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def dump_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")


def clip_duration(clip: dict) -> float:
    return max(0.0, float(clip.get("end_sec") or 0) - float(clip.get("start_sec") or 0))


def find_clip(clips_doc: dict, clip_id: str, asr_run: str | None = None, video_code: str | None = None):
    matches = []
    for clip in clips_doc.get("clips") or []:
        ids = {clip.get("id"), clip.get("clip_id")}
        if clip_id not in ids:
            continue
        if asr_run and clip.get("asr_run") not in {None, asr_run}:
            continue
        if video_code and clip.get("video_code") != video_code:
            continue
        matches.append(clip)
    if not matches:
        return None
    if asr_run:
        for clip in matches:
            if clip.get("asr_run") == asr_run:
                return clip
    return matches[0]


def box_dir(dataset_root: Path, video_code: str, box_id: str) -> Path:
    return dataset_root / "boxes" / video_code / box_id


def list_box_revisions(dataset_root: Path, video_code: str, box_id: str) -> list[Path]:
    folder = box_dir(dataset_root, video_code, box_id)
    if not folder.is_dir():
        return []
    return sorted(folder.glob(f"{box_id}.r*.json"))


def latest_box_revision(dataset_root: Path, video_code: str, box_id: str):
    files = list_box_revisions(dataset_root, video_code, box_id)
    if not files:
        return None
    return load_json(files[-1])


def next_box_revision_number(dataset_root: Path, video_code: str, box_id: str) -> int:
    latest = latest_box_revision(dataset_root, video_code, box_id)
    if latest is None:
        return 1
    return int(latest.get("revision") or 0) + 1


def box_revision_filename(box_id: str, revision: int) -> str:
    return f"{box_id}.r{revision:03d}.json"


def iter_box_ids(dataset_root: Path, video_code: str | None = None) -> list[tuple[str, str]]:
    root = dataset_root / "boxes"
    found = []
    if not root.is_dir():
        return found
    video_dirs = [root / video_code] if video_code else [path for path in root.iterdir() if path.is_dir()]
    for video_dir in video_dirs:
        if not video_dir.is_dir():
            continue
        for box_folder in sorted(video_dir.iterdir()):
            if box_folder.is_dir():
                found.append((video_dir.name, box_folder.name))
    return found


def latest_boxes(dataset_root: Path, video_code: str | None = None, include_removed: bool = False) -> list[dict]:
    boxes = []
    for code, box_id in iter_box_ids(dataset_root, video_code):
        latest = latest_box_revision(dataset_root, code, box_id)
        if latest is None:
            continue
        if latest.get("removed") and not include_removed:
            continue
        boxes.append(latest)
    boxes.sort(key=lambda item: item.get("box_id") or "")
    return boxes


def next_box_id(dataset_root: Path, video_code: str) -> str:
    highest = 0
    prefix = f"{video_code}_b"
    for code, box_id in iter_box_ids(dataset_root, video_code):
        if box_id.startswith(prefix) and box_id[len(prefix):].isdigit():
            highest = max(highest, int(box_id[len(prefix):]))
    return f"{video_code}_b{highest + 1:04d}"


def box_payload_equal(left: dict, right: dict) -> bool:
    keys = ("abs_start", "abs_end", "text", "speaker", "draft_text", "removed")
    for key in keys:
        lv = left.get(key)
        rv = right.get(key)
        if key in {"abs_start", "abs_end"}:
            if abs(float(lv or 0) - float(rv or 0)) > 0.001:
                return False
        elif (lv or "") != (rv or "") and not (key == "removed" and bool(lv) == bool(rv)):
            return False
    return True


def iou(a0: float, a1: float, b0: float, b1: float) -> float:
    overlap = max(0.0, min(a1, b1) - max(a0, b0))
    union = (a1 - a0) + (b1 - b0) - overlap
    return overlap / union if union > 0 else 0.0


def convert_export_to_v5(export_doc: dict, clips_doc: dict) -> dict:
    schema = int(export_doc.get("schema_version") or 0)
    if schema == 5:
        boxes = list(export_doc.get("boxes") or [])
        return {
            "schema_version": 5,
            "exported_at": export_doc.get("exported_at"),
            "video_code": export_doc.get("video_code"),
            "asr_run": export_doc.get("asr_run") or "asr-v1",
            "new_speakers": list(export_doc.get("new_speakers") or []),
            "boxes": boxes,
        }
    if schema not in {3, 4}:
        raise ValueError("export schema_version must be 3, 4, or 5")

    boxes = []
    video_code = None
    for clip_export in export_doc.get("clips") or []:
        clip = find_clip(clips_doc, clip_export.get("id"), clip_export.get("asr_run"), clip_export.get("video_code"))
        if clip is None:
            raise ValueError(f"unknown clip id: {clip_export.get('id')}")
        video_code = clip["video_code"]
        start_sec = float(clip.get("start_sec") or 0)
        for seg in clip_export.get("segments") or []:
            action = seg.get("action") or ""
            if action not in {"add", "update", "remove"}:
                continue
            start = float(seg.get("start") or 0)
            end = float(seg.get("end") or 0)
            abs_start = float(seg["abs_start"]) if seg.get("abs_start") is not None else start_sec + start
            abs_end = float(seg["abs_end"]) if seg.get("abs_end") is not None else start_sec + end
            boxes.append(
                {
                    "box_id": seg.get("box_id") or "",
                    "temp_id": seg.get("id") or "",
                    "video_code": clip["video_code"],
                    "asr_run": clip.get("asr_run") or "asr-v1",
                    "clip_id": clip.get("clip_id") or clip["id"],
                    "source": seg.get("source") or "asr",
                    "abs_start": abs_start,
                    "abs_end": abs_end,
                    "text": (seg.get("text") or "").strip(),
                    "speaker": (seg.get("speaker") or "").strip(),
                    "draft_text": seg.get("draft_text") or "",
                    "action": action,
                    "segment_id": seg.get("id") or "",
                }
            )
    return {
        "schema_version": 5,
        "exported_at": export_doc.get("exported_at"),
        "video_code": video_code,
        "asr_run": "asr-v1",
        "new_speakers": list(export_doc.get("new_speakers") or []),
        "boxes": boxes,
    }


def resolve_existing_box_id(dataset_root: Path, item: dict) -> str:
    box_id = (item.get("box_id") or "").strip()
    if box_id:
        return box_id
    video_code = item["video_code"]
    segment_id = item.get("segment_id") or item.get("temp_id") or ""
    for latest in latest_boxes(dataset_root, video_code, include_removed=True):
        origin = latest.get("origin") or {}
        if segment_id and origin.get("segment_id") == segment_id:
            return latest["box_id"]
        if iou(float(latest["abs_start"]), float(latest["abs_end"]), float(item["abs_start"]), float(item["abs_end"])) > 0.5:
            return latest["box_id"]
    return ""


def validate_v5_box(item: dict) -> None:
    if item.get("action") not in {"add", "update", "remove"}:
        raise ValueError("box action must be add, update, or remove")
    if float(item["abs_end"]) <= float(item["abs_start"]):
        raise ValueError(f"{item.get('box_id') or item.get('temp_id')}: abs_end must be after abs_start")
    if item.get("action") != "remove" and not (item.get("text") or "").strip():
        raise ValueError(f"{item.get('box_id') or item.get('temp_id')}: dataset text must be non-empty")


def regenerate_gold_overlay(clips_doc: dict, dataset_root: Path) -> None:
    gold = []
    for latest in latest_boxes(dataset_root, include_removed=False):
        gold.append(
            {
                "box_id": latest["box_id"],
                "video_code": latest["video_code"],
                "abs_start": latest["abs_start"],
                "abs_end": latest["abs_end"],
                "text": latest.get("text") or "",
                "speaker": latest.get("speaker") or "",
                "draft_text": latest.get("draft_text") or "",
                "revision": latest.get("revision"),
            }
        )
    clips_doc["gold_boxes"] = gold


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


def split_for_window(abs_start: float, seed: int, val_ratio: float, window_sec: float = WINDOW_SEC) -> str:
    import hashlib

    bucket = int(float(abs_start) // window_sec)
    digest = hashlib.sha256(f"{seed}:{bucket}".encode("utf-8")).hexdigest()
    value = int(digest[:8], 16) / 0xFFFFFFFF
    return "validation" if value < val_ratio else "train"
