CUDAWEB - LINUX UPDATE PACKAGE
=============================================
Everything needed to build, install, test and connect cudaweb on a Linux
machine (Ubuntu x86_64 or NVIDIA DGX Spark arm64) so it works with the
Windows machines - and to send any fixes back. Version, commit and bundle
checksum are in VERSION.txt.


IF CLAUDE CODE IS DOING THE WORK (recommended)
----------------------------------------------
  1. unzip "linux update.zip"   (no unzip: python3 -m zipfile -e "linux update.zip" .)
     mv "linux update" ~/linux-update
  2. cd ~/linux-update
  3. Start Claude Code here and paste the text from
     "FIRST MESSAGE FOR CLAUDE.txt".
  Claude reads transferwl.txt and asks before anything that needs your
  decision (sudo beyond the listed packages, firewall, drivers, Isaac Sim,
  licences, letting this machine take Omniverse jobs).


IF YOU ARE DOING IT BY HAND
---------------------------
  sha256sum -c SHA256SUMS.txt           # the transfer arrived intact
  git bundle list-heads cudaweb.bundle   # HEAD and refs/heads/main
  git clone cudaweb.bundle ~/cudaweb
  sudo apt install -y dpkg fakeroot python3 python3-venv build-essential
  # Node 20+, then: npm i -g pnpm
  cd ~/cudaweb/cudawebalphaL && ./scripts/build-deb.sh     # 20-60 min
  sudo apt install ./dist/cudaweb-*-$(dpkg --print-architecture).deb
  cudaweb
  No git on this machine? source/ holds the same code as plain files:
  cd source/cudawebalphaL && chmod +x scripts/*.sh && ./scripts/build-deb.sh


WHAT TO READ
------------
  transferwl.txt                the Linux step-by-step, sections 0-11
  linux coordination.txt        who does what; how changes go both ways
  FIRST MESSAGE FOR CLAUDE.txt  the prompt for Claude Code on this machine
  Hello cudaworld.txt           short walkthrough: install, join, say hello
  cudaweb 2.1 evaluation.txt    the test checklist (sections for every version)
  engineering overview/         reference - Linux: 14, then 05, 07, 13, 17, 18


WHAT'S IN THIS VERSION
----------------------
  2.4.0  (2026-10-11 update) LinkdOut removed - its service no longer runs
         and port 8100 is unused. Organization tab > Connection: PAIR /
         PAIR + Tailscale / Tailscale only; same-network machines connect
         directly over Wi-Fi/LAN instead of Tailscale (engineering overview
         05). Rebuild the .deb: the engine and app both changed.
  2.4.0  Omniverse shared computation: Isaac Sim batch jobs split into shards
         across machines whose owner switched "takes jobs" on. A DGX Spark
         suits this role (it cannot livestream). transferwl.txt 9f.
  2.3.0  Omniverse tab: stream Isaac Sim / Kit apps to any device over the
         network or Tailscale. transferwl.txt 9.
  2.2.0  Robotics tab: connect NVIDIA Jetson / Orin robots. transferwl.txt 8.
  2.1.0  Linux connectivity fixes (docker0 address, model paths, bootstrap
         exit codes, .deb firewall and sandbox, arm64 build) and NVIDIA PAIR.


SENDING RESULTS BACK
--------------------
  ~/cudaweb-linux-report.txt and ~/cudaweb-linux-changes.bundle
  (transferwl.txt section 11; linux coordination.txt section 2).
