FROM mcr.microsoft.com/dotnet/sdk:8.0 AS emulator
ARG EMULATOR_SOURCE=https://github.com/alula/Ryujinx.git
ARG EMULATOR_REF=4930dced25c0d9ec33096b0f2601d262daa477bf
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init && git remote add origin "$EMULATOR_SOURCE" && git fetch --depth 1 origin "$EMULATOR_REF" && git checkout FETCH_HEAD
# The pinned fork disables creation of the default account, crashing fresh saves.
COPY patches/default-user-profile.patch /tmp/default-user-profile.patch
RUN git apply --check /tmp/default-user-profile.patch && git apply /tmp/default-user-profile.patch
RUN dotnet publish src/Ryujinx.Headless.SDL2/Ryujinx.Headless.SDL2.csproj -c Release -r linux-x64 --self-contained true -o /emulator -p:DebugType=None
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1 HOME=/tmp/home DISPLAY=:99
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-aiohttp xvfb xdotool pulseaudio ffmpeg libvulkan1 vulkan-tools mesa-vulkan-drivers libgl1 libegl1 libsdl2-2.0-0 libopenal1 libgtk-3-0 libicu74 libssl3 libx11-6 libxcursor1 libxi6 libxrandr2 libxinerama1 libfontconfig1 libnss3 ca-certificates && rm -rf /var/lib/apt/lists/*
# Only the headless frontend is copied; games, firmware and keys are operator-provided.
COPY --from=emulator /emulator/ /opt/emulator/
RUN test -x /opt/emulator/Ryujinx.Headless.SDL2 && mkdir -p /game /data && chown -R 1000:1000 /data /game
COPY agent.py /opt/agent.py
USER 1000:1000
EXPOSE 9000
CMD ["python3", "/opt/agent.py"]
