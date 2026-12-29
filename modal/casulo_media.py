"""
Casulo Serverless Video Animator on Modal.com (Stage 1 — Full AI Animation).

Exposes a single FastAPI ASGI app with async submit + poll endpoints backed by
a warm GPU class (`WanAnimator`) running `Wan-AI/Wan2.2-TI2V-5B-Diffusers`
(Apache 2.0, commercially safe) cached on the persistent Modal Volume `casulo-hf-cache`.

Endpoints (all protected by `Authorization: Bearer <MODAL_API_TOKEN>`):
  GET  /health
  POST /submit   -> { callId }
  GET  /status/{call_id} -> { status: "running" | "completed" | "failed", ... }

Deploy:
  uvx --from modal modal secret create casulo-modal-auth MODAL_API_TOKEN="<secret>"
  uvx --from modal modal deploy modal/casulo_media.py
"""

import base64
import hmac
import io
import os
import time
from pathlib import Path
from typing import Optional

import modal

APP_NAME = "casulo-media"
CACHE_DIR = "/cache/huggingface"
VOLUME_NAME = "casulo-hf-cache"
WAN_MODEL_ID = "Wan-AI/Wan2.2-TI2V-5B-Diffusers"

# L40S + 4 vCPU + 32 GB RAM rate on Modal (USD/sec)
RATE_L40S_PER_SEC = 0.000553 + (4 * 0.0000131) + (32 * 0.00000222)  # ~$0.000676/s

gpu_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install(
        "torch==2.6.0",
        "torchvision==0.21.0",
        index_url="https://download.pytorch.org/whl/cu124",
    )
    .pip_install(
        "git+https://github.com/huggingface/diffusers.git",
        "transformers>=4.49.0",
        "accelerate>=1.3.0",
        "safetensors>=0.4.5",
        "sentencepiece",
        "protobuf",
        "ftfy",
        "pillow",
        "numpy",
        "imageio[ffmpeg]",
        "av",
    )
    .env(
        {
            "HF_HOME": CACHE_DIR,
            "HF_XET_HIGH_PERFORMANCE": "1",
            "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
        }
    )
)

web_image = modal.Image.debian_slim(python_version="3.11").pip_install(
    "fastapi[standard]>=0.115.0",
    "pydantic>=2.9.0",
)

app = modal.App(APP_NAME)
hf_volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)
auth_secret = modal.Secret.from_name("casulo-modal-auth")


@app.cls(
    image=gpu_image,
    gpu=["L40S", "A100-40GB", "A100-80GB"],
    cpu=4.0,
    memory=32768,
    timeout=900,
    scaledown_window=90,
    max_containers=4,
    volumes={CACHE_DIR: hf_volume},
)
class WanAnimator:
    @modal.enter()
    def load_model(self) -> None:
        import torch
        from diffusers import AutoencoderKLWan, WanImageToVideoPipeline

        t0 = time.perf_counter()
        self.gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
        vae = AutoencoderKLWan.from_pretrained(
            WAN_MODEL_ID,
            subfolder="vae",
            torch_dtype=torch.float32,
        )
        self.pipe = WanImageToVideoPipeline.from_pretrained(
            WAN_MODEL_ID,
            vae=vae,
            torch_dtype=torch.bfloat16,
        )
        self.pipe.to("cuda")
        self.load_sec = round(time.perf_counter() - t0, 2)
        print(f"[WanAnimator] Ready on {self.gpu_name} in {self.load_sec}s", flush=True)

    @modal.method()
    def animate(
        self,
        image_bytes: bytes,
        motion_prompt: str,
        num_frames: int = 81,
        fps: int = 24,
        num_inference_steps: int = 22,
        guidance_scale: float = 5.0,
        max_area: int = 640 * 1152,
        negative_prompt: Optional[str] = None,
        seed: int = 42,
    ) -> dict:
        import numpy as np
        import torch
        from diffusers.utils import export_to_video
        from PIL import Image

        t_start = time.perf_counter()

        # Clamp parameters to safe bounds for Wan2.2-TI2V-5B (4k+1 frames)
        safe_frames = max(17, min(121, int(num_frames)))
        safe_frames = ((safe_frames - 1) // 4) * 4 + 1
        safe_fps = max(12, min(30, int(fps)))
        safe_steps = max(10, min(40, int(num_inference_steps)))
        safe_area = max(320 * 576, min(768 * 1344, int(max_area)))

        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        aspect_ratio = img.height / max(1, img.width)
        mod_value = self.pipe.vae_scale_factor_spatial * self.pipe.transformer.config.patch_size[1]
        height = max(mod_value, int(round(np.sqrt(safe_area * aspect_ratio)) // mod_value * mod_value))
        width = max(mod_value, int(round(np.sqrt(safe_area / aspect_ratio)) // mod_value * mod_value))
        img_resized = img.resize((width, height), Image.Resampling.LANCZOS)

        neg = negative_prompt or (
            "blurry, distorted anatomy, morphing face, extra limbs, flickering, watermark, "
            "text, letters, subtitles, random explosions, sudden scene cut, static frozen frame, "
            "worst quality, low quality"
        )

        generator = torch.Generator(device="cuda").manual_seed(int(seed))
        with torch.inference_mode():
            frames = self.pipe(
                image=img_resized,
                prompt=motion_prompt,
                negative_prompt=neg,
                height=height,
                width=width,
                num_frames=safe_frames,
                num_inference_steps=safe_steps,
                guidance_scale=float(guidance_scale),
                generator=generator,
            ).frames[0]

        out_path = Path(f"/tmp/wan_{int(time.time() * 1000)}_{os.getpid()}.mp4")
        try:
            export_to_video(frames, str(out_path), fps=safe_fps)
            video_bytes = out_path.read_bytes()
        finally:
            if out_path.exists():
                out_path.unlink()

        infer_sec = time.perf_counter() - t_start
        est_cost = round(infer_sec * RATE_L40S_PER_SEC, 5)
        print(
            f"[WanAnimator] Rendered {width}x{height} {safe_frames}f ({safe_steps} steps) in {infer_sec:.1f}s (~${est_cost})",
            flush=True,
        )

        return {
            "videoBase64": base64.b64encode(video_bytes).decode("ascii"),
            "model": WAN_MODEL_ID,
            "gpuName": self.gpu_name,
            "width": width,
            "height": height,
            "numFrames": safe_frames,
            "fps": safe_fps,
            "durationSec": round(safe_frames / safe_fps, 2),
            "inferSec": round(infer_sec, 2),
            "estimatedCostUsd": est_cost,
        }


@app.function(image=web_image, secrets=[auth_secret], scaledown_window=60)
@modal.asgi_app()
def web_api():
    from fastapi import Depends, FastAPI, Header, HTTPException, Request
    from modal.functions import FunctionCall
    from pydantic import BaseModel, Field

    api = FastAPI(title="Casulo Modal Media API")

    def verify_bearer(authorization: Optional[str] = Header(default=None)) -> None:
        expected = os.environ.get("MODAL_API_TOKEN", "").strip()
        if not expected:
            raise HTTPException(status_code=500, detail="MODAL_API_TOKEN is not configured on Modal")
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing Bearer token")
        provided = authorization[7:].strip()
        if not hmac.compare_digest(provided, expected):
            raise HTTPException(status_code=403, detail="Invalid Bearer token")

    class SubmitRequest(BaseModel):
        imageBase64: str = Field(min_length=16)
        motionPrompt: str = Field(min_length=3, max_length=1500)
        numFrames: int = Field(default=81, ge=17, le=121)
        fps: int = Field(default=24, ge=12, le=30)
        steps: int = Field(default=22, ge=10, le=40)
        guidanceScale: float = Field(default=5.0, ge=1.0, le=12.0)
        maxArea: int = Field(default=640 * 1152, ge=320 * 576, le=768 * 1344)
        negativePrompt: Optional[str] = None
        seed: int = 42

    @api.get("/health")
    async def health() -> dict:
        return {"status": "ok", "model": WAN_MODEL_ID}

    @api.post("/submit", dependencies=[Depends(verify_bearer)])
    async def submit_job(request: Request) -> dict:
        try:
            body = await request.json()
            req = SubmitRequest.model_validate(body)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        try:
            image_bytes = base64.b64decode(req.imageBase64, validate=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid imageBase64: {exc}") from exc

        animator = WanAnimator()
        call = animator.animate.spawn(
            image_bytes=image_bytes,
            motion_prompt=req.motionPrompt,
            num_frames=req.numFrames,
            fps=req.fps,
            num_inference_steps=req.steps,
            guidance_scale=req.guidanceScale,
            max_area=req.maxArea,
            negative_prompt=req.negativePrompt,
            seed=req.seed,
        )
        return {"callId": call.object_id, "status": "queued"}

    @api.get("/status/{call_id}", dependencies=[Depends(verify_bearer)])
    async def poll_status(call_id: str) -> dict:
        call = FunctionCall.from_id(call_id)
        try:
            result = call.get(timeout=0)
            return {"callId": call_id, "status": "completed", "result": result}
        except TimeoutError:
            return {"callId": call_id, "status": "running"}
        except Exception as exc:
            return {"callId": call_id, "status": "failed", "error": str(exc)}

    return api
