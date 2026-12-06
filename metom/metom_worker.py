#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON worker for offline single-character Kuzushiji recognition
powered by SakanaAI/Metom (Apache-2.0, Vision Transformer trained on CODH Kuzushiji Dataset).
"""

import json
import os
import sys
import time
import traceback


def load_metom(model_dir: str):
    # Enforce strictly offline operation once downloaded
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"

    import torch
    from transformers import AutoImageProcessor, AutoModel

    device = "mps" if (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()) else "cpu"
    dtype = torch.float32

    processor = AutoImageProcessor.from_pretrained(
        model_dir,
        trust_remote_code=True,
        local_files_only=True,
    )
    try:
        model = AutoModel.from_pretrained(
            model_dir,
            torch_dtype=dtype,
            _attn_implementation="eager",
            trust_remote_code=True,
            local_files_only=True,
        )
    except TypeError:
        model = AutoModel.from_pretrained(
            model_dir,
            dtype=dtype,
            attn_implementation="eager",
            trust_remote_code=True,
            local_files_only=True,
        )

    model = model.to(device=device)
    model.eval()
    return torch, processor, model, device, dtype


def predict_single(torch, processor, model, device, dtype, image_path: str, top_k: int = 8):
    from PIL import Image

    t0 = time.perf_counter()
    img = Image.open(image_path).convert("RGB")
    inputs = processor(images=[img], return_tensors="pt")
    pixel_values = inputs["pixel_values"].to(device=device, dtype=dtype)

    with torch.inference_mode():
        raw_topk = model.get_topk_labels(pixel_values, k=top_k, return_probs=True)

    first = raw_topk[0] if (isinstance(raw_topk, list) and len(raw_topk) > 0) else []
    candidates = []
    for item in first:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            ch = str(item[0])
            prob = float(item[1])
        else:
            ch = str(item)
            prob = 0.0
        codepoint = f"U+{ord(ch[0]):04X}" if ch else ""
        candidates.append({
            "char": ch,
            "prob": round(prob, 6),
            "codepoint": codepoint,
        })

    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return {
        "ok": True,
        "device": device,
        "elapsedMs": elapsed_ms,
        "candidates": candidates,
    }


def main():
    script_dir = os.path.dirname(os.path.abspath(__file__))
    model_dir = os.path.join(script_dir, "model_repo")

    if "--protocol-test" in sys.argv:
        # Lightweight protocol self-test without requiring downloaded weights
        print(json.dumps({"status": "ready", "device": "mock"}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            print(json.dumps({
                "ok": True,
                "device": "mock",
                "elapsedMs": 5,
                "candidates": [{"char": "定", "prob": 0.9979, "codepoint": "U+5B9A"}],
            }, ensure_ascii=False), flush=True)
        return

    if "--verify-install" in sys.argv:
        from PIL import Image, ImageDraw
        torch, processor, model, device, dtype = load_metom(model_dir)
        tmp_img = os.path.join(script_dir, "_verify_tmp.png")
        try:
            im = Image.new("RGB", (96, 96), (245, 240, 230))
            dr = ImageDraw.Draw(im)
            dr.line((20, 48, 76, 48), fill=(25, 25, 25), width=7)
            im.save(tmp_img)
            res = predict_single(torch, processor, model, device, dtype, tmp_img, top_k=5)
            assert res["ok"] and len(res["candidates"]) > 0, "Empty candidates"
            print("VERIFY_OK:", json.dumps(res, ensure_ascii=False))
        finally:
            if os.path.exists(tmp_img):
                os.remove(tmp_img)
        return

    try:
        torch, processor, model, device, dtype = load_metom(model_dir)
        print(json.dumps({"status": "ready", "device": device}), flush=True)
    except Exception as e:
        print(json.dumps({
            "status": "error",
            "error": f"{type(e).__name__}: {e}",
            "trace": traceback.format_exc(),
        }), flush=True)
        sys.exit(1)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            image_path = req.get("imagePath", "")
            top_k = max(1, min(20, int(req.get("topK", 8))))
            res = predict_single(torch, processor, model, device, dtype, image_path, top_k=top_k)
            print(json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as e:
            print(json.dumps({
                "ok": False,
                "error": f"{type(e).__name__}: {e}",
            }, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
