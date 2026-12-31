#!/usr/bin/env python3
"""Self-check for import revisions, clips.json flags, and build dry-run."""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
from pathlib import Path

from build_dataset import collect_plan
from dataset_lib import ASR_ROOT, latest_revision, load_json
from import_export import import_export

CLIP_ID = "20261229-05_0001"
BOX_ID = "20261229-05_0001_s01"


def write_export(path: Path, text: str, action: str, state: str, schema: int = 3, speaker: str = "") -> None:
    start, end = 1.16, 2.16
    abs_start, abs_end = 1.50, 2.50
    segments = []
    if action == "remove":
        segments.append(
            {
                "id": BOX_ID,
                "source": "asr",
                "start": start,
                "end": end,
                "abs_start": abs_start,
                "abs_end": abs_end,
                "draft_text": "那你們上課吧",
                "text": text,
                "speaker": speaker,
                "state": "in_dataset",
                "action": "remove",
            }
        )
    else:
        segments.append(
            {
                "id": BOX_ID,
                "source": "asr",
                "start": start,
                "end": end,
                "abs_start": abs_start,
                "abs_end": abs_end,
                "draft_text": "那你們上課吧",
                "text": text,
                "speaker": speaker,
                "state": state,
                "action": action,
            }
        )
    path.write_text(
        json.dumps(
            {
                "schema_version": schema,
                "exported_at": "2026-12-31T05:15:00+08:00",
                "clips": [{"id": CLIP_ID, "video_code": "20261229-05", "segments": segments}],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )


def assert_true(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        asr_root = Path(tmp) / "asr"
        shutil.copytree(ASR_ROOT / "data", asr_root / "data")
        (asr_root / "dataset" / "revisions").mkdir(parents=True)
        (asr_root / "dataset" / "releases").mkdir(parents=True)
        (asr_root / "dataset" / "batches.json").write_text('{"batches":[]}', encoding="utf-8")

        add_path = Path(tmp) / "export_add.json"
        update_path = Path(tmp) / "export_update.json"
        remove_path = Path(tmp) / "export_remove.json"
        write_export(add_path, "那你們上課吧", "add", "ready")
        write_export(update_path, "阿強上課", "update", "ready")
        write_export(remove_path, "阿強上課", "remove", "in_dataset")

        first = import_export(add_path, asr_root)
        assert_true(len(first["written"]) == 1 and first["written"][0]["revision"] == 1, "add should write r001")
        rev1 = latest_revision(asr_root / "dataset", "20261229-05", CLIP_ID)
        assert_true(rev1["revision"] == 1 and rev1["boxes"][0]["text"] == "那你們上課吧", "r001 text mismatch")

        second = import_export(update_path, asr_root)
        assert_true(second["written"][0]["revision"] == 2, "update should write r002")
        rev2 = latest_revision(asr_root / "dataset", "20261229-05", CLIP_ID)
        assert_true(rev2["parent_revision"] == 1 and rev2["boxes"][0]["text"] == "阿強上課", "r002 mismatch")

        third = import_export(remove_path, asr_root)
        assert_true(third["written"][0]["revision"] == 3, "remove should write r003")
        rev3 = latest_revision(asr_root / "dataset", "20261229-05", CLIP_ID)
        assert_true(rev3["boxes"] == [], "r003 should have an empty box list")

        again = import_export(remove_path, asr_root)
        assert_true(again["written"] == [], "re-import must be a no-op")
        files = list((asr_root / "dataset" / "revisions" / "20261229-05" / CLIP_ID).glob("*.json"))
        assert_true(len(files) == 3, "re-import must not create r004")

        # Restore a dataset box so flag and dry-run checks have content.
        import_export(add_path, asr_root)
        clips_doc = load_json(asr_root / "data" / "clips.json")
        clip = next(item for item in clips_doc["clips"] if item["id"] == CLIP_ID)
        seg = next(item for item in clip["segments"] if item["id"] == BOX_ID)
        assert_true(seg.get("in_dataset") is True, "clips.json should mark the box in_dataset")
        assert_true(seg.get("dataset_text") == "那你們上課吧", "dataset_text should match latest revision")

        plan = collect_plan(asr_root, "20261229-05", seed=0, val_ratio=0.1)
        assert_true(plan["counts"]["boxes"] == 1, "dry-run plan should contain the latest box")
        assert_true(plan["clips"][CLIP_ID] == 4, "dry-run should use the latest revision")
        assert_true(plan["items"][0]["box_id"] == BOX_ID, "dry-run box id mismatch")
        assert_true(plan["items"][0]["split"] in {"train", "validation"}, "split missing")
        assert_true(rev1["boxes"][0].get("speaker", "") == "", "v3 import should store empty speaker")

        speaker_add = Path(tmp) / "export_speaker_add.json"
        speaker_change = Path(tmp) / "export_speaker_change.json"
        write_export(speaker_add, "那你們上課吧", "update", "ready", schema=4, speaker="Jeff")
        write_export(speaker_change, "那你們上課吧", "update", "ready", schema=4, speaker="Alvin")
        fifth = import_export(speaker_add, asr_root)
        assert_true(fifth["written"][0]["revision"] == 5, "speaker add should write r005")
        rev5 = latest_revision(asr_root / "dataset", "20261229-05", CLIP_ID)
        assert_true(rev5["boxes"][0]["speaker"] == "Jeff", "r005 speaker mismatch")
        sixth = import_export(speaker_change, asr_root)
        assert_true(sixth["written"][0]["revision"] == 6, "speaker change should write r006")
        clips_doc = load_json(asr_root / "data" / "clips.json")
        clip = next(item for item in clips_doc["clips"] if item["id"] == CLIP_ID)
        seg = next(item for item in clip["segments"] if item["id"] == BOX_ID)
        assert_true(seg.get("dataset_speaker") == "Alvin", "dataset_speaker should follow latest revision")
        plan = collect_plan(asr_root, "20261229-05", seed=0, val_ratio=0.1)
        assert_true(plan["items"][0]["speaker"] == "Alvin", "dry-run speaker mismatch")
        assert_true(plan["counts"]["speakers"].get("Alvin") == 1, "speaker counts missing")

        print("self-check passed: add r001, update r002, remove r003, re-import no-op, flags updated, dry-run plan ok, v3 compatible, speaker revisions ok")
        return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"self-check failed: {exc}", file=sys.stderr)
        sys.exit(1)
