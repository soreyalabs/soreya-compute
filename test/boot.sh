#!/usr/bin/env bash
# Runs the boot script in a fresh Ubuntu container and looks at it from the renter's side. Needs Docker; no GPU.
set -euo pipefail
cd "$(dirname "$0")/.."
D=$(mktemp -d); N=soreya-boot-test; SECRET=planted-provider-key; fail=0
trap 'docker rm -f $N $N-ro >/dev/null 2>&1 || true; rm -rf "$D"' EXIT
check() { if eval "$2" >/dev/null 2>&1; then echo "PASS  $1"; else echo "FAIL  $1"; fail=1; fi; }

npx tsx src/cli.ts boot > "$D/boot"
ssh-keygen -q -t ed25519 -N "" -f "$D/key"; ssh-keygen -q -t ed25519 -N "" -f "$D/other"
printf 'FROM ubuntu:24.04\nRUN apt-get update -qq && apt-get install -y -qq openssh-server sudo libcap2-bin >/dev/null\n' | docker build -q -t $N - >/dev/null
run() { docker run -d --name "$1" "${@:2}" -e PUBLIC_KEY="$(cat "$D/key.pub")" -e RUNPOD_API_KEY=$SECRET $N bash -c "$(cat "$D/boot")" soreya-boot pytorch /workspace >/dev/null; }

run $N -p 127.0.0.1:2222:22
for _ in $(seq 60); do docker logs $N 2>&1 | grep -q '] ready' && break; sleep 1; done
to() { ssh -i "$D/$1" -p 2222 -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$2@127.0.0.1" "${@:3}"; }
renter() { to key renter "$@"; }

check "the renter signs in with their key"            '[ "$(renter id -u)" = 1100 ]'
check "another key is refused"                        '! to other renter true'
check "root is refused"                               '! to key root true'
check "storage is writable"                           'renter "touch /workspace/x"'
check "the provider key isn't in the environment"     '! renter env | grep -q $SECRET'
check "nor in any process the renter can read"        '! renter "cat /proc/[0-9]*/environ 2>/dev/null" | grep -aq $SECRET'
check "nor in a file the renter can read"             '! renter "grep -rIsl $SECRET /etc /home /opt /root /tmp /var /workspace 2>/dev/null" | grep -q .'
check "no setuid program is left"                     '[ -z "$(renter "find / -xdev -perm /6000 -type f 2>/dev/null")" ]'
check "sudo gives nothing"                            '! renter sudo -n true'
check "root's home is closed"                         '! renter ls /root'

run $N-ro --tmpfs /workspace:ro
code=$(timeout 90 docker wait $N-ro)
check "a machine with unwritable storage stops"       '[ "$code" = 71 ]'
check "and never opened SSH"                          '! docker logs $N-ro 2>&1 | grep -q "sshd up"'
exit $fail
