#!/usr/bin/env python3
"""Import a labeling-page export into append-only clip revisions."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from dataset_lib import (
    ASR_ROOT,
    apply_flags,
    boxes_equal,
    clip_has_changes,
    clips_index,
    dump_json,
    intended_boxes,
    latest_revision,
    load_batches,
    load_json,
    next_batch_id,
    next_revision_number,
    now_iso,
    revision_dir,
    revision_filename,
    validate_box,
)


def parse_args():
    parser = argparse.ArgumentParser(description="Import an ASR page export (schema v3 or v4).")
    parser.add_argument("export_json", help="Path to asr_labels_*.json")
    parser.add_argument("--asr-root", default=str(ASR_ROOT), help="Path to the asr/ folder")
    return parser.parse_args()


def import_export(export_path: Path, asr_root: Path) -> dict:
    export_doc = load_json(export_path)
    if int(export_doc.get("schema_version") or 0) not in {3, 4}:
        raise ValueError("export schema_version must be 3 or 4")

    clips_path = asr_root / "data" / "clips.json"
    dataset_root = asr_root / "dataset"
    clips_doc = load_json(clips_path)
    clips = clips_index(clips_doc)

    planned = []
    skipped = []
    for clip_export in export_doc.get("clips") or []:
        clip_id = clip_export.get("id")
        clip = clips.get(clip_id)
        if clip is None:
            raise ValueError(f"unknown clip id: {clip_id}")
        if clip_export.get("video_code") and clip_export["video_code"] != clip["video_code"]:
            raise ValueError(f"{clip_id}: video_code mismatch")
        if not clip_has_changes(clip_export):
            skipped.append(clip_id)
            continue
        boxes = intended_boxes(clip_export)
        for box in boxes:
            validate_box(clip, box)
        latest = latest_revision(dataset_root, clip["video_code"], clip_id)
        current = (latest or {}).get("boxes") or []
        if latest is not None and boxes_equal(current, boxes):
            skipped.append(clip_id)
            continue
        planned.append((clip, boxes, latest))

    if not planned:
        apply_flags(clips_doc, dataset_root)
        dump_json(clips_path, clips_doc)
        return {
            "batch_id": None,
            "written": [],
            "skipped": skipped,
            "export": export_path.name,
        }

    imported_at = now_iso()
    batch_id = next_batch_id(dataset_root)
    written = []
    for clip, boxes, latest in planned:
        revision = next_revision_number(dataset_root, clip["video_code"], clip["id"])
        payload = {
            "clip_id": clip["id"],
            "video_code": clip["video_code"],
            "revision": revision,
            "parent_revision": None if latest is None else int(latest.get("revision") or revision - 1),
            "batch_id": batch_id,
            "imported_at": imported_at,
            "source_export": export_path.name,
            "boxes": boxes,
        }
        path = revision_dir(dataset_root, clip["video_code"], clip["id"]) / revision_filename(clip["id"], revision)
        if path.exists():
            raise RuntimeError(f"refusing to overwrite {path}")
        dump_json(path, payload)
        written.append({"clip_id": clip["id"], "revision": revision, "boxes": len(boxes)})

    batches = load_batches(dataset_root)
    batches["batches"].append(
        {
            "id": batch_id,
            "imported_at": imported_at,
            "source_export": export_path.name,
            "clips": written,
        }
    )
    dump_json(dataset_root / "batches.json", batches)
    apply_flags(clips_doc, dataset_root)
    dump_json(clips_path, clips_doc)
    return {
        "batch_id": batch_id,
        "written": written,
        "skipped": skipped,
        "export": export_path.name,
    }


def main() -> int:
    args = parse_args()
    try:
        result = import_export(Path(args.export_json), Path(args.asr_root))
    except Exception as exc:  # noqa: BLE001 - CLI tool prints a short error
        print(f"匯入失敗：{exc}", file=sys.stderr)
        return 1

    if not result["written"]:
        print(f"沒有新修訂。匯出檔 {result['export']} 已匯入過，或沒有 add/update/remove 變更。")
        return 0

    print(f"批次 {result['batch_id']} 已寫入 {len(result['written'])} 則修訂：")
    for item in result["written"]:
        print(f"  {item['clip_id']} -> r{item['revision']:03d}（{item['boxes']} 個資料集音框）")
    if result["skipped"]:
        print("略過：" + ", ".join(result["skipped"]))
    print("已依最新修訂更新 asr/data/clips.json 的 in_dataset / dataset_text / dataset_speaker。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
