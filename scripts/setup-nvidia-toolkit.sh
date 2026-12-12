#!/usr/bin/env bash
# Ubuntu/Debian, rootful Docker managed by systemd. Does not install GPU drivers,
# change the default runtime, restart Docker, restart the desktop, or reboot.
set -euo pipefail
if [[ "$EUID" -ne 0 ]]; then
  echo 'Run: sudo bash scripts/setup-nvidia-toolkit.sh' >&2
  exit 1
fi
for prerequisite in apt-get curl gpg docker dockerd systemctl nvidia-smi; do
  command -v "$prerequisite" >/dev/null || { echo "Missing prerequisite: $prerequisite" >&2; exit 1; }
done
nvidia-smi >/dev/null
systemctl is-active --quiet docker.service || { echo 'docker.service must already be running.' >&2; exit 1; }
toolkit_tmp=$(mktemp -d)
trap 'rm -rf "$toolkit_tmp"' EXIT
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey -o "$toolkit_tmp/key.asc"
curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list -o "$toolkit_tmp/repository.list"
gpg --batch --yes --dearmor -o "$toolkit_tmp/key.gpg" "$toolkit_tmp/key.asc"
sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' "$toolkit_tmp/repository.list" > "$toolkit_tmp/signed-repository.list"
install -D -m 0644 "$toolkit_tmp/key.gpg" /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
install -D -m 0644 "$toolkit_tmp/signed-repository.list" /etc/apt/sources.list.d/nvidia-container-toolkit.list
apt-get update
apt-get install -y nvidia-container-toolkit
# nvidia-ctk merges its runtime entry into existing daemon.json settings.
if [[ -f /etc/docker/daemon.json ]]; then
  cp -a /etc/docker/daemon.json "/etc/docker/daemon.json.wiiuu-backup-$(date +%Y%m%d%H%M%S)"
fi
nvidia-ctk runtime configure --runtime=docker
dockerd --validate --config-file=/etc/docker/daemon.json
# Docker documents runtimes as reloadable. HUP keeps existing containers running.
if ! systemctl reload docker.service; then
  systemctl kill --kill-whom=main --signal=HUP docker.service
fi
for attempt in {1..20}; do
  if [[ "$(docker info --format '{{if index .Runtimes "nvidia"}}ready{{end}}')" == ready ]]; then
    echo 'NVIDIA runtime registered. Existing containers were left running.'
    docker run --rm --runtime=nvidia -e NVIDIA_VISIBLE_DEVICES=0 \
      -e NVIDIA_DRIVER_CAPABILITIES=compute,utility ubuntu:24.04 nvidia-smi
    exit 0
  fi
  sleep 0.5
done
echo 'Docker did not register the NVIDIA runtime. Inspect journalctl -u docker; this script did not restart Docker.' >&2
exit 1
