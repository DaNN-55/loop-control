"""Authenticated gateway for the 共绩 MiniMax H3 ComfyUI deployment."""
import base64
from collections import Counter
import hmac
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SECRET = os.environ.pop("LOOP_H3_API_KEY")
if not re.fullmatch(r"[a-f0-9]{64}", SECRET):
    raise ValueError("Invalid LOOP_H3_API_KEY")
WORKFLOW = Path(__file__).with_name("h3-workflow.json")
DATA = Path(os.environ.get("LOOP_H3_DATA", "/tmp/loop-h3-jobs"))
DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
COMFY = "http://127.0.0.1:8188"
QUERY = "/v2/query/video_generation"
HEALTH = QUERY + "?page_num=1&page_size=1"
TASK = re.compile(r"[0-9a-f-]{36}")
MIB = 1024 * 1024
# Match the instance startup cwd and ComfyUI defaults. Override when ComfyUI's paths are moved.
COMFY_INPUT = Path(os.environ.get("LOOP_H3_COMFY_INPUT", "/comfyui/ComfyUI/input"))
COMFY_OUTPUT = Path(os.environ.get("LOOP_H3_COMFY_OUTPUT", "/comfyui/ComfyUI/output"))
# Operational headroom for uploads, normalization, video output and result staging; not a size guarantee.
MIN_DISK_BYTES = int(os.environ.get("LOOP_H3_MIN_DISK_MIB", "1024")) * MIB
MIN_FREE_INODES = int(os.environ.get("LOOP_H3_MIN_FREE_INODES", "128"))
MIN_CGROUP_MEMORY = int(os.environ.get("LOOP_H3_MIN_CGROUP_MEMORY_MIB", "2048")) * MIB
CGROUP_OVERRIDE = os.environ.get("LOOP_H3_CGROUP_DIR")
if min(MIN_DISK_BYTES, MIN_FREE_INODES, MIN_CGROUP_MEMORY) <= 0:
    raise ValueError("H3 resource floors must be positive")
MAX_BODY = 56 * MIB
MAX_MEDIA = 40 * MIB
DATA_URL = re.compile(r"data:([a-z0-9/+-]+);base64,([A-Za-z0-9+/]+={0,2})", re.ASCII)
LIMITS = {
    "width": (256, 2048, 32), "height": (256, 2048, 32), "frames": (90, 362, 17),
    "seed": (0, 4294967295, 1), "steps": (1, 30, 1), "fps": (12, 60, 1),
    "denoise": (0, 1, None), "loraStrength": (0, 2, None),
    "shiftVideo": (.01, 100, None), "shiftAudio": (.01, 100, None),
}
CHOICES = {
    "sampler": ("euler", "euler_ancestral", "heun", "dpm_2", "dpm_2_ancestral", "dpmpp_2m", "dpmpp_sde", "dpmpp_2m_sde", "uni_pc"),
    "scheduler": ("simple", "normal", "karras", "exponential", "sgm_uniform", "ddim_uniform", "beta", "linear_quadratic", "kl_optimal"),
    "referenceImageSize": ("match", "max"),
}
IMAGE_TYPES = {"image/png": "png", "image/jpeg": "jpg"}
VIDEO_TYPES = {"video/mp4": "mp4"}
AUDIO_TYPES = {"audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a"}
ROLES = {
    "first_frame": ("image_url", IMAGE_TYPES, 10 * MIB, 1),
    "last_frame": ("image_url", IMAGE_TYPES, 10 * MIB, 1),
    "reference_image": ("image_url", IMAGE_TYPES, 10 * MIB, 9),
    "reference_video": ("video_url", VIDEO_TYPES, 20 * MIB, 3),
    "reference_audio": ("audio_url", AUDIO_TYPES, 10 * MIB, 3),
}
submit_lock = threading.Lock()
download_lock = threading.Lock()


class MediaInputError(ValueError):
    pass


def comfy(path, body=None, content_type="application/json", *, timeout=25):
    request = urllib.request.Request(COMFY + path, data=body, headers={"Content-Type": content_type})
    return urllib.request.urlopen(request, timeout=timeout)


class AdmissionError(RuntimeError):
    def __init__(self, status, code, message, **details):
        super().__init__(message)
        self.status = status
        self.body = {"code": code, "message": message, **details}


def check_queue():
    try:
        with comfy("/queue", timeout=3) as response:
            queue = json.load(response)
        running, pending = queue["queue_running"], queue["queue_pending"]
        if not isinstance(running, list) or not isinstance(pending, list):
            raise ValueError("Invalid ComfyUI queue")
    except (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError) as error:
        raise AdmissionError(409, "H3_QUEUE_UNAVAILABLE", "Cannot verify the ComfyUI queue; no job submitted") from error
    if running or pending:
        raise AdmissionError(429, "H3_BUSY", "ComfyUI already has a running or queued job; no job submitted")


def check_gpu():
    try:
        with comfy("/system_stats", timeout=3) as response:
            devices = json.load(response)["devices"]
        if not isinstance(devices, list) or not all(isinstance(device, dict) for device in devices):
            raise ValueError("Invalid ComfyUI devices")
    except (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError) as error:
        raise AdmissionError(409, "H3_GPU_STATS_UNAVAILABLE", "Cannot verify ComfyUI GPU stats; no job submitted") from error
    for device in devices:
        total, free = device.get("vram_total"), device.get("vram_free", 0)
        # Loaded models can legitimately leave little free VRAM. Check telemetry, not workload fit.
        if device.get("type") == "cuda" and type(total) is int and type(free) is int and total > 0 and 0 <= free <= total:
            return
    raise AdmissionError(409, "H3_GPU_UNAVAILABLE", "ComfyUI has no CUDA device with valid VRAM stats; no job submitted")


def check_disk():
    for storage, path in (("input", COMFY_INPUT), ("output", COMFY_OUTPUT), ("data", DATA)):
        try:
            if not path.is_dir():
                raise OSError("Expected a storage directory")
            usage = os.statvfs(path.resolve(strict=True))
        except (OSError, RuntimeError) as error:
            raise AdmissionError(409, "H3_STORAGE_UNAVAILABLE", "Cannot verify H3 storage; no job submitted",
                                 storage=storage) from error
        if usage.f_bavail * usage.f_frsize < MIN_DISK_BYTES:
            raise AdmissionError(409, "H3_DISK_BYTES_LOW", "H3 storage has insufficient free space; no job submitted",
                                 storage=storage)
        # Filesystems without an inode budget return zero total inodes.
        if usage.f_files and usage.f_favail < MIN_FREE_INODES:
            raise AdmissionError(409, "H3_DISK_INODES_LOW", "H3 storage has insufficient free inodes; no job submitted",
                                 storage=storage)


def cgroup_memory_dirs():
    # The gateway and ComfyUI share the instance cgroup on the H3 deployment.
    if CGROUP_OVERRIDE is not None:
        yield Path(CGROUP_OVERRIDE)
        return
    root = Path("/sys/fs/cgroup")
    try:
        membership = Path("/proc/self/cgroup").read_text().splitlines()
    except FileNotFoundError:
        return
    # In a private cgroup namespace the process may report '/'; on a host
    # with nested groups, account for each ancestor's limit and usage as well.
    group = next((line[3:] for line in membership if line.startswith("0::/")), None)
    if group is not None:
        relative = Path(group.lstrip("/"))
        if ".." not in relative.parts:
            directory = root / relative
            while directory != root:
                yield directory
                directory = directory.parent
        yield root


def check_cgroup_memory():
    observed = "unavailable"
    try:
        for directory in cgroup_memory_dirs():
            try:
                limit = (directory / "memory.max").read_text().strip()
            except FileNotFoundError:
                if CGROUP_OVERRIDE is not None:
                    raise
                continue
            if limit == "max":
                if observed != "limited":
                    observed = "unlimited"
                continue
            maximum = int(limit)
            current = int((directory / "memory.current").read_text())
            if min(maximum, current) < 0:
                raise ValueError("Invalid cgroup memory readings")
            if maximum - current < MIN_CGROUP_MEMORY:
                raise AdmissionError(409, "H3_CGROUP_MEMORY_LOW", "H3 cgroup has insufficient memory headroom; no job submitted")
            observed = "limited"
    except (OSError, ValueError) as error:
        raise AdmissionError(409, "H3_CGROUP_MEMORY_UNAVAILABLE", "Cannot verify H3 cgroup memory; no job submitted") from error
    return observed


def check_admission():
    check_queue()
    check_disk()
    check_gpu()
    return check_cgroup_memory()


def upload(image, mime, name):
    boundary = secrets.token_hex(16)
    form = (f'--{boundary}\r\nContent-Disposition: form-data; name="image"; '
            f'filename="{name}"\r\nContent-Type: {mime}\r\n\r\n').encode()
    with comfy("/upload/image", form + image + f"\r\n--{boundary}--\r\n".encode(),
               f"multipart/form-data; boundary={boundary}") as response:
        info = json.load(response)
    if info.get("name") != name or info.get("subfolder") or info.get("type") != "input":
        raise RuntimeError("Unexpected input upload")


def extract_input(body):
    if not isinstance(body, dict) or body.get("model") != "MiniMax-H3-Turbo" or body.get("resolution") != "768P":
        raise ValueError("Expected MiniMax-H3-Turbo and 768P")
    duration = body.get("duration")
    if type(duration) is not int or not 4 <= duration <= 15 or body.get("ratio", "adaptive") != "adaptive":
        raise ValueError("Duration must be 4 to 15 whole seconds and ratio must be adaptive")
    settings = body.get("h3_settings", {})
    if not isinstance(settings, dict):
        raise ValueError("Expected an h3_settings object")
    for key, value in settings.items():
        if key == "seed" and value is None:
            continue
        if key in LIMITS:
            low, high, step = LIMITS[key]
            valid = type(value) in (int, float) and low <= value <= high and (not step or (value - low) % step == 0)
        elif key in CHOICES:
            valid = value in CHOICES[key]
        else:
            valid = key == "includeAudio" and type(value) is bool
        if not valid:
            # Do not echo request values or arbitrary keys.
            raise ValueError("Invalid or unsupported H3 setting")
    if settings.get("width", 768) * settings.get("height", 1344) > 1536 * 1024:
        raise ValueError("H3 canvas exceeds the pixel limit")
    content = body.get("content")
    if not isinstance(content, list) or not 1 <= len(content) <= 13 or any(not isinstance(item, dict) for item in content):
        raise ValueError("Expected a prompt and at most 12 media inputs")
    text, *items = content
    prompt = text.get("text")
    # Preserve the original first-frame request, whose parser did not require a text/image type token.
    legacy = "h3_settings" not in body and duration == 5 and len(items) == 1 and items[0].get("role") == "first_frame"
    if (text.get("type") != "text" and not legacy or not isinstance(prompt, str) or
            not 0 < len(prompt.strip().encode("utf-16-le")) <= 3000):
        raise ValueError("Expected one nonempty prompt of at most 1500 characters")
    media, counts, total = [], Counter(), 0
    for item in items:
        role = item.get("role")
        if not isinstance(role, str) or role not in ROLES:
            raise ValueError("Unsupported H3 media role")
        key, formats, max_bytes, count = ROLES[role]
        counts[role] += 1
        source_audio = item.get("include_source_audio", False)
        if (counts[role] > count or (item.get("type") != key and not legacy) or
                "include_source_audio" in item and (role != "reference_video" or type(source_audio) is not bool)):
            raise ValueError("Too many inputs or mismatched H3 media type")
        value = item.get(key)
        url = value.get("url") if isinstance(value, dict) else None
        # Check lengths before regex/base64 and reject external URLs entirely.
        if not isinstance(url, str) or len(url) > (max_bytes + 2) // 3 * 4 + 64:
            raise ValueError("Expected bounded inline H3 media")
        match = DATA_URL.fullmatch(url)
        if not match or match[1] not in formats:
            raise ValueError("Unsupported H3 media format; use a supported inline data URL")
        try:
            raw = base64.b64decode(match[2], validate=True)
        except ValueError:
            raise ValueError("Invalid H3 media encoding") from None
        total += len(raw)
        if not 0 < len(raw) <= max_bytes or total > MAX_MEDIA:
            raise ValueError("H3 media exceeds an individual or aggregate size limit")
        media.append((role, raw, match[1], formats[match[1]], source_audio))
    reference_mode = any(role.startswith("reference_") for role in counts)
    if reference_mode and (counts["first_frame"] or counts["last_frame"]):
        raise ValueError("H3 keyframes and references cannot be combined")
    if not reference_mode and "referenceImageSize" in settings:
        raise ValueError("Reference image size applies only to reference mode")
    return prompt.strip(), media, counts, reference_mode, settings, duration


def local_media(raw, extension, mime, bandwidth, source_audio, deadline):
    """Decode only a bounded, forced container; H3 consumes video frames at 24 fps."""
    # Do not let FFmpeg autodetect playlist formats or resolve subordinate URLs.
    source_format = {"mp4": "mov", "m4a": "mov", "mp3": "mp3", "wav": "wav"}[extension]
    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise MediaInputError("H3 reference preprocessing exceeded its time limit")
        return seconds

    try:
        with tempfile.TemporaryDirectory(dir=DATA) as working:
            source = Path(working) / f"source.{extension}"
            source.write_bytes(raw)
            options = ["-v", "error", "-protocol_whitelist", "file,pipe", "-f", source_format]
            if source_format == "mov":
                options += ["-enable_drefs", "0"]
            probe = subprocess.run(["ffprobe", *options, "-show_entries",
                                   "format=duration:stream=codec_type,width,height,duration",
                                   "-of", "json", str(source)], capture_output=True, check=True, timeout=min(8, remaining()))
            info = json.loads(probe.stdout)
            streams = info["streams"]
            kind = "video" if mime.startswith("video/") else "audio"
            stream = next((item for item in streams if item["codec_type"] == kind), None)
            if not stream:
                raise MediaInputError("Missing H3 reference media stream")
            seconds = float(stream.get("duration", info.get("format", {}).get("duration", 0)))
            if not 2 <= seconds <= 15.05:
                raise MediaInputError("H3 reference clips must be 2 to 15 seconds")
            args = ["ffmpeg", "-nostdin", *options, "-threads", "1", "-i", str(source), "-t", "15", "-map", f"0:{kind[0]}:0"]
            if kind == "video":
                if not (1 <= stream["width"] <= 4096 and 1 <= stream["height"] <= 4096 and stream["width"] * stream["height"] <= 4096 * 2160):
                    raise MediaInputError("H3 reference video dimensions exceed the decoder limit")
                # Preserve aspect ratio, never upscale, and bound decoded tensors in ComfyUI.
                args += ["-vf", "fps=24,scale=w='min(768,iw)':h='min(768,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
                         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast", "-threads", "1"]
                if source_audio:
                    if not any(item["codec_type"] == "audio" for item in streams):
                        raise MediaInputError("Selected H3 reference video has no source audio")
                    args += ["-map", "0:a:0", "-c:a", "aac", "-ar", "32000", "-ac", "2"]
                extension, mime = "mp4", "video/mp4"
            else:
                args += ["-c:a", "pcm_s16le", "-ar", "32000", "-ac", "2"]
                extension, mime = "wav", "audio/wav"
            destination = Path(working) / f"normalized.{extension}"
            subprocess.run([*args, "-fs", str(bandwidth + 1), str(destination)], check=True, timeout=remaining(),
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if not 0 < destination.stat().st_size <= bandwidth:
                raise MediaInputError("Normalized H3 reference media exceeds its size limit")
            return destination.read_bytes(), extension, mime, min(seconds, 15)
    except MediaInputError:
        raise
    except FileNotFoundError:
        raise RuntimeError("H3 reference media tools are unavailable") from None
    except (subprocess.SubprocessError, KeyError, TypeError, OSError, ValueError):
        raise MediaInputError("Unable to decode bounded H3 reference media") from None


def make_workflow(request, prefix):
    prompt, media, counts, reference_mode, settings, duration = request
    workflow = json.loads(WORKFLOW.read_text())
    frames = int(settings["frames"]) if "frames" in settings else 5 + 17 * math.ceil((duration * 24 - 5) / 17)
    inputs = workflow["104"]["inputs"]
    inputs.pop("first_frame")
    inputs.update(prompt=prompt, width=int(settings.get("width", 768)), height=int(settings.get("height", 1344)), length=frames)
    if reference_mode:
        workflow["104"]["class_type"] = "MiniMaxH3ReferenceToVideo"
        inputs.update(audio_vae=["24", 0], ref_image_size=settings.get("referenceImageSize", "match"))
        workflow["6"]["inputs"]["unet_name"] = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
        workflow["121"]["inputs"]["lora_name"] = "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors"
    slots, reference_seconds = Counter(), Counter()
    prepared = []
    deadline = time.monotonic() + 18
    for role, raw, mime, extension, source_audio in media:
        if role in ("reference_video", "reference_audio"):
            raw, extension, mime, seconds = local_media(raw, extension, mime, ROLES[role][2], source_audio, deadline)
            reference_seconds[role] += seconds
            if source_audio:
                reference_seconds["paired_audio"] += seconds
            if reference_seconds[role] > 15.05 or reference_seconds["paired_audio"] + reference_seconds["reference_audio"] > 15.05:
                raise MediaInputError("H3 references exceed 15 seconds of video or audio")
        prepared.append((role, raw, mime, extension, source_audio))
    for index, (role, raw, mime, extension, source_audio) in enumerate(prepared):
        node = "114" if index == 0 else str(200 + index)
        filename = f"{prefix}{'-' + str(index) if index else ''}.{extension}"
        upload(raw, mime, filename)
        slot = slots[role]
        if role == "reference_video":
            component = str(300 + index)
            workflow[node] = {"class_type": "LoadVideo", "inputs": {"file": filename}}
            workflow[component] = {"class_type": "GetVideoComponents", "inputs": {"video": [node, 0]}}
            inputs[f"ref_videos.ref_video_{slot}"] = [component, 0]
            if source_audio:
                inputs[f"ref_video_audios.ref_video_audio_{slot}"] = [component, 1]
        elif role == "reference_audio":
            workflow[node] = {"class_type": "LoadAudio", "inputs": {"audio": filename}}
            inputs[f"ref_audios.ref_audio_{slot}"] = [node, 0]
        else:
            workflow[node] = {"class_type": "LoadImage", "inputs": {"image": filename}}
            inputs[f"ref_images.ref_image_{slot}" if role == "reference_image" else role] = [node, 0]
        slots[role] += 1
    if not media:
        workflow.pop("114")
    seed = settings.get("seed")
    workflow["15"]["inputs"]["noise_seed"] = secrets.randbits(32) if seed is None else int(seed)
    for node, field, setting in (("17", "sampler_name", "sampler"), ("9", "scheduler", "scheduler"),
                                 ("9", "steps", "steps"), ("9", "denoise", "denoise"),
                                 ("121", "strength_model", "loraStrength"), ("122", "shift_video", "shiftVideo"),
                                 ("122", "shift_audio", "shiftAudio")):
        if setting in settings:
            workflow[node]["inputs"][field] = int(settings[setting]) if setting == "steps" else settings[setting]
    include_audio = settings.get("includeAudio", True)
    if not include_audio:
        workflow["91"]["inputs"].pop("audio")
        workflow.pop("23")
    workflow["92"]["inputs"]["filename_prefix"] = prefix
    # Cutting to whole seconds would discard a keyframe at the final native frame.
    receipt = {"prefix": prefix, "duration": None if counts["last_frame"] or "frames" in settings else duration,
               "fps": int(settings.get("fps", 24)), "includeAudio": include_audio}
    return workflow, receipt


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, value):
        payload = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def authorized(self):
        if hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {SECRET}".encode()):
            return True
        self.reply(401, {"message": "API key required"})
        return False

    def do_POST(self):
        if not self.authorized():
            return
        if self.path != "/v2/video_generation":
            self.reply(404, {"message": "Unknown endpoint"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY or self.headers.get("Transfer-Encoding"):
                raise ValueError("Invalid H3 request size or transfer encoding")
            body = json.loads(self.rfile.read(length))
        except (ValueError, OSError, RecursionError):
            self.reply(400, {"message": "Expected a bounded H3 JSON request"})
            return
        try:
            request = extract_input(body)
        except (UnicodeError, RecursionError):
            self.reply(400, {"message": "Invalid H3 request text"})
            return
        except ValueError as error:
            self.reply(400, {"message": str(error)})
            return

        with submit_lock:
            prefix = "loop-h3-" + secrets.token_hex(12)
            try:
                check_admission()
                workflow, receipt = make_workflow(request, prefix)
                with comfy("/prompt", json.dumps({"prompt": workflow}).encode()) as response:
                    result = json.load(response)
                task = result.get("prompt_id", "")
                if not TASK.fullmatch(task) or result.get("node_errors"):
                    raise RuntimeError("Unexpected workflow receipt")
                (DATA / f"{task}.job").write_text(json.dumps(receipt))
            except AdmissionError as error:
                self.reply(error.status, error.body)
                return
            except MediaInputError as error:
                self.reply(400, {"message": str(error)})
                return
            except urllib.error.HTTPError as error:
                status = 422 if error.code == 400 else 502
                self.reply(status, {"message": "ComfyUI rejected the workflow" if status == 422 else "ComfyUI response unavailable"})
                return
            except (OSError, RuntimeError, ValueError):
                self.reply(502, {"message": "ComfyUI submission receipt unavailable"})
                return
        self.reply(202, {"task_id": task})

    def do_GET(self):
        if not self.authorized():
            return
        if self.path == HEALTH + "&admission=1":
            self.admission_status()
            return
        try:
            if self.path == HEALTH:
                with comfy("/system_stats") as response:
                    stats = json.load(response)
                ready = any(device.get("type") == "cuda" for device in stats.get("devices", []))
                self.reply(200 if ready else 503, {"items": [], **({"h3_gateway_version": 2} if ready else {})})
                return
            match = re.fullmatch(re.escape(QUERY) + r"/([0-9a-f-]{36})(/result)?", self.path)
            if not match:
                self.reply(404, {"message": "Unknown endpoint"})
                return
            task, download = match.groups()
            receipt = DATA / f"{task}.job"
            if not receipt.is_file():
                self.reply(404, {"message": "Saved task is missing from this instance"})
                return
            saved = receipt.read_text()
            # Older running gateways persisted only the output prefix.
            options = {"prefix": saved, "duration": 5, "fps": 24, "includeAudio": True} if saved.startswith("loop-h3-") else json.loads(saved)
            prefix = options["prefix"]
            with comfy("/history/" + task) as response:
                record = json.load(response).get(task)
            if record is None:
                with comfy("/queue") as response:
                    queue = json.load(response)
                status = ("running" if any(row[1] == task for row in queue["queue_running"])
                          else "queued" if any(row[1] == task for row in queue["queue_pending"]) else None)
                self.reply(200 if status else 409, {"task": {"status": status}})
                return
            if record.get("status", {}).get("status_str") != "success":
                self.reply(200, {"task": {"status": "failed"}})
                return
            outputs = record.get("outputs", {}).get("92", {})
            result = next((entry for values in outputs.values() if isinstance(values, list)
                           for entry in values if isinstance(entry, dict) and
                           re.fullmatch(re.escape(prefix) + r"_\d+_\.mp4", entry.get("filename", "")) and
                           entry.get("type") == "output" and not entry.get("subfolder")), None)
            if result is None:
                self.reply(502, {"message": "ComfyUI video output missing"})
                return
            if not download:
                self.reply(200, {"task": {"status": "succeeded"}})
                return
            mp4 = self.prepare_result(task, result, options)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            self.reply(502, {"message": "ComfyUI result unavailable"})
            return
        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(mp4.stat().st_size))
        self.end_headers()
        with mp4.open("rb") as stream:
            shutil.copyfileobj(stream, self.wfile)

    def admission_status(self):
        admission = {"ready": False, "max_active_jobs": 1, "min_disk_mib": MIN_DISK_BYTES // MIB,
                     "min_free_inodes": MIN_FREE_INODES, "min_cgroup_memory_headroom_mib": MIN_CGROUP_MEMORY // MIB}
        # Don't report ready while this process is between its queue read and prompt upload.
        if not submit_lock.acquire(blocking=False):
            admission.update(code="H3_BUSY", message="Gateway is processing a submission")
        else:
            try:
                admission.update(ready=True, cgroup_memory=check_admission())
            except AdmissionError as error:
                admission.update(error.body)
            finally:
                submit_lock.release()
        self.reply(200, {"items": [], "h3_gateway_version": 2, "admission": admission})

    def prepare_result(self, task, result, options):
        mp4, raw = DATA / f"{task}.mp4", DATA / f"{task}.raw"
        temp = DATA / f"{task}.tmp.mp4"
        with download_lock:
            if mp4.exists():
                return mp4
            try:
                with comfy("/view?" + urllib.parse.urlencode({"filename": result["filename"], "type": "output"})) as stream, raw.open("wb") as output:
                    shutil.copyfileobj(stream, output)
                args = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(raw), "-map", "0:v:0"]
                if options["includeAudio"]:
                    args += ["-map", "0:a:0", "-c:a", "aac"]
                if options["duration"] is not None:
                    args += ["-t", str(options["duration"])]
                if options["fps"] != 24:
                    args += ["-vf", f"fps={options['fps']}"]
                subprocess.run([*args, "-c:v", "libx264", "-preset", "fast", "-movflags", "+faststart", str(temp)],
                               check=True, timeout=40, stderr=subprocess.DEVNULL)
                temp.replace(mp4)
            finally:
                raw.unlink(missing_ok=True)
                temp.unlink(missing_ok=True)
        return mp4


class GatewayServer(ThreadingHTTPServer):
    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(30)
        return connection, address


if __name__ == "__main__":
    GatewayServer(("0.0.0.0", 8765), Gateway).serve_forever()
