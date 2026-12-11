#!/usr/bin/env bash
set -Eeuo pipefail
umask 027

root=/opt/after-hours
releases=$root/releases
current=$root/current
data=/var/lib/after-hours
node=/usr/local/bin/node
npm=/usr/local/bin/npm
builder=${SUDO_USER:-}

if [[ $# -ne 2 || $EUID -ne 0 || -z $builder || $builder == root ]]; then
  echo 'Dùng sudo bash deploy/update.sh <Git checkout> <Git ref> từ tài khoản quản trị thường.' >&2
  exit 2
fi
if [[ ! -x $node || ! -x $npm ]] || ! id after-hours >/dev/null 2>&1; then
  echo 'Cần Node/npm tại /usr/local/bin và tài khoản dịch vụ after-hours.' >&2
  exit 2
fi

repo=$(realpath -- "$1")
revision=$(runuser -u "$builder" -- git -C "$repo" rev-parse --verify --end-of-options "$2^{commit}")
install -d -m 0755 "$releases"
exec 9>"$root/.deploy.lock"
flock -n 9 || { echo 'Đang có đợt cập nhật khác.' >&2; exit 1; }

previous=''
if [[ -L $current ]]; then
  previous=$(readlink -f -- "$current")
  [[ $previous == "$releases/"* && -d $previous ]] || { echo 'Liên kết release hiện tại không hợp lệ.' >&2; exit 1; }
elif [[ -e $current ]]; then
  echo 'Đường dẫn current phải là symbolic link.' >&2
  exit 1
fi

staging=$(mktemp -d "$releases/.build-XXXXXXXX")
build_home=$(mktemp -d "$releases/.build-home-XXXXXXXX")
next_link=$root/.current-next-$$
release=$releases/$revision-$(date -u +%Y%m%dT%H%M%S)-$$
switched=0

activate() {
  rm -f -- "$next_link"
  ln -s -- "$1" "$next_link"
  mv -Tf -- "$next_link" "$current"
}

finish() {
  local status=$?
  trap - EXIT
  if [[ $status -ne 0 && $switched -eq 1 ]]; then
    if [[ -n $previous ]]; then
      if activate "$previous" && systemctl reset-failed after-hours.service && systemctl restart after-hours.service; then
        echo 'Đã chuyển về release trước. Kiểm tra /readyz và journalctl.' >&2
      else
        echo 'Rollback cần quản trị viên kiểm tra trạng thái after-hours.service.' >&2
      fi
    else
      systemctl stop after-hours.service || true
      [[ $(readlink -- "$current") != "$release" ]] || rm -f -- "$current"
    fi
  fi
  rm -f -- "$next_link"
  if [[ -d $staging && $staging == "$releases/.build-"* ]]; then rm -rf -- "$staging"; fi
  if [[ -d $build_home && $build_home == "$releases/.build-home-"* ]]; then rm -rf -- "$build_home"; fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

chown -- "$builder" "$staging" "$build_home"
runuser -u "$builder" -- git -C "$repo" archive "$revision" -- package.json package-lock.json index.js src scripts deploy |
  runuser -u "$builder" -- tar -xf - -C "$staging"
(
  cd -- "$staging"
  runuser -u "$builder" -- env -i HOME="$build_home" PATH=/usr/local/bin:/usr/bin:/bin \
    "$npm" ci --omit=dev --no-audit --no-fund
  runuser -u "$builder" -- env -i PATH=/usr/local/bin:/usr/bin:/bin "$node" --check index.js
)
chown -hR root:root -- "$staging"
chmod -R a+rX,go-w -- "$staging"
chmod 0755 -- "$staging"
mv -T -- "$staging" "$release"

if [[ -f $data/after-hours.sqlite ]]; then
  runuser -u after-hours -- env -i PATH=/usr/local/bin:/usr/bin:/bin DB_PATH="$data/after-hours.sqlite" BACKUP_KEEP=5 \
    "$node" "$release/scripts/database.js" backup "$data/predeploy"
fi

switched=1
activate "$release"
systemctl reset-failed after-hours.service || true
systemctl restart after-hours.service
for ((attempt=0;attempt<60;attempt++)); do
  if systemctl is-active --quiet after-hours.service && curl --silent --fail --max-time 2 http://127.0.0.1:3000/readyz >/dev/null; then
    echo "Release đã sẵn sàng: $revision"
    exit 0
  fi
  sleep 2
done
echo 'Release mới không đạt readiness. Đang quay lại release trước nếu có.' >&2
exit 1
