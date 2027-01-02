#!/usr/bin/env python3
"""Import a labeling-page export into append-only gold-box revisions."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from dataset_lib import (
    ASR_ROOT,
    box_dir,
    box_payload_equal,
    box_revision_filename,
    convert_export_to_v5,
    dump_json,
    latest_box_revision,
    load_batches,
    load_json,
    next_batch_id,
    next_box_id,
    next_box_revision_number,
    now_iso,
    regenerate_gold_overlay,
    resolve_existing_box_id,
    validate_v5_box,
)


def parse_args():
    parser = argparse.ArgumentParser(description="Import an ASR page export (schema v3, v4, or v5).")
    parser.add_argument("export_json", help="Path to asr_labels_*.json")
    parser.add_argument("--asr-root", default=str(ASR_ROOT), help="Path to the asr/ folder")
    return parser.parse_args()


def import_export(export_path: Path, asr_root: Path) -> dict:
    raw = load_json(export_path)
    clips_path = asr_root / "data" / "clips.json"
    dataset_root = asr_root / "dataset"
    clips_doc = load_json(clips_path)
    export_doc = convert_export_to_v5(raw, clips_doc)

    planned = []
    skipped = []
    assigned = {}
    for item in export_doc.get("boxes") or []:
        validate_v5_box(item)
        action = item["action"]
        box_id = "" if action == "add" else resolve_existing_box_id(dataset_root, item)
        if action == "add":
            box_id = assigned.get(item.get("temp_id") or "") or next_box_id(dataset_root, item["video_code"])
            # Reserve the id immediately so two adds in one file get different ids.
            while any(existing == box_id for existing in assigned.values()):
                prefix, number = box_id.rsplit("_b", 1)
                box_id = f"{prefix}_b{int(number) + 1:04d}"
            if item.get("temp_id"):
                assigned[item["temp_id"]] = box_id
        if action in {"update", "remove"} and not box_id:
            raise ValueError(f"{item.get('temp_id') or '?'}: {action} needs an existing gold box")
        latest = latest_box_revision(dataset_root, item["video_code"], box_id)
        payload = {
            "box_id": box_id,
            "video_code": item["video_code"],
            "abs_start": float(item["abs_start"]),
            "abs_end": float(item["abs_end"]),
            "text": "" if action == "remove" else (item.get("text") or ""),
            "speaker": item.get("speaker") or "",
            "draft_text": item.get("draft_text") or "",
            "removed": action == "remove",
            "origin": {
                "asr_run": item.get("asr_run") or "",
                "clip_id": item.get("clip_id") or "",
                "source": item.get("source") or "asr",
                "segment_id": item.get("segment_id") or item.get("temp_id") or "",
            },
        }
        if latest is not None and box_payload_equal(latest, payload):
            skipped.append(box_id)
            continue
        if action == "add" and latest is not None and not latest.get("removed"):
            # Same content already stored under this id.
            if box_payload_equal(latest, payload):
                skipped.append(box_id)
                continue
        planned.append((box_id, payload, latest))

    if not planned:
        regenerate_gold_overlay(clips_doc, dataset_root)
        dump_json(clips_path, clips_doc)
        return {"batch_id": None, "written": [], "skipped": skipped, "export": export_path.name}

    imported_at = now_iso()
    batch_id = next_batch_id(dataset_root)
    written = []
    for box_id, payload, latest in planned:
        revision = next_box_revision_number(dataset_root, payload["video_code"], box_id)
        record = dict(payload)
        record.update(
            {
                "revision": revision,
                "parent_revision": None if latest is None else int(latest.get("revision") or revision - 1),
                "batch_id": batch_id,
                "imported_at": imported_at,
                "source_export": export_path.name,
            }
        )
        path = box_dir(dataset_root, payload["video_code"], box_id) / box_revision_filename(box_id, revision)
        if path.exists():
            raise RuntimeError(f"refusing to overwrite {path}")
        dump_json(path, record)
        written.append({"box_id": box_id, "revision": revision, "removed": bool(payload["removed"])})

    batches = load_batches(dataset_root)
    batches["batches"].append(
        {
            "id": batch_id,
            "imported_at": imported_at,
            "source_export": export_path.name,
            "boxes": written,
        }
    )
    dump_json(dataset_root / "batches.json", batches)
    regenerate_gold_overlay(clips_doc, dataset_root)
    dump_json(clips_path, clips_doc)
    return {"batch_id": batch_id, "written": written, "skipped": skipped, "export": export_path.name}


def main() -> int:
    args = parse_args()
    try:
        result = import_export(Path(args.export_json), Path(args.asr_root))
    except Exception as exc:  # noqa: BLE001
        print(f"匯入失敗：{exc}", file=sys.stderr)
        return 1

    if not result["written"]:
        print(f"沒有新修訂。匯出檔 {result['export']} 已匯入過，或沒有 add/update/remove 變更。")
        return 0

    print(f"批次 {result['batch_id']} 已寫入 {len(result['written'])} 個音框修訂：")
    for item in result["written"]:
        flag = "（移出）" if item["removed"] else ""
        print(f"  {item['box_id']} -> r{item['revision']:03d}{flag}")
    if result["skipped"]:
        print("略過：" + ", ".join(result["skipped"]))
    print("已依最新音框修訂更新 asr/data/clips.json 的 gold_boxes。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
