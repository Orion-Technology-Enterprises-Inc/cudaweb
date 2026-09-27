CUDAWEB
=======
Distributed CUDA inference and fine-tuning desktop app (Windows, Linux,
DGX Spark), with NVIDIA PAIR engine support and NVIDIA Jetson / Orin
robot connectivity (Robotics tab) and Omniverse streaming plus sharded batch jobs (Omniverse tab). Orion Technology Enterprises.

  cudawebalpha/client            application (Next.js + Electron) - all platforms
  cudawebalpha/cudawebDC         distributed inference engine (Python)
  cudawebalpha/linkdout-backend  LinkdOut service (Python, standard library)
  cudawebalphaL                  Linux .deb / AppImage build driver
  cudawebalpha/client/python/services/robotics   Jetson robot agent + ROS 2 bridge
  engineering overview/          one document per area - start with 00
  Hello cudaworld.txt            connecting Windows and Linux users
  transferwl.txt                 guide for Claude Code on the Linux machine
  cudaweb 2.1 evaluation.txt     test checklist

BUILD
  Windows:  cd cudawebalpha/client && npm run build-win
            -> cudawebalpha/client/dist/cudawebinstall.exe
  Linux:    cd cudawebalphaL && ./scripts/build-deb.sh
            -> cudawebalphaL/dist/cudaweb-<version>-<amd64|arm64>.deb
            (build on the target machine; arm64 = DGX Spark)

Not tracked: node_modules, build output, bundled Python, databases, logs,
.env (the build copies .env.example), installers and archives.
