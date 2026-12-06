#!/usr/bin/env python3
"""
Persistent stdin/stdout JSON worker for offline crop-based Japanese manuscript OCR
powered by NDL Lab's `ndlkotenocr-lite` PARSeq ONNX recognizer (CC BY 4.0).

Supports both single-character crops and short multi-character strips across
Kuzushiji, woodblock prints, and non-cursive Kaisho/Gyosho Kanbun manuscripts.
"""

import json
import os
import sys
import time
import traceback


def softmax(x):
    import numpy as np
    e = np.exp(x - np.max(x))
    return e / np.sum(e)


def load_parseq(ndl_src_dir: str):
    import onnxruntime
    from yaml import safe_load

    model_path = os.path.join(ndl_src_dir, "model", "parseq-ndl-32x384-tiny-10.onnx")
    classes_path = os.path.join(ndl_src_dir, "config", "NDLmoji.yaml")

    if not os.path.isfile(model_path):
        raise FileNotFoundError(f"PARSeq ONNX model not found: {model_path}")
    if not os.path.isfile(classes_path):
        raise FileNotFoundError(f"NDLmoji.yaml not found: {classes_path}")

    with open(classes_path, "r", encoding="utf-8") as f:
        charobj = safe_load(f)
    charlist = list(charobj["model"]["charset_train"])

    session = onnxruntime.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    input_meta = session.get_inputs()[0]
    input_name = input_meta.name
    input_height, input_width = int(input_meta.shape[2]), int(input_meta.shape[3])
    output_names = [o.name for o in session.get_outputs()]

    return session, input_name, output_names, input_width, input_height, charlist


def run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, rotate_ccw: bool, top_k: int):
    import numpy as np
    from PIL import Image

    work = pil_img.transpose(Image.ROTATE_90) if rotate_ccw else pil_img
    pil_resized = work.resize((input_width, input_height))
    resized = np.array(pil_resized)
    # Match ndlkotenocr-lite/src/parseq.py exact channel order (RGB -> BGR) and [-1, 1] scaling
    resized = resized[:, :, ::-1]
    input_image = (resized / 255.0 - 0.5) * 2.0
    input_image = input_image.transpose(2, 0, 1)
    input_tensor = input_image[np.newaxis, :, :, :].astype(np.float32)

    outputs = session.run(output_names, {input_name: input_tensor})[0]
    seq_logits = outputs[0]  # (seq_len, vocab_size)

    chars = []
    probs = []
    first_char_candidates = []

    for pos in range(seq_logits.shape[0]):
        logits = seq_logits[pos]
        top_idx = int(np.argmax(logits))
        if top_idx == 0:
            break
        p_vec = softmax(logits)
        ch = charlist[top_idx - 1] if (top_idx - 1) < len(charlist) else ""
        pr = float(p_vec[top_idx])
        chars.append(ch)
        probs.append(pr)

        if pos == 0:
            # Extract top-K non-EOS alternatives for position 0
            non_eos_probs = p_vec[1:]
            k = min(top_k, non_eos_probs.shape[0])
            top_indices = np.argpartition(non_eos_probs, -k)[-k:]
            top_indices = top_indices[np.argsort(non_eos_probs[top_indices])[::-1]]
            for ci in top_indices:
                c_str = charlist[int(ci)] if int(ci) < len(charlist) else ""
                if not c_str:
                    continue
                first_char_candidates.append({
                    "char": c_str,
                    "prob": round(float(non_eos_probs[int(ci)]), 6),
                    "codepoint": f"U+{ord(c_str[0]):04X}",
                })

    text = "".join(chars)
    mean_conf = float(sum(probs) / len(probs)) if probs else 0.0
    return {
        "text": text,
        "confidence": round(mean_conf, 6),
        "charCount": len(chars),
        "rotated": rotate_ccw,
        "firstCharCandidates": first_char_candidates,
    }


def predict_crop(session, input_name, output_names, input_width, input_height, charlist, image_path: str, top_k: int = 6, orientation: str = "auto"):
    from PIL import Image

    t0 = time.perf_counter()
    pil_img = Image.open(image_path).convert("RGB")
    w, h = pil_img.size

    if orientation == "vertical":
        best = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, True, top_k)
    elif orientation == "horizontal":
        best = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, False, top_k)
    else:
        ratio = h / max(1.0, float(w))
        if ratio > 1.18:
            # Clearly a vertical column / vertical strip
            best = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, True, top_k)
        elif ratio < 0.72:
            # Clearly a horizontal strip
            best = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, False, top_k)
        else:
            # Roughly square (single-character crop): evaluate vertical (classical default) and horizontal,
            # preferring vertical unless horizontal is substantially more confident.
            vert = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, True, top_k)
            horiz = run_single_orientation(session, input_name, output_names, input_width, input_height, charlist, pil_img, False, top_k)
            if horiz["text"] and (not vert["text"] or horiz["confidence"] > vert["confidence"] + 0.08):
                best = horiz
            else:
                best = vert

    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return {
        "ok": True,
        "engine": "parseq-ndl-koten",
        "elapsedMs": elapsed_ms,
        "text": best["text"],
        "confidence": best["confidence"],
        "charCount": best["charCount"],
        "orientation": "vertical" if best["rotated"] else "horizontal",
        "cropSize": {"w": w, "h": h},
        "candidates": best["firstCharCandidates"] if best["charCount"] <= 1 else [],
    }


def main():
    if "--protocol-test" in sys.argv:
        print(json.dumps({"status": "ready", "engine": "parseq-mock"}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            print(json.dumps({
                "ok": True,
                "engine": "parseq-mock",
                "elapsedMs": 4,
                "text": "即心念仏",
                "confidence": 0.962,
                "charCount": 4,
                "orientation": "vertical",
                "cropSize": {"w": 48, "h": 180},
                "candidates": [],
            }, ensure_ascii=False), flush=True)
        return

    ndl_src_dir = ""
    for i, arg in enumerate(sys.argv):
        if arg == "--ndl-src" and i + 1 < len(sys.argv):
            ndl_src_dir = sys.argv[i + 1]
            break

    if not ndl_src_dir:
        script_dir = os.path.dirname(os.path.abspath(__file__))
        ndl_src_dir = os.path.abspath(os.path.join(script_dir, "..", "ndlkotenocr-lite", "src"))

    try:
        session, input_name, output_names, input_w, input_h, charlist = load_parseq(ndl_src_dir)
        print(json.dumps({"status": "ready", "engine": "parseq-ndl-koten", "vocabSize": len(charlist)}), flush=True)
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
            top_k = max(1, min(12, int(req.get("topK", 6))))
            orientation = str(req.get("orientation", "auto"))
            res = predict_crop(session, input_name, output_names, input_w, input_h, charlist, image_path, top_k=top_k, orientation=orientation)
            print(json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as e:
            print(json.dumps({
                "ok": False,
                "error": f"{type(e).__name__}: {e}",
            }, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
