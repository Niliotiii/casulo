"""
Teste isolado do Cenário 2 do Casulo no Modal:
- Etapa 1 (GPU L4): FLUX.2-klein-4B (Apache 2.0) + BiRefNet (MIT) em 768x1344
- Etapa 2 (GPU L40S): Wan2.2-TI2V-5B-Diffusers (Apache 2.0) em 704x1280 (81 frames @ 24fps = 3,38s)

Uso (após autenticar com `uvx modal setup`):
  uvx --from modal modal run docs/experiments/modal-scenario2-test.py

Opções úteis:
  uvx --from modal modal run docs/experiments/modal-scenario2-test.py --num-images 6
  uvx --from modal modal run docs/experiments/modal-scenario2-test.py --reference-image data/benchmarks/cost-comparison/img-pilot-baseline-gemini.png
  uvx --from modal modal run docs/experiments/modal-scenario2-test.py --wan-steps 25
"""

from __future__ import annotations

import io
import json
import os
import time
from pathlib import Path

import modal

APP_NAME = "casulo-scenario2-test"
CACHE_DIR = "/cache/huggingface"
VOLUME_NAME = "casulo-hf-cache"

# Tarifas oficiais Modal (USD/s) para estimativa de custo no relatório
RATE_L4_STAGE1_PER_SEC = 0.000206 + (2 * 0.0000131) + (16 * 0.00000222)  # ~$0.000268/s
RATE_L40S_STAGE2_PER_SEC = 0.000553 + (4 * 0.0000131) + (32 * 0.00000222)  # ~$0.000676/s
USD_TO_BRL = 5.65

HAND_DRAWN_STYLE = (
    "2D hand-drawn cartoon animation frame by a human illustrator, clean uniform black ink "
    "outlines, flat solid matte cel colors with crisp simple 2-tone shadows, uncluttered simple "
    "background, natural daylight palette, maximum 1 to 3 clear foreground characters or objects. "
    "Strictly no text, no letters, no numbers, no signs, no watermarks, no crowds, no 3D render, "
    "no neon glow, no airbrush gradients, no film grain, no floating dust particles."
)

DEFAULT_SCENES = [
    (
        "A startled commercial airplane pilot in a crisp blue uniform gripping the cockpit yoke, "
        "wide eyes staring at flashing red warning lights on the simplified control panel, clouds "
        "outside the cockpit window",
        "The startled pilot pulls back on the cockpit yoke, eyes blinking wide as red indicator "
        "lights pulse softly and clouds drift smoothly past the cockpit window, 2D cartoon animation",
    ),
    (
        "A surprised person standing in a sunny city park looking up as blue sky slowly turns pale "
        "violet, holding a paper coffee cup, clean simple park bench and trees in background",
        "Gentle wind moves the trees and the person's hair as they look up at the sky",
    ),
    (
        "A classic red brick bank building with oversized cartoon vault door swung wide open, "
        "a single shocked banker in a suit holding an empty leather briefcase in front of it",
        "The banker looks down at the empty briefcase with a dramatic cartoon double-take",
    ),
    (
        "A scientist in a white lab coat holding a glowing glass flask at a clean wooden desk, "
        "a simple chalkboard with abstract wavy lines behind them",
        "Bubbles rise gently inside the flask as the scientist leans closer",
    ),
    (
        "A wooden sailboat on calm turquoise ocean waves under a bright sun, a single explorer "
        "holding a brass spyglass on the bow",
        "The sailboat rocks gently on the waves as the explorer raises the spyglass",
    ),
    (
        "A stylized planet Earth seen from low orbit surrounded by a thin glowing blue atmosphere "
        "ring, dark navy space background with a few simple hand-drawn stars",
        "Planet Earth slowly rotates in space with gentle shimmer on the atmosphere",
    ),
]

base_image = (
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
        "hf-transfer",
        "pillow",
        "numpy",
        "imageio[ffmpeg]",
        "av",
        "timm",
        "einops",
        "kornia",
        "scikit-image",
    )
    .env(
        {
            "HF_HOME": CACHE_DIR,
            "HF_XET_HIGH_PERFORMANCE": "1",
            "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
        }
    )
)

app = modal.App(APP_NAME)
hf_volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)


@app.function(
    image=base_image,
    gpu=["L4", "A10G", "L40S"],
    cpu=2.0,
    memory=16384,
    timeout=900,
    scaledown_window=30,
    volumes={CACHE_DIR: hf_volume},
)
def run_stage1_images_and_cutouts(
    prompts: list[str],
    flux_model_id: str = "black-forest-labs/FLUX.2-klein-4B",
    width: int = 768,
    height: int = 1344,
    flux_steps: int = 4,
    guidance_scale: float = 4.0,
) -> dict:
    import torch
    from diffusers import Flux2KleinPipeline
    from PIL import Image
    from torchvision import transforms
    from transformers import AutoModelForImageSegmentation

    t_start = time.perf_counter()
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
    print(f"[Stage1] Container ativo na GPU: {gpu_name}", flush=True)

    # 1. Carrega FLUX.2-klein
    print(f"[Stage1] Carregando {flux_model_id}...", flush=True)
    t_load_flux_0 = time.perf_counter()
    pipe = Flux2KleinPipeline.from_pretrained(
        flux_model_id,
        torch_dtype=torch.bfloat16,
    )
    pipe.to("cuda")
    t_load_flux_sec = time.perf_counter() - t_load_flux_0
    print(f"[Stage1] FLUX carregado em {t_load_flux_sec:.1f}s", flush=True)

    # 2. Gera imagens em lote
    pil_images: list[Image.Image] = []
    raw_pngs: list[bytes] = []
    flux_times: list[float] = []

    for idx, raw_prompt in enumerate(prompts):
        full_prompt = f"{raw_prompt.strip()}. Style: {HAND_DRAWN_STYLE}"
        t0 = time.perf_counter()
        generator = torch.Generator(device="cuda").manual_seed(42 + idx)
        with torch.inference_mode():
            img = pipe(
                prompt=full_prompt,
                width=width,
                height=height,
                num_inference_steps=flux_steps,
                guidance_scale=guidance_scale,
                generator=generator,
            ).images[0]
        flux_times.append(time.perf_counter() - t0)
        print(f"[Stage1] Imagem {idx + 1}/{len(prompts)} gerada em {flux_times[-1]:.2f}s", flush=True)
        pil_images.append(img.convert("RGB"))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        raw_pngs.append(buf.getvalue())

    # Libera VRAM do FLUX antes de carregar o BiRefNet
    del pipe
    torch.cuda.empty_cache()

    # 3. Carrega BiRefNet (MIT) e gera recortes RGBA
    print("[Stage1] Carregando ZhengPeng7/BiRefNet...", flush=True)
    t_load_biref_0 = time.perf_counter()
    birefnet = AutoModelForImageSegmentation.from_pretrained(
        "ZhengPeng7/BiRefNet",
        trust_remote_code=True,
    )
    birefnet.to("cuda", dtype=torch.float16)
    birefnet.eval()
    t_load_biref_sec = time.perf_counter() - t_load_biref_0

    transform = transforms.Compose(
        [
            transforms.Resize((1024, 1024)),
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ]
    )

    cutout_pngs: list[bytes] = []
    biref_times: list[float] = []
    alpha_coverages: list[float] = []

    for img in pil_images:
        t0 = time.perf_counter()
        inp = transform(img).unsqueeze(0).to("cuda", dtype=torch.float16)
        with torch.inference_mode():
            preds = birefnet(inp)[-1].sigmoid()
        mask_arr = preds[0].squeeze().float().cpu().numpy()
        alpha_coverages.append(float(mask_arr.mean()))
        mask = Image.fromarray((mask_arr * 255).clip(0, 255).astype("uint8")).resize(
            img.size, Image.Resampling.BILINEAR
        )
        rgba = img.copy()
        rgba.putalpha(mask)
        buf = io.BytesIO()
        rgba.save(buf, format="PNG")
        cutout_pngs.append(buf.getvalue())
        biref_times.append(time.perf_counter() - t0)

    hf_volume.commit()
    total_sec = time.perf_counter() - t_start

    return {
        "flux_model_id": flux_model_id,
        "gpu_name": gpu_name,
        "images": raw_pngs,
        "cutouts": cutout_pngs,
        "metrics": {
            "load_flux_sec": round(t_load_flux_sec, 2),
            "load_birefnet_sec": round(t_load_biref_sec, 2),
            "flux_infer_secs": [round(x, 2) for x in flux_times],
            "birefnet_infer_secs": [round(x, 2) for x in biref_times],
            "alpha_coverages": [round(x, 3) for x in alpha_coverages],
            "total_container_sec": round(total_sec, 2),
            "estimated_cost_usd": round(total_sec * RATE_L4_STAGE1_PER_SEC, 5),
        },
    }


@app.function(
    image=base_image,
    gpu=["L40S", "A100-40GB", "A100-80GB"],
    cpu=4.0,
    memory=32768,
    timeout=1200,
    scaledown_window=30,
    volumes={CACHE_DIR: hf_volume},
)
def run_stage2_wan_hook(
    image_bytes: bytes,
    motion_prompt: str,
    wan_model_id: str = "Wan-AI/Wan2.2-TI2V-5B-Diffusers",
    num_frames: int = 81,
    fps: int = 24,
    num_inference_steps: int = 30,
    guidance_scale: float = 5.0,
    max_area: int = 704 * 1280,
) -> dict:
    import numpy as np
    import torch
    from diffusers import AutoencoderKLWan, WanImageToVideoPipeline
    from diffusers.utils import export_to_video
    from PIL import Image

    t_start = time.perf_counter()
    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
    print(f"[Stage2] Container ativo na GPU: {gpu_name}", flush=True)

    # 1. Carrega Wan 2.2 TI2V-5B na L40S (48 GB VRAM)
    print(f"[Stage2] Carregando {wan_model_id}...", flush=True)
    t_load_0 = time.perf_counter()
    vae = AutoencoderKLWan.from_pretrained(
        wan_model_id,
        subfolder="vae",
        torch_dtype=torch.float32,
    )
    pipe = WanImageToVideoPipeline.from_pretrained(
        wan_model_id,
        vae=vae,
        torch_dtype=torch.bfloat16,
    )
    pipe.to("cuda")
    t_load_sec = time.perf_counter() - t_load_0
    print(f"[Stage2] Wan carregado em {t_load_sec:.1f}s", flush=True)

    # 2. Prepara imagem alinhada ao múltiplo espacial do VAE/transformer
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    aspect_ratio = img.height / img.width
    mod_value = pipe.vae_scale_factor_spatial * pipe.transformer.config.patch_size[1]
    height = max(mod_value, int(round(np.sqrt(max_area * aspect_ratio)) // mod_value * mod_value))
    width = max(mod_value, int(round(np.sqrt(max_area / aspect_ratio)) // mod_value * mod_value))
    img_resized = img.resize((width, height), Image.Resampling.LANCZOS)

    negative_prompt = (
        "blurry, distorted anatomy, morphing face, extra limbs, flickering, watermark, text, "
        "letters, subtitles, 3D CGI render, photorealistic, overexposed, static frozen frame, "
        "worst quality, low quality"
    )

    # 3. Gera vídeo
    print(f"[Stage2] Gerando {num_frames} frames em {width}x{height} ({num_inference_steps} steps)...", flush=True)
    t_infer_0 = time.perf_counter()
    generator = torch.Generator(device="cuda").manual_seed(42)
    with torch.inference_mode():
        frames = pipe(
            image=img_resized,
            prompt=motion_prompt,
            negative_prompt=negative_prompt,
            height=height,
            width=width,
            num_frames=num_frames,
            num_inference_steps=num_inference_steps,
            guidance_scale=guidance_scale,
            generator=generator,
        ).frames[0]
    t_infer_sec = time.perf_counter() - t_infer_0

    out_path = "/tmp/wan_hook.mp4"
    export_to_video(frames, out_path, fps=fps)
    video_bytes = Path(out_path).read_bytes()

    hf_volume.commit()
    total_sec = time.perf_counter() - t_start

    return {
        "wan_model_id": wan_model_id,
        "gpu_name": gpu_name,
        "video": video_bytes,
        "metrics": {
            "width": width,
            "height": height,
            "num_frames": num_frames,
            "fps": fps,
            "duration_sec": round(num_frames / fps, 2),
            "steps": num_inference_steps,
            "load_wan_sec": round(t_load_sec, 2),
            "infer_wan_sec": round(t_infer_sec, 2),
            "total_container_sec": round(total_sec, 2),
            "estimated_cost_usd": round(total_sec * RATE_L40S_STAGE2_PER_SEC, 5),
        },
    }


@app.local_entrypoint()
def main(
    num_images: int = 2,
    flux_model: str = "black-forest-labs/FLUX.2-klein-4B",
    flux_steps: int = 4,
    wan_steps: int = 30,
    wan_frames: int = 81,
    reference_image: str = "",
    skip_video: bool = False,
):
    out_dir = Path("data/benchmarks/modal-scenario2")
    out_dir.mkdir(parents=True, exist_ok=True)

    count = max(1, min(num_images, len(DEFAULT_SCENES)))
    prompts = [DEFAULT_SCENES[i][0] for i in range(count)]
    hook_motion = DEFAULT_SCENES[0][1]

    print(f"=== [Estágio 1 - L4] Gerando {count} imagens ({flux_model}) + recortes BiRefNet ===")
    s1 = run_stage1_images_and_cutouts.remote(
        prompts=prompts,
        flux_model_id=flux_model,
        flux_steps=flux_steps,
    )

    for i, (img_b, cut_b) in enumerate(zip(s1["images"], s1["cutouts"]), start=1):
        (out_dir / f"scene-{i}-flux.png").write_bytes(img_b)
        (out_dir / f"scene-{i}-cutout.png").write_bytes(cut_b)

    m1 = s1["metrics"]
    print(
        f"Estágio 1 concluído em {m1['total_container_sec']}s "
        f"(load FLUX={m1['load_flux_sec']}s, infer={m1['flux_infer_secs']}s, "
        f"load BiRefNet={m1['load_birefnet_sec']}s, infer={m1['birefnet_infer_secs']}s) "
        f"-> ~${m1['estimated_cost_usd']:.4f} (R$ {m1['estimated_cost_usd'] * USD_TO_BRL:.2f})"
    )

    report = {
        "stage1": m1,
        "stage2_flux_scene1": None,
        "stage2_reference": None,
    }

    if not skip_video:
        print(
            f"\n=== [Estágio 2 - L40S] Animando cena 1 gerada pelo FLUX com Wan2.2-TI2V-5B "
            f"({wan_frames} frames, {wan_steps} steps) ==="
        )
        s2 = run_stage2_wan_hook.remote(
            image_bytes=s1["images"][0],
            motion_prompt=hook_motion,
            num_frames=wan_frames,
            num_inference_steps=wan_steps,
        )
        (out_dir / "scene-1-wan-from-flux.mp4").write_bytes(s2["video"])
        m2 = s2["metrics"]
        report["stage2_flux_scene1"] = m2
        print(
            f"Estágio 2 (FLUX -> Wan 2.2) concluído em {m2['total_container_sec']}s "
            f"(load={m2['load_wan_sec']}s, infer={m2['infer_wan_sec']}s, "
            f"{m2['width']}x{m2['height']} {m2['duration_sec']}s) "
            f"-> ~${m2['estimated_cost_usd']:.4f} (R$ {m2['estimated_cost_usd'] * USD_TO_BRL:.2f})"
        )

        if reference_image and os.path.exists(reference_image):
            print(
                f"\n=== [Comparação direta - L40S] Animando imagem de referência ({reference_image}) ==="
            )
            ref_bytes = Path(reference_image).read_bytes()
            s2_ref = run_stage2_wan_hook.remote(
                image_bytes=ref_bytes,
                motion_prompt=hook_motion,
                num_frames=wan_frames,
                num_inference_steps=wan_steps,
            )
            (out_dir / "scene-1-wan-from-reference.mp4").write_bytes(s2_ref["video"])
            m2_ref = s2_ref["metrics"]
            report["stage2_reference"] = m2_ref
            print(
                f"Comparação direta concluída em {m2_ref['total_container_sec']}s "
                f"(load={m2_ref['load_wan_sec']}s, infer={m2_ref['infer_wan_sec']}s) "
                f"-> ~${m2_ref['estimated_cost_usd']:.4f} (R$ {m2_ref['estimated_cost_usd'] * USD_TO_BRL:.2f})"
            )

    (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nRelatório e arquivos salvos em: {out_dir.resolve()}")
