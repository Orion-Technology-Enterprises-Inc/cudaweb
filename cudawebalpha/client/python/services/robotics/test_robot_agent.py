"""Tests for the robot agent's pure functions. Run: python -m pytest -q test_robot_agent.py"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cudaweb_robot_agent as agent  # noqa: E402

# Representative tegrastats lines, one per generation.
NANO_JP4 = ("RAM 1636/3956MB (lfb 211x4MB) SWAP 0/1978MB (cached 0MB) CPU [9%@1479,3%@1479,4%@1479,2%@1479] "
            "EMC_FREQ 0% GR3D_FREQ 13% PLL@32.5C CPU@35C PMIC@100C GPU@33.5C AO@41C thermal@34.25C "
            "POM_5V_IN 2154/2154 POM_5V_GPU 0/0 POM_5V_CPU 353/353")
AGX_ORIN_JP5 = ("RAM 5210/30536MB (lfb 6045x4MB) SWAP 0/15268MB (cached 0MB) CPU [2%@1190,1%@1190,off,off,"
                "0%@729,0%@729,off,off,0%@729,0%@729,off,off] EMC_FREQ 0%@2133 GR3D_FREQ 12%@[1300,1300] "
                "CV0@-256C CPU@48.5C Tboard@37C SOC2@44.9C Tdiode@39.5C SOC0@45.3C CV1@-256C GPU@44.1C "
                "tj@48.5C SOC1@44.6C CV2@-256C VDD_GPU_SOC 3992mW/3992mW VDD_CPU_CV 799mW/799mW "
                "VIN_SYS_5V0 3526mW/3526mW VDDQ_VDD2_1V8AO 402mW/402mW")
ORIN_NANO_JP6 = ("09-26-2026 10:00:00 RAM 2893/7620MB (lfb 2x4MB) SWAP 0/3810MB (cached 0MB) CPU [3%@729,1%@729,"
                 "0%@729,2%@729,off,off] EMC_FREQ 0%@2133 GR3D_FREQ 0%@[305] NVENC off NVDEC off VIC off "
                 "cpu@47.593C soc2@46.281C soc0@46.593C gpu@47.312C tj@47.593C soc1@46.781C "
                 "VDD_IN 4410mW/4410mW VDD_CPU_GPU_CV 480mW/480mW VDD_SOC 1440mW/1440mW")


def test_nano_jetpack4():
    t = agent.parse_tegrastats(NANO_JP4)
    assert (t["memUsedMb"], t["memTotalMb"]) == (1636, 3956)
    assert t["cpuPercent"] == 4.5
    assert t["gpuPercent"] == 13.0
    assert t["powerMw"] == 2154.0                 # POM_5V_IN is the total
    assert "pmic" not in t["temps"]               # fixed 100C placeholder
    assert t["temps"]["gpu"] == 33.5


def test_agx_orin_jetpack5_sums_rails_and_skips_dead_sensors():
    t = agent.parse_tegrastats(AGX_ORIN_JP5)
    assert t["gpuPercent"] == 12.0
    assert t["cpuPercent"] == 0.5                 # 'off' cores ignored
    assert t["powerMw"] == 3992 + 799 + 3526 + 402
    assert "cv0" not in t["temps"]                # -256C = not present
    assert t["temps"]["tj"] == 48.5


def test_orin_nano_jetpack6_uses_vdd_in():
    t = agent.parse_tegrastats(ORIN_NANO_JP6)
    assert t["memTotalMb"] == 7620
    assert t["gpuPercent"] == 0.0
    assert t["powerMw"] == 4410.0
    assert t["temps"]["cpu"] == 47.593


def test_parse_l4t():
    assert agent.parse_l4t("# R36 (release), REVISION: 4.3, GCID: 38968081, BOARD: generic") == "36.4.3"
    assert agent.parse_l4t("# R35 (release), REVISION: 5.0") == "35.5.0"
    assert agent.parse_l4t(None) is None


def test_host_base():
    assert agent.host_base("192.168.1.20") == "http://192.168.1.20:1717"
    assert agent.host_base("100.84.14.60:1717") == "http://100.84.14.60:1717"
    assert agent.host_base("http://myhost:9000/") == "http://myhost:9000"


def test_empty_line():
    assert agent.parse_tegrastats("") is None
