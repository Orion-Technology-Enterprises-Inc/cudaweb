#!/usr/bin/env python3
"""
cudaweb robot agent - connects an NVIDIA Jetson / Orin edge device (or any
Linux machine) to a cudaweb host running on Windows or Linux.

Standard library only, Python 3.8+, so it runs on a stock JetPack 5 or 6
image with nothing installed.

What it does
  - pairs once with a cudaweb host using a one-time code from the host's
    Robotics tab, and keeps a token in ~/.config/cudaweb-robot/config.json
  - checks in every few seconds with telemetry: model, JetPack/L4T, CPU and
    GPU load, memory, temperatures, power draw, nvpmodel power mode
  - receives commands from the host on each check-in (the robot opens NO
    network port - it only calls out, so it works behind NAT and on Tailscale)
  - gives software on the robot an OpenAI-compatible endpoint on
    http://127.0.0.1:8765/v1 that runs on whatever models the host serves -
    one GPU or a cudawebDC cluster across machines
  - hands "message"/"custom" commands to robot software through
    GET http://127.0.0.1:8765/commands and takes results back through
    POST http://127.0.0.1:8765/commands/<id>/result (the ROS 2 bridge,
    cudaweb_ros2_bridge.py, does this over topics)

Usage
  python3 cudaweb_robot_agent.py pair --host 192.168.1.20:1717 --code ABCD-2345 [--name arm-01]
  python3 cudaweb_robot_agent.py run [--local-port 8765]
  python3 cudaweb_robot_agent.py status
  python3 cudaweb_robot_agent.py telemetry        (print one sample and exit)
  python3 cudaweb_robot_agent.py install-service  (systemd user service)
"""

import argparse
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

AGENT_VERSION = "1.0.0"
DEFAULT_LOCAL_PORT = 8765


# --------------------------------------------------------------------------
# configuration
# --------------------------------------------------------------------------

def config_dir():
    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
        return os.path.join(base, "cudaweb-robot")
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, "cudaweb-robot")


def config_path():
    return os.environ.get("CUDAWEB_ROBOT_CONFIG") or os.path.join(config_dir(), "config.json")


def load_config():
    try:
        with open(config_path(), "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_config(cfg):
    path = config_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2)
    try:
        os.chmod(tmp, 0o600)  # holds the robot's token
    except OSError:
        pass
    os.replace(tmp, path)


def host_base(host):
    """Accept 'ip', 'ip:port' or a URL; default port 1717."""
    value = str(host or "").strip().rstrip("/")
    if not value:
        raise ValueError("host is empty")
    if not re.match(r"^https?://", value, re.I):
        value = "http://" + value
    match = re.match(r"^(https?://)([^/:]+|\[[^\]]+\])(:\d+)?(/.*)?$", value, re.I)
    if not match:
        raise ValueError("host must look like 192.168.1.20:1717")
    scheme, name, port, _ = match.groups()
    return "%s%s%s" % (scheme.lower(), name, port or ":1717")


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

def http_json(method, url, body=None, token=None, timeout=15):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", "cudaweb-robot-agent/" + AGENT_VERSION)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw.decode("utf-8")) if raw else {})
    except urllib.error.HTTPError as err:
        raw = err.read()
        try:
            return err.code, json.loads(raw.decode("utf-8"))
        except ValueError:
            return err.code, {"error": raw.decode("utf-8", "replace")[:500]}


# --------------------------------------------------------------------------
# device information and telemetry
# --------------------------------------------------------------------------

def read_text(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read().replace("\x00", "").strip()
    except OSError:
        return None


def run_quiet(cmd, timeout=4):
    try:
        out = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             timeout=timeout, check=False)
        return out.stdout.decode("utf-8", "replace").strip() if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def parse_l4t(text):
    """'# R36 (release), REVISION: 4.3, ...' -> '36.4.3'"""
    if not text:
        return None
    major = re.search(r"R(\d+)", text)
    rev = re.search(r"REVISION:\s*([\d.]+)", text)
    if not major:
        return None
    return major.group(1) + ("." + rev.group(1) if rev else "")


# L4T major -> JetPack major. Reported with ".x" unless the nvidia-jetpack
# package gives the exact version - better vague than wrong.
L4T_TO_JETPACK = {"32": "4.x", "35": "5.x", "36": "6.x", "38": "7.x"}


def device_info():
    model = read_text("/proc/device-tree/model")
    l4t = parse_l4t(read_text("/etc/nv_tegra_release"))
    is_jetson = bool(l4t) or bool(model and re.search(r"jetson|orin|xavier|thor", model, re.I))

    jetpack = run_quiet(["dpkg-query", "-W", "-f=${Version}", "nvidia-jetpack"]) if is_jetson else None
    if jetpack:
        jetpack = jetpack.split("+")[0]
    elif l4t:
        jetpack = L4T_TO_JETPACK.get(l4t.split(".")[0])

    cuda = None
    version_json = read_text("/usr/local/cuda/version.json")
    if version_json:
        try:
            cuda = json.loads(version_json).get("cuda", {}).get("version")
        except ValueError:
            cuda = None
    if not cuda:
        nvcc = run_quiet(["/usr/local/cuda/bin/nvcc", "--version"]) or run_quiet(["nvcc", "--version"])
        match = re.search(r"release ([\d.]+)", nvcc or "")
        cuda = match.group(1) if match else None

    mem_total = None
    meminfo = read_text("/proc/meminfo")
    if meminfo:
        match = re.search(r"MemTotal:\s+(\d+) kB", meminfo)
        mem_total = int(match.group(1)) // 1024 if match else None

    os_name = None
    os_release = read_text("/etc/os-release")
    if os_release:
        match = re.search(r'^PRETTY_NAME="?([^"\n]+)"?', os_release, re.M)
        os_name = match.group(1) if match else None

    ros2 = os.environ.get("ROS_DISTRO") or next(
        (d for d in ("jazzy", "humble", "iron", "foxy") if os.path.isdir("/opt/ros/" + d)), None)

    return {
        "hostname": socket.gethostname(),
        "model": model or platform.node(),
        "isJetson": is_jetson,
        "l4t": l4t,
        "jetpack": jetpack,
        "cuda": cuda,
        "os": os_name or platform.platform(),
        "kernel": platform.release(),
        "arch": platform.machine(),
        "cpuCores": os.cpu_count(),
        "memTotalMb": mem_total,
        "python": platform.python_version(),
        "ros2": ros2,
        "agentVersion": AGENT_VERSION,
    }


def parse_tegrastats(line):
    """One tegrastats line -> telemetry dict. Tolerates JetPack 4-7 formats."""
    if not line:
        return None
    t = {"source": "tegrastats", "temps": {}}
    ram = re.search(r"RAM (\d+)/(\d+)MB", line)
    if ram:
        t["memUsedMb"], t["memTotalMb"] = int(ram.group(1)), int(ram.group(2))
    cpus = re.search(r"CPU \[([^\]]*)\]", line)
    if cpus:
        loads = [int(m) for m in re.findall(r"(\d+)%@", cpus.group(1))]
        if loads:
            t["cpuPercent"] = round(sum(loads) / len(loads), 1)
    gpu = re.search(r"GR3D_FREQ (\d+)%", line)
    if gpu:
        t["gpuPercent"] = float(gpu.group(1))
    for name, value in re.findall(r"\b([A-Za-z][\w-]*)@(-?\d+(?:\.\d+)?)C\b", line):
        # Unused sensors report -256; the Nano's PMIC@100C is a fixed placeholder.
        if float(value) > -200 and name.lower() != "pmic":
            t["temps"][name.lower()] = float(value)
    # Rails print as "NAME 4410mW/4410mW" (JetPack 5+) or "NAME 2154/2154" (JetPack 4).
    rails = {name: float(now) for name, now in
             re.findall(r"\b((?:VDD|VIN|POM|VDDQ)_[A-Z0-9_]+) (\d+)(?:mW)?/\d+(?:mW)?", line)}
    total = next((rails[r] for r in ("VDD_IN", "POM_5V_IN") if r in rails), None)
    if total is None and rails:
        # AGX Orin reports no total rail; the rails it does report are disjoint.
        total = sum(rails.values())
    if total is not None:
        t["powerMw"] = total
    return t


class TegraStats(object):
    """Keeps one tegrastats process running and remembers its latest line."""

    def __init__(self, interval_ms=2000):
        self.latest = None
        self.proc = None
        self.interval_ms = interval_ms
        self.binary = shutil.which("tegrastats") or (
            "/usr/bin/tegrastats" if os.path.exists("/usr/bin/tegrastats") else None)

    def start(self):
        if not self.binary:
            return False
        try:
            self.proc = subprocess.Popen([self.binary, "--interval", str(self.interval_ms)],
                                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                         universal_newlines=True)
        except OSError:
            return False
        threading.Thread(target=self._read, daemon=True).start()
        return True

    def _read(self):
        for line in self.proc.stdout:
            self.latest = line.strip()

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()


def _cpu_times():
    text = read_text("/proc/stat")
    if not text:
        return None
    fields = [int(x) for x in text.splitlines()[0].split()[1:]]
    idle = fields[3] + (fields[4] if len(fields) > 4 else 0)
    return idle, sum(fields)


def fallback_telemetry():
    """Linux without tegrastats: /proc and /sys, plus nvidia-smi for a dGPU."""
    t = {"source": "proc", "temps": {}}
    first = _cpu_times()
    if first:
        time.sleep(0.3)
        second = _cpu_times()
        d_idle, d_total = second[0] - first[0], second[1] - first[1]
        if d_total > 0:
            t["cpuPercent"] = round(100.0 * (1 - d_idle / float(d_total)), 1)
    meminfo = read_text("/proc/meminfo")
    if meminfo:
        total = re.search(r"MemTotal:\s+(\d+)", meminfo)
        avail = re.search(r"MemAvailable:\s+(\d+)", meminfo)
        if total and avail:
            t["memTotalMb"] = int(total.group(1)) // 1024
            t["memUsedMb"] = (int(total.group(1)) - int(avail.group(1))) // 1024
    for load_path in ("/sys/devices/platform/gpu.0/load", "/sys/devices/gpu.0/load",
                      "/sys/devices/platform/17000000.gpu/load"):
        value = read_text(load_path)
        if value and value.isdigit():
            t["gpuPercent"] = int(value) / 10.0  # reported in tenths of a percent
            break
    if "gpuPercent" not in t and shutil.which("nvidia-smi"):
        out = run_quiet(["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"])
        if out and out.splitlines()[0].strip().isdigit():
            t["gpuPercent"] = float(out.splitlines()[0])
    zone = 0
    while zone < 16:
        base = "/sys/class/thermal/thermal_zone%d" % zone
        if not os.path.isdir(base):
            break
        kind, temp = read_text(base + "/type"), read_text(base + "/temp")
        if kind and temp and temp.lstrip("-").isdigit() and int(temp) > -100000:
            t["temps"][kind.lower()] = int(temp) / 1000.0
        zone += 1
    return t


def power_mode():
    out = run_quiet(["nvpmodel", "-q"])
    match = re.search(r"NV Power Mode:\s*(\S+)", out or "")
    return match.group(1) if match else None


def uptime_s():
    text = read_text("/proc/uptime")
    return float(text.split()[0]) if text else None


class Telemetry(object):
    def __init__(self):
        self.tegra = TegraStats()
        self.using_tegra = self.tegra.start()
        self._mode = None
        self._mode_at = 0

    def sample(self):
        t = parse_tegrastats(self.tegra.latest) if self.using_tegra else None
        if not t:
            t = fallback_telemetry() if sys.platform.startswith("linux") else {"source": "none", "temps": {}}
        if time.time() - self._mode_at > 60:  # nvpmodel rarely changes
            self._mode, self._mode_at = power_mode(), time.time()
        t["powerMode"] = self._mode
        t["uptimeS"] = uptime_s()
        return t

    def stop(self):
        self.tegra.stop()


# --------------------------------------------------------------------------
# the running agent
# --------------------------------------------------------------------------

class Agent(object):
    def __init__(self, cfg, local_port):
        self.cfg = cfg
        self.base = cfg["host"]
        self.token = cfg["token"]
        self.local_port = local_port
        self.telemetry = Telemetry()
        self.info = device_info()
        self.pending = []           # message/custom commands for robot software
        self.pending_lock = threading.Condition()
        self.state = {"connected": False, "lastBeat": None, "lastError": None,
                      "robotId": cfg.get("robotId"), "name": cfg.get("name")}
        self.stop_event = threading.Event()

    def log(self, message):
        sys.stdout.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), message))
        sys.stdout.flush()

    # --- host calls -------------------------------------------------------

    def report(self, command_id, ok, result):
        # Never raises: it runs on the heartbeat thread, and a network blip
        # while answering a ping must not stop the robot checking in.
        try:
            status, body = http_json("POST", self.base + "/api/robotics/results",
                                     {"commandId": command_id, "ok": ok, "result": result},
                                     token=self.token, timeout=20)
        except OSError as err:
            status, body = 0, {"error": str(err)}
        if status != 200:
            self.log("could not report result for %s: %s" % (command_id, body.get("error")))
        return status == 200

    def run_prompt(self, command):
        payload = command.get("payload") or {}
        started = time.time()
        try:
            model = payload.get("model")
            if not model:
                status, listing = http_json("GET", self.base + "/api/robotics/v1/models", token=self.token)
                models = [m.get("id") for m in (listing.get("data") or [])] if status == 200 else []
                if not models:
                    raise RuntimeError("the host has no model loaded (cudawebDC tab > Load a model)")
                model = models[0]
            status, answer = http_json(
                "POST", self.base + "/api/robotics/v1/chat/completions",
                {"model": model, "stream": False, "max_tokens": int(payload.get("max_tokens") or 256),
                 "messages": [{"role": "user", "content": str(payload.get("prompt") or "Hello from the robot")}]},
                token=self.token, timeout=600)
            if status != 200:
                raise RuntimeError((answer.get("error") or {}).get("message") if isinstance(answer.get("error"), dict)
                                   else answer.get("error") or "HTTP %d" % status)
            text = answer["choices"][0]["message"]["content"]
            self.report(command["id"], True, {"model": model, "text": text,
                                              "elapsedMs": int((time.time() - started) * 1000)})
        except Exception as err:  # noqa: BLE001 - every failure is reported to the host
            self.report(command["id"], False, {"error": str(err),
                                               "elapsedMs": int((time.time() - started) * 1000)})

    def handle(self, command):
        kind = command.get("type")
        self.log("command %s (%s)" % (command.get("id"), kind))
        if kind == "ping":
            self.report(command["id"], True, {"pong": True, "agentTime": time.time(),
                                              "hostname": self.info.get("hostname")})
        elif kind == "prompt":
            threading.Thread(target=self.run_prompt, args=(command,), daemon=True).start()
        else:
            with self.pending_lock:
                self.pending.append(command)
                self.pending_lock.notify_all()

    def heartbeat_loop(self):
        delay, failures, sent_info = 3, 0, False
        while not self.stop_event.is_set():
            body = {"telemetry": self.telemetry.sample()}
            if not sent_info:
                body["info"] = self.info
            try:
                status, reply = http_json("POST", self.base + "/api/robotics/heartbeat", body,
                                          token=self.token, timeout=15)
            except (OSError, ValueError) as err:
                status, reply = 0, {"error": str(err)}
            if status == 200:
                if not self.state["connected"]:
                    self.log("connected to %s as %s" % (self.base, reply.get("name")))
                self.state.update(connected=True, lastBeat=time.time(), lastError=None,
                                  name=reply.get("name"), robotId=reply.get("robotId"))
                sent_info, failures = True, 0
                delay = max(1, int(reply.get("nextBeatS") or 3))
                for command in reply.get("commands") or []:
                    self.handle(command)
            else:
                failures += 1
                message = reply.get("error") or "HTTP %s" % status
                if self.state["connected"] or failures == 1:
                    self.log("host not answering (%s) - will keep trying" % message)
                self.state.update(connected=False, lastError=message)
                if status in (401, 410):
                    self.log("this robot is no longer paired; run 'pair' again with a new code")
                delay = min(30, 3 * (2 ** min(failures, 4)))
                sent_info = False
            self.stop_event.wait(delay)

    # --- local API for robot software -------------------------------------

    def serve_local(self):
        agent = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "cudaweb-robot/" + AGENT_VERSION

            def log_message(self, fmt, *args):  # quiet
                return

            def send_json(self, status, payload):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def body(self):
                length = int(self.headers.get("Content-Length") or 0)
                return self.rfile.read(length) if length else b""

            def proxy(self, method, sub, data=None):
                req = urllib.request.Request(agent.base + "/api/robotics/v1/" + sub, data=data, method=method)
                req.add_header("Content-Type", "application/json")
                req.add_header("Authorization", "Bearer " + agent.token)
                try:
                    upstream = urllib.request.urlopen(req, timeout=900)
                except urllib.error.HTTPError as err:
                    upstream = err
                except OSError as err:
                    self.send_json(503, {"error": {"message": "cudaweb host unreachable: %s" % err}})
                    return
                self.send_response(upstream.status if hasattr(upstream, "status") else upstream.code)
                self.send_header("Content-Type", upstream.headers.get("Content-Type", "application/json"))
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                # Streamed through as it arrives; HTTP/1.0 ends the body at close.
                while True:
                    chunk = upstream.read(4096)
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    except OSError:
                        break
                upstream.close()

            def do_GET(self):
                path, _, query = self.path.partition("?")
                if path == "/v1/models":
                    return self.proxy("GET", "models")
                if path == "/status":
                    return self.send_json(200, {"agentVersion": AGENT_VERSION, "host": agent.base,
                                                "state": agent.state, "info": agent.info,
                                                "telemetry": agent.telemetry.sample()})
                if path == "/commands":
                    match = re.search(r"wait=(\d+)", query)
                    wait = min(int(match.group(1)), 60) if match else 0
                    with agent.pending_lock:
                        if not agent.pending and wait:
                            agent.pending_lock.wait(wait)
                        items, agent.pending[:] = list(agent.pending), []
                    return self.send_json(200, {"commands": items})
                return self.send_json(404, {"error": "no route " + path})

            def do_POST(self):
                path = self.path.partition("?")[0]
                if path == "/v1/chat/completions":
                    return self.proxy("POST", "chat/completions", self.body())
                match = re.match(r"^/commands/([\w-]+)/result$", path)
                if match:
                    try:
                        payload = json.loads(self.body().decode("utf-8") or "{}")
                    except ValueError:
                        return self.send_json(400, {"error": "invalid JSON"})
                    ok = agent.report(match.group(1), payload.get("ok", True) is not False,
                                      payload.get("result"))
                    return self.send_json(200 if ok else 502, {"ok": ok})
                return self.send_json(404, {"error": "no route " + path})

        class Server(ThreadingMixIn, HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

        # Loopback only: robot software on THIS device, never the network.
        server = Server(("127.0.0.1", self.local_port), Handler)
        self.log("robot software endpoint: http://127.0.0.1:%d/v1 (OpenAI-compatible)" % self.local_port)
        server.serve_forever()

    def run(self):
        self.log("cudaweb robot agent %s - %s (%s)" % (AGENT_VERSION, self.info.get("model"),
                                                      "JetPack " + str(self.info.get("jetpack"))
                                                      if self.info.get("isJetson") else self.info.get("os")))
        self.log("telemetry from %s" % ("tegrastats" if self.telemetry.using_tegra else "/proc"))
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        try:
            self.serve_local()
        except KeyboardInterrupt:
            pass
        finally:
            self.stop_event.set()
            self.telemetry.stop()


# --------------------------------------------------------------------------
# commands
# --------------------------------------------------------------------------

def cmd_pair(args):
    base = host_base(args.host)
    info = device_info()
    try:
        status, body = http_json("POST", base + "/api/robotics/enroll",
                                 {"code": args.code, "name": args.name, "info": info}, timeout=20)
    except OSError as err:  # refused, timed out, no route
        status, body = 0, {"error": "cannot reach %s (%s)" % (base, getattr(err, "reason", err))}
    if status != 200:
        sys.stderr.write("Pairing failed: %s\n" % (body.get("error") or "HTTP %d" % status))
        if status == 0 or status >= 500:
            sys.stderr.write("Check that cudaweb is open on %s and port 1717 is reachable:\n"
                             "  curl %s/api/robotics/agent -o /dev/null -w '%%{http_code}\\n'\n" % (base, base))
        return 1
    save_config({"host": base, "token": body["token"], "robotId": body["robotId"],
                 "name": body.get("name"), "pairedAt": time.time()})
    print("Paired with %s as '%s' (%s)." % (base, body.get("name"), body["robotId"]))
    print("Config saved to %s" % config_path())
    print("Start it with:  python3 %s run" % os.path.abspath(__file__))
    print("Or as a service: python3 %s install-service" % os.path.abspath(__file__))
    return 0


def cmd_run(args):
    cfg = load_config()
    if not cfg.get("token"):
        sys.stderr.write("Not paired yet. Run: python3 %s pair --host <host>:1717 --code <code>\n" % __file__)
        return 1
    Agent(cfg, args.local_port).run()
    return 0


def cmd_status(_args):
    cfg = load_config()
    if not cfg.get("token"):
        print("Not paired.")
        return 1
    print("Host:  %s\nRobot: %s (%s)" % (cfg["host"], cfg.get("name"), cfg.get("robotId")))
    try:
        status, body = http_json("POST", cfg["host"] + "/api/robotics/heartbeat",
                                 {"telemetry": Telemetry().sample()}, token=cfg["token"], timeout=10)
        print("Host answered: %s" % ("OK" if status == 200 else body.get("error") or status))
        return 0 if status == 200 else 1
    except OSError as err:
        print("Host unreachable: %s" % err)
        return 1


def cmd_telemetry(_args):
    tel = Telemetry()
    time.sleep(2.5 if tel.using_tegra else 0)
    print(json.dumps({"info": device_info(), "telemetry": tel.sample()}, indent=2))
    tel.stop()
    return 0


SERVICE_UNIT = """[Unit]
Description=cudaweb robot agent (connects this device to a cudaweb host)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart={python} {script} run --local-port {port}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
"""


def cmd_install_service(args):
    if not sys.platform.startswith("linux") or not shutil.which("systemctl"):
        sys.stderr.write("install-service needs Linux with systemd.\n")
        return 1
    unit_dir = os.path.join(os.path.expanduser("~"), ".config", "systemd", "user")
    os.makedirs(unit_dir, exist_ok=True)
    unit = os.path.join(unit_dir, "cudaweb-robot.service")
    with open(unit, "w", encoding="utf-8") as fh:
        fh.write(SERVICE_UNIT.format(python=sys.executable, script=os.path.abspath(__file__),
                                     port=args.local_port))
    print("Wrote %s" % unit)
    for step in (["systemctl", "--user", "daemon-reload"],
                 ["systemctl", "--user", "enable", "--now", "cudaweb-robot.service"]):
        if subprocess.call(step) != 0:
            sys.stderr.write("Failed: %s\n" % " ".join(step))
            return 1
    print("Running. Logs:  journalctl --user -u cudaweb-robot -f")
    print("To keep it running with nobody logged in (headless robot):")
    print("  sudo loginctl enable-linger %s" % os.environ.get("USER", "$USER"))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="cudaweb robot agent " + AGENT_VERSION)
    parser.add_argument("--version", action="version", version=AGENT_VERSION)
    sub = parser.add_subparsers(dest="command")

    p = sub.add_parser("pair", help="pair with a cudaweb host using a code from its Robotics tab")
    p.add_argument("--host", required=True, help="cudaweb host, e.g. 192.168.1.20:1717 or a 100.x Tailscale address")
    p.add_argument("--code", required=True, help="one-time code, e.g. ABCD-2345")
    p.add_argument("--name", help="name shown in cudaweb (default: the code's name or hostname)")
    p.set_defaults(func=cmd_pair)

    r = sub.add_parser("run", help="run the agent")
    r.add_argument("--local-port", type=int, default=DEFAULT_LOCAL_PORT)
    r.set_defaults(func=cmd_run)

    sub.add_parser("status", help="check pairing and host reachability").set_defaults(func=cmd_status)
    sub.add_parser("telemetry", help="print one telemetry sample").set_defaults(func=cmd_telemetry)

    s = sub.add_parser("install-service", help="install and start a systemd user service")
    s.add_argument("--local-port", type=int, default=DEFAULT_LOCAL_PORT)
    s.set_defaults(func=cmd_install_service)

    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 1
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
