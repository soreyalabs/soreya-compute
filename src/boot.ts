/**
 * SOREYA's boot script for every rented machine. It replaces the image's own start script, which runs JupyterLab and
 * ComfyUI as root, writes every environment variable (the provider's key included) to world-readable files, and puts the
 * renter's SSH key on root.
 *
 * Root phase, before any renter code can run: remember the renter's SSH key and app passwords, then drop the provider key
 * and every secret from the environment; create the unprivileged `renter`; lock root; strip every setuid/setgid bit and
 * file capability; rewrite the environment files without secrets; hand the storage to the renter; start sshd for
 * `renter` only. Renter phase: every app the renter can reach runs as `renter` with a clean environment, no capabilities
 * and no_new_privs. Root afterwards only waits; it never runs or reads anything the renter can write.
 *
 * Invoked as: bash -c "$BOOT" soreya-boot <mode> <mount>   with mode pytorch | comfyui | axolotl, optional blender setup.
 *
 * Its sha256 is part of every template's test record (templates.ts), so any edit voids those records.
 */
// Written with %{…} for bash's ${…}, which a template literal would otherwise read as its own.
export const BOOT = String.raw`set -u
MODE="$1"; MOUNT="$2"; EXTRA="%{3:-}"; EXTRA_SCRIPT="%{4:-}"
R=renter; RUID=1100; RHOME=/home/renter
log() { echo "[soreya-boot] $*" | tee -a /var/log/soreya-boot.log; } # never a secret: the renter may read it

# ── what the renter's apps need, then nothing secret stays in this process ──
KEY="%{PUBLIC_KEY:-}"; JPW="%{JUPYTER_PASSWORD:-}"; CPW="%{COMFYUI_PASSWORD:-}"; JOFF="%{JUPYTER_DISABLE:-}"
unset PUBLIC_KEY JUPYTER_PASSWORD COMFYUI_PASSWORD JUPYTER_TOKEN RUNPOD_API_KEY SSH_KEY FILEBROWSER_PASSWORD
SAFE=$(env | grep -E '^(PATH|LANG|LC_ALL|TZ|LD_LIBRARY_PATH|PYTHONPATH|NVIDIA_[A-Z_]+|CUDA_[A-Z_]+|NCCL_[A-Z_]+|HF_HOME|PIP_[A-Z_]+|RUNPOD_(POD_ID|DC_ID|GPU_COUNT|CPU_COUNT|PUBLIC_IP|TCP_PORT_22|POD_HOSTNAME))=' | grep -viE 'KEY|TOKEN|SECRET|PASSW|CRED')

# ── the renter ──
if ! id "$R" >/dev/null 2>&1; then useradd -m -u "$RUID" -U -s /bin/bash -d "$RHOME" "$R"; fi
passwd -l "$R" >/dev/null 2>&1 || true
for g in sudo admin wheel adm docker lxd; do gpasswd -d "$R" "$g" >/dev/null 2>&1 || true; done

# ── root is locked and unreachable ──
passwd -l root >/dev/null 2>&1 || true
rm -rf /root/.ssh; chmod 700 /root
find / -xdev \( -perm -4000 -o -perm -2000 \) -type f -exec chmod ug-s {} + 2>/dev/null || true
if command -v getcap >/dev/null && command -v setcap >/dev/null; then
  getcap -r / 2>/dev/null | grep -v '^/proc' | awk '{print $1}' | while read -r f; do setcap -r "$f" 2>/dev/null || true; done
fi
rm -f /etc/sudoers.d/* 2>/dev/null; chmod 0750 /etc/sudoers.d 2>/dev/null || true

# ── environment files: the safe list only, never a key or password ──
: > /etc/environment; : > /etc/security/pam_env.conf 2>/dev/null || true
{ echo "$SAFE" | sed -E 's/^([^=]+)=(.*)$/export \1="\2"/'; } > /etc/rp_environment
chmod 644 /etc/rp_environment /etc/environment
grep -q 'source /etc/rp_environment' /etc/bash.bashrc 2>/dev/null || echo '[ -r /etc/rp_environment ] && . /etc/rp_environment' >> /etc/bash.bashrc
for f in /jupyter.log /comfyui.log /filebrowser.log /setup.log; do : > "$f"; chown "$R:$R" "$f"; chmod 600 "$f"; done

# ── storage: the renter's. Image folders are handed over once, before any renter code has ever run ──
# On one real host the change of owner did not hold and the renter got storage only root could write. So prove it, as the
# renter, before anyone can sign in. If it can't be made writable the machine stays shut, and is never billed (rentals.ts).
mkdir -p "$MOUNT"
can_write() { setpriv --reuid="$R" --regid="$R" --init-groups sh -c 'f="$1/.soreya-$$"; : > "$f" && rm -f "$f"' _ "$MOUNT" 2>/dev/null; }
for n in 1 2 3 4 5 6; do
  E=$(chown "$R:$R" "$MOUNT" 2>&1; chmod 755 "$MOUNT" 2>&1); can_write && break
  [ "$n" = 1 ] && log "storage not writable: $E; $(stat -c '%u:%g %a' "$MOUNT"); $(grep -F " $MOUNT " /proc/self/mountinfo | cut -c1-300)"
  chmod 777 "$MOUNT" 2>/dev/null; can_write && { log "storage opened by mode, its owner can't be changed"; break; }
  sleep 5
done
can_write || { log "the renter can't write to $MOUNT, so this machine is not handed over"; exit 71; }
[ "$MOUNT" != /workspace ] && { mkdir -p /workspace; chown "$R:$R" /workspace; }
mkdir -p /var/lib/soreya; chmod 700 /var/lib/soreya
if [ ! -f /var/lib/soreya/handed-over ]; then
  # Axolotl's venv links its interpreter from /root (a uv-managed Python), which the renter can't enter. Copy it out,
  # root-owned and read-only to the renter, and point the venv at the copy. Only here, before the renter owns the venv.
  VENV=/workspace/axolotl-venv; T=$(readlink -f "$VENV/bin/python" 2>/dev/null || true)
  case "$T" in /root/*)
    SRC=$(dirname "$(dirname "$T")"); DST="/opt/soreya-python/$(basename "$SRC")"
    mkdir -p /opt/soreya-python; rm -rf "$DST"; cp -a "$SRC" "$DST"; chown -R root:root "$DST"; chmod -R go-w,go+rX "$DST"
    for l in "$VENV"/bin/python*; do [ -L "$l" ] && ln -sfn "$DST/bin/$(basename "$(readlink -f "$l")")" "$l"; done
    [ -f "$VENV/pyvenv.cfg" ] && sed -i "s|^home = .*|home = $DST/bin|" "$VENV/pyvenv.cfg"
    log "venv interpreter moved out of /root" ;;
  esac
  for d in /workspace/runpod-slim /workspace/axolotl /workspace/axolotl-venv; do [ -d "$d" ] && chown -hR "$R:$R" "$d"; done
  touch /var/lib/soreya/handed-over
fi

# ── SSH: the renter's key, for the renter only ──
mkdir -p "$RHOME/.ssh" /run/sshd; chmod 700 "$RHOME/.ssh"
printf '%s\n' "$KEY" | grep -E '^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)) [A-Za-z0-9+/=]+' | head -5 > "$RHOME/.ssh/authorized_keys"
chown -R "$R:$R" "$RHOME/.ssh"; chmod 600 "$RHOME/.ssh/authorized_keys"
ssh-keygen -A >/dev/null 2>&1
mkdir -p /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/00-soreya.conf <<'CONF'
PermitRootLogin no
AllowUsers renter
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
PermitUserEnvironment no
PermitTunnel no
X11Forwarding no
AllowTcpForwarding local
GatewayPorts no
CONF
grep -q '^Include /etc/ssh/sshd_config.d' /etc/ssh/sshd_config || sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' /etc/ssh/sshd_config
/usr/sbin/sshd -t && /usr/sbin/sshd && log "sshd up, renter only"

# ── the renter's side: clean environment, no capabilities, no_new_privs ──
# Replaces the calling process, so root leaves nothing behind it: always call it in a subshell.
as_renter() {
  # shellcheck disable=SC2086
  exec setpriv --reuid="$R" --regid="$R" --init-groups --inh-caps=-all --bounding-set=-all --no-new-privs \
    env -i HOME="$RHOME" USER="$R" LOGNAME="$R" SHELL=/bin/bash $(echo "$SAFE" | tr '\n' ' ') "$@"
}
jupyter_as_renter() { # $1 root dir; token goes in through the environment, never argv
  [ -n "$JPW" ] || return 0
  JB=$(command -v jupyter || echo /usr/local/bin/jupyter)
  ( cd "$1" && exec >> /jupyter.log 2>&1 && as_renter JUPYTER_TOKEN="$JPW" "$JB" lab --no-browser --port=8888 --ip=0.0.0.0 \
      --ServerApp.root_dir="$1" --FileContentsManager.delete_to_trash=False --ServerApp.allow_origin='*' & )
  log "jupyter starting as renter"
}

case "$MODE" in
  pytorch)
    if [ "$EXTRA" = blender ]; then
      # System packages only, as root, fixed list. Download, checksum and unpack happen as the renter.
      ( DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl ca-certificates xz-utils libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libgl1 libegl1 >/dev/null 2>&1
        find / -xdev \( -perm -4000 -o -perm -2000 \) -type f -exec chmod ug-s {} + 2>/dev/null
        ln -sf "$MOUNT/blender/blender" /usr/local/bin/blender
        printf '%s
' "$EXTRA_SCRIPT" > /var/lib/soreya/blender.sh; chmod 644 /var/lib/soreya/blender.sh; chmod 711 /var/lib/soreya
        exec >> /setup.log 2>&1; as_renter bash /var/lib/soreya/blender.sh ) &
    fi
    jupyter_as_renter "$MOUNT" ;;
  comfyui)
    # Runpod's own start script, run as the renter, with only its two root-only steps turned off. SSH and the
    # environment files are done above. Checked against the pinned image: each line must appear exactly once.
    cp /start.sh /var/lib/soreya/comfy-start.sh
    for step in setup_ssh export_env_vars; do
      [ "$(grep -cx "$step" /var/lib/soreya/comfy-start.sh)" = 1 ] || { log "unexpected start script ($step)"; exit 70; }
      sed -i "s/^$step$/: # $step is done by SOREYA as root/" /var/lib/soreya/comfy-start.sh
    done
    # Its venv line goes to the renter's own shell file: /etc/rp_environment is root's (root shells read it).
    V='    "$VENV_DIR" "$VENV_DIR" >> /etc/rp_environment'
    [ "$(grep -cxF "$V" /var/lib/soreya/comfy-start.sh)" = 1 ] || { log "unexpected start script (venv line)"; exit 70; }
    sed -i 's|^    "$VENV_DIR" "$VENV_DIR" >> /etc/rp_environment$|    "$VENV_DIR" "$VENV_DIR" >> "$HOME/.bashrc"|' /var/lib/soreya/comfy-start.sh
    install -m 0755 -o "$R" -g "$R" /var/lib/soreya/comfy-start.sh "$RHOME/comfy-start.sh"
    ( cd "$MOUNT" && exec >> /comfyui.log 2>&1 && as_renter COMFYUI_PASSWORD="$CPW" JUPYTER_PASSWORD="$JPW" bash "$RHOME/comfy-start.sh" & ) ;;
  axolotl)
    ( as_renter bash -c "mkdir -p '$MOUNT/axolotl-artifacts'; [ -L /workspace/axolotl/outputs ] || ln -sfn '$MOUNT/axolotl-artifacts' /workspace/axolotl/outputs" ) || true
    [ "$JOFF" = 1 ] || jupyter_as_renter /workspace ;;
  *) log "unknown mode $MODE"; exit 64 ;;
esac
log "ready"
# Root stays only to keep the machine up. It runs and reads nothing the renter can write.
exec sleep infinity
`.replaceAll("%{", "${");
