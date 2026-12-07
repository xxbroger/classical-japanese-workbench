#!/usr/bin/env python3
"""Persistent stdin/stdout JSON-lines OCR worker for NDL古典籍 PARSeq ONNX models.

Preserves exact ndlkotenocr-lite preprocessing:
  - Vertical strips (h > w) rotated 90 degrees counter-clockwise (PIL.Image.ROTATE_90)
  - Square-ish crops (0.72 <= h/w <= 1.18) in auto mode evaluate both vertical and
    horizontal orientations and prefer vertical unless horizontal beats it by > 0.08
  - Resize to (width=384, height=32)
  - RGB -> BGR, scale to [-1, 1], NCHW float32 (1, 3, 32, 384)
  - Greedy decode: token 0 = EOS, token k >= 1 = charlist[k - 1]
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

if TYPE_CHECKING:
    import numpy as np
    from PIL import Image


def load_charset(charset_path: str) -> List[str]:
    """Load model.charset_train from NDLmoji.yaml without requiring external schema."""
    import yaml

    with open(charset_path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f)

    raw = None
    if isinstance(cfg, dict):
        if "model" in cfg and isinstance(cfg["model"], dict):
            raw = cfg["model"].get("charset_train")
        if raw is None:
            raw = cfg.get("charset_train")

    if raw is None:
        raise ValueError(f"Could not find model.charset_train in {charset_path}")

    if isinstance(raw, str):
        return list(raw)
    if isinstance(raw, list):
        return [str(ch) for ch in raw]
    raise ValueError(f"Unsupported charset_train type: {type(raw).__name__}")


def preprocess_pil(
    img: "Image.Image",
    rotate_ccw_90: bool,
    input_height: int = 32,
    input_width: int = 384,
) -> "np.ndarray":
    """Apply exact NDL PARSeq preprocessing to an RGB PIL image."""
    import numpy as np
    from PIL import Image

    work = img.transpose(Image.ROTATE_90) if rotate_ccw_90 else img
    # Explicit bicubic (Pillow's default for RGB); training in the Colab notebook uses the same call
    resized = work.resize((input_width, input_height), Image.BICUBIC)
    arr = np.asarray(resized, dtype=np.float32)
    # RGB -> BGR
    arr = arr[:, :, ::-1]
    # Scale [0, 255] -> [-1, 1]
    arr = (arr / 255.0 - 0.5) * 2.0
    # HWC -> NCHW float32 (1, 3, H, W)
    tensor = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32, copy=False)
    return np.ascontiguousarray(tensor)


def softmax(x: "np.ndarray", axis: int = -1) -> "np.ndarray":
    import numpy as np

    shifted = x - np.max(x, axis=axis, keepdims=True)
    exp_x = np.exp(shifted)
    return exp_x / np.sum(exp_x, axis=axis, keepdims=True)


def decode_logits(
    logits: "np.ndarray",
    charlist: List[str],
    top_k: int = 6,
) -> Tuple[str, float, List[Dict[str, Any]]]:
    """Greedy-decode PARSeq logits (1, seq_len, vocab_size)."""
    import numpy as np

    if logits.ndim == 3:
        logits = logits[0]

    probs = softmax(logits, axis=-1)
    token_ids = np.argmax(probs, axis=-1)
    token_probs = np.max(probs, axis=-1)

    chars: List[str] = []
    chosen_probs: List[float] = []
    vocab_len = len(charlist)

    for tid, prob in zip(token_ids.tolist(), token_probs.tolist()):
        if tid == 0:
            break
        idx = tid - 1
        if 0 <= idx < vocab_len:
            chars.append(charlist[idx])
            chosen_probs.append(float(prob))

    text = "".join(chars)
    confidence = float(np.prod(chosen_probs)) if chosen_probs else 0.0

    candidates: List[Dict[str, Any]] = []
    if len(chars) <= 1 and probs.shape[0] > 0 and top_k > 0:
        pos0 = probs[0]
        # Exclude token 0 (EOS) from character candidates
        char_probs = pos0[1 : vocab_len + 1]
        if char_probs.size > 0:
            k = min(int(top_k), char_probs.size)
            top_indices = np.argpartition(char_probs, -k)[-k:]
            top_indices = top_indices[np.argsort(char_probs[top_indices])[::-1]]
            for idx in top_indices.tolist():
                ch = charlist[idx]
                candidates.append(
                    {
                        "char": ch,
                        "prob": round(float(char_probs[idx]), 6),
                        "codepoint": f"U+{ord(ch):04X}" if len(ch) == 1 else "",
                    }
                )

    return text, confidence, candidates


class ParseqCropEngine:
    def __init__(self, model_path: str, charset_path: str) -> None:
        import onnxruntime as ort

        self.model_path = os.path.abspath(model_path)
        self.charset_path = os.path.abspath(charset_path)
        self.charlist = load_charset(self.charset_path)

        sess_opts = ort.SessionOptions()
        sess_opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        providers = ["CPUExecutionProvider"]
        self.session = ort.InferenceSession(
            self.model_path,
            sess_options=sess_opts,
            providers=providers,
        )
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        shape = inp.shape
        self.input_height = int(shape[2]) if len(shape) >= 4 and isinstance(shape[2], int) else 32
        self.input_width = int(shape[3]) if len(shape) >= 4 and isinstance(shape[3], int) else 384

    def _run_once(
        self, img: "Image.Image", rotate_ccw_90: bool, top_k: int
    ) -> Tuple[str, float, List[Dict[str, Any]]]:
        tensor = preprocess_pil(
            img,
            rotate_ccw_90=rotate_ccw_90,
            input_height=self.input_height,
            input_width=self.input_width,
        )
        logits = self.session.run(None, {self.input_name: tensor})[0]
        return decode_logits(logits, self.charlist, top_k=top_k)

    def recognize(
        self,
        image_path: str,
        orientation: str = "auto",
        top_k: int = 6,
    ) -> Dict[str, Any]:
        from PIL import Image

        t0 = time.perf_counter()
        with Image.open(image_path) as raw_img:
            img = raw_img.convert("RGB")

        w, h = img.size
        ratio = h / float(max(w, 1))
        orient_req = (orientation or "auto").strip().lower()

        if orient_req == "vertical":
            text, conf, candidates = self._run_once(img, True, top_k)
            chosen_orient = "vertical"
        elif orient_req == "horizontal":
            text, conf, candidates = self._run_once(img, False, top_k)
            chosen_orient = "horizontal"
        else:
            if 0.72 <= ratio <= 1.18:
                v_text, v_conf, v_cands = self._run_once(img, True, top_k)
                h_text, h_conf, h_cands = self._run_once(img, False, top_k)
                if h_conf > v_conf + 0.08:
                    text, conf, candidates = h_text, h_conf, h_cands
                    chosen_orient = "horizontal"
                else:
                    text, conf, candidates = v_text, v_conf, v_cands
                    chosen_orient = "vertical"
            elif h > w:
                text, conf, candidates = self._run_once(img, True, top_k)
                chosen_orient = "vertical"
            else:
                text, conf, candidates = self._run_once(img, False, top_k)
                chosen_orient = "horizontal"

        elapsed_ms = int(round((time.perf_counter() - t0) * 1000.0))
        return {
            "ok": True,
            "engine": "parseq-ndl-koten",
            "elapsedMs": elapsed_ms,
            "text": text,
            "confidence": round(conf, 4),
            "charCount": len(text),
            "orientation": chosen_orient,
            "cropSize": {"w": w, "h": h},
            "candidates": candidates,
        }


def emit(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def run_protocol_test() -> int:
    emit(
        {
            "status": "ready",
            "engine": "parseq-ndl-koten",
            "vocabSize": 0,
            "protocolTest": True,
        }
    )
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"ok": False, "error": f"Invalid JSON: {exc}"})
            continue
        if req.get("cmd") == "quit":
            emit({"ok": True, "status": "bye"})
            return 0
        emit(
            {
                "ok": True,
                "engine": "parseq-ndl-koten",
                "elapsedMs": 1,
                "text": "即心念仏",
                "confidence": 0.9999,
                "charCount": 4,
                "orientation": req.get("orientation", "vertical"),
                "cropSize": {"w": 48, "h": 180},
                "candidates": [],
                "protocolTest": True,
            }
        )
    return 0


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Persistent NDL古典籍 PARSeq ONNX crop OCR worker."
    )
    parser.add_argument(
        "--model",
        default=os.environ.get("KOTEN_PARSEQ_MODEL", ""),
        help="Path to PARSeq .onnx model file",
    )
    parser.add_argument(
        "--charset",
        default=os.environ.get("KOTEN_PARSEQ_CHARSET", ""),
        help="Path to NDLmoji.yaml charset file",
    )
    parser.add_argument(
        "--protocol-test",
        action="store_true",
        help="Run mock JSON-lines protocol self-test without loading ONNX model",
    )
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)

    if args.protocol_test:
        return run_protocol_test()

    if not args.model or not os.path.isfile(args.model):
        emit({"status": "error", "error": f"Model file not found: {args.model}"})
        return 2
    if not args.charset or not os.path.isfile(args.charset):
        emit({"status": "error", "error": f"Charset file not found: {args.charset}"})
        return 2

    try:
        engine = ParseqCropEngine(args.model, args.charset)
    except Exception as exc:
        emit({"status": "error", "error": f"Failed to initialize PARSeq engine: {exc}"})
        return 1

    emit(
        {
            "status": "ready",
            "engine": "parseq-ndl-koten",
            "vocabSize": len(engine.charlist),
            "modelPath": engine.model_path,
        }
    )

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"ok": False, "error": f"Invalid JSON request: {exc}"})
            continue

        if req.get("cmd") == "quit":
            emit({"ok": True, "status": "bye"})
            break

        image_path = req.get("imagePath")
        if not image_path or not os.path.isfile(image_path):
            emit({"ok": False, "error": f"Image not found: {image_path}"})
            continue

        try:
            result = engine.recognize(
                image_path=image_path,
                orientation=str(req.get("orientation", "auto")),
                top_k=int(req.get("topK", 6)),
            )
            emit(result)
        except Exception as exc:
            emit({"ok": False, "error": str(exc)})

    return 0


if __name__ == "__main__":
    sys.exit(main())
