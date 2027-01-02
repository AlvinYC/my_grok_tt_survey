#!/usr/bin/env python3
"""Self-check for gold-box revisions, v4 conversion, and asr-v2 overlay."""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
from pathlib import Path

from build_dataset import collect_plan
from compare_run import compare
from dataset_lib import ASR_ROOT, latest_box_revision, load_json
from import_export import import_export

VIDEO = "20261229-05"
CLIP = "20261229-05_0001"
SEG = "20261229-05_0001_s01"


def assert_true(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def write_v5(path: Path, action: str, text: str, box_id: str = "", temp_id: str = SEG) -> None:
    path.write_text(
        json.dumps(
            {
                "schema_version": 5,
                "exported_at": "2027-01-02T04:17:00+08:00",
                "video_code": VIDEO,
                "asr_run": "asr-v1",
                "boxes": [
                    {
                        "box_id": box_id,
                        "temp_id": temp_id,
                        "video_code": VIDEO,
                        "asr_run": "asr-v1",
                        "clip_id": CLIP,
                        "source": "asr",
                        "abs_start": 1.50,
                        "abs_end": 2.50,
                        "text": text,
                        "speaker": "Jeff",
                        "draft_text": "那你們上課吧",
                        "action": action,
                    }
                ],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def write_v4(path: Path, action: str, text: str) -> None:
    path.write_text(
        json.dumps(
            {
                "schema_version": 4,
                "exported_at": "2027-01-02T04:17:00+08:00",
                "clips": [
                    {
                        "id": CLIP,
                        "video_code": VIDEO,
                        "segments": [
                            {
                                "id": SEG,
                                "source": "asr",
                                "start": 1.16,
                                "end": 2.16,
                                "abs_start": 1.50,
                                "abs_end": 2.50,
                                "draft_text": "那你們上課吧",
                                "text": text,
                                "speaker": "Jeff",
                                "state": "ready",
                                "action": action,
                            }
                        ],
                    }
                ],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def add_synthetic_v2(clips_path: Path) -> None:
    doc = load_json(clips_path)
    doc["asr_runs"].append({"id": "asr-v2", "model": "synthetic", "created": "2027-01-02"})
    source = next(clip for clip in doc["clips"] if clip.get("clip_id") == CLIP)
    # Different segmentation: split the original first clip and insert an extra clip.
    doc["clips"].append(
        {
            "id": "asr-v2/20261229-05_0001",
            "clip_id": "20261229-05_0001",
            "asr_run": "asr-v2",
            "video_code": VIDEO,
            "audio": source["audio"],
            "start_sec": 0.34,
            "end_sec": 4.0,
            "start_mmss": "00:00",
            "draft_text": "那你們",
            "text": "",
            "status": "draft",
            "speaker": "",
            "notes": "",
            "segments": [
                {
                    "id": "20261229-05_0001_s01",
                    "start": 0.8,
                    "end": 1.7,
                    "source": "asr",
                    "draft_text": "那你們",
                }
            ],
        }
    )
    doc["clips"].append(
        {
            "id": "asr-v2/20261229-05_0001b",
            "clip_id": "20261229-05_0001b",
            "asr_run": "asr-v2",
            "video_code": VIDEO,
            "audio": source["audio"],
            "start_sec": 1.4,
            "end_sec": 8.938,
            "start_mmss": "00:01",
            "draft_text": "上課吧",
            "text": "",
            "status": "draft",
            "speaker": "",
            "notes": "",
            "segments": [
                {
                    "id": "20261229-05_0001b_s01",
                    "start": 0.2,
                    "end": 1.3,
                    "source": "asr",
                    "draft_text": "上課吧",
                }
            ],
        }
    )
    clips_path.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")


def overlaps(clip: dict, box: dict) -> bool:
    return not (box["abs_end"] <= clip["start_sec"] or box["abs_start"] >= clip["end_sec"])


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        asr_root = Path(tmp) / "asr"
        shutil.copytree(ASR_ROOT / "data", asr_root / "data")
        (asr_root / "dataset" / "boxes").mkdir(parents=True)
        (asr_root / "dataset" / "releases").mkdir(parents=True)
        (asr_root / "dataset" / "batches.json").write_text('{"batches":[]}', encoding="utf-8")

        add_path = Path(tmp) / "v5_add.json"
        update_path = Path(tmp) / "v5_update.json"
        remove_path = Path(tmp) / "v5_remove.json"
        write_v5(add_path, "add", "那你們上課吧")
        first = import_export(add_path, asr_root)
        box_id = first["written"][0]["box_id"]
        assert_true(box_id == "20261229-05_b0001", "first gold box id should be b0001")
        assert_true(first["written"][0]["revision"] == 1, "add should write r001")

        write_v5(update_path, "update", "阿強上課", box_id=box_id)
        second = import_export(update_path, asr_root)
        assert_true(second["written"][0]["revision"] == 2, "update should write r002")
        rev2 = latest_box_revision(asr_root / "dataset", VIDEO, box_id)
        assert_true(rev2["text"] == "阿強上課" and rev2["parent_revision"] == 1, "r002 mismatch")

        write_v5(remove_path, "remove", "阿強上課", box_id=box_id)
        third = import_export(remove_path, asr_root)
        assert_true(third["written"][0]["revision"] == 3, "remove should write r003")
        rev3 = latest_box_revision(asr_root / "dataset", VIDEO, box_id)
        assert_true(rev3.get("removed") is True, "r003 should be a removal revision")

        again = import_export(remove_path, asr_root)
        assert_true(again["written"] == [], "re-import must be a no-op")

        v4_path = Path(tmp) / "v4_add.json"
        write_v4(v4_path, "add", "那你們上課吧")
        fourth = import_export(v4_path, asr_root)
        assert_true(fourth["written"][0]["box_id"] == "20261229-05_b0002", "v4 conversion should assign the next box id")
        clips_doc = load_json(asr_root / "data" / "clips.json")
        gold = clips_doc.get("gold_boxes") or []
        assert_true(len(gold) == 1 and gold[0]["box_id"] == "20261229-05_b0002", "gold overlay should list the live box")

        add_synthetic_v2(asr_root / "data" / "clips.json")
        clips_doc = load_json(asr_root / "data" / "clips.json")
        v2_clips = [clip for clip in clips_doc["clips"] if clip.get("asr_run") == "asr-v2"]
        overlapped = [clip["id"] for clip in v2_clips if overlaps(clip, gold[0])]
        assert_true(len(overlapped) == 2, "gold box should overlay both synthetic asr-v2 clips")

        plan = collect_plan(asr_root, VIDEO, seed=0, val_ratio=0.1)
        assert_true(plan["counts"]["boxes"] == 1, "build plan should use the live gold box")
        assert_true(plan["items"][0]["box_id"] == "20261229-05_b0002", "build plan box id mismatch")
        report = compare(asr_root, "asr-v1", VIDEO)
        assert_true(report["boxes"] == 1, "compare_run should see the gold box")

        print("self-check passed: v5 add/update/remove, v4 conversion, asr-v2 overlay, idempotent re-import")
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"self-check failed: {exc}", file=sys.stderr)
        sys.exit(1)
